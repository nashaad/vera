# Shared checks. The fault scripts mount this directory at /fault and source this file inside the test container.
V=$HOME/.local/bin/vera
SHARE=$HOME/.local/share/vera

# Starts the host of the current build in a throwaway home, as the release self-check does, then stops it.
# Prints yes when the host reports ready. --version alone passes for a build whose host cannot start.
boots() {
  h=$(mktemp -d)
  printf '%s\n' '{"schema_version":1,"provider":"stub","model":"stub-model","approval_mode":"auto","curated_models_url":"","providers":{"stub":{"protocol":"openai-chat","base_url":"http://127.0.0.1:1/v1","credential":"none"}}}' >"$h/config.json"
  out=$(VERA_HOME=$h "$V" boot --json 2>/dev/null | tail -1)
  VERA_HOME=$h "$V" host reset --yes >/dev/null 2>&1
  rm -rf "$h"
  case "$out" in *'"type":"ready"'*) echo yes ;; *) echo no ;; esac
}

# Prints yes when the launcher answers --version, with its real exit status.
answers() {
  if "$V" --version >/dev/null 2>&1; then echo yes; else echo no; fi
}

link() {
  readlink "$SHARE/$1" 2>/dev/null || echo none
}

leftovers() {
  ls -a "$SHARE" | grep -E '^\.(staging|update|current|rollback)|upgrade.json|\.lock' | tr '\n' ' '
}

# A killed update can leave its children running and holding the update lock. Stop the whole tree before a rerun.
stop_update_tree() {
  for p in /proc/[0-9]*; do
    grep -qE 'vera-[b]in|tar -[x]zf' "$p/cmdline" 2>/dev/null && kill -9 "${p#/proc/}" 2>/dev/null
  done
  sleep 1
}
