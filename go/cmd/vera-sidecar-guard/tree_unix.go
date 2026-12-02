//go:build !windows

package main

import (
	"io"
	"os"
	"os/exec"
	"syscall"
)

func pidOutput() io.Writer { return os.NewFile(3, "pid") }

type processTree struct{ pid int }

func newTree() tree { return &processTree{} }
func (t *processTree) start(cmd *exec.Cmd) error {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	t.pid = cmd.Process.Pid
	return nil
}
func (t *processTree) terminate() error { return syscall.Kill(-t.pid, syscall.SIGTERM) }
func (t *processTree) kill() error      { return syscall.Kill(-t.pid, syscall.SIGKILL) }
func (t *processTree) close() error     { return nil }

// Signal deaths use the conventional shell status of 128 plus the signal number.
func exitCode(cmd *exec.Cmd, err error) int {
	if err == nil {
		return 0
	}
	if cmd.ProcessState != nil {
		if status, ok := cmd.ProcessState.Sys().(syscall.WaitStatus); ok && status.Signaled() {
			return 128 + int(status.Signal())
		}
		if code := cmd.ProcessState.ExitCode(); code >= 0 {
			return code
		}
	}
	return 1
}
