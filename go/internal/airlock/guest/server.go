//go:build linux

// Package guest is the half of Airlock that runs inside the VM. Its exec
// server runs as the unprivileged tool user, so every command and every file
// operation it performs is checked by the guest kernel with that user's rights.
// Nothing here makes a policy decision: the VM boundary does.
package guest

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/nashaad/vera/go/internal/airlock"
)

const (
	defaultReadLimit  = 16 << 20
	defaultFetchLimit = 32 << 20
	fetchTimeout      = 60 * time.Second
	killGrace         = 2 * time.Second
)

// Server answers requests on the exec socket.
type Server struct {
	// BaseEnv is the environment every command starts from. The request's
	// own variables are laid over it.
	BaseEnv map[string]string
	// DefaultCwd is used when a request names no cwd.
	DefaultCwd string
	Version    string
	// ShimPath, when set, is this binary: each command runs under its
	// `shim` mode, which kills every descendant when the command ends or is
	// cancelled. Serve also reaps orphans that escape a shim that was killed.
	ShimPath string

	mu    sync.Mutex
	shims map[int]bool
}

// Serve accepts connections until the listener closes.
func (s *Server) Serve(listener net.Listener) error {
	if s.ShimPath != "" {
		stop := make(chan struct{})
		defer close(stop)
		go s.reapOrphans(stop)
	}
	for {
		conn, err := listener.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return nil
			}
			var ne net.Error
			if errors.As(err, &ne) && ne.Timeout() {
				continue
			}
			return err
		}
		go s.handle(conn)
	}
}

func (s *Server) handle(conn net.Conn) {
	defer conn.Close()
	kind, payload, err := airlock.ReadFrame(conn)
	if err != nil || kind != airlock.FrameRequest {
		return
	}
	var req airlock.Request
	if err := json.Unmarshal(payload, &req); err != nil {
		_ = airlock.WriteJSON(conn, airlock.FrameFailure, &airlock.Failure{Code: "EINVAL", Message: "bad request"})
		return
	}
	if req.Op == "exec" {
		s.exec(conn, &req)
		return
	}
	answer, err := s.fileOp(&req)
	if err != nil {
		_ = airlock.WriteJSON(conn, airlock.FrameFailure, failureFor(err))
		return
	}
	_ = airlock.WriteJSON(conn, airlock.FrameAnswer, answer)
}

func (s *Server) fileOp(req *airlock.Request) (*airlock.Answer, error) {
	switch req.Op {
	case "ping":
		u, _ := user.Current()
		name := ""
		if u != nil {
			name = u.Username
		}
		return &airlock.Answer{User: name, UID: os.Getuid(), Version: s.Version}, nil
	case "read":
		return readFile(req)
	case "write":
		return writeFile(req)
	case "stat":
		return statPath(req.Path)
	case "realpath":
		p, err := filepath.EvalSymlinks(req.Path)
		if err != nil {
			return nil, err
		}
		abs, err := filepath.Abs(p)
		if err != nil {
			return nil, err
		}
		return &airlock.Answer{Path: abs}, nil
	case "list":
		return listDir(req.Path)
	case "mkdir":
		created, err := mkdirs(req.Path)
		if err != nil {
			return nil, err
		}
		return &airlock.Answer{Created: created}, nil
	case "fetch":
		return fetch(req, s.BaseEnv)
	}
	return nil, &airlock.Failure{Code: "ENOSYS", Message: "unknown op " + strconv.Quote(req.Op)}
}

func readFile(req *airlock.Request) (*airlock.Answer, error) {
	resolved, err := filepath.EvalSymlinks(req.Path)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(resolved)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, &airlock.Failure{Code: "EISDIR", Message: req.Path + " is a folder"}
	}
	limit := req.MaxBytes
	if limit <= 0 || limit > defaultReadLimit {
		limit = defaultReadLimit
	}
	if req.Offset > 0 {
		if _, err := f.Seek(req.Offset, io.SeekStart); err != nil {
			return nil, err
		}
	}
	data, err := io.ReadAll(io.LimitReader(f, limit))
	if err != nil {
		return nil, err
	}
	return &airlock.Answer{
		Data:      data,
		Size:      info.Size(),
		Truncated: req.Offset+int64(len(data)) < info.Size(),
		Path:      resolved,
	}, nil
}

