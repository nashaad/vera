package airlock

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// maxHeaderBytes caps the headers of one request or response, and
	// maxConnections the guest connections open at once, so a command in the
	// VM cannot use up the host's memory.
	maxHeaderBytes = 64 << 10
	maxConnections = 256
	// spareConnections are answered past that cap, for the health check only.
	// Without them, a busy guest would look like a dead host to the dead-man
	// switch, which powers the VM off.
	spareConnections = 32
	spareTimeout     = 2 * time.Second
	// headerTimeout is how long a client may take to send its request.
	headerTimeout = 30 * time.Second
	// connectTimeout covers looking up and reaching a server.
	connectTimeout = 30 * time.Second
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
// CONNECT after its server name is checked, and plain HTTP is forwarded as is.
type Proxy struct {
	mu           sync.Mutex
	rules        []AllowRule
	open         map[*openConn]struct{}
	allowPrivate bool
	upstream     *url.URL
	upstreamTLS  *tls.Config
	OnEvent      func(ProxyEvent)
	// Resolver is replaceable for tests.
	Resolver interface {
		LookupIPAddr(ctx context.Context, host string) ([]net.IPAddr, error)
	}
	dialer net.Dialer
}

// NewProxy builds a proxy for the given allowlist.
func NewProxy(allowed []string, allowPrivate bool, upstream string) (*Proxy, error) {
	p := &Proxy{allowPrivate: allowPrivate, Resolver: net.DefaultResolver, open: map[*openConn]struct{}{}}
	p.dialer.Timeout = connectTimeout
	if err := p.SetAllowed(allowed); err != nil {
		return nil, err
	}
	if upstream != "" {
		u, err := parseUpstream(upstream)
		if err != nil {
			return nil, err
		}
		p.upstream = u
		p.upstreamTLS = &tls.Config{ServerName: u.Hostname()}
	}
	return p, nil
}

// parseUpstream reads an http:// or https:// proxy URL and fills in its port.
// Errors leave the URL out, because it can hold a password.
func parseUpstream(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.Scheme != "http" && u.Scheme != "https" {
		return nil, errors.New("airlock: the upstream proxy must be an http:// or https:// URL")
	}
	if u.Port() == "" {
		port := "80"
		if u.Scheme == "https" {
			port = "443"
		}
		u.Host = net.JoinHostPort(u.Hostname(), port)
	}
	return u, nil
}

// SetAllowed replaces the allowlist and closes connections the new one does
// not permit. A list with a bad rule allows nothing, so a failed update never
// leaves the old hosts reachable.
func (p *Proxy) SetAllowed(allowed []string) error {
	rules, err := parseAllowRules(allowed)
	p.mu.Lock()
	defer p.mu.Unlock()
	p.rules = rules
	for conn := range p.open {
		if p.ruleFor(conn.host, conn.port) == nil {
			conn.close()
		}
	}
	return err
}

func parseAllowRules(allowed []string) ([]AllowRule, error) {
	rules := make([]AllowRule, 0, len(allowed))
	for _, a := range allowed {
		r, err := parseAllowRule(a)
		if err != nil {
			return nil, err
		}
		rules = append(rules, r)
	}
	return rules, nil
}

// ruleFor finds the rule that permits a host and port. A rule that names the
// port wins over one that does not. The caller holds the lock.
func (p *Proxy) ruleFor(host string, port int) *AllowRule {
	var found *AllowRule
	for i, r := range p.rules {
		if r.matches(host, port) && (found == nil || r.Port != 0) {
			found = &p.rules[i]
		}
	}
	return found
}

func (p *Proxy) allowed(host string, port int) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.ruleFor(host, port) != nil
}

// needsTLS says whether a tunnel may carry only TLS: always on port 443, and
// on port 80 unless a rule names it.
func (p *Proxy) needsTLS(host string, port int) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	rule := p.ruleFor(host, port)
	return rule == nil || rule.Port == 0 || port == 443
}

