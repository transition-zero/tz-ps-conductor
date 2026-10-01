#!/bin/sh
set -eu

if [ -n "${TZ_PS_COMPOSER_SEED:-}" ]; then
  tz-ps-composer seed
fi

# exec, so serve is PID 1 and receives the container's SIGTERM.
exec tz-ps-composer serve --no-open
