package airlock

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// macOS limits a socket path to 104 bytes, which t.TempDir can exceed.
func shortSocketPath(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "airlock")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return filepath.Join(dir, "p.sock")
}

type fakeResolver map[string][]string

func (f fakeResolver) LookupIPAddr(_ context.Context, host string) ([]net.IPAddr, error) {
	var out []net.IPAddr
	for _, s := range f[host] {
		out = append(out, net.IPAddr{IP: net.ParseIP(s)})
	}
	if len(out) == 0 {
		return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
	}
	return out, nil
}

func TestAllowRules(t *testing.T) {
	cases := []struct {
		rule, host string
		port       int
		want       bool
	}{
		{"example.com", "example.com", 443, true},
		{"example.com", "example.com", 80, true},
		{"example.com", "example.com", 22, false},
		{"example.com", "api.example.com", 443, false},
		{"*.example.com", "api.example.com", 443, true},
		{"*.example.com", "example.com", 443, false},
		{"*.example.com", "evilexample.com", 443, false},
		{"example.com:8443", "example.com", 8443, true},
		{"example.com:8443", "example.com", 443, false},
	}
	for _, c := range cases {
		r, err := parseAllowRule(c.rule)
		if err != nil {
			t.Fatalf("%s: %v", c.rule, err)
		}
		if got := r.matches(c.host, c.port); got != c.want {
			t.Errorf("%s vs %s:%d = %v, want %v", c.rule, c.host, c.port, got, c.want)
		}
	}
	for _, bad := range []string{"", "*", "*.com.*", "http://x.com", "a b.com", "x.com:0", "nodots"} {
		if _, err := parseAllowRule(bad); err == nil {
			t.Errorf("rule %q should be refused", bad)
		}
	}
}

// startProxy serves a proxy on a unix socket and returns a dialer to it.
func startProxy(t *testing.T, allowed []string, resolver fakeResolver) (func() net.Conn, *[]ProxyEvent) {
	t.Helper()
	p, err := NewProxy(allowed, false, "")
	if err != nil {
		t.Fatal(err)
	}
	p.Resolver = resolver
	var events []ProxyEvent
	p.OnEvent = func(ev ProxyEvent) { events = append(events, ev) }
	sock := shortSocketPath(t)
	l, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	go p.Serve(l)
	return func() net.Conn {
		c, err := net.Dial("unix", sock)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}, &events
}

func TestProxyRefusesUnlistedAndPrivate(t *testing.T) {
	dial, events := startProxy(t, []string{"allowed.test", "loop.test"}, fakeResolver{
		"allowed.test": {"93.184.216.34"},
		"loop.test":    {"127.0.0.1"},
		"other.test":   {"93.184.216.35"},
	})
	for _, target := range []string{"other.test:443", "loop.test:443", "allowed.test:22", "10.0.0.1:443"} {
		c := dial()
		io.WriteString(c, "CONNECT "+target+" HTTP/1.1\r\nHost: "+target+"\r\n\r\n")
		resp, err := http.ReadResponse(bufio.NewReader(c), nil)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != http.StatusForbidden {
			t.Errorf("CONNECT %s: status %d, want 403", target, resp.StatusCode)
		}
		c.Close()
	}
	c := dial()
	io.WriteString(c, "GET http://other.test/ HTTP/1.1\r\nHost: other.test\r\n\r\n")
	resp, err := http.ReadResponse(bufio.NewReader(c), nil)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusForbidden {
		t.Errorf("GET other.test: status %d, want 403", resp.StatusCode)
	}
	if len(*events) != 5 || (*events)[0].Allowed {
		t.Errorf("events = %+v", *events)
	}
}

func TestProxyForwardsAllowedHTTPAndConnect(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "hello from "+r.Host)
	}))
	defer upstream.Close()
	_, port, _ := net.SplitHostPort(upstream.Listener.Addr().String())

	p, err := NewProxy([]string{"up.test:" + port}, true, "")
	if err != nil {
		t.Fatal(err)
	}
	p.Resolver = fakeResolver{"up.test": {"127.0.0.1"}}
	sock := shortSocketPath(t)
	l, _ := net.Listen("unix", sock)
	defer l.Close()
	go p.Serve(l)

	c, _ := net.Dial("unix", sock)
	io.WriteString(c, "GET http://up.test:"+port+"/x HTTP/1.1\r\nHost: up.test:"+port+"\r\n\r\n")
	resp, err := http.ReadResponse(bufio.NewReader(c), nil)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 || !strings.HasPrefix(string(body), "hello from up.test") {
		t.Fatalf("plain HTTP: %d %q", resp.StatusCode, body)
	}
	c.Close()

	c, _ = net.Dial("unix", sock)
	defer c.Close()
	io.WriteString(c, "CONNECT up.test:"+port+" HTTP/1.1\r\nHost: up.test:"+port+"\r\n\r\n")
	br := bufio.NewReader(c)
	resp, err = http.ReadResponse(br, nil)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("CONNECT: %v %v", resp, err)
	}
	io.WriteString(c, "GET /y HTTP/1.1\r\nHost: tunneled\r\nConnection: close\r\n\r\n")
	resp, err = http.ReadResponse(br, nil)
	if err != nil {
		t.Fatal(err)
	}
	body, _ = io.ReadAll(resp.Body)
	if string(body) != "hello from tunneled" {
		t.Fatalf("tunnel body %q", body)
	}
}

