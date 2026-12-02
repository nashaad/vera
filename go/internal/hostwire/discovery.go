package hostwire

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unicode/utf8"
)

var errInvalid = errors.New("invalid host")

const maxMetadataBytes = 1 << 20

type Host struct {
	socket string
}

type hostLock struct {
	SchemaVersion int             `json:"schema_version"`
	PID           int             `json:"pid"`
	StartedAt     string          `json:"started_at"`
	SocketPath    string          `json:"socket_path"`
	BuildID       string          `json:"build_id"`
	ProjectRoot   json.RawMessage `json:"project_root"`
	Role          json.RawMessage `json:"role"`
	WorkerCount   json.RawMessage `json:"worker_count"`
}

func readMetadata(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxMetadataBytes+1))
	if err != nil || len(data) > maxMetadataBytes {
		return nil, errInvalid
	}
	return data, nil
}

func metadataString(value json.RawMessage) bool {
	if len(value) == 0 {
		return true
	}
	var s string
	return json.Unmarshal(value, &s) == nil && s != "" && string(value) != "null"
}

func (lock hostLock) valid() bool {
	if lock.SchemaVersion < 1 || lock.SchemaVersion > 3 || lock.PID <= 0 || lock.SocketPath == "" || lock.BuildID == "" || !metadataString(lock.ProjectRoot) {
		return false
	}
	if len(lock.Role) > 0 && string(lock.Role) != `"host"` {
		return false
	}
	if len(lock.WorkerCount) > 0 {
		var n int64
		if json.Unmarshal(lock.WorkerCount, &n) != nil || n < 1 || n > 9007199254740991 {
			return false
		}
	}
	_, err := time.Parse(time.RFC3339Nano, lock.StartedAt)
	return err == nil
}

func jsSpace(r rune) bool {
	return (r >= '\u0009' && r <= '\u000d') || r == '\u0020' || r == '\u00a0' || r == '\u1680' ||
		(r >= '\u2000' && r <= '\u200a') || r == '\u2028' || r == '\u2029' || r == '\u202f' ||
		r == '\u205f' || r == '\u3000' || r == '\ufeff'
}

func ResolveHome() (string, error) {
	if home := strings.TrimFunc(os.Getenv("VERA_HOME"), jsSpace); home != "" {
		if !utf8.ValidString(home) {
			return "", errInvalid
		}
		return home, nil
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" || !utf8.ValidString(home) {
		return "", errInvalid
	}
	return filepath.Join(home, ".vera"), nil
}

func ReadBuildID(executable string) (string, error) {
	resolved, err := filepath.EvalSymlinks(executable)
	if err != nil {
		return "", err
	}
	data, err := readMetadata(filepath.Join(filepath.Dir(resolved), "manifest.json"))
	if err != nil {
		return "", err
	}
	var stamp map[string]json.RawMessage
	if json.Unmarshal(data, &stamp) != nil || stamp == nil || string(stamp["layout_version"]) != "1" {
		return "", errInvalid
	}
	for _, key := range []string{"product_version", "source_revision", "build_id", "platform", "arch", "built_at"} {
		value, ok := stringValue(stamp[key])
		if !ok || value == "" {
			return "", errInvalid
		}
	}
	if !integer(stamp["protocol_version"]) || (len(stamp["relaunch_record_version"]) > 0 && !integer(stamp["relaunch_record_version"])) {
		return "", errInvalid
	}
	digest, ok := stringValue(stamp["asset_digest"])
	if !ok || !strings.HasPrefix(digest, "sha256:") {
		return "", errInvalid
	}
	var artifacts []string
	if json.Unmarshal(stamp["artifacts"], &artifacts) != nil || len(artifacts) == 0 {
		return "", errInvalid
	}
	seen := make(map[string]bool, len(artifacts))
	for _, artifact := range artifacts {
		switch artifact {
		case "cli", "tui", "host", "worker", "annex", "annex_assets", "builtins":
			seen[artifact] = true
		default:
			return "", errInvalid
		}
	}
	if !seen["annex"] || !seen["annex_assets"] {
		return "", errInvalid
	}
	buildID, _ := stringValue(stamp["build_id"])
	return buildID, nil
}

func Discover(home, buildID string) (*Host, error) {
	if home == "" || buildID == "" {
		return nil, errInvalid
	}
	runtimeDir := filepath.Join(home, "runtime")
	for _, dir := range []string{home, runtimeDir} {
		info, err := os.Stat(dir)
		if err != nil || !info.IsDir() {
			return nil, errInvalid
		}
	}
	for _, legacy := range []string{"user", "profiles"} {
		if _, err := os.Stat(filepath.Join(home, legacy)); err == nil || !os.IsNotExist(err) {
			return nil, errInvalid
		}
	}
	socket := filepath.Join(runtimeDir, "host.sock")
	limit := 108
	if runtime.GOOS == "darwin" {
		limit = 104
	}
	if len(socket) >= limit {
		return nil, errInvalid
	}
	data, err := readMetadata(filepath.Join(runtimeDir, "host.json"))
	if err != nil {
		return nil, err
	}
	var lock hostLock
	if json.Unmarshal(data, &lock) != nil || !lock.valid() || lock.SocketPath != socket || lock.BuildID != buildID {
		return nil, errInvalid
	}
	id, err := requestIdentity(socket)
	if err != nil || id.PID != lock.PID || id.StartedAt != lock.StartedAt || id.BuildID != buildID || !id.Arc {
		return nil, errInvalid
	}
	return &Host{socket: socket}, nil
}
