# shellcheck shell=bash
d=$(mktemp -d)
mkdir -p "$d/bin" "$d/backend" "$d/site/api"
echo '[]' >"$d/site/api/projects"
port=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
# A fake uv that records how it was called and serves a static /api/projects.
cat >"$d/bin/uv" <<FAKE
#!/usr/bin/env bash
printf '%s\n' "\$PWD" "\$*" "\$TZ_PS_CONDUCTOR_CONFIG" >"$d/called"
exec python3 -m http.server $port --bind 127.0.0.1 --directory "$d/site"
FAKE
chmod +x "$d/bin/uv"
url=$(PATH="$d/bin:$PATH" bash "$skill/serve.sh" "$d/backend" "$d/root" "$port")
assert_eq "http://127.0.0.1:$port/" "$url" "serve: prints the URL once /api/projects answers"
assert_eq "$d/backend" "$(sed -n 1p "$d/called")" "serve: runs in the backend directory"
assert_eq "run --no-sync tz-ps-conductor serve --no-open" "$(sed -n 2p "$d/called")" "serve: runs the venv's console script without syncing"
assert_eq "$d/root/warehouse GIT $port" "$(sed -n 3p "$d/called" | jq -r '"\(.storage.root_path) \(.storage.warehouse_kind) \(.http_server.port)"')" "serve: a fresh git warehouse on the given port"
kill "$(cat "$d/root/server.pid")" 2>/dev/null || true
printf '#!/usr/bin/env bash\necho boom\nexit 3\n' >"$d/bin/uv"
port2=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
PATH="$d/bin:$PATH" bash "$skill/serve.sh" "$d/backend" "$d/root2" "$port2" >/dev/null 2>"$d/err" && rc=0 || rc=$?
assert_eq "1 boom" "$rc $(grep -c boom "$d/err" | sed 's/^1$/boom/')" "serve: a server that exits fails at once with its log"
rm -rf "$d"
