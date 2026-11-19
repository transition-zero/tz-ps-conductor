#!/usr/bin/env bash
# Serves the app built into <backend dir> on a fresh git warehouse under <root>, as the
# end-to-end suite does, and prints its URL once it answers. The server's pid is in
# <root>/server.pid and its log in <root>/server.log.
#
#   bash serve.sh <backend dir> <root> <port>
set -euo pipefail
[ $# -eq 3 ] || {
	echo "usage: bash serve.sh <backend dir> <root> <port>" >&2
	exit 2
}
backend=$1
root=$2
port=$3
mkdir -p "$root/warehouse"
config=$(jq -nc --arg root "$root/warehouse" --argjson port "$port" \
	'{storage: {root_path: $root, warehouse_kind: "GIT"}, http_server: {host: "127.0.0.1", port: $port}, logging: {file: null}}')
# --no-sync: a sync strips the dev group, and pre-commit with it, from the venv.
(
	cd "$backend"
	# TZ_PS_CONDUCTOR_SEED off: a walkthrough starts from an empty app, and the server
	# would otherwise write the demo project into this fresh root.
	TZ_PS_CONDUCTOR_CONFIG=$config TZ_PS_CONDUCTOR_SEED=0 nohup uv run --no-sync tz-ps-conductor serve --no-open >"$root/server.log" 2>&1 &
	echo $! >"$root/server.pid"
)
url="http://127.0.0.1:$port/"
for _ in $(seq 1 "${SERVE_TRIES:-600}"); do
	if curl -fsS -o /dev/null "${url}api/projects" 2>/dev/null; then
		echo "$url"
		exit 0
	fi
	if ! kill -0 "$(cat "$root/server.pid")" 2>/dev/null; then
		echo "The server exited:" >&2
		tail -40 "$root/server.log" >&2
		exit 1
	fi
	sleep 0.1
done
echo "The server did not answer on $url:" >&2
tail -40 "$root/server.log" >&2
exit 1
