//go:build linux

// vera-airlock-guest runs inside the Airlock VM.
//
//	vera-airlock-guest serve --socket /run/airlock/exec.sock   (as the tool user)
//	vera-airlock-guest relay --listen 127.0.0.1:3128 --socket PATH   (as root)
package main

import (
	"context"
	"flag"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"syscall"

	"github.com/nashaad/vera/go/internal/airlock/guest"
)

var version = "dev"

func main() {
	if len(os.Args) < 2 {
		usage()
	}
	switch os.Args[1] {
	case "serve":
		os.Exit(serve(os.Args[2:]))
	case "relay":
		os.Exit(relay(os.Args[2:]))
	case "shim":
		args := os.Args[2:]
		if len(args) > 0 && args[0] == "--" {
			args = args[1:]
		}
		os.Exit(guest.Shim(args))
	case "version":
		fmt.Println(version)
	default:
		usage()
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: vera-airlock-guest serve|relay|version [flags]")
	os.Exit(2)
}

func serve(args []string) int {
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	socket := fs.String("socket", "/run/airlock/exec.sock", "exec socket path")
	cwd := fs.String("cwd", "/work", "default working folder")
	proxy := fs.String("proxy", "http://127.0.0.1:3128", "egress proxy URL for commands")
	_ = fs.Parse(args)

	if os.Getuid() == 0 {
		fmt.Fprintln(os.Stderr, "vera-airlock-guest: serve refuses to run as root")
		return 1
	}
	_ = os.Remove(*socket)
	listener, err := net.Listen("unix", *socket)
	if err != nil {
		fmt.Fprintln(os.Stderr, "vera-airlock-guest:", err)
		return 1
	}
	// Lima's forward connects as Lima's own user. Anyone in the guest who can
	// connect gets the tool user's rights, never more.
	_ = os.Chmod(*socket, 0o666)

	home, _ := os.UserHomeDir()
	base := map[string]string{
		"PATH":        "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
		"HOME":        home,
		"USER":        filepath.Base(home),
		"LANG":        "C.UTF-8",
		"TERM":        "dumb",
		"HTTP_PROXY":  *proxy,
		"HTTPS_PROXY": *proxy,
		"http_proxy":  *proxy,
		"https_proxy": *proxy,
		"NO_PROXY":    "localhost,127.0.0.1,::1",
		"no_proxy":    "localhost,127.0.0.1,::1",
		"AIRLOCK":     "1",
	}
	self, err := os.Executable()
	if err != nil {
		fmt.Fprintln(os.Stderr, "vera-airlock-guest:", err)
		return 1
	}
	if err := guest.SetSubreaper(); err != nil {
		fmt.Fprintln(os.Stderr, "vera-airlock-guest: subreaper:", err)
		return 1
	}
	server := &guest.Server{BaseEnv: base, DefaultCwd: *cwd, Version: version, ShimPath: self}
	go closeOnSignal(listener)
	if err := server.Serve(listener); err != nil {
		fmt.Fprintln(os.Stderr, "vera-airlock-guest:", err)
		return 1
	}
	return 0
}

func relay(args []string) int {
	fs := flag.NewFlagSet("relay", flag.ExitOnError)
	listen := fs.String("listen", "127.0.0.1:3128", "loopback address for tools")
	socket := fs.String("socket", "", "forwarded host proxy socket")
	watch := fs.Duration("watch", 0, "check the host this often and power off when it is gone (0 = off)")
	misses := fs.Int("misses", 12, "failed checks in a row that mean the host is gone")
	_ = fs.Parse(args)
	if *socket == "" {
		fmt.Fprintln(os.Stderr, "vera-airlock-guest: relay needs --socket")
		return 2
	}
	listener, err := net.Listen("tcp", *listen)
	if err != nil {
		fmt.Fprintln(os.Stderr, "vera-airlock-guest:", err)
		return 1
	}
	go closeOnSignal(listener)
	if *watch > 0 {
		dm := &guest.DeadMan{Socket: *socket, Interval: *watch, Misses: *misses, PowerOff: func() {
			fmt.Fprintln(os.Stderr, "vera-airlock-guest: the host is gone; powering off")
			_ = exec.Command("systemctl", "poweroff").Run()
		}}
		go dm.Run(context.Background())
	}
	if err := guest.Relay(listener, *socket); err != nil {
		fmt.Fprintln(os.Stderr, "vera-airlock-guest:", err)
		return 1
	}
	return 0
}

func closeOnSignal(listener net.Listener) {
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT)
	<-signals
	_ = listener.Close()
}
