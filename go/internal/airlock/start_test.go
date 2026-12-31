//go:build unix

package airlock

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fakeLima stands in for limactl. The VM always runs; the probe that checks
// the outbound block exits with the code in the file "probe-<user>".
const fakeLima = `#!/bin/sh
echo "$*" >> "$LIMA_HOME/calls"
case "$*" in
  *" shell "*"id -un"*) cat > /dev/null; echo vera ;;
  *" shell "*"-u vera "*" probe"*) cat > /dev/null; exit "$(cat "$LIMA_HOME/probe-vera")" ;;
  *" shell "*"-u root "*" probe"*) cat > /dev/null; exit "$(cat "$LIMA_HOME/probe-root")" ;;
  *" shell "*" findmnt "*) cat > /dev/null; cat "$LIMA_HOME/findmnt" ;;
  "list --json") if [ -e "$LIMA_HOME/created" ]; then echo '{"name":"airlock","status":"Running"}'; fi ;;
  create*) touch "$LIMA_HOME/created" ;;
esac
`

type fakeVM struct {
	cfg  Config
	opts StartOptions
}

func newFakeVM(t *testing.T) fakeVM {
	t.Helper()
	dir := filepath.Dir(shortSocketPath(t))
	write := func(path, text string, mode os.FileMode) {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), mode); err != nil {
			t.Fatal(err)
		}
	}
	limactl, bin := filepath.Join(dir, "limactl"), filepath.Join(dir, "bin")
	write(limactl, fakeLima, 0o700)
	write(filepath.Join(bin, GuestBinaryName(goArchFor(guestArch()))), "", 0o700)
	vm := fakeVM{
		cfg: Config{
			Workspace: t.TempDir(), StateDir: filepath.Join(dir, "s"), Limactl: limactl,
			VMType: "qemu", AllowedHosts: []string{"example.com"}, StartTimeout: 5 * time.Second,
		},
		opts: StartOptions{GuestBin: bin},
	}
	vm.setProbe(t, "vera", "0")
	vm.setProbe(t, "root", "0")
	return vm
}

func (f fakeVM) limaFile(name string) string { return filepath.Join(f.cfg.StateDir, "lima", name) }

func (f fakeVM) setProbe(t *testing.T, user, exitCode string) {
	t.Helper()
	if err := os.MkdirAll(f.limaFile(""), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(f.limaFile("probe-"+user), []byte(exitCode), 0o600); err != nil {
		t.Fatal(err)
	}
}

func (f fakeVM) wasStopped(t *testing.T) bool {
	t.Helper()
	calls, err := os.ReadFile(f.limaFile("calls"))
	if err != nil {
		t.Fatal(err)
	}
	return strings.Contains(string(calls), "stop --force airlock")
}

func TestStartNeedsAWorkingOutboundBlock(t *testing.T) {
	for _, user := range []string{"vera", "root"} {
		f := newFakeVM(t)
		f.setProbe(t, user, "1")
		_, err := Start(context.Background(), f.cfg, f.opts)
		if err == nil || !strings.Contains(err.Error(), "block on outbound traffic") {
			t.Errorf("traffic from %s gets out: Start = %v", user, err)
		}
		if !f.wasStopped(t) {
			t.Errorf("traffic from %s gets out: the VM must be stopped", user)
		}
	}
}

func TestStartAndShare(t *testing.T) {
	f := newFakeVM(t)
	vm, err := Start(context.Background(), f.cfg, f.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer vm.Close()
	if _, err := Start(context.Background(), f.cfg, f.opts); !errors.Is(err, ErrAlreadyServing) {
		t.Errorf("the same allowlist may share the VM, got %v", err)
	}
	if err := vm.SetAllowedHosts([]string{"other.com"}); err != nil {
		t.Fatal(err)
	}
	if _, err := Start(context.Background(), f.cfg, f.opts); !errors.Is(err, errOtherAllowlist) {
		t.Errorf("another allowlist may not share the VM, got %v", err)
	}
}

func TestSharingWaitsForTheCheck(t *testing.T) {
	f := newFakeVM(t)
	vm, err := Start(context.Background(), f.cfg, f.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer vm.Close()
	vm.ready = false
	if err := vm.announce(); err != nil {
		t.Fatal(err)
	}
	time.AfterFunc(700*time.Millisecond, func() { vm.ready = true; vm.announce() })
	started := time.Now()
	if _, err := Start(context.Background(), f.cfg, f.opts); !errors.Is(err, ErrAlreadyServing) {
		t.Fatal(err)
	}
	if time.Since(started) < 700*time.Millisecond {
		t.Error("a second process used the VM before it was checked")
	}
}

func TestLendThatBreaksTheBlockFailsTheVM(t *testing.T) {
	f := newFakeVM(t)
	vm, err := Start(context.Background(), f.cfg, f.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer vm.Close()
	kept := filepath.Join(t.TempDir(), "zzz")
	refused := filepath.Join(t.TempDir(), "aaa") // sorts before the kept one
	for _, dir := range []string{kept, refused} {
		if err := os.Mkdir(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := vm.Lend(context.Background(), kept, LendOptions{}); err != nil {
		t.Fatal(err)
	}
	f.setProbe(t, "vera", "1")
	if _, err := vm.Lend(context.Background(), refused, LendOptions{Writable: true}); err == nil {
		t.Fatal("the lend must fail")
	}
	lends, err := loadLends(vm.cfg.lendRecord())
	if err != nil || len(lends) != 1 || filepath.Base(lends[0].HostPath) != "zzz" {
		t.Errorf("only the earlier lend must remain, got %+v %v", lends, err)
	}
	if err := vm.SetAllowedHosts([]string{"other.com"}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-vm.Failed():
	default:
		t.Error("the VM must be reported as failed")
	}
	if s, _ := readServing(vm.cfg.servingFile()); s.Ready || !f.wasStopped(t) {
		t.Errorf("the VM must be stopped and closed to others, serving = %+v", s)
	}
}

func TestStartRefusesWSL(t *testing.T) {
	f := newFakeVM(t)
	f.cfg.VMType = "wsl2"
	if _, err := Start(context.Background(), f.cfg, f.opts); !errors.Is(err, errWSL) {
		t.Fatalf("Start = %v", err)
	}
}

func TestAnotherHelperMayNotShareTheVM(t *testing.T) {
	f := newFakeVM(t)
	f.cfg.HelperVersion = "old"
	vm, err := Start(context.Background(), f.cfg, f.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer vm.Close()
	f.cfg.HelperVersion = "new"
	if _, err := Start(context.Background(), f.cfg, f.opts); !errors.Is(err, errOtherHelper) {
		t.Errorf("another helper may not share the VM, got %v", err)
	}
}

func TestANewHelperRestartsARunningVM(t *testing.T) {
	f := newFakeVM(t)
	starts := func(version string) int {
		f.cfg.HelperVersion = version
		vm, err := Start(context.Background(), f.cfg, f.opts)
		if err != nil {
			t.Fatal(err)
		}
		vm.stopProxy()
		calls, err := os.ReadFile(f.limaFile("calls"))
		if err != nil {
			t.Fatal(err)
		}
		return strings.Count(string(calls), "\nstart --tty=false")
	}
	first := starts("old")
	if again := starts("old"); again != first {
		t.Errorf("the same helper reuses the running VM, starts went %d to %d", first, again)
	}
	if after := starts("new"); after != first+1 {
		t.Errorf("another helper must restart the VM, starts went %d to %d", first, after)
	}
}
