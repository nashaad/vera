package airlock

import (
	"bufio"
	"crypto/tls"
	"crypto/x509"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// serveProxy runs a proxy that may reach loopback, where the test servers are.
func serveProxy(t *testing.T, allowed ...string) (*Proxy, func() net.Conn) {
	t.Helper()
	p, err := NewProxy(allowed, true, "")
	if err != nil {
		t.Fatal(err)
	}
	p.Resolver = fakeResolver{"allowed.test": {"127.0.0.1"}, "attacker.test": {"127.0.0.1"}}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	go p.Serve(l)
	return p, func() net.Conn {
		c, err := net.Dial("tcp", l.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		_ = c.SetDeadline(time.Now().Add(10 * time.Second))
		return c
	}
}

func openTunnel(t *testing.T, c net.Conn, target string) {
	t.Helper()
	io.WriteString(c, "CONNECT "+target+" HTTP/1.1\r\nHost: "+target+"\r\n\r\n")
	resp, err := http.ReadResponse(bufio.NewReader(c), nil)
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("CONNECT %s: %v %v", target, resp, err)
	}
}

func portOf(t *testing.T, l net.Listener) string {
	t.Helper()
	_, port, err := net.SplitHostPort(l.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	return port
}

func TestTunnelRefusesTLSForAnotherHost(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "secret page") }))
	defer server.Close()
	target := "allowed.test:" + portOf(t, server.Listener)
	_, dial := serveProxy(t, target)

	for name, wantOK := range map[string]bool{"allowed.test": true, "Allowed.Test": true, "attacker.test": false, "": false} {
		c := dial()
		openTunnel(t, c, target)
		client := tls.Client(c, &tls.Config{ServerName: name, InsecureSkipVerify: true})
		err := client.Handshake()
		if (err == nil) != wantOK {
			t.Errorf("TLS name %q: %v, want allowed=%v", name, err, wantOK)
		}
		if err != nil {
			continue
		}
		io.WriteString(client, "GET / HTTP/1.1\r\nHost: allowed.test\r\nConnection: close\r\n\r\n")
		if body, _ := io.ReadAll(client); !strings.Contains(string(body), "secret page") {
			t.Errorf("TLS name %q: the page did not arrive: %q", name, body)
		}
	}
}

func TestGreetingRules(t *testing.T) {
	hello := func(name string) string {
		client, server := net.Pipe()
		defer server.Close()
		go func() { tls.Client(client, &tls.Config{ServerName: name, InsecureSkipVerify: true}).Handshake() }()
		buf := make([]byte, 16<<10)
		n, _ := server.Read(buf)
		return string(buf[:n])
	}
	cases := []struct {
		what, sent, host string
		needsTLS, want   bool
	}{
		{"matching name", hello("a.test"), "a.test", true, true},
		{"other name", hello("b.test"), "a.test", true, false},
		{"other name on a named port", hello("b.test"), "a.test", false, false},
		{"address without a name", hello(""), "93.184.216.34", true, true},
		{"address with a name", hello("b.test"), "93.184.216.34", true, false},
		{"SSH where TLS is needed", "SSH-2.0-x\r\n", "a.test", true, false},
		{"SSH on a named port", "SSH-2.0-x\r\n", "a.test", false, true},
		{"broken TLS", "\x16\x03\x01\x00\x05hello", "a.test", false, false},
		{"nothing", "", "a.test", true, true},
	}
	for _, c := range cases {
		reader := bufio.NewReader(strings.NewReader(c.sent))
		greeting, err := checkGreeting(reader, c.host, c.needsTLS)
		if (err == nil) != c.want {
			t.Errorf("%s: %v, want allowed=%v", c.what, err, c.want)
		}
		rest, _ := io.ReadAll(reader)
		if err == nil && string(greeting)+string(rest) != c.sent {
			t.Errorf("%s: bytes were lost or changed", c.what)
		}
	}
}

func TestNeedsTLS(t *testing.T) {
	p, _ := serveProxy(t, "plain.test", "*.wide.test", "named.test:80", "named.test:22", "named.test:443", "both.test", "both.test:80")
	cases := map[string]bool{
		"plain.test:443": true, "plain.test:80": true, "a.wide.test:80": true,
		"named.test:80": false, "named.test:22": false, "named.test:443": true, "both.test:80": false,
	}
	for target, want := range cases {
		host, port, _ := strings.Cut(target, ":")
		if got := p.needsTLS(host, map[string]int{"443": 443, "80": 80, "22": 22}[port]); got != want {
			t.Errorf("%s: needsTLS = %v, want %v", target, got, want)
		}
	}
}

