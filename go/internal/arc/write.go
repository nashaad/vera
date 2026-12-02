package arc

var transitions = map[string]bool{
	"publish": true, "start": true, "review": true, "done": true, "fail": true,
	"release": true, "block": true, "unblock": true, "breakdown": true,
}

func recordFields(noun string, edit bool) (map[string]string, map[string]bool) {
	allowed := map[string]string{
		"title": "title", "body": "body", "status": "status", "priority": "priority", "topic": "topic",
		"assignee": "assignee", "due-at": "dueAt", "created-session": "createdSession",
	}
	clears := map[string]bool{"assignee": true, "dueAt": true, "createdSession": true}
	if noun == "task" {
		for flag, name := range map[string]string{"project": "project", "epic": "epic", "parent": "parent"} {
			allowed[flag] = name
			clears[name] = true
		}
		if edit {
			allowed["base-version"] = "baseVersion"
		}
	}
	return allowed, clears
}

func single(positional []string) bool {
	return len(positional) == 1 && positional[0] != ""
}

func parseWrite(noun, action string, args []string) (Request, bool) {
	request := Request{Write: true}
	switch {
	case noun == "task" && transitions[action]:
		allowed := map[string]string{}
		if action == "fail" || action == "block" || action == "unblock" {
			allowed["reason"] = "reason"
		}
		f, ok := parseFlags(args[3:], allowed, nil)
		if !ok || !single(f.positional) {
			return Request{}, false
		}
		request.Params = map[string]any{"ref": f.positional[0], "transition": action}
		if reason, ok := f.values["reason"]; ok {
			if len(reason.(string)) > 64*1024 {
				return Request{}, false
			}
			request.Params["reason"] = reason
		}
		request.Method, request.JSON, request.Detail = "transition_task", f.json, true
	case noun == "task" && action == "comment":
		if len(args) < 4 || args[3] != "add" {
			return Request{}, false
		}
		f, ok := parseFlags(args[4:], map[string]string{"kind": "kind", "entry-kind": "entryKind"}, nil)
		if !ok || len(f.positional) != 2 || f.positional[0] == "" || f.positional[1] == "" {
			return Request{}, false
		}
		input := map[string]any{"body": f.positional[1]}
		kind, hasKind := f.values["kind"]
		entry, hasEntry := f.values["entryKind"]
		if hasEntry && entry == "close" && hasKind {
			return Request{}, false
		}
		if hasKind {
			input["commentKind"] = kind
		}
		if hasEntry {
			input["kind"] = entry
		}
		request.Params = map[string]any{"ref": f.positional[0], "input": input}
		request.Method, request.JSON, request.Detail = "add_comment", f.json, true
	case (noun == "task" || noun == "todo") && (action == "new" || action == "edit"):
		allowed, clears := recordFields(noun, action == "edit")
		f, ok := parseFlags(args[3:], allowed, clears)
		if !ok {
			return Request{}, false
		}
		if _, due := f.values["dueAt"].(string); due {
			return Request{}, false
		}
		if action == "new" {
			if _, titled := f.values["title"]; titled {
				if len(f.positional) != 0 {
					return Request{}, false
				}
			} else if len(f.positional) != 1 {
				return Request{}, false
			} else {
				f.values["title"] = f.positional[0]
			}
			if title, _ := f.values["title"].(string); title == "" {
				return Request{}, false
			}
			request.Params = map[string]any{"input": f.values}
			request.Method = "create_" + noun
		} else {
			if !single(f.positional) {
				return Request{}, false
			}
			request.Params = map[string]any{"ref": f.positional[0]}
			if version, ok := f.values["baseVersion"]; ok {
				delete(f.values, "baseVersion")
				request.Params["options"] = map[string]any{"baseVersion": version}
			}
			request.Params["patch"] = f.values
			request.Method = "update_" + noun
		}
		request.JSON = f.json
	case (noun == "task" || noun == "todo") && action == "archive", noun == "todo" && action == "done":
		f, ok := parseFlags(args[3:], nil, nil)
		if !ok || !single(f.positional) {
			return Request{}, false
		}
		request.Params = map[string]any{"ref": f.positional[0]}
		if action == "done" {
			request.Params["patch"] = map[string]any{"status": "done"}
			request.Method = "update_todo"
		} else {
			request.Method = "archive_" + noun
		}
		request.JSON = f.json
	default:
		return Request{}, false
	}
	return request, true
}
