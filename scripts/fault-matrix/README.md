# Fault matrix

Container-level checks for `vera update` and for the processes of a live host. They need Docker, a local release feed, and a base image.

- `feed-server.ts`: a Bun HTTPS server that stands in for the release API on `api.github.com` and `github.com`. It reads tarballs from `$FAULT_FEED_DIR/dl/<tag>/`. It needs a certificate at `cert.pem` and `key.pem` in its own directory, and the container must trust that certificate.
- `update-kill.sh`: kills `vera update` at a set of delays inside fresh containers, then checks the install is whole and a rerun completes.
- `update-steps.sh`: crashes `vera update` at each named release step (`VERA_UPDATE_EXIT_AT`), then checks and reruns.
- `process-check.sh`: kills the host, the session worker or the page server of a live host, then checks what is still running and whether a fresh start works. Set `ROLES` to pick roles.

Set `FAULT_IMAGE` to the base image that has Vera installed, and `FAULT_FEED_DIR` to the feed directory. Defaults are `vera-test:base-a7` and `/tmp/feed`.

- `lib.sh`, `kill-inner.sh`, `steps-inner.sh`: the checks that run inside each container. The scripts above mount this directory at `/fault`.

Run one after the other. Each check takes a minute or two per row. Output is one line per row. A row is healthy when `answers=yes` and `boots=yes` right after the fault (the install still starts a host), `rerun=0`, `final` names the target build, and `final_boots=yes`. `boots` starts the host in a throwaway home, as the release self-check does, so it catches a build that answers `--version` but cannot start.

The repo test suite covers the same steps at the function level (`test/release/update-kill.test.ts`, `test/host/page-server-restart.test.ts`). These scripts are the end-to-end check on a packed build.
