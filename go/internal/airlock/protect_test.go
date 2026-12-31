//go:build unix

package airlock

import (
	"context"
	"encoding/base64"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func mkdir(t *testing.T, path string) string {
	t.Helper()
	if err := os.MkdirAll(path, 0o700); err != nil {
		t.Fatal(err)
	}
	return path
}

func symlink(t *testing.T, target, link string) {
	t.Helper()
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
}

// isolateGitConfig keeps the machine's own git settings out of a test.
func isolateGitConfig(t *testing.T) string {
	t.Helper()
	global := filepath.Join(t.TempDir(), "gitconfig")
	if err := os.WriteFile(global, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_CONFIG_GLOBAL", global)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	return global
}

func newRepo(t *testing.T, hooks string) string {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	repo := mkdir(t, filepath.Join(root, "work"))
	run(t, repo, "git", "init", "-q")
	if hooks != "" {
		run(t, repo, "git", "config", "core.hooksPath", hooks)
	}
	return repo
}

func run(t *testing.T, dir, name string, args ...string) string {
	t.Helper()
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%s: %v\n%s", name, err, out)
	}
	return string(out)
}

func TestSecretPathsAreNeverMounted(t *testing.T) {
	root := t.TempDir()
	project := mkdir(t, filepath.Join(root, "project"))
	home := mkdir(t, filepath.Join(project, "state", "home"))
	inside := mkdir(t, filepath.Join(home, "machine"))
	other := mkdir(t, filepath.Join(root, "other"))
	symlink(t, project, filepath.Join(root, "alias"))
	for _, workspace := range []string{project, home, inside, filepath.Join(root, "alias"), root} {
		c := Config{Workspace: workspace, SecretPaths: []string{home}}
		if err := c.Normalize(); err == nil || !strings.Contains(err.Error(), "Vera") {
			t.Errorf("workspace %s must be refused, got %v", workspace, err)
		}
	}
	c := Config{Workspace: other, SecretPaths: []string{home}}
	if err := c.Normalize(); err != nil {
		t.Errorf("a folder apart from the home is fine: %v", err)
	}
	// A secret file that links elsewhere takes that folder with it.
	dotfiles := mkdir(t, filepath.Join(root, "dotfiles"))
	if err := os.WriteFile(filepath.Join(dotfiles, "env"), []byte("A=b"), 0o600); err != nil {
		t.Fatal(err)
	}
	symlink(t, filepath.Join(dotfiles, "env"), filepath.Join(inside, "env"))
	c = Config{Workspace: dotfiles, SecretPaths: []string{filepath.Join(inside, "env")}}
	if err := c.Normalize(); err == nil {
		t.Error("the folder a secret file links into must be refused")
	}
}

func TestSecretPathsAreNeverLent(t *testing.T) {
	f := newFakeVM(t)
	root := t.TempDir()
	home := mkdir(t, filepath.Join(root, "lent", "home"))
	recorded := []Lend{{ID: "old", HostPath: filepath.Join(root, "lent"), GuestPath: "/lend/old"}}
	mkdir(t, f.cfg.StateDir)
	if err := saveLends(filepath.Join(f.cfg.StateDir, "airlock.lends.json"), recorded); err != nil {
		t.Fatal(err)
	}
	f.cfg.SecretPaths = []string{home}
	vm, err := Start(context.Background(), f.cfg, f.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer vm.Close()
	if len(vm.Lends()) != 0 {
		t.Error("a recorded lend that holds the home must be dropped")
	}
	for _, dir := range []string{home, filepath.Dir(home)} {
		if _, err := vm.Lend(context.Background(), dir, LendOptions{Private: true}); err == nil {
			t.Errorf("lending %s must be refused", dir)
		}
	}
}

func TestHookGuards(t *testing.T) {
	isolateGitConfig(t)
	repo := newRepo(t, "tools/hooks")
	mkdir(t, filepath.Join(repo, "tools", "hooks"))
	guards, err := hookGuards(repo, nil)
	want := []guard{{"/work/tools", false}, {"/work/tools/hooks", true}}
	if err != nil || !slices.Equal(guards, want) {
		t.Errorf("guards = %v %v", guards, err)
	}
	encoded, err := base64.StdEncoding.DecodeString(encodeGuards(guards))
	if err != nil || string(encoded) != "pin /work/tools\nro /work/tools/hooks\n" {
		t.Errorf("encoded = %q %v", encoded, err)
	}
}

func TestHookGuardsFromGlobalConfigAndLends(t *testing.T) {
	global := isolateGitConfig(t)
	repo := newRepo(t, "")
	lent := mkdir(t, filepath.Join(filepath.Dir(repo), "lent"))
	hooks := mkdir(t, filepath.Join(lent, "hooks"))
	run(t, repo, "git", "config", "--file", global, "core.hooksPath", hooks)
	lends := []Lend{{HostPath: lent, GuestPath: "/lend/lent-1"}}
	guards, err := hookGuards(repo, lends)
	if err != nil || !slices.Equal(guards, []guard{{"/lend/lent-1/hooks", true}}) {
		t.Errorf("guards = %v %v", guards, err)
	}
	lends[0].ReadOnly = true
	if guards, err := hookGuards(repo, lends); err != nil || len(guards) != 0 {
		t.Errorf("a read-only lend needs no guard: %v %v", guards, err)
	}
}

func TestHookGuardsUseTheStoredSpelling(t *testing.T) {
	isolateGitConfig(t)
	repo := newRepo(t, "HOOKS")
	mkdir(t, filepath.Join(repo, "hooks"))
	if _, err := os.Stat(filepath.Join(repo, "HOOKS")); err != nil {
		t.Skip("this filesystem tells letter case apart")
	}
	guards, err := hookGuards(repo, nil)
	if err != nil || !slices.Equal(guards, []guard{{"/work/hooks", true}}) {
		t.Errorf("guards = %v %v", guards, err)
	}
}

func TestHooksThatNeedNoGuard(t *testing.T) {
	isolateGitConfig(t)
	for _, value := range []string{"", ".git/custom", "../elsewhere", "/nonexistent/hooks"} {
		guards, err := hookGuards(newRepo(t, value), nil)
		if err != nil || len(guards) != 0 {
			t.Errorf("hooksPath %q: %v %v", value, guards, err)
		}
	}
}

func TestHooksThatCannotBeProtected(t *testing.T) {
	isolateGitConfig(t)
	cases := map[string]struct {
		value string
		setUp func(repo string)
	}{
		"missing folder":     {".githooks", func(string) {}},
		"the workspace":      {".", func(string) {}},
		"a link in the repo": {".githooks", func(repo string) { symlink(t, mkdir(t, filepath.Join(repo, "real")), filepath.Join(repo, ".githooks")) }},
		"a link to outside":  {".githooks", func(repo string) { symlink(t, t.TempDir(), filepath.Join(repo, ".githooks")) }},
		"a hook that is a link": {".githooks", func(repo string) {
			symlink(t, "../script", filepath.Join(mkdir(t, filepath.Join(repo, ".githooks")), "pre-commit"))
		}},
	}
	for name, c := range cases {
		repo := newRepo(t, c.value)
		c.setUp(repo)
		if _, err := hookGuards(repo, nil); err == nil || !strings.Contains(err.Error(), "core.hooksPath") {
			t.Errorf("%s: hookGuards = %v", name, err)
		}
	}
}

func TestReadingHooksPathRunsNothing(t *testing.T) {
	isolateGitConfig(t)
	repo := newRepo(t, "hooks")
	mkdir(t, filepath.Join(repo, "hooks"))
	marker := filepath.Join(filepath.Dir(repo), "ran")
	for _, key := range []string{"core.fsmonitor", "core.pager", "core.sshCommand", "alias.config", "alias.rev-parse"} {
		run(t, repo, "git", "config", key, "touch "+marker)
	}
	if _, err := hookGuards(repo, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Error("reading the config ran a program it names")
	}
}

func TestStartRefusesUnprotectableHooks(t *testing.T) {
	isolateGitConfig(t)
	f := newFakeVM(t)
	f.cfg.Workspace = newRepo(t, ".githooks")
	if _, err := Start(context.Background(), f.cfg, f.opts); err == nil || !strings.Contains(err.Error(), "does not exist") {
		t.Fatalf("Start = %v", err)
	}
}

func TestStartNeedsTheHooksFolderMounted(t *testing.T) {
	isolateGitConfig(t)
	for options, ok := range map[string]bool{"ro,relatime": true, "rw,relatime": false, "": false} {
		f := newFakeVM(t)
		f.cfg.Workspace = newRepo(t, "hooks")
		mkdir(t, filepath.Join(f.cfg.Workspace, "hooks"))
		if err := os.WriteFile(f.limaFile("findmnt"), []byte(options), 0o600); err != nil {
			t.Fatal(err)
		}
		vm, err := Start(context.Background(), f.cfg, f.opts)
		if (err == nil) != ok {
			t.Errorf("mounted %q: Start = %v", options, err)
		}
		if vm != nil {
			vm.Close()
		} else if !f.wasStopped(t) {
			t.Errorf("mounted %q: the VM must be stopped", options)
		}
	}
}

// Runs the provision script's loop with mount stubbed, to check what it mounts.
func TestProvisionMountsTheGuards(t *testing.T) {
	_, after, found := strings.Cut(string(AirlockYAML()), `echo "$PARAM_GUARDS"`)
	body, _, closed := strings.Cut(after, "\n    done\n")
	if !found || !closed {
		t.Fatal("the provision script has no hooks guard")
	}
	script := "set -eu -o pipefail\nmountpoint() { return 1; }\nmount() { echo \"$*\"; }\n" +
		`echo "$PARAM_GUARDS"` + body + "\ndone\n"
	cmd := exec.Command("bash", "-c", script)
	cmd.Env = append(os.Environ(), "PARAM_GUARDS="+encodeGuards([]guard{{"/work/a b", false}, {"/work/a b/hooks", true}}))
	out, err := cmd.CombinedOutput()
	want := "--bind /work/a b /work/a b\n--bind /work/a b/hooks /work/a b/hooks\n-o remount,bind,ro /work/a b/hooks\n"
	if err != nil || string(out) != want {
		t.Errorf("mounts = %q %v", out, err)
	}
}
