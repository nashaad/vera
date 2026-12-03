package main

import (
	"encoding/json"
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

const (
	handoff        = 86
	storeRecreated = "vera arc: The Arc store was missing and a new empty store was created.\n"
)

func alteredEnvironment(env []string) bool {
	for _, entry := range env {
		key, _, _ := strings.Cut(entry, "=")
		if (strings.HasPrefix(key, "VERA_") && key != "VERA_HOME") || key == "BUN_OPTIONS" || key == "NODE_OPTIONS" {
			return true
		}
	}
	return false
}

func run(args []string, env []string, executable string, out, errOut io.Writer) int {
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
	if request.Write {
		return write(host, request, out, errOut)
	}
	reply, err := host.Request(request.Method, request.Params, func(result json.RawMessage) bool {
		return hostwire.ValidResult(request.Method, result)
	})
	if err != nil || reply.StoreRecreated || (!request.JSON && arc.SurrogateEscape(reply.Result)) {
		return handoff
	}
	output, ok := arc.Format(reply.Result, request.JSON, request.Detail)
	if !ok {
		return handoff
	}
	return writeResult(out, output, handoff)
}

// Once the request is written the host may have applied it, so nothing after this point hands off.
func write(host *hostwire.Host, request arc.Request, out, errOut io.Writer) int {
	reply, err := host.Request(request.Method, request.Params, func(result json.RawMessage) bool {
		return hostwire.ValidWriteResult(request.Method, result)
	})
	if errors.Is(err, hostwire.ErrNotSent) {
		return handoff
	}
	if err != nil {
		io.WriteString(errOut, arc.ErrorLine(err.Error()))
		return 1
	}
	if reply.StoreRecreated {
		io.WriteString(errOut, storeRecreated)
	}
	output, ok := arc.Format(reply.Result, request.JSON, request.Detail)
	if !ok {
		io.WriteString(errOut, arc.ErrorLine("Invalid arc response"))
		return 1
	}
	return writeResult(out, output, 1)
}

func writeResult(out io.Writer, output []byte, failed int) int {
	n, err := out.Write(output)
	if errors.Is(err, syscall.EPIPE) {
		return 0
	}
	if err != nil || n != len(output) {
		return failed
	}
	return 0
}

func main() {
	signal.Ignore(syscall.SIGPIPE)
	executable, err := os.Executable()
	if err != nil {
		os.Exit(handoff)
	}
	os.Exit(run(os.Args[1:], os.Environ(), executable, os.Stdout, os.Stderr))
}
