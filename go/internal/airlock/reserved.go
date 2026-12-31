package airlock

import (
	"net"
	"net/netip"
)

// reservedRanges are the addresses that are not ordinary public servers, from
// IANA's special-purpose address registries. An allowed name that resolves to
// one is refused.
var reservedRanges = parsePrefixes(
	"0.0.0.0/8",        // this host
	"10.0.0.0/8",       // private
	"100.64.0.0/10",    // carrier NAT, some VPNs and cloud metadata
	"127.0.0.0/8",      // loopback
	"168.63.129.16/32", // Azure's host services
	"169.254.0.0/16",   // link-local and cloud metadata
	"172.16.0.0/12",    // private
	"192.0.0.0/24",     // protocol assignments
	"192.0.2.0/24",     // documentation
	"192.88.99.0/24",   // old 6to4 relays
	"192.168.0.0/16",   // private
	"198.18.0.0/15",    // benchmarking
	"198.51.100.0/24",  // documentation
	"203.0.113.0/24",   // documentation
	"224.0.0.0/4",      // multicast
	"240.0.0.0/4",      // reserved and broadcast
	"::/96",            // unspecified, loopback and old IPv4-compatible
	"64:ff9b:1::/48",   // local NAT64
	"100::/64",         // discard
	"2001::/23",        // protocol assignments, including Teredo
	"2001:db8::/32",    // documentation
	"3fff::/20",        // documentation
	"5f00::/16",        // segment routing
	"fc00::/7",         // private
	"fe80::/10",        // link-local
	"fec0::/10",        // old site-local
	"ff00::/8",         // multicast
)

var (
	nat64  = netip.MustParsePrefix("64:ff9b::/96")
	sixTo4 = netip.MustParsePrefix("2002::/16")
)

func parsePrefixes(texts ...string) []netip.Prefix {
	prefixes := make([]netip.Prefix, 0, len(texts))
	for _, text := range texts {
		prefixes = append(prefixes, netip.MustParsePrefix(text))
	}
	return prefixes
}

// isReserved reports whether an address belongs to the host, its network or
// another special range. An address it cannot read counts as reserved.
func isReserved(ip net.IP) bool {
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return true
	}
	addr = embeddedIPv4(addr.Unmap())
	for _, r := range reservedRanges {
		if r.Contains(addr) {
			return true
		}
	}
	return false
}

// embeddedIPv4 returns the IPv4 address that a NAT64 or 6to4 address leads to,
// and any other address unchanged. NAT64 networks give every IPv4-only server
// such an address, so the ranges cannot be refused as a whole.
func embeddedIPv4(addr netip.Addr) netip.Addr {
	b := addr.As16()
	switch {
	case nat64.Contains(addr):
		return netip.AddrFrom4([4]byte(b[12:16]))
	case sixTo4.Contains(addr):
		return netip.AddrFrom4([4]byte(b[2:6]))
	}
	return addr
}
