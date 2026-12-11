//go:build linux

package guest

import (
	"bytes"
	"context"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/nashaad/vera/go/internal/airlock"
)

func startServer(t *testing.T) (*airlock.Client, string) {
	t.Helper()
	dir := t.TempDir()
	sock := filepath.Join(dir, "exec.sock")
	l, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	work := filepath.Join(dir, "work")
	os.Mkdir(work, 0o755)
	s := &Server{BaseEnv: map[string]string{"PATH": "/usr/bin:/bin", "BASE": "1"}, DefaultCwd: work, Version: "test"}
	go s.Serve(l)
	return &airlock.Client{Socket: sock}, work
}

func TestExecStreamsAndExits(t *testing.T) {
	c, work := startServer(t)
	var out, errb bytes.Buffer
	st, err := c.Exec(context.Background(), airlock.ExecOptions{
		Command: "pwd; echo $BASE $EXTRA; echo oops >&2; exit 3",
		Env:     map[string]string{"EXTRA": "x"},
		Stdout:  &out, Stderr: &errb,
	})
	if err != nil {
		t.Fatal(err)
	}
	if st.ExitCode != 3 || out.String() != work+"\n1 x\n" || errb.String() != "oops\n" {
		t.Fatalf("status %+v out %q err %q", st, out.String(), errb.String())
	}
}

func TestExecStdin(t *testing.T) {
	c, _ := startServer(t)
	var out bytes.Buffer
	st, err := c.Exec(context.Background(), airlock.ExecOptions{
		Command: "tr a-z A-Z", Stdin: strings.NewReader("hello"), Stdout: &out,
	})
	if err != nil || st.ExitCode != 0 || out.String() != "HELLO" {
		t.Fatalf("%v %+v %q", err, st, out.String())
	}
}

