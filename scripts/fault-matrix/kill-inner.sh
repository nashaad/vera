#!/bin/sh
# Inside the container: kill `vera update` after $1 seconds, judge the install, then rerun the update.
. /fault/lib.sh
delay=$1
# Its own process group, so the kill reaches vera-bin behind the release launcher and not only the launcher shell.
setsid "$V" update >/tmp/u.log 2>&1 &
pid=$!
sleep "$delay"
kill -9 -- "-$pid" 2>/dev/null || kill -9 "$pid" 2>/dev/null
wait "$pid" 2>/dev/null
sleep 0.3
cur=$(link current); kg=$(link known-good); fac=$(link factory)
answered=$(answers); booted=$(boots); stale=$(leftovers)
stop_update_tree
"$V" update >/tmp/u2.log 2>&1
rerun=$?
echo "killed_at=$delay current=$cur known_good=$kg factory=$fac answers=$answered boots=$booted leftovers=[$stale] rerun=$rerun final=$(link current) final_known_good=$(link known-good) final_boots=$(boots)"