func TestRemovedHostLosesItsOpenTunnel(t *testing.T) {
	for name, next := range map[string][]string{
		"removed":    {},
		"bad update": {"other.test:99999"},
	} {
		echo, _ := net.Listen("tcp", "127.0.0.1:0")
		defer echo.Close()
		go func() {
			for {
				c, err := echo.Accept()
				if err != nil {
					return
				}
				go io.Copy(c, c)
			}
		}()
		target := "allowed.test:" + portOf(t, echo)
		p, dial := serveProxy(t, target)
		c := dial()
		openTunnel(t, c, target)
		buf := make([]byte, 4)
		io.WriteString(c, "ping")
		if _, err := io.ReadFull(c, buf); err != nil {
			t.Fatalf("%s: the tunnel must work first: %v", name, err)
		}
		if err := p.SetAllowed([]string{target, "more.test"}); err != nil {
			t.Fatal(err)
		}
		io.WriteString(c, "pong")
		if _, err := io.ReadFull(c, buf); err != nil {
			t.Fatalf("%s: a host that stays allowed keeps its tunnel: %v", name, err)
		}

		if err := p.SetAllowed(next); (err != nil) != (name == "bad update") {
			t.Fatalf("%s: SetAllowed = %v", name, err)
		}
		if _, err := c.Read(buf); err == nil || strings.Contains(err.Error(), "timeout") {
			t.Errorf("%s: the tunnel stayed open", name)
		}
		if p.allowed("allowed.test", mustPort(t, echo)) {
			t.Errorf("%s: the host is still allowed", name)
		}
	}
}

func mustPort(t *testing.T, l net.Listener) int {
	t.Helper()
	return l.Addr().(*net.TCPAddr).Port
}

func TestOversizedRequestHeadersAreRefused(t *testing.T) {
	_, dial := serveProxy(t)
	c := dial()
	go func() {
		io.WriteString(c, "GET http://allowed.test/ HTTP/1.1\r\nHost: allowed.test\r\nX: ")
		chunk := strings.Repeat("a", 64<<10)
		for {
			if _, err := io.WriteString(c, chunk); err != nil {
				return
			}
		}
	}()
	// The answer can be lost to a reset, since the client is still sending.
	resp, err := http.ReadResponse(bufio.NewReader(c), nil)
	if err == nil && resp.StatusCode != http.StatusRequestHeaderFieldsTooLarge {
		t.Fatalf("status %d, want 431", resp.StatusCode)
	}
	if err != nil && strings.Contains(err.Error(), "timeout") {
		t.Fatal("the proxy kept reading")
	}
}

func TestOversizedResponseHeadersAreRefused(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X", strings.Repeat("a", 2*maxHeaderBytes))
	}))
	defer server.Close()
	port := portOf(t, server.Listener)
	_, dial := serveProxy(t, "allowed.test:"+port)
	c := dial()
	io.WriteString(c, "GET http://allowed.test:"+port+"/ HTTP/1.1\r\n\r\n")
	resp, err := http.ReadResponse(bufio.NewReader(c), nil)
	if err != nil || resp.StatusCode != http.StatusBadGateway {
		t.Fatalf("got %v %v, want 502", resp, err)
	}
}

func TestLargeBodiesPassBothWays(t *testing.T) {
	const size = 5 << 20
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if n, _ := io.Copy(io.Discard, r.Body); n != size {
			http.Error(w, "short upload", http.StatusBadRequest)
			return
		}
		io.WriteString(w, strings.Repeat("b", size))
	}))
	defer server.Close()
	port := portOf(t, server.Listener)
	_, dial := serveProxy(t, "allowed.test:"+port)
	c := dial()
	req, _ := http.NewRequest("POST", "http://allowed.test:"+port+"/", strings.NewReader(strings.Repeat("a", size)))
	go req.WriteProxy(c)
	resp, err := http.ReadResponse(bufio.NewReader(c), req)
	if err != nil {
		t.Fatal(err)
	}
	if n, _ := io.Copy(io.Discard, resp.Body); resp.StatusCode != 200 || n != size {
		t.Fatalf("status %d with %d bytes", resp.StatusCode, n)
	}
}

func TestExpectContinueGetsTheRealResponse(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		io.WriteString(w, "got "+string(body))
	}))
	defer server.Close()
	port := portOf(t, server.Listener)
	_, dial := serveProxy(t, "allowed.test:"+port)
	c := dial()
	reader := bufio.NewReader(c)
	io.WriteString(c, "POST http://allowed.test:"+port+"/ HTTP/1.1\r\nExpect: 100-continue\r\nContent-Length: 4\r\n\r\n")
	if resp, err := http.ReadResponse(reader, nil); err != nil || resp.StatusCode != http.StatusContinue {
		t.Fatalf("got %v %v, want 100", resp, err)
	}
	io.WriteString(c, "data")
	resp, err := http.ReadResponse(reader, nil)
	if err != nil {
		t.Fatal(err)
	}
	if body, _ := io.ReadAll(resp.Body); string(body) != "got data" {
		t.Fatalf("body %q", body)
	}
}

