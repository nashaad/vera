package airlock

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"slices"
	"time"
)

// Serving is what the process that runs a VM tells other Vera processes about
// it, in a file next to the proxy socket. src/airlock/manager.ts reads it too.
type Serving struct {
	// Ready is true while the VM is up and its outbound block was checked.
	Ready         bool     `json:"ready"`
	AllowedHosts  []string `json:"allowed_hosts"`
	HelperVersion string   `json:"helper_version,omitempty"`
}

var (
	errOtherAllowlist = errors.New("airlock: another Vera process runs this VM with different allowed hosts; run a command there to update it, close it, or try again in a moment")
	errOtherHelper    = errors.New("airlock: this Airlock VM was started by a different Airlock helper; run `vera host stop`, close other Vera windows, then try again")
	errServerGone     = errors.New("airlock: the process that ran this VM stopped; try again")
)

// announce records whether other processes may use the VM.
func (vm *VM) announce() error {
	hosts := vm.cfg.AllowedHosts
	if hosts == nil {
		hosts = []string{}
	}
	data, err := json.Marshal(Serving{Ready: vm.ready, AllowedHosts: hosts, HelperVersion: vm.cfg.HelperVersion})
	if err != nil {
		return err
	}
	return writeFileAtomic(vm.cfg.servingFile(), data)
}

func readServing(path string) (Serving, error) {
	var s Serving
	data, err := os.ReadFile(path)
	if err != nil {
		return s, err
	}
	return s, json.Unmarshal(data, &s)
}

// waitShared waits until the process that runs the VM has checked it, and
// refuses to share a VM whose allowlist is not this config's.
func waitShared(ctx context.Context, cfg *Config) error {
	ctx, cancel := context.WithTimeout(ctx, cfg.StartTimeout)
	defer cancel()
	for {
		if !socketAnswers(cfg.ProxySocket()) {
			return errServerGone
		}
		s, err := readServing(cfg.servingFile())
		if err == nil && s.HelperVersion != cfg.HelperVersion {
			return errOtherHelper
		}
		if err == nil && s.Ready {
			if !slices.Equal(s.AllowedHosts, cfg.AllowedHosts) {
				return errOtherAllowlist
			}
			return nil
		}
		select {
		case <-ctx.Done():
			return errors.New("airlock: another Vera process did not finish starting this VM")
		case <-time.After(500 * time.Millisecond):
		}
	}
}
