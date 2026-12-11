//go:build linux

package guest

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/nashaad/vera/go/internal/airlock"
)

// buildGuest builds the guest binary so the shim runs as it does in the VM.
func buildGuest(t *testing.T) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "vera-airlock-guest")
	build := exec.Command("go", "build", "-o", bin, "github.com/nashaad/vera/go/cmd/vera-airlock-guest")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	return bin
}

type shimRun struct {
	code           int
	stdout, stderr string
}

func startShim(t *testing.T, bin string, h airlock.ShimHeader, stdin string, argv ...string) *exec.Cmd {
	t.Helper()
	header, _ := json.Marshal(h)
	cmd := exec.Command(bin, append([]string{"shim", "--id", "t1", "--"}, argv...)...)
	cmd.Stdin = strings.NewReader(string(header) + "\n" + stdin)
	return cmd
}

func runShim(t *testing.T, bin string, h airlock.ShimHeader, stdin string, argv ...string) shimRun {
	t.Helper()
	cmd := startShim(t, bin, h, stdin, argv...)
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	_ = cmd.Run()
	return shimRun{cmd.ProcessState.ExitCode(), out.String(), errb.String()}
}

func TestShim(t *testing.T) {
	bin := buildGuest(t)
	work := t.TempDir()
	t.Setenv("HOST_SECRET", "must-not-leak")

	// Argv runs without a shell; env, cwd and the rest of stdin arrive.
	r := runShim(t, bin, airlock.ShimHeader{Cwd: work, Env: map[string]string{"KEY": "v"}}, "piped",
		"sh", "-c", `printf '%s|%s|%s|%s|%s' "$1" "$KEY" "${HOST_SECRET:-unset}" "$(pwd)" "$(cat)"`, "sh", "$HOME; echo no")
	if r.code != 0 || r.stdout != "$HOME; echo no|v|unset|"+work+"|piped" {
		t.Fatalf("%+v", r)
	}
	if r := runShim(t, bin, airlock.ShimHeader{Cwd: work}, "", "sh", "-c", "exit 7"); r.code != 7 {
		t.Fatalf("exit code: %+v", r)
	}
	if r := runShim(t, bin, airlock.ShimHeader{Cwd: work}, "", "sh", "-c", "kill -TERM $$"); r.code != 128+15 {
		t.Fatalf("signal: %+v", r)
	}

	// A setsid child leaves the process group; the command ending still ends it.
	survivor := filepath.Join(work, "after-exit")
	r = runShim(t, bin, airlock.ShimHeader{Cwd: work}, "", "sh", "-c",
		"setsid sh -c 'sleep 1; touch "+survivor+"' >/dev/null 2>&1 & echo started")
	if r.code != 0 || r.stdout != "started\n" {
		t.Fatalf("%+v", r)
	}

	// The same on timeout, with a double fork.
	timedOut := filepath.Join(work, "after-timeout")
	r = runShim(t, bin, airlock.ShimHeader{Cwd: work, TimeoutMs: 300}, "", "sh", "-c",
		"( setsid sh -c 'sleep 1; touch "+timedOut+"' & ) ; sleep 30")
	if r.code != airlock.ShimTimedOut || !strings.Contains(r.stderr, "timed out") {
		t.Fatalf("timeout: %+v", r)
	}

	// And on SIGTERM, which is how the host cancels a command.
	cancelled := filepath.Join(work, "after-cancel")
	cmd := startShim(t, bin, airlock.ShimHeader{Cwd: work}, "", "sh", "-c",
		"setsid sh -c 'sleep 1; touch "+cancelled+"' & sleep 30")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	_ = cmd.Process.Signal(syscall.SIGTERM)
	_ = cmd.Wait()

	time.Sleep(2 * time.Second)
	for _, path := range []string{survivor, timedOut, cancelled} {
		if _, err := os.Stat(path); err == nil {
			t.Errorf("%s: a descendant outside the process group survived", filepath.Base(path))
		}
	}
}
