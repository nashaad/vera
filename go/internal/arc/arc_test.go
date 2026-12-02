package arc

import (
	"reflect"
	"testing"
)

func TestParse(t *testing.T) {
	tests := []struct {
		args []string
		want Request
		ok   bool
	}{
		{[]string{"arc", "task", "show", "--json", "--", "-ref"}, Request{Method: "get_task", Params: map[string]any{"ref": "-ref"}, JSON: true, Detail: true}, true},
		{[]string{"arc", "task", "ready", "--limit=-3", "--cursor", "x"}, Request{Method: "list_ready", Params: map[string]any{"options": map[string]any{"limit": int64(-3), "cursor": "x"}}, Detail: true}, true},
		{[]string{"arc", "task", "list", "--epic=00012", "--clear-parent", "--include-archived"}, Request{Method: "list_tasks", Params: map[string]any{"options": map[string]any{"epic": int64(12), "parent": nil, "includeArchived": true}}}, true},
		{[]string{"arc", "todo", "list", "--assignee", "", "--clear-parent"}, Request{Method: "list_todos", Params: map[string]any{"options": map[string]any{"assignee": "", "parent": nil}}}, true},
		{[]string{"arc", "task", "list", "--epic=9007199254740992"}, Request{Method: "list_tasks", Params: map[string]any{"options": map[string]any{"epic": "9007199254740992"}}}, true},
		{[]string{"arc", "todo", "list", "--clear-project"}, Request{}, false},
		{[]string{"arc", "task", "ready", "--status", "ready"}, Request{}, false},
		{[]string{"arc", "task", "list", "--limit=9007199254740992"}, Request{}, false},
		{[]string{"arc", "task", "list", "--limit=+1"}, Request{}, false},
		{[]string{"arc", "task", "list", "--json", "--json"}, Request{}, false},
		{[]string{"arc", "task", "list", "--json=true"}, Request{}, false},
		{[]string{"arc", "task", "list", "--clear-parent", "--parent=x"}, Request{}, false},
		{[]string{"arc", "task", "show", "--help"}, Request{}, false},
		{[]string{"arc", "task", "show", ""}, Request{}, false},
		{[]string{"arc", "task", "list", "--", "--json"}, Request{}, false},
	}
	for _, tt := range tests {
		t.Run(reflect.ValueOf(tt.args).String(), func(t *testing.T) {
			got, ok := Parse(tt.args)
			if ok != tt.ok || (ok && !reflect.DeepEqual(got, tt.want)) {
				t.Fatalf("Parse(%q) = %#v, %v; want %#v, %v", tt.args, got, ok, tt.want, tt.ok)
			}
		})
	}
}

func TestFormat(t *testing.T) {
	tests := []struct {
		input        string
		json, detail bool
		want         string
	}{
		{`{"z":"<>&","a":"x"}`, true, false, "{\"z\":\"<>&\",\"a\":\"x\"}\n"},
		{`{"items":[],"nextCursor":null}`, false, false, "No items.\n"},
		{`{"items":[{"shortId":"x\t1","status":"ready","title":"a\nb","priority":2}],"nextCursor":"c\u2028"}`, false, false, "x\\t1\tready\ta\\nb\tp2\nNext cursor: c\\u2028\n"},
		{`{"shortId":"x","body":"a\nb\tc\rd","other":"\u0001\u0085\u202e\u2066","nested":{"a":"<>&"}}`, false, true, "shortId: x\nbody: a\nb\tc\\rd\nother: \\x01\\x85\\u202e\\u2066\nnested: {\"a\":\"<>&\"}\n"},
		{`{"groups":[{"name":"a"},null,"x"],"nextCursor":null}`, false, false, "{\"name\":\"a\"}\nnull\n\"x\"\n"},
		{`null`, false, false, "null\n"},
		{`{"items":[{"name":"N","status":"S"}],"nextCursor":null}`, false, false, "N\tS\n"},
	}
	for _, tt := range tests {
		got, ok := Format([]byte(tt.input), tt.json, tt.detail)
		if !ok || string(got) != tt.want {
			t.Errorf("Format(%s) = %q, %v; want %q", tt.input, got, ok, tt.want)
		}
	}
	for _, input := range []string{`{`, `{"items":null}`} {
		if _, ok := Format([]byte(input), false, false); ok {
			t.Errorf("accepted %s", input)
		}
	}
}
