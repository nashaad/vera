package airlock

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

// Guest paths. The workspace is always /work, lends live under /lend.
const (
	GuestWorkspace   = "/work"
	GuestLendRoot    = "/lend"
	GuestProxySocket = "{{.Home}}/airlock-proxy.sock"
	GuestProxyListen = "127.0.0.1:3128"
	ToolUser         = "vera"
)

// Config is everything Start needs. Nothing from the host leaks into the VM
// unless it is named here: the workspace, the allowed hosts, the env keys.
type Config struct {
	// Name of the Lima instance. Defaults to "airlock".
	Name string `json:"name,omitempty"`
	// Workspace is the host folder mounted read-write at /work.
	Workspace string `json:"workspace"`
	// AllowedHosts are the only destinations the egress proxy will reach.
	// "example.com" matches that host, "*.example.com" its subdomains, and an
	// optional ":port" narrows the port (default 80 and 443).
	AllowedHosts []string `json:"allowed_hosts,omitempty"`
	// Env is passed to every command. These are the only secrets the VM
	// gets; the host env, rc files and browser profiles never are.
	Env map[string]string `json:"env,omitempty"`

	// SecretPaths are Vera homes and their secret files. No mount may hold one
	// or sit inside one.
	SecretPaths []string `json:"secret_paths,omitempty"`

	// HelperVersion names the sources this helper was built from, as Vera
	// recorded them at install. A VM from another version is not reused.
	HelperVersion string `json:"helper_version,omitempty"`

	// StateDir holds Lima's home, sockets and the lend record.
	// Defaults to ~/.vera/airlock.
	StateDir string `json:"state_dir,omitempty"`
	// VMType overrides the per-OS default (vz, wsl2, qemu).
	VMType string `json:"vm_type,omitempty"`
	CPUs   int    `json:"cpus,omitempty"`
	Memory string `json:"memory,omitempty"`
	Disk   string `json:"disk,omitempty"`
	// Limactl is the limactl binary. Defaults to the one on PATH.
	Limactl string `json:"limactl,omitempty"`
	// StartTimeout bounds a boot or restart.
	StartTimeout time.Duration `json:"start_timeout,omitempty"`
	// UpstreamProxy, when set, is where the egress proxy sends allowed
	// traffic instead of dialing directly (a corporate proxy, for example).
	UpstreamProxy string `json:"upstream_proxy,omitempty"`
	// AllowPrivate lets allowed hosts resolve to private or loopback
	// addresses. Off by default, so an allowlisted name cannot be pointed at
	// the host's own services or the LAN.
	AllowPrivate bool `json:"allow_private,omitempty"`
	// ExtraCACerts are PEM certificates the guest trusts in addition to its
	// defaults, for networks that need them. Never a MITM CA of ours.
	ExtraCACerts []string `json:"extra_ca_certs,omitempty"`
}

// WSL gives all its distributions one network, so Airlock's block on outbound
// traffic would also cut off the user's others. It can start Windows programs
// too, which no firewall in the guest stops.
var errWSL = errors.New("airlock: Airlock does not run on Windows yet, because WSL cannot isolate its network")

var instanceName = regexp.MustCompile(`^[a-z][a-z0-9-]{0,30}$`)

// envKey allows conventional variable names only, so nothing odd reaches a
// shell in the guest.
var envKey = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

// Reserved names are set by the guest itself and cannot be overridden.
var reservedEnv = map[string]bool{
	"HTTP_PROXY": true, "HTTPS_PROXY": true, "http_proxy": true, "https_proxy": true,
	"NO_PROXY": true, "no_proxy": true, "ALL_PROXY": true, "all_proxy": true,
	"HOME": true, "USER": true, "PATH": true, "LD_PRELOAD": true, "LD_LIBRARY_PATH": true,
}