// track records a connection so SetAllowed can close it. It returns nil when
// the host was removed while the connection was being made.
func (p *Proxy) track(host string, port int, client, upstream net.Conn) *openConn {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.ruleFor(host, port) == nil {
		return nil
	}
	conn := &openConn{host: host, port: port, client: client, upstream: upstream}
	p.open[conn] = struct{}{}
	return conn
}

func (p *Proxy) untrack(conn *openConn) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.open, conn)
}

// Serve handles connections until the listener closes. Past maxConnections it
// only answers health checks.
func (p *Proxy) Serve(listener net.Listener) error {
	slots := make(chan struct{}, maxConnections)
	spare := make(chan struct{}, spareConnections)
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
		switch {
		case takeSlot(slots):
			go func() {
				defer func() { <-slots }()
				p.handle(conn)
			}()
		case takeSlot(spare):
			go func() {
				defer func() { <-spare }()
				handleSpare(conn)
			}()
		default:
			_ = conn.Close()
		}
	}
}

func takeSlot(slots chan struct{}) bool {
	select {
	case slots <- struct{}{}:
		return true
	default:
		return false
	}
}

// handleSpare serves a connection past the cap.
func handleSpare(client net.Conn) {
	defer client.Close()
	_ = client.SetDeadline(time.Now().Add(spareTimeout))
	req, err := http.ReadRequest(bufio.NewReader(io.LimitReader(client, maxHeaderBytes)))
	if err != nil {
		return
	}
	if isHealthCheck(req) {
		writeStatus(client, http.StatusOK, "ok")
		return
	}
	writeStatus(client, http.StatusServiceUnavailable, "Airlock: too many open connections\n")
}

// handle serves one request. A client that wants another opens a connection
// for it.
func (p *Proxy) handle(client net.Conn) {
	defer client.Close()
	limited := &io.LimitedReader{R: client, N: maxHeaderBytes}
	reader := bufio.NewReader(limited)
	_ = client.SetReadDeadline(time.Now().Add(headerTimeout))
	req, err := http.ReadRequest(reader)
	if err != nil {
		if limited.N == 0 {
			writeStatus(client, http.StatusRequestHeaderFieldsTooLarge, "Airlock: request headers are too large\n")
		}
		return
	}
	limited.N = math.MaxInt64 // the body is streamed, not held
	_ = client.SetReadDeadline(time.Time{})
	switch {
	case isHealthCheck(req):
		// The guest's dead-man switch asks this to know the host side is alive.
		writeStatus(client, http.StatusOK, "ok")
	case req.Method == http.MethodConnect:
		p.tunnel(client, reader, req)
	default:
		p.forward(client, req)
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

// destination checks the allowlist and resolves the host, refusing reserved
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
		if ip := net.ParseIP(host); ip != nil && !p.allowPrivate && isReserved(ip) {
			return host, port, "", errors.New("private address")
		}
		return host, port, net.JoinHostPort(host, strconv.Itoa(port)), nil
	}
	addrs, err := p.Resolver.LookupIPAddr(ctx, host)
	if err != nil || len(addrs) == 0 {
		return host, port, "", errors.New("does not resolve")
	}
	for _, a := range addrs {
		if !p.allowPrivate && isReserved(a.IP) {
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
	conn, err := p.dialUpstream(ctx)
	if err != nil {
		return nil, err
	}
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	if err := p.askUpstream(conn, hostport); err != nil {
		conn.Close()
		return nil, err
	}
	_ = conn.SetDeadline(time.Time{})
	return conn, nil
}

func (p *Proxy) dialUpstream(ctx context.Context) (net.Conn, error) {
	if p.upstream.Scheme == "https" {
		dialer := tls.Dialer{NetDialer: &p.dialer, Config: p.upstreamTLS}
		return dialer.DialContext(ctx, "tcp", p.upstream.Host)
	}
	return p.dialer.DialContext(ctx, "tcp", p.upstream.Host)
}

// askUpstream has the upstream proxy open a tunnel to hostport over conn.
func (p *Proxy) askUpstream(conn net.Conn, hostport string) error {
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
		return err
	}
	br := bufio.NewReader(io.LimitReader(conn, maxHeaderBytes))
	resp, err := http.ReadResponse(br, connect)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("upstream proxy refused: %s", resp.Status)
	}
	if br.Buffered() > 0 {
		return errors.New("upstream proxy sent data early")
	}
	return nil
}

