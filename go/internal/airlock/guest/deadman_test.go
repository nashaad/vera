package guest

import (
	"context"
	"net"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nashaad/vera/go/internal/airlock"
)

func runDeadMan(t *testing.T, answers func(n int) bool, wait time.Duration) (powered bool, checks int) {
	t.Helper()
	var n, off int32
	dm := &DeadMan{Interval: 5 * time.Millisecond, Misses: 3,
		PowerOff: func() { atomic.StoreInt32(&off, 1) },
		Check:    func(context.Context, string) bool { return answers(int(atomic.AddInt32(&n, 1))) },
	}
	ctx, cancel := context.WithTimeout(context.Background(), wait)
	defer cancel()
	dm.Run(ctx)
	return atomic.LoadInt32(&off) == 1, int(atomic.LoadInt32(&n))
}

func TestDeadManPowersOffAfterHostGoes(t *testing.T) {
	// Host answers 5 times, then is gone: power off after 3 misses.
	powered, checks := runDeadMan(t, func(n int) bool { return n <= 5 }, 2*time.Second)
	if !powered || checks != 8 {
		t.Fatalf("powered=%v checks=%d, want true 8", powered, checks)
	}
}

func TestDeadManToleratesBlips(t *testing.T) {
	// Two misses, then an answer, again and again: never three in a row.
	powered, _ := runDeadMan(t, func(n int) bool { return n%3 == 0 }, 200*time.Millisecond)
	if powered {
		t.Fatal("blips should not power off")
	}
}

func TestHostAliveAgainstProxy(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "p.sock")
	if HostAlive(context.Background(), sock) {
		t.Fatal("no proxy yet")
	}
	p, err := airlock.NewProxy(nil, false, "")
	if err != nil {
		t.Fatal(err)
	}
	l, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	go p.Serve(l)
	if !HostAlive(context.Background(), sock) {
		t.Fatal("proxy should answer health")
	}
	l.Close()
	if HostAlive(context.Background(), sock) {
		t.Fatal("closed proxy should not answer")
	}
}
