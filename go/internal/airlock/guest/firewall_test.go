//go:build linux

package guest

import (
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/nashaad/vera/go/internal/airlock"
)

const (
	insideVar  = "AIRLOCK_FIREWALL_TEST"
	outsiderIP = "198.51.100.2"
	guestIP    = "198.51.100.1"
)

// TestFirewallBlocksAllNewConnections loads the rules from airlock.yaml in a
// network of its own, with a neighbour that a leak would reach.
func TestFirewallBlocksAllNewConnections(t *testing.T) {
	if os.Getenv(insideVar) != "" {
		t.Skip("runs outside only")
	}
	if os.Getuid() != 0 || exec.Command("unshare", "-n", "iptables", "-S").Run() != nil {
		t.Skip("needs root, iptables and network namespaces")
	}
	for _, tool := range []string{"ip", "nsenter"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skip("needs " + tool)
		}
	}
	if _, err := user.Lookup("systemd-network"); err != nil {
		t.Skip("needs the systemd-network user, as in the guest image")
	}
	cmd := exec.Command("unshare", "-n", os.Args[0], "-test.run=^TestInsideGuestNetwork$", "-test.v")
	cmd.Env = append(os.Environ(), insideVar+"=1")
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "--- PASS: TestInsideGuestNetwork") {
		t.Fatalf("%v\n%s", err, out)
	}
}

func TestInsideGuestNetwork(t *testing.T) {
	if os.Getenv(insideVar) == "" {
		t.Skip("run by TestFirewallBlocksAllNewConnections")
	}
	enterOutsider := connectOutsider(t)

	if err := ProbeEgress(); err == nil || !strings.Contains(err.Error(), "left the VM") {
		t.Fatalf("without the firewall the probe must see its packet leave, got %v", err)
	}
	loadFirewall(t)
	if err := ProbeEgress(); err != nil {
		t.Errorf("with the firewall: %v", err)
	}
	loadFirewall(t) // each boot loads it again
	if conn, err := net.DialTimeout("tcp", outsiderIP+":80", 2*time.Second); err == nil {
		conn.Close()
		t.Error("a TCP connection left the VM")
	}

	loopback := httptest.NewServer(http.NotFoundHandler())
	defer loopback.Close()
	if _, err := http.Get(loopback.URL); err != nil {
		t.Errorf("loopback must keep working: %v", err)
	}
	listener, err := net.Listen("tcp", guestIP+":8022")
	if err != nil {
		t.Fatal(err)
	}
	go http.Serve(listener, http.NotFoundHandler())
	fetch := enterOutsider("curl", "-sS", "--noproxy", "*", "-m", "5", "http://"+guestIP+":8022/")
	if out, err := fetch.CombinedOutput(); err != nil {
		t.Errorf("a connection the host opens must be answered: %v %s", err, out)
	}
}

// connectOutsider gives this network a neighbour and default routes to it. It
// returns a way to run commands there.
func connectOutsider(t *testing.T) func(args ...string) *exec.Cmd {
	t.Helper()
	outsider := exec.Command("unshare", "-n", "sleep", "60")
	outsider.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
	if err := outsider.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { outsider.Process.Kill(); outsider.Wait() })
	pid := outsider.Process.Pid
	waitForOwnNetwork(t, pid)
	enter := func(args ...string) *exec.Cmd {
		return exec.Command("nsenter", append([]string{"-t", strconv.Itoa(pid), "-n", "--"}, args...)...)
	}
	ip := func(args string) { must(t, exec.Command("ip", strings.Fields(args)...)) }
	outsiderIPCmd := func(args string) { must(t, enter(append([]string{"ip"}, strings.Fields(args)...)...)) }
	ip("link set lo up")
	ip("link add guest0 type veth peer name out0 netns " + strconv.Itoa(pid))
	ip("addr add " + guestIP + "/24 dev guest0")
	ip("link set guest0 up")
	outsiderIPCmd("addr add " + outsiderIP + "/24 dev out0")
	outsiderIPCmd("link set out0 up")
	ip("route add default via " + outsiderIP)
	if out, err := exec.Command("ip", "-6", "addr", "add", "2001:db8:1::1/64", "dev", "guest0", "nodad").CombinedOutput(); err != nil {
		t.Logf("no IPv6 here, so only its rules are loaded: %s", out)
	} else {
		ip("-6 route add default via 2001:db8:1::2")
	}
	return enter
}

func waitForOwnNetwork(t *testing.T, pid int) {
	t.Helper()
	mine, _ := os.Readlink("/proc/self/ns/net")
	for range 100 {
		theirs, err := os.Readlink("/proc/" + strconv.Itoa(pid) + "/ns/net")
		if err == nil && theirs != mine {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("the neighbour did not get its own network")
}

func loadFirewall(t *testing.T) {
	t.Helper()
	const start, end = "<<'FIREWALL'\n", "\n    FIREWALL\n"
	_, rest, found := strings.Cut(string(airlock.AirlockYAML()), start)
	script, _, closed := strings.Cut(rest, end)
	if !found || !closed {
		t.Fatal("airlock.yaml has no firewall script")
	}
	path := filepath.Join(t.TempDir(), "airlock-firewall")
	if err := os.WriteFile(path, []byte(strings.ReplaceAll("\n"+script+"\n", "\n    ", "\n")[1:]), 0o700); err != nil {
		t.Fatal(err)
	}
	must(t, exec.Command(path))
}

func must(t *testing.T, cmd *exec.Cmd) {
	t.Helper()
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v: %v\n%s", cmd.Args, err, out)
	}
}
