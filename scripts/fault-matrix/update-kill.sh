#!/bin/sh
# Kill `vera update` at a delay inside a fresh container, then check the install is whole and a rerun completes.
for delay in 0.2 0.5 0.8 1.1 1.4 1.8 2.2 2.6 3.0 3.5 4.0 5.0 6.0; do
  out=$(docker run --rm --add-host api.github.com:host-gateway --add-host github.com:host-gateway ${FAULT_IMAGE:-vera-test:base-a7} sh -c "
    V=\$HOME/.local/bin/vera
    \$V update > /tmp/u.log 2>&1 &
    pid=\$!
    sleep $delay
    kill -9 \$pid 2>/dev/null; wait \$pid 2>/dev/null
    sleep 0.3
    cur=\$(readlink \$HOME/.local/share/vera/current)
    ver=\$(\$V --version 2>&1 | head -1)
    rc=\$?
    stale=\$(ls -a \$HOME/.local/share/vera | grep -E '^\.(staging|update)|\.lock|upgrade.json' | tr '\n' ' ')
    for p in /proc/[0-9]*; do grep -qE 'vera-[b]in|tar -[x]zf' \$p/cmdline 2>/dev/null && kill -9 \${p#/proc/} 2>/dev/null; done; sleep 1
    \$V update > /tmp/u2.log 2>&1; rerun=\$?
    final=\$(\$V --version 2>&1 | head -1)
    echo \"killed_at=$delay current=\$cur after_kill=[\$ver] leftovers=[\$stale] rerun_exit=\$rerun final=[\$final]\"
  " 2>&1 | tail -1)
  echo "$out"
done
