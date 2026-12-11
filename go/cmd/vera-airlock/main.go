// vera-airlock drives Airlock, Vera's VM sandbox, from the host.
//
//	vera-airlock serve --config FILE --guest-bin DIR
//	    Start the VM and the egress proxy, then take JSON commands on stdin
//	    (lend, unlend, lends, allow, status, shutdown) and answer on stdout.
//	    Vera runs this as its child. When stdin closes (or on SIGTERM) it
//	    keeps serving while any other Vera process holds a lease in the
//	    lease folder, then stops the VM and exits. A second SIGTERM stops
//	    the VM at once.
//	vera-airlock exec --socket PATH [--cwd DIR] [--timeout SEC] [--pass KEY]... [--stdin] [--argv] -- COMMAND
//	    Run one command as the tool user and exit with its exit code. With
//	    --argv the arguments run directly; otherwise they are joined and run
//	    by bash -c.
//	vera-airlock stop|status|delete --config FILE
//	vera-airlock bake --base IMAGE --out FILE --guest-bin DIR
//	    Build the ready guest image (see bake.go).
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/nashaad/vera/go/internal/airlock"
)

func main() {
	if len(os.Args) < 2 {
		usage()
	}
	var code int
	switch os.Args[1] {
	case "serve":
		code = serve(os.Args[2:])
	case "exec":
		code = execCmd(os.Args[2:])
	case "stop", "status", "delete":
		code = lifecycle(os.Args[1], os.Args[2:])
	case "bake":
		code = bake(os.Args[2:])
	default:
		usage()
	}
	os.Exit(code)
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: vera-airlock serve|exec|stop|status|delete|bake [flags]")
	os.Exit(2)
}

func readConfig(path string) (airlock.Config, error) {
	var cfg airlock.Config
	data, err := os.ReadFile(path)
	if err != nil {
		return cfg, err
	}
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&cfg); err != nil {
		return cfg, fmt.Errorf("config %s: %w", path, err)
	}
	// Secrets may come from the environment instead of the file, so the file
	// can be written without them: AIRLOCK_PASS_<KEY>=value.
	for _, kv := range os.Environ() {
		k, v, _ := strings.Cut(kv, "=")
		if key, ok := strings.CutPrefix(k, "AIRLOCK_PASS_"); ok && key != "" {
			if cfg.Env == nil {
				cfg.Env = map[string]string{}
			}
			cfg.Env[key] = v
		}
	}
	return cfg, nil
}

type command struct {
	ID        int64    `json:"id"`
	Op        string   `json:"op"`
	Path      string   `json:"path,omitempty"`
	Writable  bool     `json:"writable,omitempty"`
	Private   bool     `json:"private,omitempty"`
	TimeoutMs int64    `json:"timeout_ms,omitempty"`
	LendID    string   `json:"lend_id,omitempty"`
	Hosts     []string `json:"hosts,omitempty"`
}

type reply struct {
	ID        int64               `json:"id,omitempty"`
	Event     string              `json:"event,omitempty"`
	OK        bool                `json:"ok"`
	Error     string              `json:"error,omitempty"`
	Lend      *airlock.Lend       `json:"lend,omitempty"`
	Lends     []airlock.Lend      `json:"lends,omitempty"`
	Status    string              `json:"status,omitempty"`
	Socket    string              `json:"exec_socket,omitempty"`
	Proxy     *airlock.ProxyEvent `json:"proxy,omitempty"`
	Workspace string              `json:"workspace,omitempty"`
}

func serve(args []string) int {
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	configPath := fs.String("config", "", "config JSON")
	guestBin := fs.String("guest-bin", "", "folder with the guest agent binaries")
	_ = fs.Parse(args)
	cfg, err := readConfig(*configPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, "vera-airlock:", err)
		return 1
	}

	var outMu sync.Mutex
	out := json.NewEncoder(os.Stdout)
	send := func(r reply) {
		outMu.Lock()
		defer outMu.Unlock()
		_ = out.Encode(r)
	}

	// The owner Vera decides about Ctrl-C and hangups; this process follows
	// its stdin and the leases. Writes after the owner is gone must not kill it.
	signal.Ignore(syscall.SIGINT, syscall.SIGHUP, syscall.SIGPIPE)
	signals := make(chan os.Signal, 2)
	signal.Notify(signals, syscall.SIGTERM)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	vm, err := airlock.Start(ctx, cfg, airlock.StartOptions{
		GuestBin: *guestBin,
		Log:      os.Stderr,
		OnProxyEvent: func(ev airlock.ProxyEvent) {
			if !ev.Allowed {
				send(reply{Event: "proxy", OK: true, Proxy: &ev})
			}
		},
	})
	if errors.Is(err, airlock.ErrAlreadyServing) {
		norm := cfg
		_ = norm.Normalize()
		send(reply{Event: "shared", OK: true, Socket: norm.ExecSocket()})
		return 0
	}
	if err != nil {
		send(reply{Event: "failed", Error: err.Error()})
		return 1
	}
	norm := vm.Config()
	leases := norm.LeaseDir()
	stop := func(why string) int {
		fmt.Fprintf(os.Stderr, "vera-airlock: %s; stopping the VM\n", why)
		if err := vm.Shutdown(context.Background()); err != nil {
			fmt.Fprintln(os.Stderr, "vera-airlock:", err)
			return 1
		}
		return 0
	}
	send(reply{Event: "ready", OK: true, Socket: norm.ExecSocket(), Workspace: norm.Workspace, Lends: vm.Lends()})

	lines := make(chan []byte)
	go func() {
		scanner := bufio.NewScanner(os.Stdin)
		scanner.Buffer(make([]byte, 1<<20), 1<<20)
		for scanner.Scan() {
			lines <- append([]byte(nil), scanner.Bytes()...)
		}
		close(lines)
	}()
	ownerGone := false
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for {
		if ownerGone && airlock.LiveLeases(leases, time.Now()) == 0 {
			return stop("no Vera process uses this VM")
		}
		select {
		case <-signals:
			if ownerGone {
				return stop("asked to stop")
			}
			ownerGone = true
			lines = nil
		case <-tick.C:
		case line, ok := <-lines:
			if !ok {
				ownerGone = true
				lines = nil
				continue
			}
			var c command
			if err := json.Unmarshal(line, &c); err != nil {
				send(reply{Error: "bad command: " + err.Error()})
				continue
			}
			if c.Op == "shutdown" {
				err := vm.Shutdown(ctx)
				send(result(c.ID, err))
				return 0
			}
			send(handle(ctx, vm, c))
		}
	}
}