func writeFile(req *airlock.Request) (*airlock.Answer, error) {
	var created []string
	if req.Mkdirs {
		var err error
		created, err = mkdirs(filepath.Dir(req.Path))
		if err != nil {
			return nil, err
		}
	}
	mode := os.FileMode(0o644)
	if req.Mode != 0 {
		mode = os.FileMode(req.Mode) & 0o777
	}
	// O_NOFOLLOW on the last segment: a write never follows a link the agent
	// planted, it fails instead. Links in parent folders are resolved by the
	// kernel with the tool user's rights, which is the boundary that counts.
	f, err := os.OpenFile(req.Path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC|syscall.O_NOFOLLOW, mode)
	if err != nil {
		return nil, err
	}
	if _, err := f.Write(req.Data); err != nil {
		f.Close()
		return nil, err
	}
	if err := f.Close(); err != nil {
		return nil, err
	}
	resolved, _ := filepath.EvalSymlinks(req.Path)
	return &airlock.Answer{Size: int64(len(req.Data)), Created: created, Path: resolved}, nil
}

func mkdirs(dir string) ([]string, error) {
	var missing []string
	for d := dir; ; d = filepath.Dir(d) {
		if _, err := os.Lstat(d); err == nil {
			break
		} else if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		missing = append(missing, d)
		if filepath.Dir(d) == d {
			break
		}
	}
	if len(missing) == 0 {
		return nil, nil
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	created := make([]string, 0, len(missing))
	for i := len(missing) - 1; i >= 0; i-- {
		created = append(created, missing[i])
	}
	return created, nil
}

func statPath(path string) (*airlock.Answer, error) {
	info, err := describe(path)
	if err != nil {
		return nil, err
	}
	answer := &airlock.Answer{Info: info}
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		answer.Path = resolved
		if info.Kind == "symlink" {
			if target, err := os.Stat(resolved); err == nil {
				answer.Info.Size = target.Size()
			}
		}
	}
	return answer, nil
}

func describe(path string) (*airlock.FileInfo, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	fi := &airlock.FileInfo{
		Name:    info.Name(),
		Path:    path,
		Size:    info.Size(),
		Mode:    uint32(info.Mode().Perm()),
		ModTime: info.ModTime().UnixMilli(),
		Kind:    "other",
	}
	switch {
	case info.Mode().IsRegular():
		fi.Kind = "file"
	case info.IsDir():
		fi.Kind = "dir"
	case info.Mode()&os.ModeSymlink != 0:
		fi.Kind = "symlink"
		fi.Target, _ = os.Readlink(path)
	}
	return fi, nil
}

func listDir(path string) (*airlock.Answer, error) {
	entries, err := os.ReadDir(path)
	if err != nil {
		return nil, err
	}
	out := make([]airlock.FileInfo, 0, len(entries))
	for _, entry := range entries {
		fi, err := describe(filepath.Join(path, entry.Name()))
		if err != nil {
			continue
		}
		fi.Path = ""
		out = append(out, *fi)
	}
	return &airlock.Answer{Entries: out, Path: path}, nil
}

// exec runs one command and streams its output. A dropped connection kills
// the whole process group.
func (s *Server) exec(conn net.Conn, req *airlock.Request) {
	var argv []string
	switch {
	case req.Command != "":
		argv = []string{"/bin/bash", "-c", req.Command}
	case len(req.Argv) > 0:
		// No shell: the arguments reach the program exactly as sent.
		argv = req.Argv
	default:
		_ = airlock.WriteJSON(conn, airlock.FrameFailure, &airlock.Failure{Code: "EINVAL", Message: "exec needs a command"})
		return
	}
	if s.ShimPath != "" {
		argv = append([]string{s.ShimPath, "shim", "--"}, argv...)
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = req.Cwd
	if cmd.Dir == "" {
		cmd.Dir = s.DefaultCwd
	}
	cmd.Env = mergeEnv(s.BaseEnv, req.Env)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}

	var writeMu sync.Mutex
	send := func(kind byte, b []byte) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		return airlock.WriteFrame(conn, kind, b)
	}
	cmd.Stdout = frameWriter{kind: airlock.FrameStdout, send: send}
	cmd.Stderr = frameWriter{kind: airlock.FrameStderr, send: send}

	var stdin io.WriteCloser
	if req.Stdin {
		var err error
		if stdin, err = cmd.StdinPipe(); err != nil {
			_ = airlock.WriteJSON(conn, airlock.FrameFailure, failureFor(err))
			return
		}
	}
	s.mu.Lock()
	err := cmd.Start()
	if err == nil {
		if s.shims == nil {
			s.shims = map[int]bool{}
		}
		s.shims[cmd.Process.Pid] = true
	}
	s.mu.Unlock()
	if err != nil {
		_ = airlock.WriteJSON(conn, airlock.FrameFailure, failureFor(err))
		return
	}
	pgid := cmd.Process.Pid
	defer func() {
		s.mu.Lock()
		delete(s.shims, pgid)
		s.mu.Unlock()
	}()

	gone := make(chan struct{})
	go func() {
		// Reads stdin frames until EOF; any read error means the client left.
		defer close(gone)
		for {
			kind, payload, err := airlock.ReadFrame(conn)
			if err != nil {
				return
			}
			switch kind {
			case airlock.FrameStdin:
				if stdin != nil {
					_, _ = stdin.Write(payload)
				}
			case airlock.FrameStdinEOF:
				if stdin != nil {
					_ = stdin.Close()
				}
			}
		}
	}()

	ctx := context.Background()
	var cancel context.CancelFunc = func() {}
	if req.TimeoutMs > 0 {
		ctx, cancel = context.WithTimeout(ctx, time.Duration(req.TimeoutMs)*time.Millisecond)
	}
	defer cancel()

	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()

	timedOut := false
	var waitErr error
	select {
	case waitErr = <-done:
	case <-ctx.Done():
		timedOut = true
		killGroup(pgid)
		waitErr = <-done
	case <-gone:
		killGroup(pgid)
		<-done
		return
	}
	// Children that outlive the shell would keep the group alive; end them.
	_ = syscall.Kill(-pgid, syscall.SIGKILL)

	status := airlock.ExitStatus{TimedOut: timedOut}
	if state := cmd.ProcessState; state != nil {
		if ws, ok := state.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
			status.Signal = ws.Signal().String()
			status.ExitCode = 128 + int(ws.Signal())
		} else {
			status.ExitCode = state.ExitCode()
		}
	} else if waitErr != nil {
		status.ExitCode = 127
	}
	if timedOut && status.ExitCode == 0 {
		status.ExitCode = 124
	}
	writeMu.Lock()
	_ = airlock.WriteJSON(conn, airlock.FrameExit, &status)
	writeMu.Unlock()
}

