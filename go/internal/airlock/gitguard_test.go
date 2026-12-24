//go:build linux

package airlock

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Runs the guard from the provision script in a private mount namespace, then
// tries each way a guest could make git on the host run a program.
func TestGuestCannotChangeGitFolder(t *testing.T) {
	if os.Getuid() != 0 || exec.Command("unshare", "-m", "true").Run() != nil {
		t.Skip("needs root and mount namespaces")
	}
	root := t.TempDir()
	repo := filepath.Join(root, "work")
	run(t, root, "git", "init", "-q", "work")
	if err := os.RemoveAll(filepath.Join(repo, ".git", "hooks")); err != nil {
		t.Fatal(err)
	}
	guard := gitGuard(t)
	guard = strings.ReplaceAll(guard, "/work/", repo+"/")
	guard = strings.ReplaceAll(guard, "/lend/", root+"/lend/")

	for name, attack := range map[string]string{
		"add a hook":          "mkdir -p .git/hooks && echo crow > .git/hooks/pre-commit",
		"change the settings": "echo crow >> .git/config",
		"redirect the folder": "echo ../crow > .git/commondir",
		"swap the folder":     "mv .git .git-old",
	} {
		script := "set -eu\n" + guard + "\ncd " + repo + "\ngit status --short\n" +
			"if (" + attack + ") 2>/dev/null; then echo broke through; fi"
		out := run(t, root, "unshare", "-m", "bash", "-c", script)
		if strings.Contains(out, "broke through") {
			t.Errorf("the guest could %s", name)
		}
	}
}

func gitGuard(t *testing.T) string {
	t.Helper()
	_, after, found := strings.Cut(string(AirlockYAML()), "for p in /work/.git")
	body, _, closed := strings.Cut(after, "\n    done\n")
	if !found || !closed {
		t.Fatal("the provision script has no git guard")
	}
	return "for p in /work/.git" + body + "\ndone\n"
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
