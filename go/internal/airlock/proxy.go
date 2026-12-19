package airlock

import (
	"bufio"
	"encoding/base64"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// AllowRule is one entry of the egress allowlist.
type AllowRule struct {
	Host     string // lowercase, without a leading "*."
	Wildcard bool   // matches subdomains of Host, not Host itself
	Port     int    // 0 means 80 and 443
}

func parseAllowRule(s string) (AllowRule, error) {
	raw := strings.ToLower(strings.TrimSpace(s))
	var r AllowRule
	host := raw
	if h, p, err := net.SplitHostPort(raw); err == nil {
		port, perr := strconv.Atoi(p)
		if perr != nil || port < 1 || port > 65535 {
			return r, fmt.Errorf("airlock: bad port in allowed host %q", s)
		}
		host, r.Port = h, port
	}
	if strings.HasPrefix(host, "*.") {
		r.Wildcard = true
		host = host[2:]
	}
	if host == "" || strings.ContainsAny(host, "*/@ ") || !strings.Contains(host, ".") && host != "localhost" {
		return r, fmt.Errorf("airlock: allowed host %q must be a host name like example.com or *.example.com", s)
	}
	r.Host = host
	return r, nil
}

func (r AllowRule) matches(host string, port int) bool {
	if r.Port == 0 {
		if port != 80 && port != 443 {
			return false
		}
	} else if port != r.Port {
		return false
	}
	if r.Wildcard {
		return strings.HasSuffix(host, "."+r.Host)
	}
	return host == r.Host
}

// ProxyEvent reports one decision, so Vera can show what was refused.
type ProxyEvent struct {
	Time    time.Time `json:"time"`
	Host    string    `json:"host"`
	Port    int       `json:"port"`
	Allowed bool      `json:"allowed"`
	Reason  string    `json:"reason,omitempty"`
}

// Proxy is the egress allowlist. It runs on the host and is the guest's only
// sanctioned way out. It never decrypts traffic: HTTPS is tunnelled with
// CONNECT, and plain HTTP is forwarded as is.
type Proxy struct {
	mu           sync.RWMutex
	rules        []AllowRule
	allowPrivate bool
	upstream     *url.URL
	OnEvent      func(ProxyEvent)
	// Resolver is replaceable for tests.
	Resolver interface {
		LookupIPAddr(ctx context.Context, host string) ([]net.IPAddr, error)
	}
	dialer net.Dialer
}

// NewProxy builds a proxy for the given allowlist.
func NewProxy(allowed []string, allowPrivate bool, upstream string) (*Proxy, error) {
	p := &Proxy{allowPrivate: allowPrivate, Resolver: net.DefaultResolver}
	p.dialer.Timeout = 30 * time.Second
	if err := p.SetAllowed(allowed); err != nil {
		return nil, err
	}
	if upstream != "" {
		u, err := url.Parse(upstream)
		if err != nil || u.Host == "" {
			return nil, fmt.Errorf("airlock: bad upstream proxy %q", upstream)
		}
		p.upstream = u
	}
	return p, nil
}

// SetAllowed replaces the allowlist; open tunnels are not affected.
func (p *Proxy) SetAllowed(allowed []string) error {
	rules := make([]AllowRule, 0, len(allowed))
	for _, a := range allowed {
		r, err := parseAllowRule(a)
		if err != nil {
			return err
		}
		rules = append(rules, r)
	}
	p.mu.Lock()
	p.rules = rules
	p.mu.Unlock()
	return nil
}

func (p *Proxy) allowed(host string, port int) bool {
	p.mu.RLock()
	defer p.mu.RUnlock()
	for _, r := range p.rules {
		if r.matches(host, port) {
			return true
		}
	}
	return false
}

// Serve handles connections until the listener closes.
func (p *Proxy) Serve(listener net.Listener) error {
	for {
		conn, err := listener.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return nil
			}
			var ne net.Error
			if errors.As(err, &ne) && ne.Timeout() {
				continue
			}
			return err
		}
		go p.handle(conn)
	}
}

