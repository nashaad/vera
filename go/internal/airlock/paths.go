package airlock

import (
	"path"
	"path/filepath"
	"strings"
)

// PathMap translates between host paths and guest paths for the workspace
// and the current lends. A host path outside them has no guest path, which
// is the point: the VM cannot see it.
type PathMap struct {
	pairs []pathPair // longest host prefix first
}

type pathPair struct{ host, guest string }

// NewPathMap builds a map from a workspace and lends.
func NewPathMap(workspace string, lends []Lend) *PathMap {
	m := &PathMap{pairs: []pathPair{{filepath.Clean(workspace), GuestWorkspace}}}
	for _, l := range lends {
		m.pairs = append(m.pairs, pathPair{filepath.Clean(l.HostPath), l.GuestPath})
	}
	// Longest host prefix wins, so a lend inside another mapping is exact.
	for i := 1; i < len(m.pairs); i++ {
		for j := i; j > 0 && len(m.pairs[j].host) > len(m.pairs[j-1].host); j-- {
			m.pairs[j], m.pairs[j-1] = m.pairs[j-1], m.pairs[j]
		}
	}
	return m
}

// ToGuest maps a host path. ok is false when the VM cannot see it.
func (m *PathMap) ToGuest(hostPath string) (string, bool) {
	clean := filepath.Clean(hostPath)
	for _, p := range m.pairs {
		if clean == p.host {
			return p.guest, true
		}
		if rel, found := strings.CutPrefix(clean, p.host+string(filepath.Separator)); found {
			return path.Join(p.guest, filepath.ToSlash(rel)), true
		}
	}
	return "", false
}

// ToHost maps a guest path back. ok is false for guest-only paths.
func (m *PathMap) ToHost(guestPath string) (string, bool) {
	clean := path.Clean(guestPath)
	best := -1
	for i, p := range m.pairs {
		if clean == p.guest || strings.HasPrefix(clean, p.guest+"/") {
			if best == -1 || len(p.guest) > len(m.pairs[best].guest) {
				best = i
			}
		}
	}
	if best == -1 {
		return "", false
	}
	p := m.pairs[best]
	rel := strings.TrimPrefix(strings.TrimPrefix(clean, p.guest), "/")
	if rel == "" {
		return p.host, true
	}
	return filepath.Join(p.host, filepath.FromSlash(rel)), true
}
