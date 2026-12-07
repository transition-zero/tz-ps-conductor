# Connect an AI client to Conductor

Conductor can serve [MCP](https://modelcontextprotocol.io) to an AI client on the same
computer. The client then lists, builds, imports and changes your projects and networks.
When Conductor keeps version history, every change it makes is a version in the network's
history, as an edit in the app is.

MCP is off until you turn it on. It has no sign-in, so it must answer only on this
computer. A request from a web page on another origin is refused.

## Which Conductor are you running?

Each way of starting Conductor has its own address, its own data folder, and its own way
of turning MCP on.

| | Desktop app | `make dev` (a checkout) | `tz-ps-conductor serve` | Docker image |
|---|---|---|---|---|
| **Turn MCP on** | Settings → AI clients | `mcp.enabled` in `~/tz-ps-conductor/config.json` | `mcp.enabled` in `~/tz-ps-conductor/config.json` | `mcp.enabled` in `/data/config.json` |
| **MCP address** | `http://127.0.0.1:<port>/api/mcp`, the app's own port | `http://127.0.0.1:8080/api/mcp` | `http://127.0.0.1:8080/api/mcp` | `http://127.0.0.1:8081/api/mcp` |
| **Data folder** | `~/tz-ps-conductor` | `<checkout>/.context/tz_ps_conductor` | `~/tz-ps-conductor` | the folder you mount at `/data` |
| **Import folder** | `~/tz-ps-conductor/mcp-imports` | `<checkout>/.context/tz_ps_conductor/mcp-imports` | `~/tz-ps-conductor/mcp-imports` | `<mounted folder>/mcp-imports` |

The data folder is the default. A config that sets `storage.root_path` moves it, and the
import folder with it. `mcp.import_folder` moves the import folder alone. The client
imports a file only from the import folder.

Only one Conductor can use a data folder at a time. The desktop app and `serve` share
`~/tz-ps-conductor`, so run one of them, not both.

## 1. Turn MCP on

### Desktop app

1. Open **Settings…**, then the **AI clients** tab.
2. Tick **Let AI clients connect**, then **Save and apply**. Conductor restarts its server.

This writes `"mcp": {"enabled": true}` to `~/tz-ps-conductor/config.json`.

The tab then shows the address and a ready snippet for each client below; copy them from
there. MCP shares the port of the app's own server. The app picks that port at its first
start and keeps it from one start to the next, unless another program has taken it. It
is also saved in `backend.json` in the app's settings folder:

- macOS: `~/Library/Application Support/tz-ps-conductor/backend.json`
- Windows: `%APPDATA%\tz-ps-conductor\backend.json`
- Linux: `~/.config/tz-ps-conductor/backend.json`

The file holds `{"port": <port>}`, and the address is `http://127.0.0.1:<port>/api/mcp`.

### `make dev`

`make dev` starts the API on `127.0.0.1:8080` and the frontend on `:5173`. It keeps its
data in the checkout, in `.context/tz_ps_conductor`. It takes every other setting from
`~/tz-ps-conductor/config.json`, so set `mcp.enabled` there as for `serve` below, and
restart `make dev`.

When `TZ_PS_CONDUCTOR_CONFIG` is set, `make dev` uses that config alone, data folder
included.

The address is `http://127.0.0.1:8080/api/mcp`, on the API's port. Do not use the
frontend's port, `5173`.

### `tz-ps-conductor serve`

Set `mcp.enabled` in your config file, `~/tz-ps-conductor/config.json` by default, and
restart `serve`:

```json
{
  "mcp": {"enabled": true}
}
```

`serve` listens on `127.0.0.1:8080` unless `http_server` says otherwise, so the address is
`http://127.0.0.1:8080/api/mcp`. MCP is served only on a loopback host (`127.0.0.1`,
`localhost` or `::1`). With any other `http_server.host`, MCP stays off and the server logs
a warning at start-up. If MCP cannot start, for example because `enabled` is the string
`"true"` and not `true`, the server starts without it and logs the error.

### Docker image

The image runs the server inside a container, which is a machine of its own.

**Inside the container:**

- The server listens on `0.0.0.0:8080`, because a port on the container's own loopback
  cannot be reached from your computer.
- The image's config sets `mcp.own_port` and `mcp.own_host`, so MCP listens on
  `0.0.0.0:8081`, apart from the API. It does not share port 8080. Outside a container,
  `mcp.own_host` is `127.0.0.1`.
- Data is kept in `/data`, and the import folder is `/data/mcp-imports`.
- At each start, the entrypoint reads `/data/config.json`, when there is one, and takes
  only its `mcp.enabled`. It ignores every other setting there, because a host, a data
  folder or an import folder names a place on your computer, not in the container.

**On your computer:**

- Build the image from the repository's root:

  ```bash
  docker build -t tz-ps-conductor .
  ```

- Make a folder for the container's data. The container runs as UID 10001, so on Linux
  give the folder to that user, or run the container as yourself by adding
  `--user "$(id -u):$(id -g)"` to `docker run` below. Docker Desktop on macOS needs
  neither.

  ```bash
  mkdir ~/conductor-docker
  sudo chown 10001:10001 ~/conductor-docker
  ```

- Put a `config.json` in that folder:

  ```json
  {
    "mcp": {"enabled": true}
  }
  ```

- Mount that folder at `/data`. Publish port 8081 on `127.0.0.1` only, because MCP has
  no sign-in:

  ```bash
  docker run --rm -p 127.0.0.1:8080:8080 -p 127.0.0.1:8081:8081 \
    -v "$HOME/conductor-docker:/data" tz-ps-conductor
  ```

- The address is `http://127.0.0.1:8081/api/mcp`. `/api/mcp` on port 8080 answers 404.
- To import a file, copy it into `mcp-imports` in the mounted folder, here
  `~/conductor-docker/mcp-imports`.

Do not mount `~/tz-ps-conductor` while the desktop app or `serve` is running: only one
Conductor can use a data folder at a time.

### Check that MCP is on

`GET /api/capabilities` on the API's port answers `mcp_server.is_available: true` when
MCP is on.

## 2. Connect a client

Each example uses `http://127.0.0.1:8080/api/mcp`. Replace it with the address from the
table above: the desktop app's port, or `8081` for Docker.

### Claude Code

Run in a terminal:

```bash
claude mcp add --scope user --transport http conductor http://127.0.0.1:8080/api/mcp
```

Start `claude` and run `/mcp`; `conductor` shows as connected.

### Cursor

Add the server to `~/.cursor/mcp.json`, or to `.cursor/mcp.json` in one project:

```json
{
  "mcpServers": {
    "conductor": {"url": "http://127.0.0.1:8080/api/mcp"}
  }
}
```

Open **Cursor Settings → MCP**; `conductor` shows with its tools.

### Claude Desktop

Claude Desktop starts a local server only as a command, so
[`mcp-remote`](https://www.npmjs.com/package/mcp-remote) bridges it to the address. It
needs [Node.js](https://nodejs.org) for `npx`.

Open **Settings → Developer → Edit Config**, add the server to
`claude_desktop_config.json`, and restart Claude Desktop:

```json
{
  "mcpServers": {
    "conductor": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://127.0.0.1:8080/api/mcp"]
    }
  }
}
```

If you installed Conductor with `pip` or `uv`, its own bridge needs no Node.js: use
`"command": "tz-ps-conductor", "args": ["mcp", "--url", "<address>"]`. Without `--url` it
finds the address that the running Conductor recorded in its data folder, so it finds the
desktop app's port too. Add `"--root", "<folder>"` when Conductor keeps its data in a
folder other than the default. `make dev` and `make serve` record no address, so for them
the bridge uses the configured host and port, `127.0.0.1:8080` unless you changed it. If
you changed it, pass `"--url", "http://127.0.0.1:<port>"`.

## 3. Check it works

Ask the client:

> List my Conductor projects.

It answers with the projects the app shows. Then try:

> Create a project called "MCP test" with a network of two buses joined by a line.

The project appears in the app within a few seconds, without a reload.

## Import a file

The client imports a network file, such as a PyPSA `.nc` file, only from the import
folder in the table above. Copy the file there, then ask the client to import it by name.
To use another folder, set `mcp.import_folder` in the config file. The Docker image does
not take that setting from `/data/config.json`.

## When it does not connect

- **The client cannot reach the address.** Check that Conductor is running, and that the
  port in the address is the one it uses now: the desktop app's `backend.json`, `8080`
  for `make dev` and `serve`, `8081` for Docker.
- **`/api/mcp` answers 404.** MCP is off, or this is the Docker image's port 8080. Turn
  MCP on as in step 1, restart, and use the address in the table.
- **`serve` logs "is not a loopback host".** `http_server.host` is not a loopback
  address, so MCP is off. Set it to `127.0.0.1`.
- **`tz-ps-conductor mcp` exits with "set mcp.enabled".** Something answers at the
  address, but it is not serving MCP. Turn it on as in step 1.
- **A request answers 403.** It came from a web page on another origin. Connect from a
  client, not a browser page.

Hosting Conductor's MCP for other people, and ChatGPT, which connects only to a hosted
server, wait on sign-in for Conductor.
