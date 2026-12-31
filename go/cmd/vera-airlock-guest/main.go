//go:build linux

// vera-airlock-guest runs inside the Airlock VM.
//
//	vera-airlock-guest shim --id ID -- PROGRAM ARGS...   (as the tool user, header on stdin)
//	vera-airlock-guest relay --listen 127.0.0.1:3128 --socket PATH   (as root)
//	vera-airlock-guest probe   (as any user; fails unless outbound traffic is blocked)
package main

import (
	"context"
	"flag"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"syscall"

	"github.com/nashaad/vera/go/internal/airlock/guest"
)

var version = "dev"

func main() {
	if len(os.Args) < 2 {
		usage()
	}
	switch os.Args[1] {
	case "relay":
		os.Exit(relay(os.Args[2:]))
	case "shim":
		fs := flag.NewFlagSet("shim", flag.ExitOnError)
		_ = fs.String("id", "", "names the command, so the host can stop it")
		_ = fs.Parse(os.Args[2:])
		os.Exit(guest.Shim(fs.Args()))
	case "probe":
		if err := guest.ProbeEgress(); err != nil {
			fmt.Fprintln(os.Stderr, "vera-airlock-guest:", err)
			os.Exit(1)
		}
	case "version":
		fmt.Println(version)
	default:
		usage()
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: vera-airlock-guest shim|relay|probe|version [flags]")
	os.Exit(2)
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
