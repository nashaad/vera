#!/bin/sh
# Kill the update at each named release step (VERA_UPDATE_EXIT_AT, the existing crash seam), then check and rerun.
for step in update:release-staged update:before-switch install:activated activate:start activate:rollback-linked activate:current-linked activate:launcher-written; do
  out=$(docker run --rm -e VERA_UPDATE_EXIT_AT=$step --add-host api.github.com:host-gateway --add-host github.com:host-gateway ${FAULT_IMAGE:-vera-test:base-a7} sh -c "
    V=\$HOME/.local/bin/vera
    \$V update > /tmp/u.log 2>&1; crash=\$?
    unset VERA_UPDATE_EXIT_AT
    cur=\$(readlink \$HOME/.local/share/vera/current)
    fac=\$(readlink \$HOME/.local/share/vera/factory); rb=\$(readlink \$HOME/.local/share/vera/known-good)
    ver=\$(\$V --version 2>&1 | head -1)
    ok_launcher=\$(sh \$HOME/.local/bin/vera --version >/dev/null 2>&1 && echo yes || echo no)
    stale=\$(ls -a \$HOME/.local/share/vera | grep -E '^\.(staging|update|current|rollback)|upgrade.json|\.lock' | tr '\n' ' ')
    for p in /proc/[0-9]*; do grep -qE 'vera-[b]in|tar -[x]zf' \$p/cmdline 2>/dev/null && kill -9 \${p#/proc/} 2>/dev/null; done; sleep 1
    \$V update > /tmp/u2.log 2>&1; rerun=\$?
    final=\$(\$V --version 2>&1 | head -1)
    echo \"step=$step crash_exit=\$crash cur=\$cur known_good=\$rb factory=\$fac after=[\$ver] launcher_ok=\$ok_launcher leftovers=[\$stale] rerun=\$rerun final=[\$final]\"
  " 2>&1 | tail -1)
  echo "$out"
done
