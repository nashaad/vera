package hostwire

import (
	"encoding/json"
	"regexp"
)

var placeName = regexp.MustCompile(`^[a-z][a-z0-9]{0,15}$`)

func stringValue(raw json.RawMessage) (string, bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return "", false
	}
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return "", false
	}
	return value, true
}

func nullableString(raw json.RawMessage) bool {
	if string(raw) == "null" {
		return true
	}
	_, ok := stringValue(raw)
	return ok
}

func integer(raw json.RawMessage) bool {
	if len(raw) == 0 || string(raw) == "null" {
		return false
	}
	var n int64
	return json.Unmarshal(raw, &n) == nil && n >= -9007199254740991 && n <= 9007199254740991
}

func nullableInteger(raw json.RawMessage) bool {
	return string(raw) == "null" || integer(raw)
}

func validTask(raw json.RawMessage, detail bool) bool {
	var item map[string]json.RawMessage
	if json.Unmarshal(raw, &item) != nil || item == nil {
		return false
	}
	for _, key := range []string{"id", "shortId", "place", "title", "topic", "createdAt", "updatedAt"} {
		if _, ok := stringValue(item[key]); !ok {
			return false
		}
	}
	place, _ := stringValue(item["place"])
	if !placeName.MatchString(place) {
		return false
	}
	kind, ok := stringValue(item["kind"])
	if !ok || (kind != "task" && kind != "todo") {
		return false
	}
	status, ok := stringValue(item["status"])
	if !ok {
		return false
	}
	switch status {
	case "draft", "needs_breakdown", "ready", "in_progress", "review", "blocked", "done", "failed":
	default:
		return false
	}
	for _, key := range []string{"number", "priority", "bodyVersion"} {
		if !integer(item[key]) {
			return false
		}
	}
	for _, key := range []string{"project", "epic"} {
		if !nullableInteger(item[key]) {
			return false
		}
	}
	for _, key := range []string{"projectName", "epicName", "parent", "assignee", "dueAt", "createdSession", "archivedAt"} {
		if !nullableString(item[key]) {
			return false
		}
	}
	body, hasBody := item["body"]
	if !detail {
		return !hasBody
	}
	_, ok = stringValue(body)
	return hasBody && ok
}

func ValidResult(operation string, raw json.RawMessage) bool {
	if operation == "get_task" {
		return validTask(raw, true)
	}
	if operation != "list_tasks" && operation != "list_todos" && operation != "list_ready" {
		return false
	}
	var page map[string]json.RawMessage
	if json.Unmarshal(raw, &page) != nil || page == nil || !nullableString(page["nextCursor"]) {
		return false
	}
	var items []json.RawMessage
	if json.Unmarshal(page["items"], &items) != nil || items == nil || len(items) > 200 {
		return false
	}
	for _, item := range items {
		if !validTask(item, false) {
			return false
		}
	}
	return true
}

var commentKinds = map[string]bool{"block": true, "comment": true, "unblock": true, "close": true, "edit": true}
var commentLabels = map[string]bool{"": true, "decided": true, "accepted": true, "sent_back": true, "finding": true, "status": true}

func validComment(raw json.RawMessage) bool {
	var item map[string]json.RawMessage
	if json.Unmarshal(raw, &item) != nil || item == nil || !integer(item["id"]) {
		return false
	}
	for _, key := range []string{"taskId", "body", "createdAt"} {
		if _, ok := stringValue(item[key]); !ok {
			return false
		}
	}
	kind, ok := stringValue(item["kind"])
	if !ok || !commentKinds[kind] {
		return false
	}
	label, ok := stringValue(item["commentKind"])
	if !ok || !commentLabels[label] {
		return false
	}
	var author map[string]json.RawMessage
	if json.Unmarshal(item["author"], &author) != nil || author == nil || !nullableString(author["sessionId"]) {
		return false
	}
	source, ok := stringValue(author["kind"])
	return ok && (source == "user" || source == "session" || source == "import")
}

func ValidWriteResult(operation string, raw json.RawMessage) bool {
	switch operation {
	case "add_comment":
		return validComment(raw)
	case "create_task", "update_task", "archive_task", "transition_task", "create_todo", "update_todo", "archive_todo":
		return validTask(raw, true)
	}
	return false
}
