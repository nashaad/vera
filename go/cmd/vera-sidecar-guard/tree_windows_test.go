package main

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

func TestWindowsStartupInfoLayout(t *testing.T) {
	if unsafe.Sizeof(startupInfo{}) != unsafe.Sizeof(syscall.StartupInfo{}) {
		t.Fatal("startup info layout does not match the system definition")
	}
}

type trackedWindowsTree struct {
	*processTree
	t *testing.T
}

func (tr *trackedWindowsTree) start(cmd *exec.Cmd) error {
	if err := tr.processTree.start(cmd); err != nil {
		return err
	}
	tr.t.Cleanup(func() {
		_ = tr.kill()
		_ = tr.close()
	})
	return nil
}

func TestWindowsProcessHelper(t *testing.T) {
	switch os.Getenv("VERA_GUARD_TEST_HELPER") {
	case "child":
		time.Sleep(30 * time.Second)
	case "parent":
		cmd := exec.Command(os.Args[0], "-test.run=^TestWindowsProcessHelper$")
		cmd.Env = append(os.Environ(), "VERA_GUARD_TEST_HELPER=child")
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		})
		if err := os.WriteFile(os.Getenv("VERA_GUARD_TEST_PIDS"), []byte(fmt.Sprintf("%d %d", os.Getpid(), cmd.Process.Pid)), 0600); err != nil {
			t.Fatal(err)
		}
		time.Sleep(30 * time.Second)
	}
}

func windowsProcessExited(pid int) bool {
	handle, err := syscall.OpenProcess(0x00100000, false, uint32(pid))
	if err != nil {
		return true
	}
	defer syscall.CloseHandle(handle)
	status, err := syscall.WaitForSingleObject(handle, 0)
	return err == nil && status == 0
}

func TestWindowsJobStopsChildAndGrandchild(t *testing.T) {
	file := filepath.Join(t.TempDir(), "pids")
	t.Setenv("VERA_GUARD_TEST_HELPER", "parent")
	t.Setenv("VERA_GUARD_TEST_PIDS", file)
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
	null, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = null.Close() })
	tr := &trackedWindowsTree{processTree: newTree().(*processTree), t: t}
	go func() {
		done <- run([]string{"--", os.Args[0], "-test.run=^TestWindowsProcessHelper$"}, r, null, null, io.Discard, tr, time.Sleep)
	}()
	var pids []int
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		data, readErr := os.ReadFile(file)
		if readErr == nil {
			fields := strings.Fields(string(data))
			if len(fields) == 2 {
				for _, field := range fields {
					pid, parseErr := strconv.Atoi(field)
					if parseErr != nil || pid < 2 {
						t.Fatal("invalid fixture pid")
					}
					pids = append(pids, pid)
				}
				break
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	if len(pids) != 2 {
		t.Fatal("fixture did not report its processes")
	}
	t.Logf("fixture job processes %v", pids)
	_ = w.Close()
	select {
	case code := <-done:
		finished = true
		if code != 1 {
			t.Errorf("exit = %d, want 1", code)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("guard did not exit")
	}
	for _, pid := range pids {
		deadline = time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) && !windowsProcessExited(pid) {
			time.Sleep(10 * time.Millisecond)
		}
		if !windowsProcessExited(pid) {
			t.Errorf("process %d is still running", pid)
		}
	}
	t.Logf("fixture job processes %v exited", pids)
}
