package hostwire

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net"
	"regexp"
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

func (h *Host) Request(operation string, params map[string]any) (json.RawMessage, error) {
	conn, err := net.DialTimeout("unix", h.socket, connectBudget)
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	id, err := requestID()
	if err != nil {
		return nil, err
	}
	message := make(map[string]any, len(params)+2)
	for key, value := range params {
		message[key] = value
	}
	message["type"] = "arc_" + operation
	message["request_id"] = id
	frame, err := json.Marshal(message)
	if err != nil {
		return nil, err
	}
	if err := conn.SetWriteDeadline(time.Now().Add(responseBudget)); err != nil {
		return nil, err
	}
	if _, err := conn.Write(append(frame, '\n')); err != nil {
		return nil, err
	}
	line, err := readFrame(conn, frameLimit, responseBudget)
	if err != nil || !utf8.Valid(line) {
		return nil, errInvalid
	}
	var reply struct {
		Type           string          `json:"type"`
		RequestID      string          `json:"request_id"`
		Operation      string          `json:"operation"`
		Result         json.RawMessage `json:"result"`
		StoreRecreated json.RawMessage `json:"storeRecreated"`
	}
	if json.Unmarshal(line, &reply) != nil || reply.Type != "arc_result" || reply.RequestID != id || reply.Operation != "arc_"+operation || len(reply.Result) == 0 || bytes.Equal(reply.Result, []byte("null")) || len(reply.StoreRecreated) != 0 {
		return nil, errInvalid
	}
	return reply.Result, nil
}
