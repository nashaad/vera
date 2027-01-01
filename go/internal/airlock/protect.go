package airlock

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// What the guest must not reach (Vera's secrets) or change (the Git hooks
// folder that git on the host runs programs from).

// refuseSecretMount stops a workspace or lend that holds, or sits inside, one
// of SecretPaths, by the name given or by what it links to.
func (c *Config) refuseSecretMount(mount string) error {
	for _, secret := range c.SecretPaths {
		names := []string{secret}
		if resolved, err := filepath.EvalSymlinks(secret); err == nil {
			names = append(names, resolved)
		}
		for _, name := range names {
			_, holds := pathWithin(mount, name)
			_, inside := pathWithin(name, mount)
			if holds || inside {
				return fmt.Errorf("airlock: refusing to mount %s, which holds or is inside Vera's home or secrets (%s)", mount, secret)
			}
		}
	}
	return nil
}

func dropSecretLends(c *Config, lends []Lend, log io.Writer) []Lend {
	var kept []Lend
	for _, l := range lends {
		if err := c.refuseSecretMount(l.HostPath); err != nil {
			fmt.Fprintf(log, "airlock: removing a lend: %v\n", err)
			continue
		}
		kept = append(kept, l)
	}
	return kept
}

// pathWithin reports whether path is root or below it, and the names leading
// from root to path. It compares files, so links and letter case do not matter.
func pathWithin(root, path string) ([]string, bool) {
	rootInfo, err := os.Stat(root)
	if err != nil {
		return nil, false
	}
	var names []string
	for current := filepath.Clean(path); ; current = filepath.Dir(current) {
		if info, err := os.Stat(current); err == nil && os.SameFile(info, rootInfo) {
			return names, true
		}
		if filepath.Dir(current) == current {
			return nil, false
		}
		names = append([]string{filepath.Base(current)}, names...)
	}
}

// guard is one folder the guest mounts over itself at boot. A mounted folder
// cannot be renamed or removed there; ReadOnly also stops writes into it.
type guard struct {
	GuestPath string
	ReadOnly  bool
}

// encodeGuards is the form the provision script reads: one "ro path" or
// "pin path" line each, in mount order.
func encodeGuards(guards []guard) string {
	var lines strings.Builder
	for _, g := range guards {
		how := "pin"
		if g.ReadOnly {
			how = "ro"
		}
		fmt.Fprintf(&lines, "%s %s\n", how, g.GuestPath)
	}
	return base64.StdEncoding.EncodeToString([]byte(lines.String()))
}

type writableMount struct{ host, guest string }

// hookGuards protects the folder the workspace's core.hooksPath names, when the
// guest could write to it. It returns an error when that cannot be done.
func hookGuards(workspace string, lends []Lend) ([]guard, error) {
	hooks, err := hooksPath(workspace)
	if err != nil || hooks == "" {
		return nil, err
	}
	mounts := []writableMount{{workspace, GuestWorkspace}}
	for _, l := range lends {
		if !l.ReadOnly {
			mounts = append(mounts, writableMount{l.HostPath, l.GuestPath})
		}
	}
	refuse := func(why string) error {
		return fmt.Errorf("airlock: cannot protect the Git hooks folder %s (core.hooksPath): %s", hooks, why)
	}
	if link := writableLink(hooks, mounts); link != "" {
		return nil, refuse(link + " is a link the VM could replace")
	}
	resolved, exists := resolveExisting(hooks)
	var guards []guard
	for _, mount := range mounts {
		names, inside := pathWithin(mount.host, resolved)
		if !inside || inGitFolder(mount.host, names) {
			continue
		}
		if !exists {
			return nil, refuse("it does not exist, so create it or change the setting")
		}
		if len(names) == 0 {
			return nil, refuse("it is a whole shared folder")
		}
		if link := writableHook(resolved, mounts); link != "" {
			return nil, refuse(link + " links to a file the VM could change")
		}
		guest := mount.guest
		host := mount.host
		for i, name := range names {
			name, err = nameOnDisk(host, name)
			if err != nil || strings.ContainsAny(name, "\r\n") {
				return nil, refuse("its path cannot be mounted")
			}
			host, guest = filepath.Join(host, name), guest+"/"+name
			guards = append(guards, guard{GuestPath: guest, ReadOnly: i == len(names)-1})
		}
	}
	return guards, nil
}

// inGitFolder is true below a .git folder, which is already read-only.
func inGitFolder(mount string, names []string) bool {
	if len(names) == 0 || !strings.EqualFold(names[0], ".git") {
		return false
	}
	info, err := os.Lstat(filepath.Join(mount, ".git"))
	return err == nil && info.IsDir()
}

