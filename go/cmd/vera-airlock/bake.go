package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

// bakeScript runs once, as root, while baking. Everything slow (packages, the
// tool user) happens here, so a normal boot only re-asserts isolation.
const bakeScript = `#!/bin/bash
set -eux -o pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q --no-install-recommends \
  iptables git ripgrep ca-certificates curl jq less procps file xz-utils unzip python3
id -u vera >/dev/null 2>&1 || useradd -m -u 1001 -s /bin/bash vera
passwd -l vera
# Nothing for the tool user in sudoers, now or later.
rm -f /etc/sudoers.d/*vera* || true
# Leave no machine identity or caches in the image.
apt-get clean
rm -rf /var/lib/apt/lists/* /var/log/*.log /var/log/journal/* /tmp/* /var/tmp/*
truncate -s 0 /etc/machine-id
touch /etc/airlock-baked
`

// bake builds the ready guest image: boot the base image once with network,
// install packages and the tool user, stop, and flatten the disk to qcow2.
// Runs on Linux (CI) with QEMU; the result boots on vz, QEMU and, converted,
// on wsl2.
func bake(args []string) int {
	fs := flag.NewFlagSet("bake", flag.ExitOnError)
	base := fs.String("base", "", "base cloud image (path or URL)")
	out := fs.String("out", "", "output qcow2 path")
	limactl := fs.String("limactl", "limactl", "limactl binary")
	qemuImg := fs.String("qemu-img", "qemu-img", "qemu-img binary")
	keep := fs.Bool("keep", false, "keep the bake instance for inspection")
	_ = fs.Parse(args)
	if *base == "" || *out == "" {
		fmt.Fprintln(os.Stderr, "vera-airlock bake: needs --base and --out")
		return 2
	}
	home, err := os.MkdirTemp("", "airlock-bake-")
	if err != nil {
		fmt.Fprintln(os.Stderr, "vera-airlock bake:", err)
		return 1
	}
	if !*keep {
		defer os.RemoveAll(home)
	}
	arch := "x86_64"
	if runtime.GOARCH == "arm64" {
		arch = "aarch64"
	}
	doc := map[string]any{
		"vmType":            "qemu",
		"arch":              arch,
		"images":            []map[string]any{{"location": *base, "arch": arch}},
		"cpus":              2,
		"memory":            "2GiB",
		"disk":              "8GiB",
		"mounts":            []any{},
		"containerd":        map[string]any{"system": false, "user": false},
		"ssh":               map[string]any{"loadDotSSHPubKeys": false, "forwardAgent": false},
		"propagateProxyEnv": true, // the bake may need the build machine's proxy
		"upgradePackages":   false,
		"portForwards":      []map[string]any{{"guestIP": "127.0.0.1", "guestPortRange": []int{1, 65535}, "proto": "any", "ignore": true}},
		"provision":         []map[string]any{{"mode": "system", "script": bakeScript}},
	}
	if _, err := os.Stat("/dev/kvm"); err != nil && runtime.GOOS == "linux" {
		doc["cpuType"] = map[string]any{"x86_64": "max", "aarch64": "max"}
	}
	yaml, _ := json.MarshalIndent(doc, "", "  ")
	yamlPath := filepath.Join(home, "bake.yaml")
	if err := os.WriteFile(yamlPath, yaml, 0o600); err != nil {
		fmt.Fprintln(os.Stderr, "vera-airlock bake:", err)
		return 1
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Minute)
	defer cancel()
	run := func(name string, args ...string) error {
		cmd := exec.CommandContext(ctx, name, args...)
		cmd.Env = append(os.Environ(), "LIMA_HOME="+filepath.Join(home, "lima"))
		cmd.Stdout = os.Stderr
		cmd.Stderr = os.Stderr
		return cmd.Run()
	}
	steps := []struct {
		what string
		fn   func() error
	}{
		{"create", func() error { return run(*limactl, "create", "--tty=false", "--name=bake", yamlPath) }},
		{"start", func() error { return run(*limactl, "start", "--tty=false", "--timeout=60m", "bake") }},
		{"check", func() error {
			return run(*limactl, "shell", "bake", "--", "test", "-f", "/etc/airlock-baked")
		}},
		{"stop", func() error { return run(*limactl, "stop", "bake") }},
		{"flatten", func() error {
			disk := filepath.Join(home, "lima", "bake", "diffdisk")
			return run(*qemuImg, "convert", "-c", "-O", "qcow2", disk, *out)
		}},
	}
	for _, s := range steps {
		fmt.Fprintf(os.Stderr, "airlock bake: %s\n", s.what)
		if err := s.fn(); err != nil {
			fmt.Fprintf(os.Stderr, "vera-airlock bake: %s: %v\n", s.what, err)
			return 1
		}
	}
	if !*keep {
		_ = run(*limactl, "delete", "--force", "bake")
	}
	fmt.Println(*out)
	return 0
}
