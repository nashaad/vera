// Command vera-audio records the default input device as raw PCM16, mono,
// 16 kHz on stdout until its stdin closes or it is interrupted. The terminal
// UI pipes the bytes into a WAV and hands them to the voice extension for
// the local voice model.
package main

import (
	"fmt"
	"io"
	"os"
	"os/signal"
	"sync"
	"syscall"
)

const sampleRate = 16000

func main() {
	stop := make(chan struct{})
	var once sync.Once
	halt := func() {
		once.Do(func() { close(stop) })
	}
	go func() {
		_, _ = io.Copy(io.Discard, os.Stdin)
		halt()
	}()
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-signals
		halt()
	}()
	if err := capture(stop, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "vera-audio:", err)
		os.Exit(1)
	}
}
