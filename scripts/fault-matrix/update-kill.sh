#!/bin/sh
# Kill `vera update` at a delay inside a fresh container, then check the install is whole and a rerun completes.
here=$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)
for delay in 0.2 0.5 0.8 1.1 1.4 1.8 2.2 2.6 3.0 3.5 4.0 5.0 6.0 8.0 10.0 12.0 15.0 20.0; do
  docker run --rm -v "$here:/fault:ro" --add-host api.github.com:host-gateway --add-host github.com:host-gateway \
    "${FAULT_IMAGE:-vera-test:base-a7}" sh /fault/kill-inner.sh "$delay" 2>&1 | tail -1
done
