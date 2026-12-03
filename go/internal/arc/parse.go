package arc

import (
	"strconv"
	"strings"
)

type Request struct {
	Method string
	Params map[string]any
	JSON   bool
	Detail bool
	Write  bool
}

type flags struct {
	values     map[string]any
	positional []string
	json       bool
}

var integerFields = map[string]bool{"limit": true, "maxPriority": true, "staleAfterMs": true, "priority": true, "baseVersion": true}

func parseFlags(args []string, allowed map[string]string, clears map[string]bool) (flags, bool) {
	f := flags{values: map[string]any{}}
	end := false
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if end {
			f.positional = append(f.positional, arg)
			continue
		}
		if arg == "--" {
			end = true
			continue
		}
		if arg == "--json" {
			if f.json {
				return flags{}, false
			}
			f.json = true
			continue
		}
		if !strings.HasPrefix(arg, "--") {
			f.positional = append(f.positional, arg)
			continue
		}
		flag, value, equal := strings.Cut(arg[2:], "=")
		clear := strings.HasPrefix(flag, "clear-")
		if clear {
			flag = strings.TrimPrefix(flag, "clear-")
		}
		name, ok := allowed[flag]
		if !ok || (clear && !clears[name]) {
			return flags{}, false
		}
		if _, exists := f.values[name]; exists {
			return flags{}, false
		}
		if clear || name == "includeArchived" {
			if equal {
				return flags{}, false
			}
			if clear {
				f.values[name] = nil
			} else {
				f.values[name] = true
			}
			continue
		}
		if !equal {
			i++
			if i >= len(args) || strings.HasPrefix(args[i], "--") {
				return flags{}, false
			}
			value = args[i]
		}
		if integerFields[name] {
			n, ok := safeInteger(value, true)
			if !ok {
				return flags{}, false
			}
			f.values[name] = n
		} else if name == "epic" {
			if n, ok := safeInteger(value, false); ok {
				f.values[name] = n
			} else {
				f.values[name] = value
			}
		} else {
			f.values[name] = value
		}
	}
	return f, true
}

func Parse(args []string) (Request, bool) {
	var request Request
	for _, arg := range args {
		if arg == "-h" || arg == "--help" {
			return request, false
		}
	}
	if len(args) < 3 || args[0] != "arc" {
		return request, false
	}
	noun, action := args[1], args[2]
	allowed := map[string]string{}
	clears := map[string]bool{}
	switch {
	case noun == "task" && action == "show":
		request.Method, request.Detail = "get_task", true
	case noun == "task" && action == "ready":
		request.Method, request.Detail = "list_ready", true
		allowed["limit"], allowed["cursor"] = "limit", "cursor"
	case (noun == "task" || noun == "todo") && action == "list":
		if noun == "task" {
			request.Method = "list_tasks"
		} else {
			request.Method = "list_todos"
		}
		for flag, name := range map[string]string{"limit": "limit", "cursor": "cursor", "order": "order", "include-archived": "includeArchived", "status": "status", "project": "project", "epic": "epic", "parent": "parent", "kind": "kind", "q": "q", "topic": "topic", "assignee": "assignee", "comment-kind": "commentKind", "max-priority": "maxPriority", "stale-after-ms": "staleAfterMs"} {
			allowed[flag] = name
		}
		for _, name := range []string{"project", "epic", "parent", "assignee"} {
			clears[name] = true
		}
	default:
		return parseWrite(noun, action, args)
	}
	f, ok := parseFlags(args[3:], allowed, clears)
	if !ok {
		return Request{}, false
	}
	request.JSON = f.json
	values, positional := f.values, f.positional
	if noun == "todo" {
		if _, ok := values["project"]; ok {
			return Request{}, false
		}
		if _, ok := values["epic"]; ok {
			return Request{}, false
		}
	}
	if action == "show" {
		if len(positional) != 1 || positional[0] == "" {
			return Request{}, false
		}
		request.Params = map[string]any{"ref": positional[0]}
	} else {
		if len(positional) != 0 {
			return Request{}, false
		}
		request.Params = map[string]any{"options": values}
	}
	return request, true
}

func safeInteger(s string, signed bool) (int64, bool) {
	if s == "" {
		return 0, false
	}
	digits := s
	if signed && strings.HasPrefix(digits, "-") {
		digits = digits[1:]
	}
	if digits == "" {
		return 0, false
	}
	for _, c := range digits {
		if c < '0' || c > '9' {
			return 0, false
		}
	}
	digits = strings.TrimLeft(digits, "0")
	if digits == "" {
		return 0, true
	}
	if signed && strings.HasPrefix(s, "-") {
		digits = "-" + digits
	}
	n, err := strconv.ParseInt(digits, 10, 64)
	return n, err == nil && n >= -9007199254740991 && n <= 9007199254740991
}