func TestConnectionsAreCapped(t *testing.T) {
	_, dial := serveProxy(t)
	held := make([]net.Conn, maxConnections)
	for i := range held {
		held[i] = dial()
	}
	status := func(url string) int {
		c := dial()
		defer c.Close()
		io.WriteString(c, "GET "+url+" HTTP/1.1\r\n\r\n")
		resp, err := http.ReadResponse(bufio.NewReader(c), nil)
		if err != nil {
			return 0
		}
		return resp.StatusCode
	}
	if got := status("http://refused.test/"); got != http.StatusServiceUnavailable {
		t.Errorf("past the cap: status %d, want 503", got)
	}
	if got := status("http://airlock.health/"); got != http.StatusOK {
		t.Errorf("past the cap: health status %d, want 200", got)
	}
	for _, c := range held {
		c.Close()
	}
	for deadline := time.Now().Add(5 * time.Second); status("http://refused.test/") != http.StatusForbidden; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("closed connections must free their slots")
		}
	}
}

func TestHTTPSUpstreamProxyIsAskedOverTLS(t *testing.T) {
	got := make(chan *http.Request, 1)
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got <- r
		conn, _, _ := w.(http.Hijacker).Hijack()
		defer conn.Close()
		io.WriteString(conn, "HTTP/1.1 200 OK\r\n\r\n")
		buf := make([]byte, 4)
		io.ReadFull(conn, buf)
		conn.Write(buf)
	}))
	defer upstream.Close()
	p, dial := serveProxy(t, "allowed.test:2222")
	u, err := parseUpstream("https://user:pass@127.0.0.1:" + portOf(t, upstream.Listener))
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(upstream.Certificate())
	p.upstream, p.upstreamTLS = u, &tls.Config{RootCAs: roots, ServerName: u.Hostname()}

	c := dial()
	openTunnel(t, c, "allowed.test:2222")
	io.WriteString(c, "ping")
	buf := make([]byte, 4)
	if _, err := io.ReadFull(c, buf); err != nil || string(buf) != "ping" {
		t.Fatalf("tunnel: %q %v", buf, err)
	}
	if r := <-got; r.TLS == nil || r.Host != "allowed.test:2222" || r.Header.Get("Proxy-Authorization") == "" {
		t.Fatalf("upstream got %+v", r)
	}
}

func TestParseUpstream(t *testing.T) {
	for raw, want := range map[string]string{
		"http://proxy.corp": "proxy.corp:80", "https://proxy.corp": "proxy.corp:443", "http://proxy.corp:3128": "proxy.corp:3128",
	} {
		if u, err := parseUpstream(raw); err != nil || u.Host != want {
			t.Errorf("%s: %v %v, want %s", raw, u, err, want)
		}
	}
	for _, bad := range []string{"socks5://p:1", "proxy.corp:80", "http://", "http://user:hunter2@"} {
		if _, err := parseUpstream(bad); err == nil || strings.Contains(err.Error(), "hunter2") {
			t.Errorf("%s: %v, want a refusal without the password", bad, err)
		}
	}
}

func TestReservedAddresses(t *testing.T) {
	for _, ip := range []string{
		"127.0.0.1", "10.1.2.3", "192.168.1.1", "172.20.0.1", "168.63.129.16", "169.254.169.254", "100.100.100.200", "0.1.2.3",
		"255.255.255.255", "240.0.0.1", "198.18.0.1", "192.0.0.1", "224.0.0.1", "::", "::1", "::127.0.0.1",
		"::ffff:127.0.0.1", "64:ff9b::7f00:1", "64:ff9b::c0a8:101", "64:ff9b:1::1", "2002:7f00:1::", "2001::1",
		"fe80::1", "fec0::1", "fd00:ec2::254", "ff02::1",
	} {
		if !isReserved(net.ParseIP(ip)) {
			t.Errorf("%s must be refused", ip)
		}
	}
	for _, ip := range []string{"93.184.216.34", "1.1.1.1", "2606:4700::1111", "::ffff:1.1.1.1", "64:ff9b::101:101", "2002:101:101::"} {
		if isReserved(net.ParseIP(ip)) {
			t.Errorf("%s is a public server", ip)
		}
	}
	if !isReserved(nil) {
		t.Error("an unreadable address must be refused")
	}
}
