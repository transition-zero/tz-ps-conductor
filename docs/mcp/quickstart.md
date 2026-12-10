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
| **Turn MCP on** | Settings → AI Agents | `mcp.enabled` in `~/tz-ps-conductor/config.json` | `mcp.enabled` in `~/tz-ps-conductor/config.json` | `mcp.enabled` in `/data/config.json` |
| **Default MCP address** | `http://127.0.0.1:<port>/api/mcp`, the app's own port | `http://127.0.0.1:8080/api/mcp` | `http://127.0.0.1:8080/api/mcp` | `http://127.0.0.1:8081/api/mcp` |
| **Data folder** | `~/tz-ps-conductor` | `<checkout>/.context/tz_ps_conductor` | `~/tz-ps-conductor` | the folder you mount at `/data` |
| **Import folder** | `~/tz-ps-conductor/mcp-imports` | `<checkout>/.context/tz_ps_conductor/mcp-imports` | `~/tz-ps-conductor/mcp-imports` | `<mounted folder>/mcp-imports` |

The data folder is the default. A config that sets `storage.root_path` moves it, and the
import folder with it. `mcp.import_folder` moves the import folder alone. The client
imports a file only from the import folder.

Only one Conductor can use a data folder at a time. The desktop app and `serve` share
`~/tz-ps-conductor`, so run one of them, not both.

## 1. Turn MCP on

### Desktop app

1. Open **Settings…**, then the **AI Agents** tab.
2. Tick **Let AI agents connect**, then **Save and apply**. Conductor restarts its server.

This writes `"mcp": {"enabled": true}` to `~/tz-ps-conductor/config.json`.

The tab then shows the address and a setup prompt to paste into your agent; copy it from
there. MCP shares the port of the app's own server. The app picks that port at its first
start and keeps it from one start to the next, unless another program has taken it. It
is also saved in `backend.json` in the app's settings folder:

- macOS: `~/Library/Application Support/tz-ps-conductor/backend.json`
- Windows: `%APPDATA%\tz-ps-conductor\backend.json`
- Linux: `~/.config/tz-ps-conductor/backend.json`

The file holds `{"port": <port>}`, and the address is `http://127.0.0.1:<port>/api/mcp`.

### `make dev`

`make dev` starts the API by default on `127.0.0.1:8080` and the frontend on `:5173`. It keeps its
data in the checkout, in `.context/tz_ps_conductor`. It takes every other setting from
`~/tz-ps-conductor/config.json`, so set `mcp.enabled` there as for `serve` below, and
restart `make dev`.

When `TZ_PS_CONDUCTOR_CONFIG` is set, `make dev` uses that config alone, data folder
included.

By default, MCP shares the API's loopback host and port. If `http_server.port` is
`0`, the OS selects the port. Use the API address from the backend startup log and
append `/api/mcp`. If `mcp.own_port` is true, use port 8081 on `mcp.own_host`
instead. Its default address is `http://127.0.0.1:8081/api/mcp`.

### `tz-ps-conductor serve`

Set `mcp.enabled` in your config file, `~/tz-ps-conductor/config.json` by default, and
restart `serve`:

```json
{
  "mcp": {"enabled": true}
}
```

By default, MCP shares the API address at `http://127.0.0.1:8080/api/mcp`.
`http_server.host` and `http_server.port` set the API address. The `--port` option
overrides `http_server.port`. If the port is `0`, use the URL that `serve` prints
after `Serving Conductor at` and append `api/mcp` after its final slash.

The shared listener serves MCP only on a loopback host (`127.0.0.1`, `localhost` or
`::1`). With `mcp.own_port` set to true, MCP uses `mcp.own_host` and port 8081,
independent of the API address. The default is `http://127.0.0.1:8081/api/mcp`.

If MCP cannot start, for example because `enabled` is the string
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

- This command publishes MCP at `http://127.0.0.1:8081/api/mcp`. If you map container
  port 8081 to another host port, use that host port in the address.
- To import a file, copy it into `mcp-imports` in the mounted folder, here
  `~/conductor-docker/mcp-imports`.

Do not mount `~/tz-ps-conductor` while the desktop app or `serve` is running: only one
Conductor can use a data folder at a time.

### Check that MCP is on

`GET /api/capabilities` on the API's port answers `mcp_server.is_available: true` when
MCP is on.

## 2. Connect a client

In the desktop app, open **Settings… → AI Agents** and select **Copy** under
**Prompt your agent:**. Paste the prompt into your AI client.

For `make dev`, `tz-ps-conductor serve` or Docker, replace `<address>` in this prompt
with the MCP address from step 1. For example, if MCP shares the API at `127.0.0.1` and port
`9000`, use `http://127.0.0.1:9000/api/mcp`:

> Add an MCP server named `conductor` that uses the Streamable HTTP transport at `<address>`, then list my Conductor projects.

### Clients that start a local command

The client can use the `tz-ps-conductor` command as a bridge. If you installed only
the desktop app, install the bridge with [uv](https://docs.astral.sh/uv/getting-started/installation/):

```bash
uv tool install tz-ps-conductor
```

For the desktop app, copy the MCP address from **Settings… → AI Agents**.
For example, add this server to Claude Desktop's `claude_desktop_config.json`,
replace `<address>` with the MCP address from step 1, and restart the client:

```json
{
  "mcpServers": {
    "conductor": {
      "command": "tz-ps-conductor",
      "args": ["mcp", "--url", "<address>"]
    }
  }
}
```

Without `--url`, the bridge can find the address that Conductor records in its data folder.
Use `["mcp", "--root", "<folder>"]` for a different data folder. `make dev` and the backend's
`make serve` record no address. The bridge then uses its configured host and port.
Pass `--url` with the actual MCP address if the OS selects the API port or the server uses a different address.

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

- **The client cannot reach the address.** Check that Conductor is running. For the desktop app, check
  the address in the AI Agents tab. For `make dev` or `serve`, check the API address
  from startup when MCP shares the API port. If `mcp.own_port` is true, use
  `mcp.own_host` and port 8081. For Docker, use the host port mapped to container port 8081.
- **`/api/mcp` answers 404.** MCP is off, or the address points to the API while MCP uses a separate port. Turn
  MCP on as in step 1, restart, and use the MCP address from step 1.
- **`serve` logs "is not a loopback host".** `http_server.host` is not a loopback
  address, so MCP is off. Set it to `127.0.0.1`.
- **`tz-ps-conductor mcp` exits with "set mcp.enabled".** Something answers at the
  address, but it is not serving MCP. Turn it on as in step 1.
- **A request answers 403.** It came from a web page on another origin. Connect from a
  client, not a browser page.

Hosting Conductor's MCP for other people, and ChatGPT, which connects only to a hosted
server, wait on sign-in for Conductor.