func (p *Proxy) handle(client net.Conn) {
	defer client.Close()
	reader := bufio.NewReader(client)
	for {
		_ = client.SetReadDeadline(time.Now().Add(2 * time.Minute))
		req, err := http.ReadRequest(reader)
		if err != nil {
			return
		}
		_ = client.SetReadDeadline(time.Time{})
		if isHealthCheck(req) {
			// The guest's dead-man switch asks this to know the host side is alive.
			_, _ = io.WriteString(client, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
			return
		}
		if req.Method == http.MethodConnect {
			p.tunnel(client, reader, req)
			return
		}
		if !p.forward(client, req) {
			return
		}
	}
}

// HealthHost is answered by the proxy itself and never leaves the host.
const HealthHost = "airlock.health"

func isHealthCheck(req *http.Request) bool {
	if req.Method != http.MethodGet {
		return false
	}
	host := req.Host
	if req.URL != nil && req.URL.Host != "" {
		host = req.URL.Host
	}
	return strings.EqualFold(host, HealthHost)
}

// destination checks the allowlist and resolves the host, refusing private
// addresses so an allowed name cannot be aimed at the host or the LAN.
func (p *Proxy) destination(ctx context.Context, hostport string, defaultPort int) (string, int, string, error) {
	host, portText, err := net.SplitHostPort(hostport)
	if err != nil {
		host, portText = hostport, strconv.Itoa(defaultPort)
	}
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	port, err := strconv.Atoi(portText)
	if err != nil || port < 1 || port > 65535 {
		return host, 0, "", errors.New("bad port")
	}
	if !p.allowed(host, port) {
		return host, port, "", errors.New("not on the allowlist")
	}
	if p.upstream != nil {
		// The upstream proxy resolves; we still refuse literal private IPs.
		if ip := net.ParseIP(host); ip != nil && !p.allowPrivate && isPrivate(ip) {
			return host, port, "", errors.New("private address")
		}
		return host, port, net.JoinHostPort(host, strconv.Itoa(port)), nil
	}
	addrs, err := p.Resolver.LookupIPAddr(ctx, host)
	if err != nil || len(addrs) == 0 {
		return host, port, "", errors.New("does not resolve")
	}
	for _, a := range addrs {
		if !p.allowPrivate && isPrivate(a.IP) {
			continue
		}
		return host, port, net.JoinHostPort(a.IP.String(), strconv.Itoa(port)), nil
	}
	return host, port, "", errors.New("resolves only to private addresses")
}

func (p *Proxy) report(host string, port int, err error) {
	if p.OnEvent == nil {
		return
	}
	ev := ProxyEvent{Time: time.Now(), Host: host, Port: port, Allowed: err == nil}
	if err != nil {
		ev.Reason = err.Error()
	}
	p.OnEvent(ev)
}

func (p *Proxy) dial(ctx context.Context, address, hostport string) (net.Conn, error) {
	if p.upstream == nil {
		return p.dialer.DialContext(ctx, "tcp", address)
	}
	conn, err := p.dialer.DialContext(ctx, "tcp", p.upstream.Host)
	if err != nil {
		return nil, err
	}
	connect := &http.Request{
		Method: http.MethodConnect,
		URL:    &url.URL{Opaque: hostport},
		Host:   hostport,
		Header: http.Header{},
	}
	if p.upstream.User != nil {
		connect.Header.Set("Proxy-Authorization", "Basic "+basicAuth(p.upstream.User))
	}
	if err := connect.Write(conn); err != nil {
		conn.Close()
		return nil, err
	}
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, connect)
	if err != nil {
		conn.Close()
		return nil, err
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		conn.Close()
		return nil, fmt.Errorf("upstream proxy refused: %s", resp.Status)
	}
	if br.Buffered() > 0 {
		conn.Close()
		return nil, errors.New("upstream proxy sent data early")
	}
	return conn, nil
}

func (p *Proxy) tunnel(client net.Conn, reader *bufio.Reader, req *http.Request) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	host, port, address, err := p.destination(ctx, req.Host, 443)
	p.report(host, port, err)
	if err != nil {
		writeStatus(client, http.StatusForbidden, "Airlock: "+host+" is "+err.Error()+"\n")
		return
	}
	upstream, err := p.dial(ctx, address, net.JoinHostPort(host, strconv.Itoa(port)))
	if err != nil {
		writeStatus(client, http.StatusBadGateway, "Airlock: could not reach "+host+"\n")
		return
	}
	defer upstream.Close()
	if _, err := io.WriteString(client, "HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
		return
	}
	if n := reader.Buffered(); n > 0 {
		buffered, _ := reader.Peek(n)
		if _, err := upstream.Write(buffered); err != nil {
			return
		}
	}
	pipe(client, upstream)
}

// forward relays one plain-HTTP request. It returns false when the client
// connection should close.
func (p *Proxy) forward(client net.Conn, req *http.Request) bool {
	if req.URL == nil || req.URL.Scheme != "http" || req.URL.Host == "" {
		writeStatus(client, http.StatusBadRequest, "Airlock: proxy requests need an absolute http URL\n")
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	host, port, address, err := p.destination(ctx, req.URL.Host, 80)
	p.report(host, port, err)
	if err != nil {
		writeStatus(client, http.StatusForbidden, "Airlock: "+host+" is "+err.Error()+"\n")
		return false
	}
	upstream, err := p.dial(ctx, address, net.JoinHostPort(host, strconv.Itoa(port)))
	if err != nil {
		writeStatus(client, http.StatusBadGateway, "Airlock: could not reach "+host+"\n")
		return false
	}
	defer upstream.Close()
	req.Header.Del("Proxy-Connection")
	req.Header.Del("Proxy-Authorization")
	req.Header.Set("Connection", "close")
	req.RequestURI = ""
	if err := req.Write(upstream); err != nil {
		return false
	}
	resp, err := http.ReadResponse(bufio.NewReader(upstream), req)
	if err != nil {
		writeStatus(client, http.StatusBadGateway, "Airlock: bad response from "+host+"\n")
		return false
	}
	defer resp.Body.Close()
	resp.Close = true
	_ = resp.Write(client)
	return false
}

func writeStatus(w io.Writer, code int, body string) {
	fmt.Fprintf(w, "HTTP/1.1 %d %s\r\nContent-Type: text/plain\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s",
		code, http.StatusText(code), len(body), body)
}

func pipe(a, b net.Conn) {
	var wg sync.WaitGroup
	wg.Add(2)
	half := func(dst, src net.Conn) {
		defer wg.Done()
		_, _ = io.Copy(dst, src)
		if cw, ok := dst.(interface{ CloseWrite() error }); ok {
			_ = cw.CloseWrite()
		} else {
			_ = dst.Close()
		}
	}
	go half(a, b)
	go half(b, a)
	wg.Wait()
}

func isPrivate(ip net.IP) bool {
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() || ip.IsUnspecified() || ip.IsMulticast() ||
		isCGNAT(ip)
}

func isCGNAT(ip net.IP) bool {
	v4 := ip.To4()
	return v4 != nil && v4[0] == 100 && v4[1]&0xc0 == 64
}

func basicAuth(u *url.Userinfo) string {
	pass, _ := u.Password()
	return base64.StdEncoding.EncodeToString([]byte(u.Username() + ":" + pass))
}
