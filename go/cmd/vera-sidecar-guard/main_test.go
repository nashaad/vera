package main

import (
	"bytes"
	"io"
	"os/exec"
	"reflect"
	"testing"
	"time"
)

type fakeTree struct{ calls []string }

func (f *fakeTree) start(*exec.Cmd) error { f.calls = append(f.calls, "start"); return nil }
func (f *fakeTree) terminate() error      { f.calls = append(f.calls, "terminate"); return nil }
func (f *fakeTree) kill() error           { f.calls = append(f.calls, "kill"); return nil }
func (f *fakeTree) close() error          { f.calls = append(f.calls, "close"); return nil }

func TestStopTree(t *testing.T) {
	f := &fakeTree{}
	stopTree(f, func(d time.Duration) {
		if d != grace {
			t.Errorf("grace = %v", d)
		}
	})
	if want := []string{"terminate", "kill"}; !reflect.DeepEqual(f.calls, want) {
		t.Fatalf("calls = %v", f.calls)
	}
}
func TestUsage(t *testing.T) {
	var output bytes.Buffer
	if got := run(nil, bytes.NewReader(nil), io.Discard, &output, nil, &fakeTree{}, time.Sleep); got != 2 {
		t.Fatalf("exit = %d", got)
	}
	if output.Len() == 0 {
		t.Fatal("missing usage")
	}
}
