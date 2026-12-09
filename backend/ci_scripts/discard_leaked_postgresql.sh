#!/usr/bin/env bash
# Stops the embedded PostgreSQL servers an ended job left on the self-hosted Mac, and
# removes the System V shared memory segments no process holds.
#
# pg_ctl detaches each server from pytest, so a cancelled or timed-out job leaves its
# servers running. Each holds one segment, macOS allows 32 in all (kern.sysv.shmmni),
# and a few leaked runs make every initdb fail with "No space left on device".
# The Mac runs one job at a time, so no server under /tmp/tz-ps-pg-* belongs to a live job.
set -euo pipefail

pids=()
for pid_file in /tmp/tz-ps-pg-*/data/postmaster.pid; do
    [[ -f $pid_file ]] || continue
    pid=$(head -n 1 "$pid_file")
    if kill -0 "$pid" 2>/dev/null; then
        # SIGINT is PostgreSQL's fast shutdown, which removes the server's own segment.
        kill -INT "$pid"
        pids+=("$pid")
    fi
done

for _ in $(seq 30); do
    alive=()
    for pid in ${pids[@]+"${pids[@]}"}; do
        kill -0 "$pid" 2>/dev/null && alive+=("$pid")
    done
    pids=(${alive[@]+"${alive[@]}"})
    [[ ${#pids[@]} -eq 0 ]] && break
    sleep 1
done
for pid in ${pids[@]+"${pids[@]}"}; do
    kill -KILL "$pid" 2>/dev/null || true
done

rm -rf /tmp/tz-ps-pg-*

# Columns of `ipcs -m -o -p`: T ID KEY MODE OWNER GROUP NATTCH CPID LPID.
user=$(id -un)
removed=0
while read -r id creator; do
    if ! kill -0 "$creator" 2>/dev/null; then
        ipcrm -m "$id"
        removed=$((removed + 1))
    fi
done < <(ipcs -m -o -p | awk -v user="$user" '$1 == "m" && $5 == user && $7 == 0 { print $2, $8 }')

echo "Removed $removed leaked shared memory segment(s)."
ipcs -m -o
