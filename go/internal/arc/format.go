package arc

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"unicode/utf8"
)

type field struct {
	key   string
	value json.RawMessage
}

func object(raw []byte) ([]field, bool) {
	d := json.NewDecoder(bytes.NewReader(raw))
	tok, err := d.Token()
	if err != nil || tok != json.Delim('{') {
		return nil, false
	}
	var fields []field
	for d.More() {
		k, err := d.Token()
		if err != nil {
			return nil, false
		}
		var v json.RawMessage
		if d.Decode(&v) != nil {
			return nil, false
		}
		fields = append(fields, field{k.(string), v})
	}
	if _, err = d.Token(); err != nil {
		return nil, false
	}
	if _, err = d.Token(); err != io.EOF {
		return nil, false
	}
	return fields, true
}

func lookup(fields []field, key string) (json.RawMessage, bool) {
	for _, f := range fields {
		if f.key == key {
			return f.value, true
		}
	}
	return nil, false
}

func text(raw []byte) (string, bool) {
	if len(raw) == 0 || bytes.Equal(raw, []byte("null")) {
		return "", true
	}
	if raw[0] == '"' {
		var s string
		if json.Unmarshal(raw, &s) != nil {
			return "", false
		}
		return s, true
	}
	if !json.Valid(raw) {
		return "", false
	}
	var compact bytes.Buffer
	if json.Compact(&compact, raw) != nil {
		return "", false
	}
	return compact.String(), true
}

func plain(s string, multiline bool) string {
	var b strings.Builder
	for _, c := range s {
		switch {
		case c == '\n' && !multiline:
			b.WriteString(`\n`)
		case c == '\t' && !multiline:
			b.WriteString(`\t`)
		case c == '\r':
			b.WriteString(`\r`)
		case (c < 0x20 && !(multiline && (c == '\n' || c == '\t'))) || (c >= 0x7f && c <= 0x9f):
			fmt.Fprintf(&b, `\x%02x`, c)
		case (c >= 0x2028 && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069):
			fmt.Fprintf(&b, `\u%04x`, c)
		default:
			b.WriteRune(c)
		}
	}
	return b.String()
}

func recordLine(fields []field) (string, bool) {
	get := func(key string) (string, bool) {
		raw, _ := lookup(fields, key)
		s, ok := text(raw)
		return plain(s, false), ok
	}
	if _, ok := lookup(fields, "shortId"); ok {
		id, a := get("shortId")
		status, b := get("status")
		title, c := get("title")
		priority, d := get("priority")
		return id + "\t" + status + "\t" + title + "\tp" + priority, a && b && c && d
	}
	if _, ok := lookup(fields, "projectName"); ok {
		key, a := get("key")
		project, b := get("projectName")
		name, c := get("name")
		status, d := get("status")
		return key + "\t" + project + "\t" + name + "\t" + status, a && b && c && d
	}
	name, a := get("name")
	status, b := get("status")
	return name + "\t" + status, a && b
}

func SurrogateEscape(result []byte) bool {
	return bytes.Contains(bytes.ToLower(result), []byte(`\ud`))
}

func ErrorLine(detail string) string {
	message := plain(detail, false)
	if !strings.HasSuffix(message, ".") {
		message += "."
	}
	return "vera arc: " + message + "\n"
}

func Format(result []byte, jsonOutput, detail bool) ([]byte, bool) {
	if !utf8.Valid(result) || !json.Valid(result) {
		return nil, false
	}
	if jsonOutput {
		return append(append([]byte{}, result...), '\n'), true
	}
	fields, isObject := object(result)
	if isObject {
		for _, key := range []string{"items", "groups"} {
			raw, exists := lookup(fields, key)
			if !exists {
				continue
			}
			var items []json.RawMessage
			if len(raw) == 0 || raw[0] != '[' || json.Unmarshal(raw, &items) != nil {
				return nil, false
			}
			var b strings.Builder
			if len(items) == 0 {
				b.WriteString("No items.\n")
			}
			for _, item := range items {
				itemFields, obj := object(item)
				_, short := lookup(itemFields, "shortId")
				_, name := lookup(itemFields, "name")
				_, status := lookup(itemFields, "status")
				if key == "items" && obj && (short || (name && status)) {
					line, ok := recordLine(itemFields)
					if !ok {
						return nil, false
					}
					b.WriteString(line)
				} else {
					var compact bytes.Buffer
					if json.Compact(&compact, item) != nil {
						return nil, false
					}
					b.WriteString(plain(compact.String(), false))
				}
				b.WriteByte('\n')
			}
			cursor, ok := lookup(fields, "nextCursor")
			if !ok {
				b.WriteString("Next cursor: \n")
			} else if !bytes.Equal(cursor, []byte("null")) {
				s, ok := text(cursor)
				if !ok {
					return nil, false
				}
				b.WriteString("Next cursor: " + plain(s, false) + "\n")
			}
			return []byte(b.String()), true
		}
		_, short := lookup(fields, "shortId")
		_, name := lookup(fields, "name")
		_, body := lookup(fields, "body")
		_, comment := lookup(fields, "commentKind")
		if short || name || (body && comment) {
			if !detail {
				line, ok := recordLine(fields)
				return []byte(line + "\n"), ok
			}
			var b strings.Builder
			for _, f := range fields {
				s, ok := text(f.value)
				if !ok {
					return nil, false
				}
				b.WriteString(plain(f.key, false) + ": " + plain(s, f.key == "body" || f.key == "brief") + "\n")
			}
			return []byte(b.String()), true
		}
	}
	var compact bytes.Buffer
	if json.Compact(&compact, result) != nil {
		return nil, false
	}
	return []byte(plain(compact.String(), false) + "\n"), true
}
