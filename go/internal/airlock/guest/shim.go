//go:build linux

package guest

import (
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	prSetChildSubreaper = 36
	treeKillDeadline    = 5 * time.Second
)

// SetSubreaper makes orphaned descendants of this process reparent to it
// instead of to init, so it can find and end them.
func SetSubreaper() error {
	_, _, errno := syscall.RawSyscall(syscall.SYS_PRCTL, prSetChildSubreaper, 1, 0)
	if errno != 0 {
		return errno
	}
	return nil
}

// Shim runs one command and owns everything it starts. It is a subreaper, so
// a descendant that leaves the process group (setsid, double fork) still
// lands under the shim, and when the command ends or the shim is told to
// stop, every descendant is killed. It returns the command's exit code, or
// re-raises the signal that ended it.
func Shim(argv []string) int {
	if len(argv) == 0 {
		return 2
	}
	_ = SetSubreaper()
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		os.Stderr.WriteString(err.Error() + "\n")
		return 127
	}
	signals := make(chan os.Signal, 4)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	done := make(chan struct{})
	var once sync.Once
	stop := func() { once.Do(func() { killTree(cmd.Process.Pid) }) }
	go func() {
		select {
		case <-signals:
			stop()
		case <-done:
		}
	}()
	_ = cmd.Wait()
	close(done)
	stop()
	state := cmd.ProcessState
	if ws, ok := state.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
		signal.Reset()
		_ = syscall.Kill(os.Getpid(), ws.Signal())
		time.Sleep(100 * time.Millisecond)
		return 128 + int(ws.Signal())
	}
	return state.ExitCode()
}

// killTree kills the command's process group and then every process that
// reparented to this one, until none are left.
func killTree(pgid int) {
	_ = syscall.Kill(-pgid, syscall.SIGKILL)
	deadline := time.Now().Add(treeKillDeadline)
	self := os.Getpid()
	for time.Now().Before(deadline) {
		children := childrenOf(self)
		if len(children) == 0 {
			return
		}
		for _, pid := range children {
			_ = syscall.Kill(-pid, syscall.SIGKILL)
			_ = syscall.Kill(pid, syscall.SIGKILL)
		}
		for _, pid := range children {
			var ws syscall.WaitStatus
			_, _ = syscall.Wait4(pid, &ws, syscall.WNOHANG, nil)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// childrenOf lists the live processes whose parent is pid, from /proc.
func childrenOf(pid int) []int {
	// /proc/<pid>/task/<pid>/children is exact but needs a kernel option;
	// scanning /proc works everywhere.
	entries, err := filepath.Glob("/proc/[0-9]*/stat")
	if err != nil {
		return nil
	}
	var out []int
	for _, path := range entries {
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		// The command name is in parentheses and may hold spaces.
		text := string(data)
		end := strings.LastIndexByte(text, ')')
		if end < 0 {
			continue
		}
		fields := strings.Fields(text[end+1:])
		if len(fields) < 2 {
			continue
		}
		ppid, err := strconv.Atoi(fields[1])
		if err != nil || ppid != pid {
			continue
		}
		child, err := strconv.Atoi(filepath.Base(filepath.Dir(path)))
		if err == nil {
			out = append(out, child)
		}
	}
	return out
}
