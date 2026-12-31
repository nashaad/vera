package airlock

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

// VM is a running Airlock: one warm Lima instance plus the host egress proxy.
type VM struct {
	cfg      Config
	guestBin string
	proxy    *Proxy
	listener net.Listener
	Log      io.Writer

	mu     sync.Mutex
	lends  []Lend
	guards []guard // what the VM was last told to protect
	timer  *time.Timer
	closed bool
	ready  bool // running and checked, so commands may use it

	failed     chan struct{}
	failedOnce sync.Once
	// booting is the .git entries this boot must mount read-only.
	booting []gitFolder
}

// stopTimeout bounds stopping a VM that failed its checks.
const stopTimeout = time.Minute

// StartOptions are host-side details that are not part of the VM's config.
type StartOptions struct {
	// GuestBin is the host folder holding vera-airlock-guest-linux-<arch>.
	// It is mounted read-only at /opt/airlock.
	GuestBin string
	// Log receives limactl's output. Nil discards it.
	Log io.Writer
	// OnProxyEvent receives each egress decision.
	OnProxyEvent func(ProxyEvent)
}

// Start boots the VM if it is not running, or restarts it if its config
// changed, starts the egress proxy, and waits until commands run as the
// tool user and nothing in the VM can open a connection out of it. When another
// process already serves the VM it waits for that one's check and returns
// ErrAlreadyServing.
func Start(ctx context.Context, cfg Config, opts StartOptions) (*VM, error) {
	if err := cfg.Normalize(); err != nil {
		return nil, err
	}
	if cfg.VMType == "wsl2" {
		return nil, errWSL
	}
	if opts.GuestBin == "" {
		return nil, errors.New("airlock: StartOptions.GuestBin is required")
	}
	guestBin, err := filepath.Abs(opts.GuestBin)
	if err != nil {
		return nil, err
	}
	if _, err := os.Stat(filepath.Join(guestBin, GuestBinaryName(goArchFor(guestArch())))); err != nil {
		return nil, fmt.Errorf("airlock: guest binary missing: %w", err)
	}
	for _, dir := range []string{cfg.StateDir, cfg.runDir(), cfg.limaHome()} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, err
		}
	}
	log := opts.Log
	if log == nil {
		log = io.Discard
	}
	vm := &VM{cfg: cfg, guestBin: guestBin, Log: log, failed: make(chan struct{})}
	if vm.proxy, err = NewProxy(cfg.AllowedHosts, cfg.AllowPrivate, cfg.UpstreamProxy); err != nil {
		return nil, err
	}
	vm.proxy.OnEvent = opts.OnProxyEvent
	if vm.lends, err = loadLends(cfg.lendRecord()); err != nil {
		return nil, err
	}
	vm.lends = dropSecretLends(&vm.cfg, dropExpired(vm.lends, time.Now()), log)

	if err := vm.startProxy(); err != nil {
		if errors.Is(err, ErrAlreadyServing) {
			if sharedErr := waitShared(ctx, &cfg); sharedErr != nil {
				return nil, sharedErr
			}
		}
		return nil, err
	}
	if err := vm.convergeAndCheck(ctx); err != nil {
		vm.stopProxy()
		return nil, err
	}
	vm.mu.Lock()
	vm.scheduleSweep()
	vm.mu.Unlock()
	return vm, nil
}

// Config returns the normalized config.
func (vm *VM) Config() Config { return vm.cfg }

// Exec runs a command as the tool user, with the config's env laid under the
// call's own.
func (vm *VM) Exec(ctx context.Context, opts ExecOptions) (ExitStatus, error) {
	env := make(map[string]string, len(vm.cfg.Env)+len(opts.Env))
	for k, v := range vm.cfg.Env {
		env[k] = v
	}
	for k, v := range opts.Env {
		env[k] = v
	}
	opts.Env = env
	return Exec(ctx, &vm.cfg, opts)
}

// LendOptions shape one lend.
type LendOptions struct {
	// ReadOnly is the default; set Writable to lend read-write.
	Writable bool
	// Timeout removes the lend after this long. Zero keeps it until Unlend.
	Timeout time.Duration
	// Private allows a folder from PrivateHomeEntries, such as ~/.ssh. Only
	// for a lend the person asked for by name.
	Private bool
}

