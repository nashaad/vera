package airlock

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"time"
)

// Client talks to the guest exec server over the forwarded unix socket.
type Client struct {
	Socket string
}

// ExecOptions describes one command. Command runs under bash -c; Argv runs
// directly when Command is empty.
type ExecOptions struct {
	Command string
	Argv    []string
	Cwd     string // a guest path; defaults to /work
	Env     map[string]string
	Timeout time.Duration
	Stdin   io.Reader
	Stdout  io.Writer
	Stderr  io.Writer
}

func (c *Client) dial(ctx context.Context) (net.Conn, error) {
	var d net.Dialer
	return d.DialContext(ctx, "unix", c.Socket)
}

// Exec runs a command as the tool user. Cancelling ctx closes the connection,
// and the guest kills the command's process group.
func (c *Client) Exec(ctx context.Context, opts ExecOptions) (ExitStatus, error) {
	conn, err := c.dial(ctx)
	if err != nil {
		return ExitStatus{}, fmt.Errorf("airlock: exec socket: %w", err)
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()

	req := Request{
		Op: "exec", Command: opts.Command, Argv: opts.Argv, Cwd: opts.Cwd,
		Env: opts.Env, Stdin: opts.Stdin != nil,
	}
	if opts.Timeout > 0 {
		req.TimeoutMs = opts.Timeout.Milliseconds()
	}
	if err := WriteJSON(conn, FrameRequest, &req); err != nil {
		return ExitStatus{}, err
	}
	if opts.Stdin != nil {
		go func() {
			buf := make([]byte, 64<<10)
			for {
				n, rerr := opts.Stdin.Read(buf)
				if n > 0 {
					if WriteFrame(conn, FrameStdin, buf[:n]) != nil {
						return
					}
				}
				if rerr != nil {
					_ = WriteFrame(conn, FrameStdinEOF, nil)
					return
				}
			}
		}()
	}
	stdout, stderr := opts.Stdout, opts.Stderr
	if stdout == nil {
		stdout = io.Discard
	}
	if stderr == nil {
		stderr = io.Discard
	}
	for {
		kind, payload, err := ReadFrame(conn)
		if err != nil {
			if ctx.Err() != nil {
				return ExitStatus{}, ctx.Err()
			}
			return ExitStatus{}, fmt.Errorf("airlock: exec connection lost: %w", err)
		}
		switch kind {
		case FrameStdout:
			_, _ = stdout.Write(payload)
		case FrameStderr:
			_, _ = stderr.Write(payload)
		case FrameExit:
			var status ExitStatus
			if err := json.Unmarshal(payload, &status); err != nil {
				return ExitStatus{}, err
			}
			return status, nil
		case FrameFailure:
			return ExitStatus{}, decodeFailure(payload)
		}
	}
}

// Call sends a non-exec request and returns its answer.
func (c *Client) Call(ctx context.Context, req Request) (*Answer, error) {
	if req.Op == "exec" {
		return nil, errors.New("airlock: use Exec for exec")
	}
	conn, err := c.dial(ctx)
	if err != nil {
		return nil, fmt.Errorf("airlock: exec socket: %w", err)
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	if err := WriteJSON(conn, FrameRequest, &req); err != nil {
		return nil, err
	}
	kind, payload, err := ReadFrame(conn)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, err
	}
	switch kind {
	case FrameAnswer:
		var a Answer
		if err := json.Unmarshal(payload, &a); err != nil {
			return nil, err
		}
		return &a, nil
	case FrameFailure:
		return nil, decodeFailure(payload)
	}
	return nil, fmt.Errorf("airlock: unexpected frame %q", kind)
}

// Ping checks that the exec server answers and reports who it runs as.
func (c *Client) Ping(ctx context.Context) (*Answer, error) {
	return c.Call(ctx, Request{Op: "ping"})
}

// WaitReady polls Ping until it succeeds or ctx ends.
func (c *Client) WaitReady(ctx context.Context) (*Answer, error) {
	for {
		attempt, cancel := context.WithTimeout(ctx, 2*time.Second)
		a, err := c.Ping(attempt)
		cancel()
		if err == nil {
			return a, nil
		}
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("airlock: exec server not ready: %w", err)
		case <-time.After(250 * time.Millisecond):
		}
	}
}

func decodeFailure(payload []byte) error {
	var f Failure
	if err := json.Unmarshal(payload, &f); err != nil {
		return errors.New(string(payload))
	}
	return &f
}

// IsNotExist reports whether a guest failure means the path is missing.
func IsNotExist(err error) bool {
	var f *Failure
	return errors.As(err, &f) && f.Code == "ENOENT" || errors.Is(err, os.ErrNotExist)
}

func base64Encode(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }

func hasKVM() bool {
	_, err := os.Stat("/dev/kvm")
	return err == nil
}
