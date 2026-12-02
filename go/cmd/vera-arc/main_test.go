package main

import (
	"bytes"
	"errors"
	"syscall"
	"testing"
)

type failingWriter struct {
	n   int
	err error
}

func (w failingWriter) Write([]byte) (int, error) { return w.n, w.err }

func TestWriteResult(t *testing.T) {
	for _, tc := range []struct {
		writer failingWriter
		want   int
	}{
		{failingWriter{err: syscall.EPIPE}, 0},
		{failingWriter{err: errors.New("failed")}, handoff},
		{failingWriter{n: 1}, handoff},
		{failingWriter{n: 3}, 0},
	} {
		if got := writeResult(tc.writer, []byte("abc")); got != tc.want {
			t.Errorf("writeResult = %d, want %d", got, tc.want)
		}
	}
}

func TestHandoff(t *testing.T) {
	for _, env := range [][]string{
		{"VERA_DEV_INSTANCE="}, {"VERA_RETAINED_DISPATCH=1"}, {"VERA_HOST_REQUESTER_KIND=desktop"}, {"BUN_OPTIONS="}, {"NODE_OPTIONS=x"},
	} {
		if !alteredEnvironment(env) {
			t.Errorf("did not hand off for %q", env)
		}
	}
	if alteredEnvironment([]string{"VERA_HOME=/tmp/test", "PATH=/usr/bin"}) {
		t.Fatal("unrelated environment should not hand off")
	}
	var out bytes.Buffer
	if got := run([]string{"arc", "task", "show", "--help"}, nil, "/does/not/exist", &out); got != handoff || out.Len() != 0 {
		t.Fatalf("unsupported request = %d, %q", got, out.String())
	}
}
