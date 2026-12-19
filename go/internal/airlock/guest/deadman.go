package guest

import (
	"bufio"
	"context"
	"io"
	"net"
	"strings"
	"time"
)

// DeadMan powers the VM off once the host side is gone, so a VM never
// outlives the Vera process that serves it, even after a crash or kill -9.
// It asks the host proxy for its health page through the forwarded socket;
// Misses failed checks in a row mean the host is gone. The proxy starts
// before the VM boots and stays up across restarts, so no boot grace is needed.
type DeadMan struct {
	Socket   string
	Interval time.Duration
	Misses   int
	PowerOff func()
	// Check is replaceable for tests.
	Check func(ctx context.Context, socket string) bool
}

// Run checks until ctx ends or it powers off.
func (d *DeadMan) Run(ctx context.Context) {
	check := d.Check
	if check == nil {
		check = HostAlive
	}
	misses := 0
	tick := time.NewTicker(d.Interval)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		if check(ctx, d.Socket) {
			misses = 0
			continue
		}
		misses++
		// Counting misses rather than elapsed time keeps a host that slept
		// (lid closed) from looking dead on the first check after waking.
		if misses >= d.Misses {
			d.PowerOff()
			return
		}
	}
}

// HostAlive asks the host proxy's health page through the forwarded socket.
func HostAlive(ctx context.Context, socket string) bool {
	dialer := net.Dialer{Timeout: 3 * time.Second}
	conn, err := dialer.DialContext(ctx, "unix", socket)
	if err != nil {
		return false
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	if _, err := io.WriteString(conn, "GET http://airlock.health/ HTTP/1.1\r\nHost: airlock.health\r\nConnection: close\r\n\r\n"); err != nil {
		return false
	}
	line, err := bufio.NewReader(conn).ReadString('\n')
	return err == nil && strings.HasPrefix(line, "HTTP/1.1 200 ")
}
