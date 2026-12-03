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

# The desktop settings file lives in the data folder. Take only its mcp.enabled: its
# host and import folder name places on the host computer, not in the container.
if [ -f /data/config.json ]; then
  merged=$(python3 - /data/config.json <<'PY'
import json
import os
import sys
from pathlib import Path

desktop_path = Path(sys.argv[1])
# Blank text is an empty document, as the backend reads it.
try:
    text = desktop_path.read_text(encoding="utf-8")
    desktop = json.loads(text) if text.strip() else {}
except (OSError, json.JSONDecodeError) as exc:
    print(f"desktop config: {exc}", file=sys.stderr)
    raise SystemExit(1) from exc
if not isinstance(desktop, dict):
    print("desktop config must be a JSON object", file=sys.stderr)
    raise SystemExit(1)
mcp = desktop.get("mcp")
if mcp is None:
    raise SystemExit(0)
if not isinstance(mcp, dict):
    print("desktop config mcp must be a JSON object", file=sys.stderr)
    raise SystemExit(1)
if "enabled" not in mcp:
    raise SystemExit(0)
raw = os.environ.get("TZ_PS_CONDUCTOR_CONFIG", "")
if raw == "":
    print(
        "TZ_PS_CONDUCTOR_CONFIG is unset, so the desktop MCP settings cannot be applied",
        file=sys.stderr,
    )
    raise SystemExit(1)
try:
    baked = json.loads(raw)
except json.JSONDecodeError:
    try:
        baked = json.loads(Path(raw).expanduser().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"TZ_PS_CONDUCTOR_CONFIG: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
if not isinstance(baked, dict):
    print("the image config must be a JSON object", file=sys.stderr)
    raise SystemExit(1)
baked_mcp = baked.setdefault("mcp", {})
if not isinstance(baked_mcp, dict):
    print("the image config mcp must be a JSON object", file=sys.stderr)
    raise SystemExit(1)
baked_mcp["enabled"] = mcp["enabled"]
print(json.dumps(baked), end="")
PY
)
  if [ -n "$merged" ]; then
    TZ_PS_CONDUCTOR_CONFIG=$merged
    export TZ_PS_CONDUCTOR_CONFIG
  fi
fi

# exec, so the server is PID 1 and receives the container's SIGTERM.
if [ "$mode" = api ]; then
  exec tz-ps-http
fi
exec tz-ps-conductor serve --no-open