// Lend mounts a host folder at /lend/<name>. The VM restarts to apply it,
// which ends any running command.
func (vm *VM) Lend(ctx context.Context, path string, opts LendOptions) (Lend, error) {
	host, err := filepath.Abs(path)
	if err != nil {
		return Lend{}, err
	}
	if resolved, err := filepath.EvalSymlinks(host); err == nil {
		host = resolved
	}
	info, err := os.Stat(host)
	if err != nil {
		return Lend{}, fmt.Errorf("airlock: lend: %w", err)
	}
	if !info.IsDir() {
		return Lend{}, fmt.Errorf("airlock: lend %s: only folders can be lent", host)
	}
	if err := refuseBroadMount(host, opts.Private); err != nil {
		return Lend{}, err
	}
	if err := vm.cfg.refuseSecretMount(host); err != nil {
		return Lend{}, err
	}
	if host == vm.cfg.Workspace || strings.HasPrefix(host, vm.cfg.Workspace+string(filepath.Separator)) {
		return Lend{}, fmt.Errorf("airlock: %s is already inside the workspace", host)
	}
	id := newID()
	lend := Lend{
		ID:        id,
		HostPath:  host,
		GuestPath: GuestLendRoot + "/" + guestName(filepath.Base(host)) + "-" + id[:6],
		ReadOnly:  !opts.Writable,
	}
	if opts.Timeout > 0 {
		lend.ExpiresAt = time.Now().Add(opts.Timeout).UnixMilli()
	}
	vm.mu.Lock()
	defer vm.mu.Unlock()
	before := append([]Lend(nil), vm.lends...)
	// Checked first, so a refused lend leaves the running VM alone.
	if _, err := hookGuards(vm.cfg.Workspace, append(before, lend)); err != nil {
		return Lend{}, err
	}
	vm.lends = append(vm.lends, lend)
	if err := vm.applyLocked(ctx); err != nil {
		vm.lends = before
		_ = saveLends(vm.cfg.lendRecord(), vm.lends)
		return Lend{}, err
	}
	return lend, nil
}

// Unlend removes a lend and restarts the VM.
func (vm *VM) Unlend(ctx context.Context, id string) error {
	vm.mu.Lock()
	defer vm.mu.Unlock()
	kept := vm.lends[:0:0]
	found := false
	for _, l := range vm.lends {
		if l.ID == id {
			found = true
			continue
		}
		kept = append(kept, l)
	}
	if !found {
		return fmt.Errorf("airlock: no lend %s", id)
	}
	vm.lends = kept
	return vm.applyLocked(ctx)
}

// Lends lists the current lends.
func (vm *VM) Lends() []Lend {
	vm.mu.Lock()
	defer vm.mu.Unlock()
	return append([]Lend(nil), vm.lends...)
}

// Sweep removes expired lends, restarting the VM if any expired.
func (vm *VM) Sweep(ctx context.Context) error {
	vm.mu.Lock()
	defer vm.mu.Unlock()
	kept := dropExpired(vm.lends, time.Now())
	if len(kept) == len(vm.lends) {
		vm.scheduleSweep()
		return nil
	}
	vm.lends = kept
	return vm.applyLocked(ctx)
}

// SetAllowedHosts replaces the egress allowlist without a restart. If the new
// list is bad, nothing is allowed until a good one arrives.
func (vm *VM) SetAllowedHosts(hosts []string) error {
	// Before the lock, which a restart can hold for minutes.
	err := vm.proxy.SetAllowed(hosts)
	if err != nil {
		hosts = nil
	}
	vm.mu.Lock()
	defer vm.mu.Unlock()
	vm.cfg.AllowedHosts = append([]string(nil), hosts...)
	return errors.Join(err, vm.announce())
}

// Failed is closed when a change left the VM unusable, for example because its
// outbound block could not be confirmed. The VM has been told to stop by then.
func (vm *VM) Failed() <-chan struct{} { return vm.failed }

