package main

import (
	"errors"
	"reflect"
	"testing"
)

type fakeJob struct {
	calls []string
	fail  string
}

func (f *fakeJob) step(name string) error {
	f.calls = append(f.calls, name)
	if f.fail == name {
		return errors.New(name)
	}
	return nil
}
func (f *fakeJob) prepare() error        { return f.step("prepare") }
func (f *fakeJob) startSuspended() error { return f.step("start suspended") }
func (f *fakeJob) assign() error         { return f.step("assign") }
func (f *fakeJob) resume() error         { return f.step("resume") }
func (f *fakeJob) abort()                { f.calls = append(f.calls, "abort") }

func TestJobStartupOrderAndFailures(t *testing.T) {
	stages := []string{"prepare", "start suspended", "assign", "resume"}
	for i := -1; i < len(stages); i++ {
		job := &fakeJob{}
		want := append([]string(nil), stages...)
		if i >= 0 {
			job.fail = stages[i]
			want = append(append([]string(nil), stages[:i+1]...), "abort")
		}
		err := startJob(job)
		if (err != nil) != (i >= 0) {
			t.Fatalf("failure at %d: %v", i, err)
		}
		if !reflect.DeepEqual(job.calls, want) {
			t.Fatalf("failure at %d: got %v, want %v", i, job.calls, want)
		}
	}
}
