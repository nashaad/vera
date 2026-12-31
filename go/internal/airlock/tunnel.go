package airlock

import (
	"bufio"
	"bytes"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"time"
)

// idleTimeout ends a connection that carried nothing either way. It is long
// because a model can take minutes to send its first byte.
const idleTimeout = 10 * time.Minute

const tlsHandshakeRecord = 0x16

// unrecognizedName is the fatal TLS alert sent for a refused server name, so
// the client reports a TLS name error and not just a closed connection.
var unrecognizedName = []byte{0x15, 3, 1, 0, 2, 2, 112}

// openConn is one connection the allowlist let through.
type openConn struct {
	host             string
	port             int
	client, upstream net.Conn
}

func (o *openConn) close() {
	_ = o.client.Close()
	_ = o.upstream.Close()
}

// touch restarts the idle timeout of both sides.
func (o *openConn) touch() {
	deadline := time.Now().Add(idleTimeout)
	_ = o.client.SetDeadline(deadline)
	_ = o.upstream.SetDeadline(deadline)
}

// activeConn is one side of an openConn. Every byte through it counts as
// activity.
type activeConn struct {
	net.Conn
	reader io.Reader
	touch  func()
}

func (a activeConn) Read(b []byte) (int, error) {
	n, err := a.reader.Read(b)
	if n > 0 {
		a.touch()
	}
	return n, err
}

func (a activeConn) Write(b []byte) (int, error) {
	n, err := a.Conn.Write(b)
	if n > 0 {
		a.touch()
	}
	return n, err
}

func (a activeConn) closeWrite() {
	if half, ok := a.Conn.(interface{ CloseWrite() error }); ok {
		_ = half.CloseWrite()
		return
	}
	_ = a.Conn.Close()
}

// run passes bytes both ways until both sides finish. Nothing the client
// sends reaches the server until checkGreeting accepts it.
func (o *openConn) run(clientReader *bufio.Reader, needsTLS bool) error {
	o.touch()
	client := activeConn{Conn: o.client, reader: clientReader, touch: o.touch}
	upstream := activeConn{Conn: o.upstream, reader: o.upstream, touch: o.touch}

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		_, _ = io.Copy(client, upstream)
		client.closeWrite()
	}()
	greeting, err := checkGreeting(clientReader, o.host, needsTLS)
	if err != nil {
		_, _ = o.client.Write(unrecognizedName)
		o.close()
	} else if _, writeErr := upstream.Write(greeting); writeErr == nil {
		_, _ = io.Copy(upstream, client)
		upstream.closeWrite()
	}
	wg.Wait()
	return err
}

// checkGreeting reads the start of what the client sends and returns it. A TLS
// client must ask for the host it was allowed to reach, because one address
// can serve many sites. Other protocols pass only when needsTLS is false.
func checkGreeting(r *bufio.Reader, host string, needsTLS bool) ([]byte, error) {
	first, err := r.Peek(1)
	if errors.Is(err, io.EOF) {
		return nil, nil // closed without sending anything
	}
	if err != nil {
		return nil, err
	}
	if first[0] != tlsHandshakeRecord {
		if needsTLS {
			return nil, errors.New("sent something other than TLS; name the port in allowed_hosts to permit it")
		}
		return nil, nil
	}
	name, greeting, err := readServerName(r)
	if err != nil {
		return nil, fmt.Errorf("sent an unreadable TLS greeting: %w", err)
	}
	want := host
	if net.ParseIP(host) != nil {
		want = "" // TLS clients send no name for an address
	}
	if !strings.EqualFold(name, want) {
		return nil, fmt.Errorf("asked TLS for a different host, %q", name)
	}
	return greeting, nil
}

// readServerName reads a TLS ClientHello with Go's own parser. It returns the
// server name in it and every byte it read.
func readServerName(r io.Reader) (string, []byte, error) {
	var seen bytes.Buffer
	var name string
	errRead := errors.New("greeting read")
	server := tls.Server(greetingConn{reader: io.TeeReader(r, &seen)}, &tls.Config{
		GetConfigForClient: func(hello *tls.ClientHelloInfo) (*tls.Config, error) {
			name = hello.ServerName
			return nil, errRead
		},
	})
	if err := server.Handshake(); !errors.Is(err, errRead) {
		return "", nil, err
	}
	return name, seen.Bytes(), nil
}

// greetingConn lets the TLS parser read, and drops what it would answer.
type greetingConn struct {
	net.Conn
	reader io.Reader
}

func (g greetingConn) Read(b []byte) (int, error)  { return g.reader.Read(b) }
func (g greetingConn) Write(b []byte) (int, error) { return len(b), nil }
