#!/bin/sh
# Inside the container: crash `vera update` at the named step in VERA_UPDATE_EXIT_AT, judge the install, then rerun.
. /fault/lib.sh
step=$VERA_UPDATE_EXIT_AT
"$V" update >/tmp/u.log 2>&1
crash=$?
unset VERA_UPDATE_EXIT_AT
cur=$(link current); kg=$(link known-good); fac=$(link factory)
answered=$(answers); booted=$(boots); stale=$(leftovers)
stop_update_tree
"$V" update >/tmp/u2.log 2>&1
rerun=$?
echo "step=$step crash_exit=$crash current=$cur known_good=$kg factory=$fac answers=$answered boots=$booted leftovers=[$stale] rerun=$rerun final=$(link current) final_known_good=$(link known-good) final_boots=$(boots)"