func TestExecTimeoutKillsGroup(t *testing.T) {
	c, work := startServer(t)
	marker := filepath.Join(work, "survived")
	start := time.Now()
	st, err := c.Exec(context.Background(), airlock.ExecOptions{
		Command: "(sleep 2; touch " + marker + ") & sleep 30",
		Timeout: 300 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !st.TimedOut || time.Since(start) > 5*time.Second {
		t.Fatalf("status %+v after %v", st, time.Since(start))
	}
	time.Sleep(2500 * time.Millisecond)
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("a background child outlived the timeout")
	}
}

func TestDisconnectKillsCommand(t *testing.T) {
	c, work := startServer(t)
	pidFile := filepath.Join(work, "pid")
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		c.Exec(ctx, airlock.ExecOptions{Command: "echo $$ > " + pidFile + "; sleep 30"})
		close(done)
	}()
	var pid int
	for i := 0; i < 50; i++ {
		data, _ := os.ReadFile(pidFile)
		if len(bytes.TrimSpace(data)) > 0 {
			pid = atoi(strings.TrimSpace(string(data)))
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if pid == 0 {
		t.Fatal("command never started")
	}
	cancel()
	<-done
	for i := 0; i < 60; i++ {
		if syscall.Kill(pid, 0) != nil {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("command still running after the client left")
}

func atoi(s string) int {
	n := 0
	for _, r := range s {
		n = n*10 + int(r-'0')
	}
	return n
}

func TestFileOps(t *testing.T) {
	c, work := startServer(t)
	ctx := context.Background()
	target := filepath.Join(work, "a", "b", "f.txt")
	a, err := c.Call(ctx, airlock.Request{Op: "write", Path: target, Data: []byte("one\ntwo\n"), Mkdirs: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(a.Created) != 2 {
		t.Errorf("created = %v", a.Created)
	}
	a, err = c.Call(ctx, airlock.Request{Op: "read", Path: target})
	if err != nil || string(a.Data) != "one\ntwo\n" || a.Truncated {
		t.Fatalf("read: %v %+v", err, a)
	}
	a, err = c.Call(ctx, airlock.Request{Op: "read", Path: target, MaxBytes: 3})
	if err != nil || string(a.Data) != "one" || !a.Truncated {
		t.Fatalf("bounded read: %v %+v", err, a)
	}
	a, err = c.Call(ctx, airlock.Request{Op: "list", Path: filepath.Join(work, "a", "b")})
	if err != nil || len(a.Entries) != 1 || a.Entries[0].Name != "f.txt" || a.Entries[0].Kind != "file" {
		t.Fatalf("list: %v %+v", err, a)
	}
	_, err = c.Call(ctx, airlock.Request{Op: "read", Path: filepath.Join(work, "missing")})
	if !airlock.IsNotExist(err) {
		t.Fatalf("missing read: %v", err)
	}

	// A write never follows a link planted at the final path segment.
	outside := filepath.Join(t.TempDir(), "outside")
	os.WriteFile(outside, []byte("keep"), 0o644)
	link := filepath.Join(work, "link")
	os.Symlink(outside, link)
	if _, err := c.Call(ctx, airlock.Request{Op: "write", Path: link, Data: []byte("x")}); err == nil {
		t.Fatal("write through a final symlink must fail")
	}
	if data, _ := os.ReadFile(outside); string(data) != "keep" {
		t.Fatal("link target was changed")
	}
	a, err = c.Call(ctx, airlock.Request{Op: "stat", Path: link})
	if err != nil || a.Info.Kind != "symlink" || a.Path != outside {
		t.Fatalf("stat link: %v %+v", err, a)
	}
}

func TestPing(t *testing.T) {
	c, _ := startServer(t)
	a, err := c.Ping(context.Background())
	if err != nil || a.UID != os.Getuid() || a.Version != "test" {
		t.Fatalf("%v %+v", err, a)
	}
}

func TestArgvRunsWithoutShell(t *testing.T) {
	c, _ := startServer(t)
	var out bytes.Buffer
	st, err := c.Exec(context.Background(), airlock.ExecOptions{
		Argv:   []string{"printf", "%s|", "a b", "$HOME", "; echo hi", "`id`"},
		Stdout: &out,
	})
	if err != nil || st.ExitCode != 0 || out.String() != "a b|$HOME|; echo hi|`id`|" {
		t.Fatalf("%v %+v %q", err, st, out.String())
	}
}

// buildGuest builds this package's binary so the shim can be exercised.
func buildGuest(t *testing.T) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "vera-airlock-guest")
	build := exec.Command("go", "build", "-o", bin, "github.com/nashaad/vera/go/cmd/vera-airlock-guest")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	return bin
}

func startShimServer(t *testing.T) (*airlock.Client, string) {
	t.Helper()
	bin := buildGuest(t)
	dir := t.TempDir()
	sock := filepath.Join(dir, "exec.sock")
	l, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	work := filepath.Join(dir, "work")
	os.Mkdir(work, 0o755)
	s := &Server{BaseEnv: map[string]string{"PATH": "/usr/bin:/bin"}, DefaultCwd: work, ShimPath: bin}
	go s.Serve(l)
	return &airlock.Client{Socket: sock}, work
}

func TestShimKillsEscapedDescendants(t *testing.T) {
	c, work := startShimServer(t)
	ctx := context.Background()

	// A setsid child leaves the process group; the command ending must still end it.
	survivor := filepath.Join(work, "after-exit")
	var out bytes.Buffer
	st, err := c.Exec(ctx, airlock.ExecOptions{
		Command: "setsid sh -c 'sleep 1; touch " + survivor + "' >/dev/null 2>&1 & echo started",
		Stdout:  &out,
	})
	if err != nil || st.ExitCode != 0 || out.String() != "started\n" {
		t.Fatalf("%v %+v %q", err, st, out.String())
	}

	// The same on timeout, with a double fork.
	timedOut := filepath.Join(work, "after-timeout")
	st, err = c.Exec(ctx, airlock.ExecOptions{
		Command: "( setsid sh -c 'sleep 1; touch " + timedOut + "' & ) ; sleep 30",
		Timeout: 300 * time.Millisecond,
	})
	if err != nil || !st.TimedOut {
		t.Fatalf("%v %+v", err, st)
	}

	// And on cancel.
	cancelled := filepath.Join(work, "after-cancel")
	cctx, cancel := context.WithCancel(ctx)
	go func() { time.Sleep(300 * time.Millisecond); cancel() }()
	_, _ = c.Exec(cctx, airlock.ExecOptions{
		Command: "setsid sh -c 'sleep 1; touch " + cancelled + "' & sleep 30",
	})

	time.Sleep(2 * time.Second)
	for _, path := range []string{survivor, timedOut, cancelled} {
		if _, err := os.Stat(path); err == nil {
			t.Errorf("%s: a descendant outside the process group survived", filepath.Base(path))
		}
	}
}

func TestShimKeepsExitCodeAndSignal(t *testing.T) {
	c, _ := startShimServer(t)
	st, err := c.Exec(context.Background(), airlock.ExecOptions{Command: "exit 7"})
	if err != nil || st.ExitCode != 7 {
		t.Fatalf("%v %+v", err, st)
	}
	st, err = c.Exec(context.Background(), airlock.ExecOptions{Command: "kill -TERM $$"})
	if err != nil || st.Signal != "terminated" {
		t.Fatalf("%v %+v", err, st)
	}
}