// Close stops the egress proxy and timers. The VM stays warm for the next
// Start; with the proxy gone it has no way out at all.
func (vm *VM) Close() error {
	vm.mu.Lock()
	vm.closed = true
	if vm.timer != nil {
		vm.timer.Stop()
	}
	vm.mu.Unlock()
	vm.stopProxy()
	return nil
}

// Shutdown closes and stops the VM.
func (vm *VM) Shutdown(ctx context.Context) error {
	_ = vm.Close()
	if status, err := vm.status(ctx); err == nil && status != "Running" {
		return nil
	}
	return vm.limactl(ctx, "stop", vm.cfg.Name)
}

func (vm *VM) applyLocked(ctx context.Context) error {
	if err := saveLends(vm.cfg.lendRecord(), vm.lends); err != nil {
		return err
	}
	err := vm.convergeAndCheck(ctx)
	if err != nil {
		vm.failedOnce.Do(func() { close(vm.failed) })
	}
	vm.scheduleSweep()
	return err
}

// convergeAndCheck applies the config and lets other processes use the VM only
// once it is checked. A VM that fails is stopped, so nothing can run in it.
func (vm *VM) convergeAndCheck(ctx context.Context) error {
	vm.ready = false
	if err := vm.announce(); err != nil {
		return err
	}
	err := vm.converge(ctx)
	if err == nil {
		err = vm.waitReady(ctx)
	}
	if err == nil {
		err = vm.recordGitFolders()
	}
	if err == nil {
		vm.ready = true
		return vm.announce()
	}
	stopCtx, cancel := context.WithTimeout(context.Background(), stopTimeout)
	defer cancel()
	if stopErr := vm.limactl(stopCtx, "stop", "--force", vm.cfg.Name); stopErr != nil {
		fmt.Fprintf(vm.Log, "airlock: stopping a VM that failed its checks: %v\n", stopErr)
	}
	return err
}

func (vm *VM) scheduleSweep() {
	if vm.timer != nil {
		vm.timer.Stop()
		vm.timer = nil
	}
	if vm.closed {
		return
	}
	var next int64
	for _, l := range vm.lends {
		if l.ExpiresAt > 0 && (next == 0 || l.ExpiresAt < next) {
			next = l.ExpiresAt
		}
	}
	if next == 0 {
		return
	}
	wait := time.Until(time.UnixMilli(next))
	if wait < 0 {
		wait = 0
	}
	vm.timer = time.AfterFunc(wait, func() {
		ctx, cancel := context.WithTimeout(context.Background(), vm.cfg.StartTimeout)
		defer cancel()
		if err := vm.Sweep(ctx); err != nil {
			fmt.Fprintf(vm.Log, "airlock: lend sweep: %v\n", err)
		}
	})
}

// converge makes the Lima instance match airlock.yaml, the config and the
// lends. What was applied is recorded, so an unchanged VM is reused warm.
// A VM another helper version started is restarted.
// New per-instance values are applied with limactl edit; a changed
// airlock.yaml (a Vera upgrade) recreates the VM, which holds no user data.
func (vm *VM) converge(ctx context.Context) error {
	vm.booting = nil
	guards, err := hookGuards(vm.cfg.Workspace, vm.lends)
	if err != nil {
		return err
	}
	vm.guards = guards
	set := limaSet(&vm.cfg, vm.guestBin, vm.lends, guards)
	sum := sha256.Sum256(airlockYAML)
	yamlID := hex.EncodeToString(sum[:8])
	record := set + "\n" + vm.cfg.HelperVersion
	applied := filepath.Join(vm.cfg.StateDir, vm.cfg.Name+".applied")
	have, _ := os.ReadFile(applied)
	haveYAML, haveRecord, _ := strings.Cut(string(have), "\n")
	status, err := vm.status(ctx)
	if err != nil {
		return err
	}
	switch {
	case status == "" || haveYAML != yamlID:
		if status != "" {
			if err := vm.limactl(ctx, "delete", "--force", vm.cfg.Name); err != nil {
				return err
			}
		}
		// edit refuses a template with a base, so resolve the base first.
		tmpl := filepath.Join(vm.cfg.StateDir, "airlock.yaml")
		embedded := filepath.Join(vm.cfg.StateDir, vm.cfg.Name+".template.yaml")
		if err := os.WriteFile(tmpl, airlockYAML, 0o600); err != nil {
			return err
		}
		if err := vm.limactl(ctx, "template", "copy", "--embed-all", tmpl, embedded); err != nil {
			return err
		}
		if err := vm.limactl(ctx, "create", "--tty=false", "--name="+vm.cfg.Name, "--set", set, embedded); err != nil {
			return err
		}
	case haveRecord != record:
		if status == "Running" {
			if err := vm.limactl(ctx, "stop", vm.cfg.Name); err != nil {
				return err
			}
		}
		if err := vm.limactl(ctx, "edit", "--tty=false", "--set", set, vm.cfg.Name); err != nil {
			return err
		}
	case status == "Running":
		return nil
	}
	if err := vm.expectGitFolders(); err != nil {
		return err
	}
	if err := os.WriteFile(applied, []byte(yamlID+"\n"+record), 0o600); err != nil {
		return err
	}
	timeout := fmt.Sprintf("--timeout=%s", vm.cfg.StartTimeout)
	return vm.limactl(ctx, "start", "--tty=false", timeout, vm.cfg.Name)
}

