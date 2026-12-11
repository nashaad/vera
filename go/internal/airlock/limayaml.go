package airlock

import (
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
// read-only, so a Vera upgrade updates the guest agent without a re-bake.
const GuestBinDir = "/opt/airlock"

// GuestBinaryName is the guest agent's file name for a guest architecture.
func GuestBinaryName(goarch string) string {
	return "vera-airlock-guest-linux-" + goarch
}

// LimaYAML renders the instance config. JSON is valid YAML, and marshalling
// keeps every host path and script safely quoted.
func LimaYAML(c *Config, guestBin string, lends []Lend) ([]byte, error) {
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
	doc := map[string]any{
		"vmType": c.VMType,
		"os":     "Linux",
		"arch":   arch,
		"cpus":   c.CPUs,
		"memory": c.Memory,
		"disk":   c.Disk,
		"mounts": mounts,
		"containerd": map[string]any{
			"system": false, "user": false,
		},
		"ssh": map[string]any{
			"loadDotSSHPubKeys": false,
			"forwardAgent":      false,
			"forwardX11":        false,
			"forwardX11Trusted": false,
		},
		// Never hand the host's proxy settings to the guest.
		"propagateProxyEnv": false,
		"upgradePackages":   false,
		"video":             map[string]any{"display": "none"},
		// Lima's own user moves off the host's uid, so the tool user can take
		// it: shared folders then belong to the tool user inside the guest.
		"user":         map[string]any{"name": "lima", "uid": limaUID(toolUID())},
		"portForwards": portForwards(c),
		"provision": []map[string]any{
			{"mode": "system", "script": bootScript(c, arch)},
		},
		"probes": []map[string]any{{
			"description": "airlock exec server",
			"script": "#!/bin/sh\nfor i in $(seq 1 120); do [ -S " + GuestExecSocket +
				" ] && exit 0; sleep 1; done\nexit 1\n",
			"hint": "see /var/log/cloud-init-output.log and journalctl -u airlock-exec",
		}},
	}
	if c.Image != "" {
		doc["images"] = []map[string]any{{"location": c.Image, "arch": arch}}
	}
	switch c.VMType {
	case "vz":
		doc["mountType"] = "virtiofs"
		// The guest cannot reach the Mac's loopback, where Annex listens.
		doc["networkOpts"] = map[string]any{"hostLoopback": false}
	case "qemu":
		doc["mountType"] = "9p"
	}
	if len(c.ExtraCACerts) > 0 {
		doc["caCerts"] = map[string]any{"certs": c.ExtraCACerts}
	}
	return json.MarshalIndent(doc, "", "  ")
}

func portForwards(c *Config) []map[string]any {
	return []map[string]any{
		// Host -> guest: the exec socket.
		{"guestSocket": GuestExecSocket, "hostSocket": c.ExecSocket()},
		// Guest -> host: the egress proxy. The guest's only way out.
		{"guestSocket": GuestProxySocket, "hostSocket": c.ProxySocket(), "reverse": true},
		// No automatic forwarding of guest listeners to the host, on any
		// address or protocol. Explicit forwards can be added above.
		{"guestIP": "127.0.0.1", "guestPortRange": []int{1, 65535}, "proto": "any", "ignore": true},
		{"guestIP": "0.0.0.0", "guestIPMustBeZero": false, "guestPortRange": []int{1, 65535}, "proto": "any", "ignore": true},
	}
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

// bootScript runs as root on every boot, after mounts. A baked image already
// has the tool user and packages; the script re-asserts everything that
// matters for isolation, so a stale or tampered disk is corrected each boot.
func bootScript(c *Config, arch string) string {
	bin := GuestBinDir + "/" + GuestBinaryName(goArchFor(arch))
	var b strings.Builder
	b.WriteString("#!/bin/bash\nset -eu -o pipefail\n")
	fmt.Fprintf(&b, "TOOL=%s\nTOOL_UID=%d\nBIN=%s\n", ToolUser, toolUID(), bin)
	b.WriteString(bootScriptBody)
	return b.String()
}

const bootScriptBody = `
LIMA_USER="${LIMA_CIDATA_USER:-$(getent passwd 1000 | cut -d: -f1)}"

# 1. The tool user: unprivileged, no sudo, and the host user's uid, so files
#    in shared folders are its own on every mount type.
OWNER="$(getent passwd "$TOOL_UID" | cut -d: -f1 || true)"
if [ -n "$OWNER" ] && [ "$OWNER" != "$TOOL" ]; then
  echo "airlock: uid $TOOL_UID belongs to $OWNER in this image; the tool user needs it" >&2
  exit 1
fi
if ! id -u "$TOOL" >/dev/null 2>&1; then
  useradd -m -u "$TOOL_UID" -s /bin/bash "$TOOL"
elif [ "$(id -u "$TOOL")" != "$TOOL_UID" ]; then
  systemctl stop airlock-exec >/dev/null 2>&1 || true
  usermod -u "$TOOL_UID" "$TOOL"
fi
for g in sudo wheel admin adm docker lxd; do
  gpasswd -d "$TOOL" "$g" >/dev/null 2>&1 || true
done
rm -f /etc/sudoers.d/*"$TOOL"* 2>/dev/null || true
passwd -l "$TOOL" >/dev/null 2>&1 || true

# 2. Workspace git hooks and config are read-only for the tool user.
for p in /work/.git/config /work/.git/hooks; do
  if [ -e "$p" ] && ! mountpoint -q "$p"; then
    mount --bind "$p" "$p"
    mount -o remount,bind,ro "$p"
  fi
done

# 3. Egress: the tool user reaches loopback only, where the relay to the host
#    proxy listens. Everything else from that user is refused.
if ! command -v iptables >/dev/null 2>&1; then
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q iptables >/dev/null
fi
for ipt in iptables ip6tables; do
  $ipt -w -N AIRLOCK 2>/dev/null || $ipt -w -F AIRLOCK
  $ipt -w -C OUTPUT -j AIRLOCK 2>/dev/null || $ipt -w -I OUTPUT 1 -j AIRLOCK
  $ipt -w -A AIRLOCK -o lo -m owner --uid-owner "$TOOL" -j ACCEPT
  $ipt -w -A AIRLOCK -m owner --uid-owner "$TOOL" -j REJECT
done

# 4. The relay (root, passes bytes only) and the exec server (tool user).
LIMA_HOME_DIR="$(getent passwd "$LIMA_USER" | cut -d: -f6)"
cat >/etc/systemd/system/airlock-relay.service <<UNIT
[Unit]
Description=Airlock egress relay to the host proxy
After=network.target
[Service]
ExecStart=$BIN relay --listen 127.0.0.1:3128 --socket $LIMA_HOME_DIR/airlock-proxy.sock --watch 10s --misses 12
Restart=always
RestartSec=1
[Install]
WantedBy=multi-user.target
UNIT
cat >/etc/systemd/system/airlock-exec.service <<UNIT
[Unit]
Description=Airlock exec server
After=local-fs.target
[Service]
User=$TOOL
Group=$TOOL
RuntimeDirectory=airlock
RuntimeDirectoryMode=0755
ExecStart=$BIN serve --socket /run/airlock/exec.sock --cwd /work
Restart=always
RestartSec=1
NoNewPrivileges=yes
KillMode=control-group
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable airlock-relay airlock-exec >/dev/null 2>&1
systemctl restart airlock-relay airlock-exec
`
