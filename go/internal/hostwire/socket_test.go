package hostwire

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"testing"
)

func fakeHost(t *testing.T, capability bool, response func(map[string]any) string) (string, func(map[string]any)) {
	t.Helper()
	home, err := os.MkdirTemp("", "va-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(home) })
	runtimeDir := filepath.Join(home, "runtime")
	if err := os.Mkdir(runtimeDir, 0700); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(runtimeDir, "host.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	lock := map[string]any{"schema_version": 1, "pid": 123, "started_at": "2026-12-02T12:00:00Z", "socket_path": socket, "build_id": "build"}
	writeLock := func(value map[string]any) {
		data, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(runtimeDir, "host.json"), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeLock(lock)
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				line, err := bufio.NewReader(conn).ReadBytes('\n')
				if err != nil {
					return
				}
				var request map[string]any
				if json.Unmarshal(line, &request) != nil {
					return
				}
				if request["type"] == "host_identity" {
					capabilities := `[]`
					if capability {
						capabilities = `["arc.v1"]`
					}
					_, _ = fmt.Fprintf(conn, `{"type":"host_identity","pid":123,"started_at":"2026-12-02T12:00:00Z","build_id":"build","capabilities":%s}`+"\n", capabilities)
					return
				}
				_, _ = fmt.Fprintln(conn, response(request))
			}()
		}
	}()
	return home, writeLock
}

func TestDiscoverAndRequest(t *testing.T) {
	home, _ := fakeHost(t, true, func(request map[string]any) string {
		return fmt.Sprintf(`{"type":"arc_result","request_id":%q,"operation":"arc_list_tasks","result":{"items":[],"nextCursor":null}}`, request["request_id"])
	})
	host, err := Discover(home, "build")
	if err != nil {
		t.Fatal(err)
	}
	result, err := host.Request("list_tasks", map[string]any{"options": map[string]any{"limit": 2}})
	if err != nil || !ValidResult("list_tasks", result) {
		t.Fatalf("Request = %s, %v", result, err)
	}
}

func TestDiscoveryHandoffs(t *testing.T) {
	home, writeLock := fakeHost(t, true, func(map[string]any) string { return "" })
	if _, err := Discover(home, "other"); err == nil {
		t.Fatal("accepted wrong build")
	}
	writeLock(map[string]any{"schema_version": 1, "pid": 124, "started_at": "2026-12-02T12:00:00Z", "socket_path": filepath.Join(home, "runtime", "host.sock"), "build_id": "build"})
	if _, err := Discover(home, "build"); err == nil {
		t.Fatal("accepted stale lock")
	}
	if err := os.Mkdir(filepath.Join(home, "profiles"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := Discover(home, "build"); err == nil {
		t.Fatal("accepted unmigrated home")
	}
	withoutArc, _ := fakeHost(t, false, func(map[string]any) string { return "" })
	if _, err := Discover(withoutArc, "build"); err == nil {
		t.Fatal("accepted missing capability")
	}
}

func TestRequestHandoffs(t *testing.T) {
	for _, makeReply := range []func(map[string]any) string{
		func(request map[string]any) string { return `{"type":"arc_error","message":"error"}` },
		func(request map[string]any) string {
			return fmt.Sprintf(`{"type":"arc_result","request_id":%q,"operation":"arc_list_tasks","result":null}`, request["request_id"])
		},
		func(request map[string]any) string {
			return fmt.Sprintf(`{"type":"arc_result","request_id":%q,"operation":"arc_list_tasks","result":{},"storeRecreated":true}`, request["request_id"])
		},
		func(request map[string]any) string {
			return fmt.Sprintf(`{"type":"arc_result","request_id":%q,"operation":"arc_list_tasks","result":{},"storeRecreated":false}`, request["request_id"])
		},
		func(request map[string]any) string {
			return `{"type":"arc_result","request_id":"wrong","operation":"arc_list_tasks","result":{}}`
		},
		func(request map[string]any) string {
			return fmt.Sprintf(`{"type":"arc_result","request_id":%q,"operation":"arc_get_task","result":{}}`, request["request_id"])
		},
	} {
		home, _ := fakeHost(t, true, makeReply)
		host, err := Discover(home, "build")
		if err != nil {
			t.Fatal(err)
		}
		if result, err := host.Request("list_tasks", nil); err == nil {
			t.Errorf("accepted %s", result)
		}
	}
}
