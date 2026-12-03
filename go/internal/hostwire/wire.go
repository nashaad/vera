package hostwire

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	identityBudget = 250 * time.Millisecond
	connectBudget  = 5 * time.Second
	responseBudget = 10 * time.Second
	identityLimit  = 4096
	frameLimit     = 64 * 1024 * 1024
)

var capabilityName = regexp.MustCompile(`^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*\.v[1-9][0-9]*$`)

type identity struct {
	PID       int
	StartedAt string
	BuildID   string
	Arc       bool
}

func requestIdentity(socket string) (identity, error) {
	deadline := time.Now().Add(identityBudget)
	conn, err := net.DialTimeout("unix", socket, identityBudget)
	if err != nil {
		return identity{}, err
	}
	defer conn.Close()
	if err := conn.SetDeadline(deadline); err != nil {
		return identity{}, err
	}
	if _, err := conn.Write([]byte("{\"type\":\"host_identity\"}\n")); err != nil {
		return identity{}, err
	}
	line, err := readFrame(conn, identityLimit, 0)
	if err != nil {
		return identity{}, err
	}
	return parseIdentity(line)
}

func parseIdentity(line []byte) (identity, error) {
	var reply struct {
		Type             string          `json:"type"`
		PID              int             `json:"pid"`
		StartedAt        string          `json:"started_at"`
		BuildID          string          `json:"build_id"`
		Role             json.RawMessage `json:"role"`
		WorkerGeneration json.RawMessage `json:"worker_generation"`
		Capabilities     json.RawMessage `json:"capabilities"`
	}
	if !utf8.Valid(line) || json.Unmarshal(line, &reply) != nil || reply.Type != "host_identity" || reply.PID <= 0 || reply.BuildID == "" {
		return identity{}, errInvalid
	}
	if len(reply.Role) > 0 && string(reply.Role) != `"host"` {
		return identity{}, errInvalid
	}
	if _, err := time.Parse(time.RFC3339Nano, reply.StartedAt); err != nil {
		return identity{}, errInvalid
	}
	if len(reply.WorkerGeneration) > 0 {
		var n int64
		if json.Unmarshal(reply.WorkerGeneration, &n) != nil || n < 1 || n > 9007199254740991 {
			return identity{}, errInvalid
		}
	}
	var names []string
	if json.Unmarshal(reply.Capabilities, &names) != nil || names == nil || len(names) > 64 {
		return identity{}, errInvalid
	}
	seen := make(map[string]bool, len(names))
	for _, name := range names {
		if !capabilityName.MatchString(name) || seen[name] {
			return identity{}, errInvalid
		}
		seen[name] = true
	}
	return identity{PID: reply.PID, StartedAt: reply.StartedAt, BuildID: reply.BuildID, Arc: seen["arc.v1"]}, nil
}

func readFrame(conn net.Conn, max int, silence time.Duration) ([]byte, error) {
	var frame []byte
	chunk := make([]byte, 32*1024)
	for {
		if silence > 0 {
			if err := conn.SetReadDeadline(time.Now().Add(silence)); err != nil {
				return nil, err
			}
		}
		n, err := conn.Read(chunk)
		if n > 0 {
			if i := bytes.IndexByte(chunk[:n], '\n'); i >= 0 {
				if len(frame)+i > max {
					return nil, errInvalid
				}
				return append(frame, chunk[:i]...), nil
			}
			if len(frame)+n > max {
				return nil, errInvalid
			}
			frame = append(frame, chunk[:n]...)
		}
		if err != nil {
			return nil, err
		}
	}
}

func requestID() (string, error) {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return "", err
	}
	id[6] = id[6]&0x0f | 0x40
	id[8] = id[8]&0x3f | 0x80
	var text [36]byte
	hex.Encode(text[0:8], id[0:4])
	text[8] = '-'
	hex.Encode(text[9:13], id[4:6])
	text[13] = '-'
	hex.Encode(text[14:18], id[6:8])
	text[18] = '-'
	hex.Encode(text[19:23], id[8:10])
	text[23] = '-'
	hex.Encode(text[24:], id[10:])
	return string(text[:]), nil
}

var ErrNotSent = errors.New("request not sent")

// Failure is an outcome after the request was written; Message is the TypeScript client's error text.
type Failure struct {
	Message string
}

func (f *Failure) Error() string { return f.Message }

const (
	transportFailure = "The host connection was lost or returned an invalid response."
	invalidJSON      = "Invalid arc response JSON"
	invalidIdentity  = "Invalid arc response identity"
	invalidResponse  = "Invalid arc response"
)

type Reply struct {
	Result         json.RawMessage
	StoreRecreated bool
}

func failureCode(raw json.RawMessage) bool {
	code, ok := stringValue(raw)
	switch code {
	case "invalid_request", "not_found", "conflict", "too_large", "unavailable", "result_too_large":
		return ok
	}
	return false
}

func reason(raw json.RawMessage) (string, bool) {
	message, ok := stringValue(raw)
	if !ok || strings.TrimFunc(message, jsSpace) == "" {
		return "", false
	}
	units := 0
	for _, r := range message {
		units++
		if r > 0xffff {
			units++
		}
	}
	return message, units <= 1024
}

func (h *Host) Request(operation string, params map[string]any, valid func(json.RawMessage) bool) (Reply, error) {
	conn, err := net.DialTimeout("unix", h.socket, connectBudget)
	if err != nil {
		return Reply{}, ErrNotSent
	}
	defer conn.Close()
	id, err := requestID()
	if err != nil {
		return Reply{}, ErrNotSent
	}
	message := make(map[string]any, len(params)+2)
	for key, value := range params {
		message[key] = value
	}
	message["type"] = "arc_" + operation
	message["request_id"] = id
	frame, err := json.Marshal(message)
	if err != nil || len(frame)+1 > frameLimit {
		return Reply{}, ErrNotSent
	}
	if err := conn.SetWriteDeadline(time.Now().Add(responseBudget)); err != nil {
		return Reply{}, ErrNotSent
	}
	if _, err := conn.Write(append(frame, '\n')); err != nil {
		return Reply{}, &Failure{transportFailure}
	}
	line, err := readFrame(conn, frameLimit, responseBudget)
	if err != nil {
		return Reply{}, &Failure{transportFailure}
	}
	if !utf8.Valid(line) || !json.Valid(line) {
		return Reply{}, &Failure{invalidJSON}
	}
	var reply map[string]json.RawMessage
	if json.Unmarshal(line, &reply) != nil || reply == nil {
		return Reply{}, &Failure{invalidIdentity}
	}
	requestID, _ := stringValue(reply["request_id"])
	replyOperation, _ := stringValue(reply["operation"])
	if requestID != id || replyOperation != "arc_"+operation {
		return Reply{}, &Failure{invalidIdentity}
	}
	kind, _ := stringValue(reply["type"])
	if kind == "arc_failed" && failureCode(reply["code"]) {
		if message, ok := reason(reply["message"]); ok {
			return Reply{}, &Failure{message}
		}
	}
	recreated, hasRecreated := reply["storeRecreated"]
	if kind != "arc_result" || !valid(reply["result"]) || (hasRecreated && string(recreated) != "true") {
		return Reply{}, &Failure{invalidResponse}
	}
	return Reply{Result: reply["result"], StoreRecreated: hasRecreated}, nil
}