// connect checks a destination and opens a tracked connection to it. When it
// returns nil it has already answered the client.
func (p *Proxy) connect(client net.Conn, hostport string, defaultPort int) *openConn {
	ctx, cancel := context.WithTimeout(context.Background(), connectTimeout)
	defer cancel()
	host, port, address, err := p.destination(ctx, hostport, defaultPort)
	p.report(host, port, err)
	if err != nil {
		writeStatus(client, http.StatusForbidden, "Airlock: "+host+" is "+err.Error()+"\n")
		return nil
	}
	upstream, err := p.dial(ctx, address, net.JoinHostPort(host, strconv.Itoa(port)))
	if err != nil {
		writeStatus(client, http.StatusBadGateway, "Airlock: could not reach "+host+"\n")
		return nil
	}
	conn := p.track(host, port, client, upstream)
	if conn == nil {
		upstream.Close()
		writeStatus(client, http.StatusForbidden, "Airlock: "+host+" is no longer on the allowlist\n")
	}
	return conn
}

func (p *Proxy) tunnel(client net.Conn, reader *bufio.Reader, req *http.Request) {
	conn := p.connect(client, req.Host, 443)
	if conn == nil {
		return
	}
	defer p.untrack(conn)
	defer conn.close()
	if _, err := io.WriteString(client, "HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
		return
	}
	if err := conn.run(reader, p.needsTLS(conn.host, conn.port)); err != nil {
		p.report(conn.host, conn.port, err)
	}
}

// forward relays one plain-HTTP request and its response.
func (p *Proxy) forward(client net.Conn, req *http.Request) {
	if req.URL == nil || req.URL.Scheme != "http" || req.URL.Host == "" {
		writeStatus(client, http.StatusBadRequest, "Airlock: proxy requests need an absolute http URL\n")
		return
	}
	conn := p.connect(client, req.URL.Host, 80)
	if conn == nil {
		return
	}
	defer p.untrack(conn)
	defer conn.close()
	conn.touch()
	upstream := activeConn{Conn: conn.upstream, reader: conn.upstream, touch: conn.touch}
	req.Header.Del("Proxy-Connection")
	req.Header.Del("Proxy-Authorization")
	req.Header.Set("Connection", "close")
	req.RequestURI = ""
	if req.Header.Get("Expect") != "" {
		// Only one response is relayed, so the go-ahead comes from here.
		req.Header.Del("Expect")
		if _, err := io.WriteString(client, "HTTP/1.1 100 Continue\r\n\r\n"); err != nil {
			return
		}
	}
	if err := req.Write(upstream); err != nil {
		return
	}
	limited := &io.LimitedReader{R: upstream, N: maxHeaderBytes}
	resp, err := http.ReadResponse(bufio.NewReader(limited), req)
	if err != nil {
		writeStatus(client, http.StatusBadGateway, "Airlock: bad response from "+conn.host+"\n")
		return
	}
	defer resp.Body.Close()
	limited.N = math.MaxInt64 // the body is streamed, not held
	resp.Close = true
	_ = resp.Write(activeConn{Conn: client, reader: client, touch: conn.touch})
}

func writeStatus(w io.Writer, code int, body string) {
	fmt.Fprintf(w, "HTTP/1.1 %d %s\r\nContent-Type: text/plain\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s",
		code, http.StatusText(code), len(body), body)
}

func basicAuth(u *url.Userinfo) string {
	pass, _ := u.Password()
	return base64.StdEncoding.EncodeToString([]byte(u.Username() + ":" + pass))
}
