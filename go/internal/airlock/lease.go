package airlock

import (
	"os"
	"path/filepath"
	"strconv"
	"time"
)

// LeaseMaxAge is how stale a lease file may get before it no longer counts.
// Vera touches its lease every LeaseRefresh, so a reused pid cannot keep a VM
// alive for long.
const (
	LeaseRefresh = 30 * time.Second
	LeaseMaxAge  = 3 * LeaseRefresh
)

// LiveLeases counts the Vera processes that still use a VM. A lease is a file
// named after the pid of a Vera process, refreshed while it runs. Leases of
// dead or silent processes are removed.
func LiveLeases(dir string, now time.Time) int {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	live := 0
	for _, e := range entries {
		path := filepath.Join(dir, e.Name())
		pid, err := strconv.Atoi(e.Name())
		info, statErr := e.Info()
		if err != nil || pid <= 0 || statErr != nil {
			_ = os.Remove(path)
			continue
		}
		if now.Sub(info.ModTime()) > LeaseMaxAge || !pidAlive(pid) {
			_ = os.Remove(path)
			continue
		}
		live++
	}
	return live
}
