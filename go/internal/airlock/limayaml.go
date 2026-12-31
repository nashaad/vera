package airlock

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"strings"
)

// Lend is one host folder lent into the VM.
type Lend struct {
	ID        string `json:"id"`
	HostPath  string `json:"host_path"`
	GuestPath string `json:"guest_path"`
	ReadOnly  bool   `json:"read_only"`
	// ExpiresAt is a Unix time in milliseconds; 0 means it lasts until removed.
	ExpiresAt int64 `json:"expires_at,omitempty"`
}

// GuestBinDir is where the host's folder of guest binaries is mounted,
// read-only, so a Vera upgrade updates the guest side too.
const GuestBinDir = "/opt/airlock"

// GuestBinaryName is the guest binary's file name (shim and relay) for a guest architecture.
func GuestBinaryName(goarch string) string {
	return "vera-airlock-guest-linux-" + goarch
}

//go:embed airlock.yaml
var airlockYAML []byte

// AirlockYAML is the instance template: Lima's stock Ubuntu image plus the
// provision script. It is the same for every instance.
func AirlockYAML() []byte { return airlockYAML }

// limaSet is the yq expression that applies one instance's values on top of
// airlock.yaml, for limactl create --set and limactl edit --set.
func limaSet(c *Config, guestBin string, lends []Lend, guards []guard) string {
	mounts := []map[string]any{
		{"location": c.Workspace, "mountPoint": GuestWorkspace, "writable": true},
		{"location": guestBin, "mountPoint": GuestBinDir, "writable": false},
	}
	for _, l := range lends {
		mounts = append(mounts, map[string]any{
			"location": l.HostPath, "mountPoint": l.GuestPath, "writable": !l.ReadOnly,
		})
	}
	arch := guestArch()
	sets := []string{
		".vmType = " + js(c.VMType),
		".arch = " + js(arch),
		".cpus = " + js(c.CPUs),
		".memory = " + js(c.Memory),
		".disk = " + js(c.Disk),
		".mounts = " + js(mounts),
		".portForwards[0].hostSocket = " + js(c.ProxySocket()),
		".user.uid = " + js(limaUID(toolUID())),
		".param.TOOL_UID = " + js(fmt.Sprint(toolUID())),
		".param.GUEST_BIN = " + js(GuestBinDir+"/"+GuestBinaryName(goArchFor(arch))),
		".param.GUARDS = " + js(encodeGuards(guards)),
	}
	switch c.VMType {
	case "vz":
		// The guest cannot reach the Mac's loopback, where the page server listens.
		sets = append(sets, `.mountType = "virtiofs"`, ".networkOpts.hostLoopback = false")
	case "qemu":
		sets = append(sets, `.mountType = "9p"`)
	case "wsl2":
		// WSL takes a root filesystem tarball: Ubuntu's own WSL image.
		// Untested until a Windows run.
		sets = append(sets, `.mountType = "wsl2"`, ".images = "+js([]map[string]string{{
			"location": wslImages[arch], "arch": arch,
		}}))
	}
	if len(c.ExtraCACerts) > 0 {
		sets = append(sets, ".caCerts.certs = "+js(c.ExtraCACerts))
	}
	return strings.Join(sets, " | ")
}

var wslImages = map[string]string{
	"x86_64":  "https://cloud-images.ubuntu.com/wsl/releases/24.04/current/ubuntu-noble-wsl-amd64-24.04lts.rootfs.tar.gz",
	"aarch64": "https://cloud-images.ubuntu.com/wsl/releases/24.04/current/ubuntu-noble-wsl-arm64-24.04lts.rootfs.tar.gz",
}

// js renders a value as JSON, which yq reads as a literal.
func js(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// toolUID is the host user's uid, which the tool user takes in the guest.
func toolUID() int {
	if uid := os.Getuid(); uid > 0 {
		return uid
	}
	return 1000
}

// limaUID keeps Lima's user clear of the tool user's uid.
func limaUID(tool int) int {
	if tool == 1500 {
		return 1501
	}
	return 1500
}

func guestArch() string {
	if runtime.GOARCH == "arm64" {
		return "aarch64"
	}
	return "x86_64"
}

func goArchFor(limaArch string) string {
	if limaArch == "aarch64" {
		return "arm64"
	}
	return "amd64"
}