// waitReady checks that commands run, as the tool user and not as root, and
// that neither user can send traffic out of the VM. Lima reports a VM as
// started even when its setup script failed, so the block is tested here.
func (vm *VM) waitReady(ctx context.Context) error {
	var out bytes.Buffer
	status, err := vm.Exec(ctx, ExecOptions{Argv: []string{"id", "-un"}, Stdout: &out, Stderr: vm.Log, Timeout: time.Minute})
	if err != nil {
		return err
	}
	if who := strings.TrimSpace(out.String()); status.ExitCode != 0 || who != ToolUser {
		return fmt.Errorf("airlock: commands run as %q (exit %d), not the tool user", who, status.ExitCode)
	}
	for _, asRoot := range []bool{false, true} {
		if err := vm.checkEgressBlocked(ctx, asRoot); err != nil {
			return err
		}
	}
	return vm.checkGuards(ctx)
}

// checkGuards confirms the provision script mounted each protected folder.
func (vm *VM) checkGuards(ctx context.Context) error {
	guards := slices.Clone(vm.guards)
	for _, folder := range vm.booting {
		guards = append(guards, guard{GuestPath: folder.guestPath, ReadOnly: true})
	}
	for _, g := range guards {
		var out bytes.Buffer
		status, err := vm.Exec(ctx, ExecOptions{
			Argv:   []string{"findmnt", "-rno", "OPTIONS", "--mountpoint", g.GuestPath},
			Stdout: &out, Stderr: vm.Log, Timeout: time.Minute,
		})
		if err != nil {
			return err
		}
		options := strings.Split(strings.TrimSpace(out.String()), ",")
		if status.ExitCode != 0 || (g.ReadOnly && !slices.Contains(options, "ro")) {
			return fmt.Errorf("airlock: a Git folder or hooks folder is not protected in the VM: %s", g.GuestPath)
		}
	}
	return nil
}

func (vm *VM) checkEgressBlocked(ctx context.Context, asRoot bool) error {
	var out bytes.Buffer
	status, err := vm.Exec(ctx, ExecOptions{
		Argv: []string{shimPath(), "probe"}, Cwd: "/", Stdout: &out, Stderr: &out, Timeout: time.Minute, asRoot: asRoot,
	})
	if err != nil {
		return err
	}
	if status.ExitCode != 0 {
		return fmt.Errorf("airlock: the VM's block on outbound traffic is not working (exit %d): %s",
			status.ExitCode, strings.TrimSpace(out.String()))
	}
	return nil
}

func (vm *VM) status(ctx context.Context) (string, error) {
	cmd := vm.command(ctx, "list", "--json")
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("airlock: limactl list: %w", err)
	}
	for _, line := range bytes.Split(out, []byte("\n")) {
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		var inst struct {
			Name   string `json:"name"`
			Status string `json:"status"`
		}
		if json.Unmarshal(line, &inst) == nil && inst.Name == vm.cfg.Name {
			if inst.Status == "" {
				return "Broken", nil // listed but unreadable; converge recreates it
			}
			return inst.Status, nil
		}
	}
	return "", nil
}

