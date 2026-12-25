package airlock

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"time"
)

// ExecOptions describe one command run as the tool user. Set Argv to run a
// program directly, or Command to run a string through bash -c.
type ExecOptions struct {
	Command string
	Argv    []string
	Cwd     string // a guest path; defaults to /work
	Env     map[string]string
	Timeout time.Duration
	Stdin   io.Reader
	Stdout  io.Writer
	Stderr  io.Writer
	// asRoot runs Vera's own checks as root. Tools never set it.
	asRoot bool
}

// ExitStatus is how a command ended. A command killed by a signal exits
// with 128 plus the signal number, as in a shell.
type ExitStatus struct {
	ExitCode int  `json:"exit_code"`
	TimedOut bool `json:"timed_out,omitempty"`
}

// ShimHeader is the first line the shim reads on stdin. Env travels here, not
// on the command line, so secrets stay out of sudo's log and ps.
type ShimHeader struct {
	Cwd       string            `json:"cwd,omitempty"`
	Env       map[string]string `json:"env,omitempty"`
	TimeoutMs int64             `json:"timeout_ms,omitempty"`
}

// ShimTimedOut is the shim's exit code when the timeout killed the command.
const ShimTimedOut = 124

// Exec runs a command in the VM through limactl shell (SSH), as the tool user
// under the shim. The shim enforces the timeout and kills every process the
// command started; cancelling ctx asks it to do the same.
func Exec(ctx context.Context, cfg *Config, opts ExecOptions) (ExitStatus, error) {
	argv := opts.Argv
	if opts.Command != "" {
		argv = []string{"bash", "-c", opts.Command}
	}
	if len(argv) == 0 {
		return ExitStatus{}, errors.New("airlock: exec needs a command")
	}
	header, err := json.Marshal(ShimHeader{Cwd: opts.Cwd, Env: opts.Env, TimeoutMs: opts.Timeout.Milliseconds()})
	if err != nil {
		return ExitStatus{}, err
	}
	id := newID()
	user := ToolUser
	if opts.asRoot {
		user = "root"
	}
	cmd := exec.Command(cfg.Limactl, shellArgs(cfg, user, append([]string{shimPath(), "shim", "--id", id, "--"}, argv...))...)
	cmd.Env = limaEnv(cfg.limaHome())
	cmd.Stdout, cmd.Stderr = opts.Stdout, opts.Stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return ExitStatus{}, err
	}
	started := time.Now()
	if err := cmd.Start(); err != nil {
		return ExitStatus{}, fmt.Errorf("airlock: limactl shell: %w", err)
	}
	go func() {
		defer stdin.Close()
		if _, err := stdin.Write(append(header, '\n')); err != nil || opts.Stdin == nil {
			return
		}
		_, _ = io.Copy(stdin, opts.Stdin)
	}()
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err = <-done:
	case <-ctx.Done():
		killRemote(cfg, id)
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			_ = cmd.Process.Kill()
			<-done
		}
		return ExitStatus{}, ctx.Err()
	}
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		return ExitStatus{}, fmt.Errorf("airlock: limactl shell: %w", err)
	}
	code := cmd.ProcessState.ExitCode()
	timedOut := code == ShimTimedOut && opts.Timeout > 0 && time.Since(started) >= opts.Timeout
	return ExitStatus{ExitCode: code, TimedOut: timedOut}, nil
}

// shellArgs runs argv as the given guest user. Lima's own user has
// passwordless sudo; the tool user has none.
func shellArgs(cfg *Config, user string, argv []string) []string {
	return append([]string{"--log-level=error", "shell", "--workdir=/", "--shell=/bin/sh", cfg.Name,
		"sudo", "-n", "-u", user, "--"}, argv...)
}

func shimPath() string { return GuestBinDir + "/" + GuestBinaryName(goArchFor(guestArch())) }

// killRemote sends TERM to one command's shim, which kills its whole tree.
// The bracket keeps pkill from matching its own command line.
func killRemote(cfg *Config, id string) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, cfg.Limactl, shellArgs(cfg, ToolUser, []string{"pkill", "-TERM", "-f", "[s]him --id " + id + " "})...)
	cmd.Env = limaEnv(cfg.limaHome())
	_ = cmd.Run()
}
