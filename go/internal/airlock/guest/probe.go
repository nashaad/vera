//go:build linux

package guest

import (
	"errors"
	"fmt"
	"net"
	"syscall"
)

// probeTargets are documentation addresses, which lead nowhere, so a probe
// that gets out reaches nobody.
var probeTargets = map[string]string{
	"udp4": "192.0.2.1:53",
	"udp6": "[2001:db8::1]:53",
}

// ProbeEgress returns an error unless the firewall refuses a packet that this
// user sends out of the VM. The kernel answers EPERM at once for a refused
// packet, so the result does not depend on the host being online.
func ProbeEgress() error {
	for network, target := range probeTargets {
		if err := probe(network, target); err != nil {
			return err
		}
	}
	return nil
}

func probe(network, target string) error {
	conn, err := net.Dial(network, target)
	if noRoute(err) && network == "udp6" {
		return nil // the VM has no IPv6
	}
	if err != nil {
		return fmt.Errorf("could not test the outbound block over %s: %w", network, err)
	}
	defer conn.Close()
	_, err = conn.Write([]byte{0})
	if errors.Is(err, syscall.EPERM) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("could not test the outbound block over %s: %w", network, err)
	}
	return fmt.Errorf("a packet left the VM over %s", network)
}

func noRoute(err error) bool {
	return errors.Is(err, syscall.ENETUNREACH) || errors.Is(err, syscall.EADDRNOTAVAIL) ||
		errors.Is(err, syscall.EAFNOSUPPORT)
}