// Normalize fills defaults and checks the config.
func (c *Config) Normalize() error {
	if c.Name == "" {
		c.Name = "airlock"
	}
	if !instanceName.MatchString(c.Name) {
		return fmt.Errorf("airlock: instance name %q must be lowercase letters, digits and dashes", c.Name)
	}
	if c.Workspace == "" {
		return errors.New("airlock: config needs a workspace")
	}
	ws, err := filepath.Abs(c.Workspace)
	if err != nil {
		return err
	}
	if resolved, err := filepath.EvalSymlinks(ws); err == nil {
		ws = resolved
	}
	info, err := os.Stat(ws)
	if err != nil {
		return fmt.Errorf("airlock: workspace: %w", err)
	}
	if !info.IsDir() {
		return fmt.Errorf("airlock: workspace %s is not a folder", ws)
	}
	if err := refuseBroadMount(ws, false); err != nil {
		return err
	}
	if err := c.refuseSecretMount(ws); err != nil {
		return err
	}
	c.Workspace = ws
	for k := range c.Env {
		if !envKey.MatchString(k) {
			return fmt.Errorf("airlock: env key %q is not a plain variable name", k)
		}
		if reservedEnv[k] {
			return fmt.Errorf("airlock: env key %s is set by the VM and cannot be passed", k)
		}
	}
	for _, h := range c.AllowedHosts {
		if _, err := parseAllowRule(h); err != nil {
			return err
		}
	}
	if c.StateDir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		c.StateDir = filepath.Join(home, ".vera", "airlock")
	}
	if c.VMType == "" {
		c.VMType = DefaultVMType(runtime.GOOS)
	}
	if c.CPUs == 0 {
		c.CPUs = 2
	}
	if c.Memory == "" {
		c.Memory = "1GiB"
	}
	if c.Disk == "" {
		c.Disk = "8GiB"
	}
	if c.Limactl == "" {
		c.Limactl = "limactl"
	}
	if c.StartTimeout == 0 {
		c.StartTimeout = 10 * time.Minute
	}
	return nil
}

// DefaultVMType is vz on a Mac, wsl2 on Windows and qemu on Linux.
func DefaultVMType(goos string) string {
	switch goos {
	case "darwin":
		return "vz"
	case "windows":
		return "wsl2"
	}
	return "qemu"
}

// refuseBroadMount stops a workspace or lend that would hand the VM a whole
// home folder or the filesystem root. Well-known private folders are refused
// too unless the person lends one on purpose (private=true).
func refuseBroadMount(path string, private bool) error {
	clean := filepath.Clean(path)
	if clean == string(filepath.Separator) || filepath.Dir(clean) == clean {
		return fmt.Errorf("airlock: refusing to mount the filesystem root")
	}
	home, err := os.UserHomeDir()
	if err == nil {
		home = filepath.Clean(home)
		if resolved, err := filepath.EvalSymlinks(home); err == nil {
			home = resolved
		}
		if clean == home || strings.HasPrefix(home, clean+string(filepath.Separator)) {
			return fmt.Errorf("airlock: refusing to mount %s, which holds your home folder", clean)
		}
		if private {
			return nil
		}
		for _, name := range PrivateHomeEntries {
			p := filepath.Join(home, name)
			if clean == p || strings.HasPrefix(clean, p+string(filepath.Separator)) {
				return fmt.Errorf("airlock: refusing to mount %s, a private folder", clean)
			}
		}
	}
	return nil
}

// PrivateHomeEntries are home entries a workspace or lend never covers unless
// the person asks for that exact folder.
var PrivateHomeEntries = []string{
	".ssh", ".gnupg", ".aws", ".azure", ".config", ".lima", ".kube", ".docker",
	"Library", "AppData", ".zshrc", ".bashrc", ".bash_profile", ".profile",
	".netrc", ".npmrc", ".pypirc", ".git-credentials",
}

// Paths inside the state folder.
func (c *Config) limaHome() string    { return filepath.Join(c.StateDir, "lima") }
func (c *Config) runDir() string      { return filepath.Join(c.StateDir, "run") }
func (c *Config) ProxySocket() string { return filepath.Join(c.runDir(), c.Name+".proxy.sock") }
func (c *Config) servingFile() string { return filepath.Join(c.runDir(), c.Name+".serving.json") }
func (c *Config) LeaseDir() string    { return filepath.Join(c.runDir(), c.Name+".leases") }
func (c *Config) lendRecord() string  { return filepath.Join(c.StateDir, c.Name+".lends.json") }
func (c *Config) protectedRecord() string {
	return filepath.Join(c.StateDir, c.Name+".protected.json")
}
func (c *Config) instanceDir() string { return filepath.Join(c.limaHome(), c.Name) }