func TestProxyPrivateNeedsOptIn(t *testing.T) {
	dial, _ := startProxy(t, []string{"pages.test:9999"}, fakeResolver{"pages.test": {"127.0.0.1"}})
	c := dial()
	defer c.Close()
	io.WriteString(c, "CONNECT pages.test:9999 HTTP/1.1\r\n\r\n")
	resp, _ := http.ReadResponse(bufio.NewReader(c), nil)
	if resp == nil || resp.StatusCode != 403 {
		t.Fatalf("an allowed name pointing at host loopback must be refused, got %v", resp)
	}
}

func TestPathMap(t *testing.T) {
	m := NewPathMap("/Users/n/code/app", []Lend{
		{HostPath: "/Users/n/notes", GuestPath: "/lend/notes-abc123"},
		{HostPath: "/Users/n/code/app-data", GuestPath: "/lend/app-data-def456"},
	})
	for host, want := range map[string]string{
		"/Users/n/code/app":          "/work",
		"/Users/n/code/app/src/x.ts": "/work/src/x.ts",
		"/Users/n/notes/a/b.md":      "/lend/notes-abc123/a/b.md",
		"/Users/n/code/app-data/f":   "/lend/app-data-def456/f",
		"/Users/n/code/app/../app/y": "/work/y",
	} {
		got, ok := m.ToGuest(host)
		if !ok || got != want {
			t.Errorf("ToGuest(%s) = %q %v, want %q", host, got, ok, want)
		}
		back, ok := m.ToHost(want)
		if !ok || filepath.Clean(back) != filepath.Clean(host) {
			t.Errorf("ToHost(%s) = %q %v, want %q", want, back, ok, host)
		}
	}
	for _, hidden := range []string{"/Users/n/.ssh/id_ed25519", "/Users/n/Documents", "/Users/n/code/app2", "/"} {
		if g, ok := m.ToGuest(hidden); ok {
			t.Errorf("%s must not map into the VM, got %s", hidden, g)
		}
	}
	if _, ok := m.ToHost("/etc/passwd"); ok {
		t.Error("guest-only paths have no host path")
	}
}

func TestConfigRefusesHomeAndRoot(t *testing.T) {
	home, _ := os.UserHomeDir()
	for _, ws := range []string{"/", home} {
		c := Config{Workspace: ws}
		if err := c.Normalize(); err == nil {
			t.Errorf("workspace %s must be refused", ws)
		}
	}
	c := Config{Workspace: t.TempDir(), Env: map[string]string{"HTTPS_PROXY": "x"}}
	if err := c.Normalize(); err == nil {
		t.Error("a reserved env key must be refused")
	}
	c = Config{Workspace: t.TempDir(), Env: map[string]string{"A B": "x"}}
	if err := c.Normalize(); err == nil {
		t.Error("an odd env key must be refused")
	}
	if err := refuseBroadMount(filepath.Join(home, ".ssh"), false); err == nil {
		t.Error("~/.ssh needs an explicit private lend")
	}
	if err := refuseBroadMount(filepath.Join(home, ".ssh"), true); err != nil {
		t.Errorf("an explicit private lend is allowed: %v", err)
	}
}