// writableLink returns the first symlink on the way to path that sits in a
// writable mount.
func writableLink(path string, mounts []writableMount) string {
	parts := strings.Split(path, string(filepath.Separator))
	for i := 2; i <= len(parts); i++ {
		prefix := strings.Join(parts[:i], string(filepath.Separator))
		info, err := os.Lstat(prefix)
		if err != nil || info.Mode()&fs.ModeSymlink == 0 {
			continue
		}
		parent, _ := resolveExisting(strings.Join(parts[:i-1], string(filepath.Separator)) + string(filepath.Separator))
		for _, mount := range mounts {
			if _, inside := pathWithin(mount.host, parent); inside {
				return prefix
			}
		}
	}
	return ""
}

// writableHook returns a hook in folder that links to a writable file elsewhere.
func writableHook(folder string, mounts []writableMount) string {
	entries, err := os.ReadDir(folder)
	if err != nil {
		return folder
	}
	for _, entry := range entries {
		if entry.Type()&fs.ModeSymlink == 0 {
			continue
		}
		link := filepath.Join(folder, entry.Name())
		target, _ := resolveExisting(link)
		if _, protected := pathWithin(folder, target); protected {
			continue
		}
		for _, mount := range mounts {
			if names, inside := pathWithin(mount.host, target); inside && !inGitFolder(mount.host, names) {
				return link
			}
		}
	}
	return ""
}

// resolveExisting resolves the links in path. When path does not exist it
// resolves the nearest folder that does and returns false.
func resolveExisting(path string) (string, bool) {
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		return resolved, true
	}
	clean := filepath.Clean(path)
	if filepath.Dir(clean) == clean {
		return clean, false
	}
	if target, err := os.Readlink(clean); err == nil {
		if !filepath.IsAbs(target) {
			target = filepath.Join(filepath.Dir(clean), target)
		}
		resolved, _ := resolveExisting(target)
		return resolved, false
	}
	parent, _ := resolveExisting(filepath.Dir(clean))
	return filepath.Join(parent, filepath.Base(clean)), false
}

// nameOnDisk is the stored spelling of name in folder. A mount covers only the
// spelling it was made with.
func nameOnDisk(folder, name string) (string, error) {
	want, err := os.Lstat(filepath.Join(folder, name))
	if err != nil {
		return "", err
	}
	entries, err := os.ReadDir(folder)
	if err != nil {
		return "", err
	}
	for _, entry := range entries {
		if entry.Name() == name {
			return name, nil
		}
	}
	for _, entry := range entries {
		if info, err := entry.Info(); err == nil && os.SameFile(info, want) {
			return entry.Name(), nil
		}
	}
	return "", fmt.Errorf("%s is not listed in %s", name, folder)
}

// hooksPath is the folder core.hooksPath names for the workspace, at any config
// level, or "" when it is not set. Reading config runs nothing.
func hooksPath(workspace string) (string, error) {
	value, err := gitOutput(workspace, "config", "--type=path", "-z", "--get", "core.hooksPath")
	var exit *exec.ExitError
	switch {
	case errors.As(err, &exit) && exit.ExitCode() == 1:
		return "", nil
	case errors.Is(err, exec.ErrNotFound):
		return "", nil
	case err != nil:
		return "", fmt.Errorf("airlock: cannot read core.hooksPath: %w", err)
	}
	value = strings.TrimSuffix(value, "\x00")
	if value == "" || filepath.IsAbs(value) {
		return value, nil
	}
	// git takes a relative path from the top of the working tree.
	top := workspace
	if out, err := gitOutput(workspace, "rev-parse", "--show-toplevel"); err == nil {
		top = strings.TrimSuffix(out, "\n")
	}
	// Not cleaned: ".." after a link means something else than it looks like.
	return top + string(filepath.Separator) + value, nil
}

func gitOutput(folder string, args ...string) (string, error) {
	cmd := exec.Command("git", append([]string{"-C", folder}, args...)...)
	for _, kv := range os.Environ() {
		// These point git at another repository or a single config file.
		switch name, _, _ := strings.Cut(kv, "="); name {
		case "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_CONFIG":
		default:
			cmd.Env = append(cmd.Env, kv)
		}
	}
	var out, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &stderr
	if err := cmd.Run(); err != nil {
		if said := strings.TrimSpace(stderr.String()); said != "" {
			return "", fmt.Errorf("git: %s: %w", said, err)
		}
		return "", err
	}
	return out.String(), nil
}
