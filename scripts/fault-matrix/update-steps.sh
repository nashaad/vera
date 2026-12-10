#!/bin/sh
# Crash the update at each named release step (VERA_UPDATE_EXIT_AT, the existing crash seam), then check and rerun.
here=$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)
for step in update:release-staged update:before-switch install:checked install:activated activate:start activate:current-linked activate:rollback-linked activate:launcher-written; do
  docker run --rm -v "$here:/fault:ro" -e "VERA_UPDATE_EXIT_AT=$step" --add-host api.github.com:host-gateway --add-host github.com:host-gateway \
    "${FAULT_IMAGE:-vera-test:base-a7}" sh /fault/steps-inner.sh 2>&1 | tail -1
done
