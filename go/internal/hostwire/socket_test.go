package hostwire

import (
	"bufio"
	"encoding/json"
	"errors"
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

func listTasks(result json.RawMessage) bool { return ValidResult("list_tasks", result) }

func TestDiscoverAndRequest(t *testing.T) {
	home, _ := fakeHost(t, true, func(request map[string]any) string {
		return fmt.Sprintf(`{"type":"arc_result","request_id":%q,"operation":"arc_list_tasks","result":{"items":[],"nextCursor":null}}`, request["request_id"])
	})
	host, err := Discover(home, "build")
	if err != nil {
		t.Fatal(err)
	}
	reply, err := host.Request("list_tasks", map[string]any{"options": map[string]any{"limit": 2}}, listTasks)
	if err != nil || reply.StoreRecreated {
		t.Fatalf("Request = %+v, %v", reply, err)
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
		if reply, err := host.Request("list_tasks", nil, listTasks); err == nil {
			t.Errorf("accepted %s", reply.Result)
		}
	}
}

const createdTask = `{"id":"t","shortId":"mbp-1","place":"mbp","number":1,"kind":"task","title":"T","status":"draft","priority":0,"bodyVersion":1,"topic":"","project":null,"projectName":null,"epic":null,"epicName":null,"parent":null,"assignee":null,"dueAt":null,"createdAt":"c","updatedAt":"u","createdSession":null,"archivedAt":null,"body":"B"}`

func TestWriteOutcomes(t *testing.T) {
	reply := func(format string) func(map[string]any) string {
		return func(request map[string]any) string { return fmt.Sprintf(format, request["request_id"]) }
	}
	for _, tc := range []struct {
		reply func(map[string]any) string
		want  string
	}{
		{reply(`{"type":"arc_failed","request_id":%q,"operation":"arc_create_task","code":"conflict","message":"Body changed"}`), "Body changed"},
		{reply(`{"type":"arc_failed","request_id":%q,"operation":"arc_create_task","code":"other","message":"Body changed"}`), invalidResponse},
		{reply(`{"type":"arc_failed","request_id":%q,"operation":"arc_create_task","code":"conflict","message":" \u00a0"}`), invalidResponse},
		{reply(`{"type":"arc_result","request_id":%q,"operation":"arc_create_task","result":null}`), invalidResponse},
		{reply(`{"type":"arc_result","request_id":%q,"operation":"arc_create_task","result":` + createdTask + `,"storeRecreated":false}`), invalidResponse},
		{reply(`{"type":"arc_result","request_id":%q,"operation":"arc_update_task","result":` + createdTask + `}`), invalidIdentity},
		{func(map[string]any) string { return `[]` }, invalidIdentity},
		{func(map[string]any) string { return `{"type":` }, invalidJSON},
		{func(map[string]any) string { return "\xff" }, invalidJSON},
	} {
		home, _ := fakeHost(t, true, tc.reply)
		host, err := Discover(home, "build")
		if err != nil {
			t.Fatal(err)
		}
		_, err = host.Request("create_task", map[string]any{"input": map[string]any{"title": "T"}}, func(raw json.RawMessage) bool { return ValidWriteResult("create_task", raw) })
		var failure *Failure
		if !errors.As(err, &failure) || failure.Message != tc.want {
			t.Errorf("Request error = %v, want %q", err, tc.want)
		}
	}
	home, _ := fakeHost(t, true, reply(`{"type":"arc_result","request_id":%q,"operation":"arc_create_task","result":`+createdTask+`,"storeRecreated":true}`))
	host, err := Discover(home, "build")
	if err != nil {
		t.Fatal(err)
	}
	got, err := host.Request("create_task", nil, func(raw json.RawMessage) bool { return ValidWriteResult("create_task", raw) })
	if err != nil || !got.StoreRecreated || string(got.Result) != createdTask {
		t.Fatalf("Request = %+v, %v", got, err)
	}
	if err := os.Remove(host.socket); err != nil {
		t.Fatal(err)
	}
	if _, err := host.Request("create_task", nil, func(json.RawMessage) bool { return true }); !errors.Is(err, ErrNotSent) {
		t.Fatalf("unreachable socket = %v, want ErrNotSent", err)
	}
}

func TestClosedConnectionAfterSend(t *testing.T) {
	home, _ := fakeHost(t, true, func(map[string]any) string { return "" })
	host, err := Discover(home, "build")
	if err != nil {
		t.Fatal(err)
	}
	host.socket = filepath.Join(t.TempDir(), "s")
	listener, err := net.Listen("unix", host.socket)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		conn, err := listener.Accept()
		if err == nil {
			_, _ = bufio.NewReader(conn).ReadBytes('\n')
			_ = conn.Close()
		}
	}()
	_, err = host.Request("create_task", nil, func(json.RawMessage) bool { return true })
	var failure *Failure
	if !errors.As(err, &failure) || failure.Message != transportFailure {
		t.Fatalf("closed connection = %v", err)
	}
}
