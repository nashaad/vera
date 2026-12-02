package main

import (
	"errors"
	"io"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"unicode/utf8"

	"github.com/nashaad/vera/go/internal/arc"
	"github.com/nashaad/vera/go/internal/hostwire"
)

const handoff = 86

func alteredEnvironment(env []string) bool {
	for _, entry := range env {
		key, _, _ := strings.Cut(entry, "=")
		if (strings.HasPrefix(key, "VERA_") && key != "VERA_HOME") || key == "BUN_OPTIONS" || key == "NODE_OPTIONS" {
			return true
		}
	}
	return false
}

func run(args []string, env []string, executable string, out io.Writer) int {
	for _, arg := range args {
		if !utf8.ValidString(arg) {
			return handoff
		}
	}
	request, ok := arc.Parse(args)
	if !ok || alteredEnvironment(env) {
		return handoff
	}
	build, err := hostwire.ReadBuildID(executable)
	if err != nil {
		return handoff
	}
	home, err := hostwire.ResolveHome()
	if err != nil {
		return handoff
	}
	host, err := hostwire.Discover(home, build)
	if err != nil {
		return handoff
	}
	result, err := host.Request(request.Method, request.Params)
	if err != nil || !hostwire.ValidResult(request.Method, result) {
		return handoff
	}
	output, ok := arc.Format(result, request.JSON, request.Detail)
	if !ok {
		return handoff
	}
	return writeResult(out, output)
}

func writeResult(out io.Writer, output []byte) int {
	n, err := out.Write(output)
	if errors.Is(err, syscall.EPIPE) {
		return 0
	}
	if err != nil || n != len(output) {
		return handoff
	}
	return 0
}

func main() {
	signal.Ignore(syscall.SIGPIPE)
	executable, err := os.Executable()
	if err != nil {
		os.Exit(handoff)
	}
	os.Exit(run(os.Args[1:], os.Environ(), executable, os.Stdout))
}
