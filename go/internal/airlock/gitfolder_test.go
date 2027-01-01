package airlock

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func (f fakeVM) recordedGitFolders(t *testing.T) []string {
	t.Helper()
	cfg := f.cfg
	cfg.Name = "airlock"
	data, err := os.ReadFile(cfg.protectedRecord())
	if err != nil {
		return nil
	}
	var ids []string
	if err := json.Unmarshal(data, &ids); err != nil {
		t.Fatal(err)
	}
	return ids
}

func (f fakeVM) mountsAs(t *testing.T, options string) {
	t.Helper()
	if err := os.WriteFile(f.limaFile("findmnt"), []byte(options), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestStartRecordsTheGitFolderItHolds(t *testing.T) {
	f := newFakeVM(t)
	f.mountsAs(t, "ro,relatime")
	folder := mkdir(t, filepath.Join(f.cfg.Workspace, ".git"))
	vm, err := Start(context.Background(), f.cfg, f.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer vm.Close()
	id, ok := fileID(folder)
	if got := f.recordedGitFolders(t); !ok || !slices.Equal(got, []string{id}) {
		t.Errorf("recorded %v, want %s", got, id)
	}
}

func TestStartNeedsTheGitFolderReadOnly(t *testing.T) {
	f := newFakeVM(t)
	f.mountsAs(t, "rw,relatime")
	mkdir(t, filepath.Join(f.cfg.Workspace, ".git"))
	if _, err := Start(context.Background(), f.cfg, f.opts); err == nil {
		t.Fatal("started with a writable .git")
	}
	if got := f.recordedGitFolders(t); len(got) != 0 {
		t.Errorf("recorded %v", got)
	}
}

func TestAGitFolderMadeAfterStartIsNotRecorded(t *testing.T) {
	f := newFakeVM(t)
	f.mountsAs(t, "ro,relatime")
	vm, err := Start(context.Background(), f.cfg, f.opts)
	if err != nil {
		t.Fatal(err)
	}
	defer vm.Close()
	mkdir(t, filepath.Join(f.cfg.Workspace, ".git"))
	// The running machine is reused, so nothing new is mounted.
	if err := vm.convergeAndCheck(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := f.recordedGitFolders(t); len(got) != 0 {
		t.Errorf("recorded %v", got)
	}
}