// reapOrphans ends any process that reparented to the server because the
// shim above it was killed outright. Such a process belongs to no live
// command, so it is killed and reaped.
func (s *Server) reapOrphans(stop <-chan struct{}) {
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	self := os.Getpid()
	for {
		select {
		case <-stop:
			return
		case <-tick.C:
		}
		s.mu.Lock()
		for _, pid := range childrenOf(self) {
			if s.shims[pid] {
				continue
			}
			_ = syscall.Kill(-pid, syscall.SIGKILL)
			_ = syscall.Kill(pid, syscall.SIGKILL)
			var ws syscall.WaitStatus
			_, _ = syscall.Wait4(pid, &ws, syscall.WNOHANG, nil)
		}
		s.mu.Unlock()
	}
}

func killGroup(pgid int) {
	_ = syscall.Kill(-pgid, syscall.SIGTERM)
	time.Sleep(100 * time.Millisecond)
	deadline := time.Now().Add(killGrace)
	for time.Now().Before(deadline) {
		if err := syscall.Kill(-pgid, 0); err != nil {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	_ = syscall.Kill(-pgid, syscall.SIGKILL)
}

type frameWriter struct {
	kind byte
	send func(byte, []byte) error
}

func (w frameWriter) Write(p []byte) (int, error) {
	for off := 0; off < len(p); off += 1 << 20 {
		end := min(off+1<<20, len(p))
		if err := w.send(w.kind, p[off:end]); err != nil {
			return off, err
		}
	}
	return len(p), nil
}

func mergeEnv(base, extra map[string]string) []string {
	merged := make(map[string]string, len(base)+len(extra))
	for k, v := range base {
		merged[k] = v
	}
	for k, v := range extra {
		merged[k] = v
	}
	out := make([]string, 0, len(merged))
	for k, v := range merged {
		out = append(out, k+"="+v)
	}
	return out
}

func failureFor(err error) *airlock.Failure {
	var f *airlock.Failure
	if errors.As(err, &f) {
		return f
	}
	var errno syscall.Errno
	if errors.As(err, &errno) {
		return &airlock.Failure{Code: errnoName(errno), Message: err.Error()}
	}
	if errors.Is(err, os.ErrNotExist) {
		return &airlock.Failure{Code: "ENOENT", Message: err.Error()}
	}
	return &airlock.Failure{Message: err.Error()}
}

func errnoName(e syscall.Errno) string {
	switch e {
	case syscall.ENOENT:
		return "ENOENT"
	case syscall.EACCES:
		return "EACCES"
	case syscall.EPERM:
		return "EPERM"
	case syscall.EROFS:
		return "EROFS"
	case syscall.EISDIR:
		return "EISDIR"
	case syscall.ENOTDIR:
		return "ENOTDIR"
	case syscall.EEXIST:
		return "EEXIST"
	case syscall.ELOOP:
		return "ELOOP"
	case syscall.ENOSPC:
		return "ENOSPC"
	}
	return "E" + strconv.Itoa(int(e))
}
