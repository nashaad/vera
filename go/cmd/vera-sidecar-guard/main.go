package main

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"time"
)

const grace = time.Second

type tree interface {
	start(*exec.Cmd) error
	terminate() error
	kill() error
	close() error
}

func run(args []string, input io.Reader, output, errors, pidOutput io.Writer, t tree, delay func(time.Duration)) int {
	if len(args) < 2 || args[0] != "--" {
		fmt.Fprintln(errors, "usage: vera-sidecar-guard [--report-pid] -- command [args...]")
		return 2
	}
	cmd := exec.Command(args[1], args[2:]...)
	cmd.Stdout, cmd.Stderr = output, errors
	if err := t.start(cmd); err != nil {
		fmt.Fprintln(errors, err)
		return 1
	}
	defer t.close()
	if pidOutput != nil {
		_, _ = fmt.Fprintf(pidOutput, "%d\n", cmd.Process.Pid)
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	eof := make(chan struct{})
	go func() { _, _ = io.Copy(io.Discard, input); close(eof) }()
	var err error
	select {
	case err = <-exited:
		stopTree(t, delay)
	case <-eof:
		stopTree(t, delay)
		err = <-exited
	}
	return exitCode(cmd, err)
}

func stopTree(t tree, delay func(time.Duration)) {
	if t.terminate() == nil {
		delay(grace)
		_ = t.kill()
	}
}

func main() {
	args := os.Args[1:]
	var pid io.Writer
	if len(args) > 0 && args[0] == "--report-pid" {
		pid = pidOutput()
		args = args[1:]
	}
	os.Exit(run(args, os.Stdin, os.Stdout, os.Stderr, pid, newTree(), time.Sleep))
}
