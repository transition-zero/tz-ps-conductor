#!/bin/sh
set -eu

# Checked before the server starts, so a mistyped mode changes nothing in the storage.
mode="${TZ_PS_CONDUCTOR_MODE:-app}"
case "$mode" in
  app | api) ;;
  *)
    echo "TZ_PS_CONDUCTOR_MODE must be 'app' (the frontend and its API) or 'api' (the API alone), not '$mode'" >&2
    exit 64
    ;;
esac

[ -w /data ] || {
  echo "/data must be writable by UID $(id -u)" >&2
  exit 73
}

# TZ_PS_CONDUCTOR_SEED is not read here: the server writes the demo project itself at its
# first start, in both modes, and that variable switches it off.

# exec, so the server is PID 1 and receives the container's SIGTERM.
if [ "$mode" = api ]; then
  exec tz-ps-http
fi
exec tz-ps-conductor serve --no-open
