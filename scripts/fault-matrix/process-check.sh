#!/bin/sh
# Per-process kill check on a live host. Prints what survived and whether a fresh start works afterwards.
CFG='{"schema_version":1,"provider":"stub","model":"stub-model","approval_mode":"auto","curated_models_url":"","providers":{"stub":{"protocol":"openai-chat","base_url":"http://127.0.0.1:1/v1","credential":"none"}}}'
ROLE_LIST="${ROLES:-host session-worker page-server}"
for role in $ROLE_LIST; do
  out=$(docker run --rm ${FAULT_IMAGE:-vera-test:base-a9} sh -c "
    export VERA_HOME=/tmp/vh; mkdir -p \$VERA_HOME; printf '%s' '$CFG' > \$VERA_HOME/config.json
    V=\$HOME/.local/bin/vera
    running() { for p in /proc/[0-9]*; do tr '\0' ' ' < \$p/cmdline 2>/dev/null | grep -q \"vera-bin --vera-role=\$1 \" && echo \${p#/proc/}; done; }
    port() { sed -n 's/.*\"port\": *\\([0-9]*\\).*/\\1/p' \$VERA_HOME/runtime/page-server.json; }
    \$V boot --json </dev/null >/tmp/b1.out 2>&1; first=\$?
    sleep 5
    target=\$(running $role | head -1)
    kill -9 \$target 2>/dev/null; sleep 15
    alive=\$(running host | wc -l)\$(running session-worker | wc -l)\$(running page-server | wc -l)
    code=000; p=\$(port); [ -n \"\$p\" ] && code=\$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:\$p/)
    \$V boot --json </dev/null >/tmp/b2.out 2>&1; second=\$?
    ready=\$(grep -c '\"type\":\"ready\"' /tmp/b2.out)
    \$V host reset --yes </dev/null >/dev/null 2>&1
    echo \"killed=$role first=\$first killed_pid=\$target alive_host_worker_page_server=[\$alive] page_server_http=\$code second_boot=\$second ready=\$ready\"
  " 2>&1 | tail -1)
  echo "$out"
done
