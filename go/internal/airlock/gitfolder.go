package airlock

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
)

// The .git at the top of each writable mount is read-only in the VM from boot.
// The host reads the record to know which ones: src/airlock/vm-writable.ts.

type gitFolder struct{ guestPath, id string }

// fileID names a file by device and inode, as src/airlock/vm-writable.ts does.
func fileID(path string) (string, bool) {
	info, err := os.Lstat(path)
	if err != nil || info.Mode()&fs.ModeSymlink != 0 {
		return "", false
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return "", false
	}
	return fmt.Sprintf("%d:%d", stat.Dev, stat.Ino), true
}

// expectGitFolders notes the .git entries present before a boot, which is when
// they get mounted, and drops the record of the last one.
func (vm *VM) expectGitFolders() error {
	if err := os.Remove(vm.cfg.protectedRecord()); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	mounts := []writableMount{{vm.cfg.Workspace, GuestWorkspace}}
	for _, l := range vm.lends {
		if !l.ReadOnly {
			mounts = append(mounts, writableMount{l.HostPath, l.GuestPath})
		}
	}
	vm.booting = []gitFolder{}
	for _, mount := range mounts {
		if id, ok := fileID(filepath.Join(mount.host, ".git")); ok {
			vm.booting = append(vm.booting, gitFolder{mount.guest + "/.git", id})
		}
	}
	return nil
}

// recordGitFolders writes what a checked boot holds. A reused VM keeps the
// record from the boot that mounted it.
func (vm *VM) recordGitFolders() error {
	if vm.booting == nil {
		return nil
	}
	ids := []string{}
	for _, folder := range vm.booting {
		ids = append(ids, folder.id)
	}
	data, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	return writeFileAtomic(vm.cfg.protectedRecord(), data)
}