func TestLimaSetMountsOnlyWhatIsNamed(t *testing.T) {
	ws, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	c := Config{Workspace: ws, VMType: "vz", StateDir: t.TempDir()}
	if err := c.Normalize(); err != nil {
		t.Fatal(err)
	}
	set := limaSet(&c, "/opt/vera/guest", []Lend{{HostPath: "/data/notes", GuestPath: "/lend/notes-1", ReadOnly: true}})
	var mounts []struct {
		Location, MountPoint string
		Writable             bool
	}
	for _, part := range strings.Split(set, " | ") {
		if v, ok := strings.CutPrefix(part, ".mounts = "); ok {
			if err := json.Unmarshal([]byte(v), &mounts); err != nil {
				t.Fatal(err)
			}
		}
	}
	want := map[string]bool{ws + "|/work|true": true, "/opt/vera/guest|/opt/airlock|false": true, "/data/notes|/lend/notes-1|false": true}
	if len(mounts) != len(want) {
		t.Fatalf("mounts = %v", mounts)
	}
	for _, m := range mounts {
		if !want[fmt.Sprintf("%s|%s|%t", m.Location, m.MountPoint, m.Writable)] {
			t.Errorf("unexpected mount %+v", m)
		}
	}
	if !strings.Contains(set, ".networkOpts.hostLoopback = false") {
		t.Error("vz must set hostLoopback false")
	}
	if !strings.Contains(set, ".portForwards[0].hostSocket = "+js(c.ProxySocket())) {
		t.Error("the proxy socket must be forwarded")
	}
}

func TestAirlockYAMLKeepsTheHostOut(t *testing.T) {
	y := string(AirlockYAML())
	for _, want := range []string{
		"base: template:_images/ubuntu-24.04", // stock image, no _default/mounts
		"propagateProxyEnv: false",
		"loadDotSSHPubKeys: false, forwardAgent: false",
		"{guestIP: 127.0.0.1, guestPortRange: [1, 65535], proto: any, ignore: true}",
		"{guestIP: 0.0.0.0, guestIPMustBeZero: false, guestPortRange: [1, 65535], proto: any, ignore: true}",
		"--uid-owner \"$TOOL\" -j REJECT",
		"gpasswd -d",
	} {
		if !strings.Contains(y, want) {
			t.Errorf("airlock.yaml lacks %q", want)
		}
	}
	if strings.Contains(y, "_default/mounts") || strings.Contains(y, "location: \"~\"") {
		t.Error("airlock.yaml must not mount the home folder")
	}
}

func TestLendExpiry(t *testing.T) {
	now := time.Now()
	lends := []Lend{
		{ID: "a", ExpiresAt: now.Add(-time.Second).UnixMilli()},
		{ID: "b", ExpiresAt: now.Add(time.Hour).UnixMilli()},
		{ID: "c"},
	}
	kept := dropExpired(lends, now)
	if len(kept) != 2 || kept[0].ID != "b" || kept[1].ID != "c" {
		t.Fatalf("kept = %+v", kept)
	}
}

func TestProxyAnswersHealthWithoutAllowlist(t *testing.T) {
	dial, events := startProxy(t, nil, fakeResolver{})
	c := dial()
	defer c.Close()
	io.WriteString(c, "GET http://airlock.health/ HTTP/1.1\r\nHost: airlock.health\r\n\r\n")
	resp, err := http.ReadResponse(bufio.NewReader(c), nil)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("health: %v %v", resp, err)
	}
	if len(*events) != 0 {
		t.Fatalf("health check should not be reported: %v", *events)
	}
	// Any other method or host still goes through the allowlist.
	c2 := dial()
	defer c2.Close()
	io.WriteString(c2, "CONNECT airlock.health:443 HTTP/1.1\r\nHost: airlock.health:443\r\n\r\n")
	resp, err = http.ReadResponse(bufio.NewReader(c2), nil)
	if err != nil || resp.StatusCode == 200 {
		t.Fatalf("CONNECT to the health host must be refused: %v %v", resp, err)
	}
}

func TestLiveLeases(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	write := func(name string, age time.Duration) {
		p := filepath.Join(dir, name)
		os.WriteFile(p, nil, 0o600)
		os.Chtimes(p, now.Add(-age), now.Add(-age))
	}
	if LiveLeases(filepath.Join(dir, "missing"), now) != 0 {
		t.Fatal("missing folder should count zero")
	}
	self := strconv.Itoa(os.Getpid())
	write(self, time.Second)
	write("999999999", time.Second) // no such process
	write("junk", time.Second)      // not a pid
	if n := LiveLeases(dir, now); n != 1 {
		t.Fatalf("live leases = %d, want 1", n)
	}
	if _, err := os.Stat(filepath.Join(dir, "999999999")); !os.IsNotExist(err) {
		t.Fatal("dead lease should be removed")
	}
	write(self, LeaseMaxAge+time.Second) // alive but silent: a reused pid
	if n := LiveLeases(dir, now); n != 0 {
		t.Fatalf("stale lease counted: %d", n)
	}
}
