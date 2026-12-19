//go:build linux

package guest

import (
	"errors"
	"io"
	"net"
	"sync"
	"time"
)

// Relay passes bytes from a guest loopback TCP port to the host egress
// proxy's socket, which Lima forwards into the guest. It reads nothing and
// decides nothing; the host proxy holds the allowlist. It runs as root only
// because Lima creates the forwarded socket owned by its own user, mode 600.
func Relay(listener net.Listener, socketPath string) error {
	for {
		conn, err := listener.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return nil
			}
			continue
		}
		go relayOne(conn, socketPath)
	}
}

func relayOne(client net.Conn, socketPath string) {
	defer client.Close()
	var upstream net.Conn
	var err error
	// The forward appears a moment after boot; wait briefly rather than fail.
	for attempt := 0; attempt < 20; attempt++ {
		upstream, err = net.DialTimeout("unix", socketPath, 2*time.Second)
		if err == nil {
			break
		}
		time.Sleep(250 * time.Millisecond)
	}
	if err != nil {
		_, _ = io.WriteString(client, "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
		return
	}
	defer upstream.Close()
	Pipe(client, upstream)
}

// Pipe copies both ways until either side closes.
func Pipe(a, b net.Conn) {
	var wg sync.WaitGroup
	wg.Add(2)
	copyHalf := func(dst, src net.Conn) {
		defer wg.Done()
		_, _ = io.Copy(dst, src)
		if cw, ok := dst.(interface{ CloseWrite() error }); ok {
			_ = cw.CloseWrite()
		} else {
			_ = dst.Close()
		}
	}
	go copyHalf(a, b)
	go copyHalf(b, a)
	wg.Wait()
}
