package airlock

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

// The exec socket speaks length-prefixed frames: one type byte, a big-endian
// uint32 length, then the payload. A connection carries one request: the
// client sends a request frame, optionally stdin frames, and the server answers
// with output frames and one final frame. Closing the connection early cancels
// the request, and the guest kills the command's process group.
const (
	FrameRequest  byte = 'Q' // client: JSON Request
	FrameStdin    byte = 'I' // client: stdin bytes
	FrameStdinEOF byte = 'E' // client: no more stdin
	FrameStdout   byte = 'O' // server: stdout bytes
	FrameStderr   byte = 'R' // server: stderr bytes
	FrameExit     byte = 'X' // server: JSON ExitStatus, final
	FrameAnswer   byte = 'A' // server: JSON Answer, final
	FrameFailure  byte = 'F' // server: JSON Failure, final
)

// MaxFrame bounds a single frame so a confused peer cannot make the other side
// allocate without limit.
const MaxFrame = 64 << 20

// Request is the first frame on every connection.
type Request struct {
	Op string `json:"op"`

	// exec
	Command   string            `json:"command,omitempty"` // run by bash -c
	Argv      []string          `json:"argv,omitempty"`    // run directly when Command is empty
	Cwd       string            `json:"cwd,omitempty"`
	Env       map[string]string `json:"env,omitempty"`
	TimeoutMs int64             `json:"timeout_ms,omitempty"`
	Stdin     bool              `json:"stdin,omitempty"`

	// file ops
	Path     string `json:"path,omitempty"`
	Data     []byte `json:"data,omitempty"`
	Offset   int64  `json:"offset,omitempty"`
	MaxBytes int64  `json:"max_bytes,omitempty"`
	Mkdirs   bool   `json:"mkdirs,omitempty"`
	Mode     uint32 `json:"mode,omitempty"`

	// fetch
	URL     string            `json:"url,omitempty"`
	Method  string            `json:"method,omitempty"`
	Headers map[string]string `json:"headers,omitempty"`
}

// ExitStatus ends an exec.
type ExitStatus struct {
	ExitCode int    `json:"exit_code"`
	Signal   string `json:"signal,omitempty"`
	TimedOut bool   `json:"timed_out,omitempty"`
}

// FileInfo describes one guest path as the tool user sees it.
type FileInfo struct {
	Name    string `json:"name"`
	Path    string `json:"path,omitempty"`
	Kind    string `json:"kind"` // file, dir, symlink, other
	Size    int64  `json:"size"`
	Mode    uint32 `json:"mode"`
	ModTime int64  `json:"mtime_ms"`
	Target  string `json:"target,omitempty"`
}

// Answer ends a file op, ping or fetch.
type Answer struct {
	Data      []byte            `json:"data,omitempty"`
	Size      int64             `json:"size,omitempty"`
	Truncated bool              `json:"truncated,omitempty"`
	Path      string            `json:"path,omitempty"`
	Info      *FileInfo         `json:"info,omitempty"`
	Entries   []FileInfo        `json:"entries,omitempty"`
	Created   []string          `json:"created,omitempty"`
	Status    int               `json:"status,omitempty"`
	Headers   map[string]string `json:"headers,omitempty"`
	FinalURL  string            `json:"final_url,omitempty"`
	User      string            `json:"user,omitempty"`
	UID       int               `json:"uid,omitempty"`
	Version   string            `json:"version,omitempty"`
}

// Failure ends a request that could not be carried out. Code mirrors errno
// names (ENOENT, EACCES, EROFS, ...) where there is one.
type Failure struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (f *Failure) Error() string {
	if f.Code == "" {
		return f.Message
	}
	return f.Code + ": " + f.Message
}

// WriteFrame writes one frame.
func WriteFrame(w io.Writer, kind byte, payload []byte) error {
	if len(payload) > MaxFrame {
		return fmt.Errorf("airlock: frame of %d bytes exceeds limit", len(payload))
	}
	var header [5]byte
	header[0] = kind
	binary.BigEndian.PutUint32(header[1:], uint32(len(payload)))
	if _, err := w.Write(header[:]); err != nil {
		return err
	}
	if len(payload) == 0 {
		return nil
	}
	_, err := w.Write(payload)
	return err
}

// WriteJSON writes one frame holding v as JSON.
func WriteJSON(w io.Writer, kind byte, v any) error {
	payload, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return WriteFrame(w, kind, payload)
}

// ReadFrame reads one frame.
func ReadFrame(r io.Reader) (byte, []byte, error) {
	var header [5]byte
	if _, err := io.ReadFull(r, header[:]); err != nil {
		return 0, nil, err
	}
	size := binary.BigEndian.Uint32(header[1:])
	if size > MaxFrame {
		return 0, nil, errors.New("airlock: frame exceeds limit")
	}
	payload := make([]byte, size)
	if _, err := io.ReadFull(r, payload); err != nil {
		if errors.Is(err, io.EOF) {
			err = io.ErrUnexpectedEOF
		}
		return 0, nil, err
	}
	return header[0], payload, nil
}