// Status reports the Lima instance state ("Running", "Stopped", or "" when
// it does not exist).
func (vm *VM) Status(ctx context.Context) (string, error) { return vm.status(ctx) }

func (vm *VM) limactl(ctx context.Context, args ...string) error {
	cmd := vm.command(ctx, args...)
	cmd.Stdout = vm.Log
	cmd.Stderr = vm.Log
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("airlock: limactl %s: %w", args[0], err)
	}
	return nil
}

func (vm *VM) command(ctx context.Context, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, vm.cfg.Limactl, args...)
	cmd.Env = limaEnv(vm.cfg.limaHome())
	cmd.Dir = vm.cfg.StateDir // limactl may drop files such as lima.REJECTED.yaml in its working folder
	return cmd
}

// limaEnv gives limactl a private LIMA_HOME and only the host variables it
// needs to run. Proxy variables are kept so limactl can download images, but
// propagateProxyEnv is off, so they never reach the guest.
func limaEnv(limaHome string) []string {
	env := []string{"LIMA_HOME=" + limaHome}
	// limactl needs HOME, and a caller may have stripped its environment.
	if os.Getenv("HOME") == "" {
		if u, err := user.Current(); err == nil && u.HomeDir != "" {
			env = append(env, "HOME="+u.HomeDir)
		}
	}
	for _, kv := range os.Environ() {
		k, _, _ := strings.Cut(kv, "=")
		switch strings.ToUpper(k) {
		case "PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "TEMP", "TMP", "SYSTEMROOT",
			"USERPROFILE", "LOCALAPPDATA", "APPDATA", "WINDIR", "COMSPEC",
			"HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "SSL_CERT_FILE", "XDG_RUNTIME_DIR":
			env = append(env, kv)
		}
	}
	return env
}

// ErrAlreadyServing means another process already runs this instance's
// egress proxy and has checked the VM. Only that process can lend.
var ErrAlreadyServing = errors.New("airlock: another process is already serving this VM")

func (vm *VM) startProxy() error {
	socket := vm.cfg.ProxySocket()
	if socketAnswers(socket) {
		return ErrAlreadyServing
	}
	_ = os.Remove(vm.cfg.servingFile()) // left by a process that was killed
	_ = os.Remove(socket)
	l, err := net.Listen("unix", socket)
	if err != nil {
		return fmt.Errorf("airlock: proxy socket: %w", err)
	}
	_ = os.Chmod(socket, 0o600)
	vm.listener = l
	go func() { _ = vm.proxy.Serve(l) }()
	return nil
}

func socketAnswers(socket string) bool {
	conn, err := net.DialTimeout("unix", socket, time.Second)
	if err != nil {
		return false
	}
	conn.Close()
	return true
}

func (vm *VM) stopProxy() {
	if vm.listener != nil {
		_ = vm.listener.Close()
		_ = os.Remove(vm.cfg.servingFile())
		_ = os.Remove(vm.cfg.ProxySocket())
		vm.listener = nil
	}
}

func loadLends(path string) ([]Lend, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var lends []Lend
	if err := json.Unmarshal(data, &lends); err != nil {
		return nil, fmt.Errorf("airlock: lend record %s: %w", path, err)
	}
	return lends, nil
}

func saveLends(path string, lends []Lend) error {
	sort.SliceStable(lends, func(i, j int) bool { return lends[i].GuestPath < lends[j].GuestPath })
	data, err := json.MarshalIndent(lends, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(path, data)
}

func writeFileAtomic(path string, data []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func dropExpired(lends []Lend, now time.Time) []Lend {
	kept := lends[:0:0]
	for _, l := range lends {
		if l.ExpiresAt > 0 && l.ExpiresAt <= now.UnixMilli() {
			continue
		}
		kept = append(kept, l)
	}
	return kept
}

var unsafeName = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)

func guestName(base string) string {
	name := strings.Trim(unsafeName.ReplaceAllString(base, "-"), "-.")
	if name == "" {
		name = "folder"
	}
	if len(name) > 40 {
		name = name[:40]
	}
	return name
}

func newID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}
