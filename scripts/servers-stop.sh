#!/usr/bin/env bash
# Stop every Conductor server on this machine, so a new `make dev` or
# `make docker-postgresql` finds ports 8080, 3000 and 5173 free.
set -euo pipefail

cd "$(dirname "$0")/.."

ports=(8080 3000 5173)
# `make dev` runs its three servers in one process group, so this text appears on the
# group's own recipe shell and nowhere else. The group leader is the bare `make dev`, so
# the search reads every process of the group, not the leader alone. A group without the
# text belongs to another program, and this script leaves that group alone.
recipe_signature="-C backend serve"
termination_attempts=20

main() {
  own_group=$(ps -o pgid= -p $$ | tr -d ' ')
  stop_the_container
  stop_the_development_servers
}

stop_the_container() {
  if command -v docker >/dev/null 2>&1; then
    scripts/docker-postgresql.sh stop
  fi
}

stop_the_development_servers() {
  local group
  for group in $(find_server_groups); do
    stop_group "$group"
  done
}

find_server_groups() {
  local port pid group
  for port in "${ports[@]}"; do
    for pid in $(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true); do
      group=$(ps -o pgid= -p "$pid" 2>/dev/null | tr -d ' ' || true)
      # Never signal this script's own group: the action that calls it runs in that group.
      if [[ -z "$group" || "$group" == "$own_group" ]]; then
        continue
      fi
      if is_a_server_group "$group"; then
        echo "$group"
      else
        echo "Port $port is held by process $pid, which this script does not read as a Conductor server. Stop it yourself." >&2
      fi
    done
  done | sort -u
}

is_a_server_group() {
  ps -eo pgid=,command= |
    awk -v group="$1" '$1 == group' |
    grep -qF -- "$recipe_signature"
}

stop_group() {
  local group="$1" attempt
  kill -TERM -"$group" 2>/dev/null || true
  for ((attempt = 1; attempt <= termination_attempts; attempt++)); do
    if ! kill -0 -"$group" 2>/dev/null; then
      return
    fi
    sleep 1
  done
  kill -KILL -"$group" 2>/dev/null || true
}

main "$@"