func result(id int64, err error) reply {
	if err != nil {
		return reply{ID: id, Error: err.Error()}
	}
	return reply{ID: id, OK: true}
}

func handle(ctx context.Context, vm *airlock.VM, c command) reply {
	switch c.Op {
	case "lend":
		l, err := vm.Lend(ctx, c.Path, airlock.LendOptions{
			Writable: c.Writable, Private: c.Private,
			Timeout: time.Duration(c.TimeoutMs) * time.Millisecond,
		})
		if err != nil {
			return result(c.ID, err)
		}
		return reply{ID: c.ID, OK: true, Lend: &l, Lends: vm.Lends()}
	case "unlend":
		if err := vm.Unlend(ctx, c.LendID); err != nil {
			return result(c.ID, err)
		}
		return reply{ID: c.ID, OK: true, Lends: vm.Lends()}
	case "lends":
		return reply{ID: c.ID, OK: true, Lends: vm.Lends()}
	case "allow":
		return result(c.ID, vm.SetAllowedHosts(c.Hosts))
	case "status":
		s, err := vm.Status(ctx)
		if err != nil {
			return result(c.ID, err)
		}
		return reply{ID: c.ID, OK: true, Status: s, Lends: vm.Lends()}
	}
	return reply{ID: c.ID, Error: "unknown op " + c.Op}
}

type multiFlag []string

func (m *multiFlag) String() string     { return strings.Join(*m, ",") }
func (m *multiFlag) Set(v string) error { *m = append(*m, v); return nil }

func execCmd(args []string) int {
	fs := flag.NewFlagSet("exec", flag.ExitOnError)
	socket := fs.String("socket", "", "exec socket")
	cwd := fs.String("cwd", "", "guest working folder")
	timeout := fs.Float64("timeout", 0, "seconds")
	stdin := fs.Bool("stdin", false, "forward stdin")
	argv := fs.Bool("argv", false, "run the arguments directly, without a shell")
	var pass multiFlag
	fs.Var(&pass, "pass", "env var to pass from this process (repeatable)")
	_ = fs.Parse(args)
	rest := fs.Args()
	if *socket == "" || len(rest) == 0 {
		fmt.Fprintln(os.Stderr, "vera-airlock exec: needs --socket and a command")
		return 2
	}
	env := map[string]string{}
	for _, k := range pass {
		if v, ok := os.LookupEnv(k); ok {
			env[k] = v
		}
	}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	defer cancel()
	opts := airlock.ExecOptions{
		Cwd:     *cwd,
		Env:     env,
		Timeout: time.Duration(*timeout * float64(time.Second)),
		Stdout:  os.Stdout,
		Stderr:  os.Stderr,
	}
	if *argv {
		opts.Argv = rest
	} else {
		opts.Command = strings.Join(rest, " ")
	}
	if *stdin {
		opts.Stdin = os.Stdin
	}
	client := &airlock.Client{Socket: *socket}
	status, err := client.Exec(ctx, opts)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return 130
		}
		fmt.Fprintln(os.Stderr, "airlock:", err)
		return 125
	}
	if status.TimedOut {
		fmt.Fprintln(os.Stderr, "airlock: command timed out")
	}
	return status.ExitCode
}

func lifecycle(op string, args []string) int {
	fs := flag.NewFlagSet(op, flag.ExitOnError)
	configPath := fs.String("config", "", "config JSON")
	_ = fs.Parse(args)
	cfg, err := readConfig(*configPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, "vera-airlock:", err)
		return 1
	}
	if err := cfg.Normalize(); err != nil {
		fmt.Fprintln(os.Stderr, "vera-airlock:", err)
		return 1
	}
	limaArgs := map[string][]string{
		"stop":   {"stop", cfg.Name},
		"status": {"list", "--json", cfg.Name},
		"delete": {"delete", "--force", cfg.Name},
	}[op]
	cmd := exec.Command(cfg.Limactl, limaArgs...)
	cmd.Env = append(os.Environ(), "LIMA_HOME="+cfg.StateDir+"/lima")
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			return exit.ExitCode()
		}
		fmt.Fprintln(os.Stderr, "vera-airlock:", err)
		return 1
	}
	return 0
}
