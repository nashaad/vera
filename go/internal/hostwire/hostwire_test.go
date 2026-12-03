package hostwire

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

const task = `{"id":"id","shortId":"crow-1","place":"crow","number":1,"kind":"task","title":"A","bodyVersion":1,"status":"ready","priority":0,"topic":"","project":null,"projectName":null,"epic":null,"epicName":null,"parent":null,"assignee":null,"dueAt":null,"createdAt":"date","updatedAt":"date","createdSession":null,"archivedAt":null`

func TestValidResult(t *testing.T) {
	cases := []struct {
		operation, input string
		valid            bool
	}{
		{"get_task", task + `,"body":"text"}`, true},
		{"get_task", task + `}`, false},
		{"get_task", `null`, false},
		{"list_tasks", `{"items":[` + task + `}],"nextCursor":null}`, true},
		{"list_ready", `{"items":[],"nextCursor":"next"}`, true},
		{"list_todos", `{"items":[` + task + `,"body":"text"}],"nextCursor":null}`, false},
		{"list_todos", `{"items":[],"nextCursor":false}`, false},
		{"list_todos", `{"items":null,"nextCursor":null}`, false},
		{"list_todos", `{"items":[]}`, false},
		{"other", `{}`, false},
	}
	for _, tc := range cases {
		if got := ValidResult(tc.operation, json.RawMessage(tc.input)); got != tc.valid {
			t.Errorf("ValidResult(%s, %s) = %v", tc.operation, tc.input, got)
		}
	}
}

func TestIdentity(t *testing.T) {
	valid := `{"type":"host_identity","pid":123,"started_at":"2026-12-02T12:00:00.000Z","build_id":"b","capabilities":["arc.v1"]}`
	id, err := parseIdentity([]byte(valid))
	if err != nil || id.PID != 123 || id.BuildID != "b" || !id.Arc {
		t.Fatalf("parseIdentity valid = %+v, %v", id, err)
	}
	for _, input := range []string{
		`{"type":"host_identity","pid":0,"started_at":"2026-12-02T12:00:00Z","build_id":"b","capabilities":["arc.v1"]}`,
		`{"type":"host_identity","pid":1,"started_at":"bad","build_id":"b","capabilities":["arc.v1"]}`,
		`{"type":"host_identity","pid":1,"started_at":"2026-12-02T12:00:00Z","build_id":"b","capabilities":["arc.v1","arc.v1"]}`,
		`{"type":"host_identity","pid":1,"started_at":"2026-12-02T12:00:00Z","build_id":"b","capabilities":["ARC.V1"]}`,
		`{"type":"host_identity","pid":1,"started_at":"2026-12-02T12:00:00Z","build_id":"b","capabilities":["arc.v1"],"role":"worker"}`,
		`{"type":"host_identity","pid":1,"started_at":"2026-12-02T12:00:00Z","build_id":"b","capabilities":["arc.v1"],"role":null}`,
		`{"type":"host_identity","pid":1,"started_at":"2026-12-02T12:00:00Z","build_id":"b","capabilities":["arc.v1"],"role":"other"}`,
	} {
		if _, err := parseIdentity([]byte(input)); err == nil {
			t.Errorf("accepted %s", input)
		}
	}
}

func TestResolveHomeWhitespace(t *testing.T) {
	t.Setenv("VERA_HOME", "\ufeff /tmp/home\u0085\ufeff")
	home, err := ResolveHome()
	if err != nil || home != "/tmp/home\u0085" {
		t.Fatalf("ResolveHome = %q, %v", home, err)
	}
}

func TestBuildManifest(t *testing.T) {
	dir := t.TempDir()
	binary := filepath.Join(dir, "vera-arc")
	if err := os.WriteFile(binary, nil, 0700); err != nil {
		t.Fatal(err)
	}
	stamp := `{"layout_version":1,"product_version":"test","source_revision":"test","build_id":"b","protocol_version":37,"platform":"darwin","arch":"arm64","asset_digest":"sha256:test","built_at":"today","artifacts":["annex","annex_assets"]}`
	path := filepath.Join(dir, "manifest.json")
	if err := os.WriteFile(path, []byte(stamp), 0600); err != nil {
		t.Fatal(err)
	}
	if build, err := ReadBuildID(binary); err != nil || build != "b" {
		t.Fatalf("ReadBuildID = %q, %v", build, err)
	}
	for _, input := range []string{
		`{`, `{}`, `{"build_id":"b"}`, `{"layout_version":2}`,
		`{"layout_version":1,"product_version":"test","source_revision":"test","build_id":"b","protocol_version":37,"platform":"darwin","arch":"arm64","asset_digest":"sha256:test","built_at":"today","artifacts":["annex","annex_assets","arc"]}`,
	} {
		if err := os.WriteFile(path, []byte(input), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := ReadBuildID(binary); err == nil {
			t.Errorf("accepted %s", input)
		}
	}
}
