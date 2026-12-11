//go:build linux

package guest

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/nashaad/vera/go/internal/airlock"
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

// Shim runs one command as the tool user and owns everything it starts.
// Its first stdin line is a JSON airlock.ShimHeader (cwd, env, timeout); the
// rest of stdin goes to the command. The shim builds the command's whole
// environment, so nothing from sudo or the SSH session leaks in. It is a
// subreaper, so a descendant that leaves the process group (setsid, double
// fork) still lands under it, and when the command ends, times out, or the
// shim gets SIGTERM, every descendant is killed. It returns the command's
// exit code, 128 plus the signal that ended it, or 124 on timeout.
func Shim(argv []string) int {
	if len(argv) == 0 {
		return 2
	}
	header, err := readHeader(os.Stdin)
	if err != nil {
		fmt.Fprintln(os.Stderr, "airlock shim:", err)
		return 2
	}
	_ = SetSubreaper()
	signal.Ignore(syscall.SIGPIPE)
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = header.Cwd
	if cmd.Dir == "" {
		cmd.Dir = airlock.GuestWorkspace
	}
	cmd.Env = commandEnv(header.Env)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 127
	}
	signals := make(chan os.Signal, 4)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	var timeout <-chan time.Time
	if header.TimeoutMs > 0 {
		timeout = time.After(time.Duration(header.TimeoutMs) * time.Millisecond)
	}
	done := make(chan struct{})
	var once sync.Once
	stop := func() { once.Do(func() { killTree(cmd.Process.Pid) }) }
	var timedOut atomic.Bool
	go func() {
		select {
		case <-signals:
			stop()
		case <-timeout:
			timedOut.Store(true)
			stop()
		case <-done:
		}
	}()
	_ = cmd.Wait()
	close(done)
	stop()
	if timedOut.Load() {
		fmt.Fprintf(os.Stderr, "airlock: command timed out after %s\n", time.Duration(header.TimeoutMs)*time.Millisecond)
		return airlock.ShimTimedOut
	}
	if ws, ok := cmd.ProcessState.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
		return 128 + int(ws.Signal())
	}
	return cmd.ProcessState.ExitCode()
}

// readHeader reads one line a byte at a time, so the command gets the rest
// of stdin untouched.
func readHeader(r io.Reader) (airlock.ShimHeader, error) {
	var h airlock.ShimHeader
	var line []byte
	b := make([]byte, 1)
	for {
		n, err := r.Read(b)
		if n == 1 {
			if b[0] == '\n' {
				break
			}
			line = append(line, b[0])
			if len(line) > 1<<20 {
				return h, fmt.Errorf("header too long")
			}
		}
		if err != nil {
			return h, fmt.Errorf("reading header: %w", err)
		}
	}
	return h, json.Unmarshal(line, &h)
}

// commandEnv is the command's whole environment: a fixed base for the tool
// user, the egress proxy, and the values passed for this call.
func commandEnv(passed map[string]string) []string {
	proxy := "http://" + airlock.GuestProxyListen
	env := map[string]string{
		"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
		"HOME": "/home/" + airlock.ToolUser, "USER": airlock.ToolUser, "LOGNAME": airlock.ToolUser,
		"LANG": "C.UTF-8", "TERM": "dumb", "AIRLOCK": "1",
		"HTTP_PROXY": proxy, "HTTPS_PROXY": proxy, "http_proxy": proxy, "https_proxy": proxy,
		"NO_PROXY": "localhost,127.0.0.1,::1", "no_proxy": "localhost,127.0.0.1,::1",
	}
	for k, v := range passed {
		env[k] = v
	}
	out := make([]string, 0, len(env))
	for k, v := range env {
		out = append(out, k+"="+v)
	}
	return out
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
