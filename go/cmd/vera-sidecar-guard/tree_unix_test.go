//go:build !windows

package main

import (
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

type trackedTree struct {
	tree
	t       *testing.T
	pidFile string
}

func (tr *trackedTree) start(cmd *exec.Cmd) error {
	if err := tr.tree.start(cmd); err != nil {
		return err
	}
	pgid := cmd.Process.Pid
	tr.t.Cleanup(func() {
		pids := append([]int{pgid}, readPIDs(tr.pidFile)...)
		for _, pid := range pids {
			group, err := syscall.Getpgid(pid)
			if err == nil && group == pgid {
				_ = syscall.Kill(-pgid, syscall.SIGKILL)
				break
			}
		}
	})
	return nil
}

func readPIDs(path string) []int {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var pids []int
	for _, field := range strings.Fields(string(data)) {
		pid, err := strconv.Atoi(field)
		if err != nil || pid < 2 {
			return nil
		}
		pids = append(pids, pid)
	}
	return pids
}

func processExited(pid int) bool {
	if syscall.Kill(pid, 0) != nil {
		return true
	}
	data, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "stat"))
	if err != nil {
		return false
	}
	end := strings.LastIndexByte(string(data), ')')
	return end >= 0 && len(data) > end+2 && data[end+2] == 'Z'
}

func TestExitStatusAndSignal(t *testing.T) {
	for _, tc := range []struct {
		script string
		want   int
	}{{"exit 42", 42}, {"kill -TERM $$", 143}} {
		t.Run(tc.script, func(t *testing.T) {
			r, w, err := os.Pipe()
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = w.Close(); _ = r.Close() })
			tr := &trackedTree{tree: newTree(), t: t}
			got := run([]string{"--", "/bin/sh", "-c", tc.script}, r, io.Discard, io.Discard, nil, tr, func(time.Duration) {})
			if got != tc.want {
				t.Errorf("got %d, want %d", got, tc.want)
			}
		})
	}
}

func TestEOFStopsStubbornTree(t *testing.T)              { testTreeCleanup(t, false) }
func TestLeaderExitStopsStubbornDescendant(t *testing.T) { testTreeCleanup(t, true) }

func testTreeCleanup(t *testing.T, leaderExits bool) {
	file := filepath.Join(t.TempDir(), "pids")
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan int, 1)
	finished := false
	t.Cleanup(func() {
		_ = w.Close()
		if !finished {
			select {
			case <-done:
			case <-time.After(5 * time.Second):
				t.Error("guard did not finish during cleanup")
			}
		}
		_ = r.Close()
	})
	script := `trap '' TERM; sleep 30 & echo "$$ $!" > "$1"; wait`
	if leaderExits {
		script = `trap '' TERM; sleep 30 & echo "$$ $!" > "$1"; exit 23`
	}
	null, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = null.Close() })
	tr := &trackedTree{tree: newTree(), t: t, pidFile: file}
	go func() {
		done <- run([]string{"--", "/bin/sh", "-c", script, "sidecar", file}, r, null, null, nil, tr, time.Sleep)
	}()
	var pids []int
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		pids = readPIDs(file)
		if len(pids) == 2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if len(pids) != 2 {
		t.Fatal("child did not report PIDs")
	}
	t.Logf("fixture group %d, processes %v", pids[0], pids)
	if !leaderExits {
		_ = w.Close()
	}
	select {
	case code := <-done:
		finished = true
		if leaderExits && code != 23 {
			t.Errorf("exit = %d, want 23", code)
		}
		if !leaderExits && code != 137 {
			t.Errorf("exit = %d, want 137", code)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("guard did not exit")
	}
	for _, pid := range pids {
		// Check once per pass: a zombie reaped between kill(pid, 0) and the
		// /proc read looks running to a second call.
		exited := false
		deadline = time.Now().Add(5 * time.Second)
		for !exited && time.Now().Before(deadline) {
			exited = processExited(pid)
			if !exited {
				time.Sleep(10 * time.Millisecond)
			}
		}
		if !exited {
			t.Errorf("process %d is still running", pid)
		}
	}
	t.Logf("fixture group %d and processes %v exited", pids[0], pids)
}
