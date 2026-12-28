//go:build !windows

package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"time"
)

type recorder struct {
	name string
	args []string
}

func candidates() []recorder {
	switch runtime.GOOS {
	case "linux":
		return []recorder{
			{name: "pw-record", args: []string{"--format", "s16", "--rate", "16000", "--channels", "1", "-"}},
			{name: "parec", args: []string{"--format=s16le", "--rate=16000", "--channels=1", "--raw"}},
			{name: "arecord", args: []string{"-q", "-t", "raw", "-f", "S16_LE", "-r", "16000", "-c", "1", "-"}},
		}
	case "darwin":
		return []recorder{
			{name: "sox", args: []string{"-q", "-d", "-t", "raw", "-r", "16000", "-e", "signed", "-b", "16", "-c", "1", "-"}},
			{name: "ffmpeg", args: []string{"-hide_banner", "-loglevel", "error", "-f", "avfoundation", "-i", ":0", "-f", "s16le", "-ac", "1", "-ar", "16000", "-"}},
		}
	}
	return nil
}

// capture runs the first available platform recorder and pipes its PCM16 output.
func capture(stop <-chan struct{}, out io.Writer) error {
	for _, candidate := range candidates() {
		path, err := exec.LookPath(candidate.name)
		if err != nil {
			continue
		}
		cmd := exec.Command(path, candidate.args...)
		cmd.Stdout = out
		cmd.Stderr = os.Stderr
		if err := cmd.Start(); err != nil {
			continue
		}
		done := make(chan error, 1)
		go func() { done <- cmd.Wait() }()
		select {
		case err := <-done:
			if err != nil {
				return fmt.Errorf("%s failed: %w", candidate.name, err)
			}
			return nil
		case <-stop:
			_ = cmd.Process.Signal(os.Interrupt)
			select {
			case <-done:
				return nil
			case <-time.After(750 * time.Millisecond):
				_ = cmd.Process.Kill()
				<-done
				return nil
			}
		}
	}
	return errors.New("no audio recorder found: install PipeWire, pulseaudio-utils or alsa-utils (Linux), or SoX or ffmpeg (macOS)")
}
