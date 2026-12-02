# MCP server

The design of epic #1422. This document is committed with #1423, the scaffold. Later
parts add the reference material, the desktop settings, and the client matrix. They do
not reopen the decisions below.

## Goal and scope

**Goal.** A modeller connects an AI client to the Conductor they already have running,
and the client reads and changes the same projects the UI shows. The tools call the
composer in this process, so there is one writer of the storage root.

**In scope for the scaffold:**

- A subpackage, `tz_ps_http.mcp`, mounted by `tz_ps_http`'s `build_app` at `/api/mcp`.
- An opt-in switch, off by default, and the loopback requirement.
- `mcp_server` on `GET /api/capabilities`.
- Read tools `list_projects`, `list_networks` and `get_network`, each read-only and
  each with an output schema.
- A stdio proxy for a client that can only start a local command.
- The official `mcp` SDK, pinned at the version the tests ran on.

**Out of scope here:**

- Hosting the endpoint for other people. Conductor has no authentication. A remote
  client waits on that.
- MCP resources and prompts for the framework description. That is a later part.
- Paged result reads. That is a later part.

## Decisions

### Where it runs

The server is Streamable HTTP inside `serve`, at `/api/mcp`. A process of its own would
be a second writer of the storage root. The tools call `Project` in this process, as
the HTTP routes do.

A client that only starts a command uses `tz-ps-conductor mcp`. That process holds no
storage root. It forwards stdin and stdout to the running server.

### Where the code lives

The server is `tz_ps_http.mcp`, a subpackage of the HTTP adapter, not a workspace member
of its own. `tz_ps_http.build_app(serves_mcp=...)` mounts it beside the REST routes, so one
app factory owns every `/api` path, its lifespan and its middleware, and the capability
reads a flag the same package sets. `tz-ps-http` alone serves MCP, so `make serve` keeps
installing that package and only the `DATABASE` it names.

Two import-linter contracts keep the protocols apart: `tz_ps_http.routes`, and every module
it reaches, imports neither `tz_ps_http.mcp` nor the `mcp` SDK, and `tz_ps_http.mcp`
imports neither the routes nor `tz_ps_http.app`. The cost is that `tz-ps-http` depends on
the SDK, which the one distribution ships either way.

The stdio proxy is client code, so it lives with the command in `tz_ps_app`
(`tz_ps_app.mcp_proxy`).

### Which library

The official `mcp` Python SDK. `tz-ps-http` depends on `mcp==2.3.0`, the version the
lock and the tests use. The release manifest is generated from that pin.

The endpoint is stateless and streams each response as server-sent events
(`json_response=False`, `text/event-stream`). The stream carries the progress
notifications `get_import` sends while it waits, then the call's result. A JSON body
would drop those notifications.

### Whether it is on

Off by default. `mcp.enabled` defaults to false. There is no `serve --mcp` flag: the
setting is the switch.

On a loopback host, `serve` mounts `/api/mcp` on the API's own port.
`is_loopback_host` decides. On any other host it mounts nothing and logs a WARNING
naming the host at start-up, from the app's lifespan, because logging is configured
there and not before.

`mcp.own_port` moves MCP off the API: the same process listens on `0.0.0.0:8081`, and
the API mounts nothing. Only the Docker image's config sets it. A socket on the
container's own loopback is not reachable through a published port, and the image's docs
publish 8081 on the host's loopback alone. A host outside a container never opens MCP on
a public address by itself, because `mcp.own_port` must be set on purpose.

The image's entrypoint takes `mcp.enabled`, and only that key, from `/data/config.json`,
so a folder mounted at `/data` holds the switch. Every other key there names a place on
the host computer.

`GET /api/capabilities` carries `mcp_server`. `is_available` is true when either
listener is up, and false with reason `configured` when it is not. `detail` says to set
`mcp.enabled` and serve on a loopback host.

`is_mcp_served(host)` is the API mount. `is_mcp_on_its_own_port()` is the dedicated
listener. Both `tz-ps-http` and `tz-ps-conductor serve` use them.

### What a request must be

DNS-rebinding protection is on. `Host` and `Origin` must be loopback: `127.0.0.1`,
`localhost` and `[::1]`, with or without a port. A foreign `Origin` is 403. A foreign
`Host` is 421. A page the browser serves from any other origin cannot reach the
endpoint.

### How a client that speaks only stdio finds the server

`tz-ps-conductor mcp` derives the MCP URL from `--url`, or from the configured host
and port. When `mcp.own_port` is true, that URL is port 8081. `--url`
may be the base URL or the MCP URL itself. It then sends a `GET` to
that URL, accepting only JSON. Each failure exits with code 1:

- Nothing answers: the message names the URL and says to start Conductor or pass
  `--url`.
- A 404 or any 2xx: something answers, but not the MCP endpoint, which answers such a
  `GET` with an error status. A Conductor with MCP off answers 404, and a server with a
  fallback page answers 200. The message names the URL and says to set `mcp.enabled` to
  true and serve on a loopback host, or to set `mcp.own_port` for port 8081.

Any other status means the endpoint is there.

The proxy keeps the stdout stream open until the relay's task group has exited, then
closes it before the stdio server itself exits, so the writer can finish.

## Tools

Each tool calls the composer in this process. A read tool sets `readOnlyHint` and
declares an output schema from its return type. A listing reads records
(`list_project_records`, `list_network_records`), never a whole `Project`, and opens a
project only to list the networks of one that matches.

A failure the tool expects is raised as the SDK's `ToolError`, so the client reads the
reason. The tools turn only typed refusals into one: the conductor's, the models', the
HTTP adapter's and the MCP package's own errors, and the warehouse's not-found,
already-exists, conflict and refused-change errors. A file the server cannot read is a
refusal that names it. The SDK reports any other exception as a crash, with a generic
message, so an internal bug never reads as a refusal.

- `list_projects` lists every project: name, description, when it was created, and how
  many networks it holds. It does not embed the networks.
- `list_networks` lists each project's networks, with no values. `project` and
  `network` keep only the names that hold the text.
- `get_network` reads one network's facts, the same facts as one entry of
  `list_networks` plus the project name, and no values. `project` and `network` are
  exact names. `version_id` omitted reads the current version.

#1425 adds the tools that build a network. Each calls `Project` in this process, and a
refusal writes nothing. Each version a tool saves over HTTP is described by its request
note, `request urn:uuid:<correlation id>`, as a REST write's is; `copy_network` and
`import_network_file` take the caller's description instead when it is not blank, as the
copy and import routes do. A client in
the same process, such as the tests' in-memory one, sends no HTTP request, so its
versions carry no note. A tool that takes a `framework` offers the frameworks this server
registers, read when the server is built.

- `create_project` creates a project.
- `create_network` creates a network with no components as version 1. It takes one time
  axis or none: `timesteps`, the labels themselves; `span`, a start, then a length or an
  end, and a step, as the page's Define tab takes them; or `csv`, one column of a CSV
  file, named by its header or its number. An axis holds at most 100,000 timesteps, and
  a CSV is read to at most one row more, so a series file named by mistake is refused
  before it is parsed. It answers what `get_network` reads of the stored network, plus
what to do next.
- `copy_network` copies one version of a network as version 1 of a new one, and answers
  what `get_network` reads of the copy plus the version it copied.
- `set_timesteps` replaces the time axis as a new version, while the network holds no
  series.
- `add_components` adds a batch of components as one version. Each component passes the
  checks the component routes apply, shared in `tz_ps_http.component_checks`: a name
  other than `.` or `..`, no series among the attributes, and finite numbers. One refused
  component writes none of them.
- `write_series` writes series onto components that exist, as one version. `null`
  removes a series; an empty list is refused, since the warehouse reads it as a removal,
  and so is a series named twice.
- `import_network_file` submits the same durable import the REST API uses, and answers an
  import id. `get_import` waits up to `wait_seconds`, at most 50, under the 60 seconds
  after which the clients tested give up on a call, and sends progress while it waits.
  `wait_seconds` must be a finite number.

### The import folder

A tool reads a file, a network file or a timestep CSV, only from the import folder. The
folder is `mcp.import_folder`, or the storage root's `mcp-imports` folder when that is
unset. A server that serves MCP creates the default folder at start-up if it is missing,
so a user can drop files there at once. It never creates a configured folder, so a
mistyped path leaves the tools finding no file rather than an empty folder that looks
right. A relative path is read from the folder. A path that resolves outside it, through
`..` or a link, is refused before a byte is read.

The folder may not be, hold or sit inside the storage root's `imports` folder, where the
server stages uploads and deletes them, so start-up refuses such a setting. A user who
tidies the import folder then cannot delete a staged file, and a tool cannot read one.

### Size limits

An HTTP upload keeps `http_server.max_import_bytes`, 1 GiB by default, as the network file
import design decided. An import by path has no limit beyond the disk, as decision 6 of
the epic chose a path so that a multi-GB `.nc` file needs none.

### The lists in the frontends

A network an MCP client creates shows in the frontends without a reload. Every list that
shows networks or projects polls every 5 seconds, but only while the `mcp_server`
capability is available, so a server with MCP off is not polled. A pending or failed read
of the capabilities counts as not served, and a 4xx answer stops the poll.

## Tests

- `tests/features/mcp_server.feature` drives the tools through the SDK's in-memory
  client: the exact tool list and which tools are read-only, `list_projects`,
  `get_network`, a network built through the tools that the API reads and solves, an
  import from the import folder at version 1, and a refusal of a path outside it.
- `tests/contract/mcp_endpoint.py` holds the route checks: the endpoint answers beside
  the API's own 405 over a streamed response, is absent and reported unavailable when
  off, accepts a loopback `Host` without a port, refuses a foreign `Origin` with 403,
  reads its folder from the config, refuses a folder, the default one included, that
  overlaps the staged uploads, describes a saved version and a submitted import by their
  request note, and takes
  any framework the server registers.
- `tz_ps_http`'s own tests cover each tool's answers, refusals and schema, the progress
  `get_import` sends, the time axis, and the start-up warning; `tz_ps_app`'s cover the
  proxy's two failure messages.

## Desktop settings

The settings window's AI clients tab holds the switch, which writes `mcp.enabled`. While
it is ticked, the tab shows the address, `<backend origin>/api/mcp`, and a snippet for
Claude Code, Cursor and Claude Desktop (through `mcp-remote`). The address comes from the
running backend, because the app picks its port at the first launch; with the backend
down the tab says so instead.

## Left to a later part

- A switch in the frontend that turns MCP on and off while Conductor runs, with no
  restart. Until then `mcp.enabled` and a restart are the switch.
- Framework resources and prompts.
- Paged reads of a solve's results.
- A manual matrix of clients and model sizes.
- A non-hourly axis. `create_network` and `set_timesteps` accept a span whose step is not
  an hour, but leave each snapshot's weighting at 1, and PyPSA reads those weightings in
  costs, storage duration and emissions. The instructions should tell the agent to point
  out such an axis and what it does to those, and what the user must set before a solve.
- Tests of what the agent tells the user. They check that it explains a timestep it
  changed to import a model and what can no longer be modelled or solved, any
  investment-period structure lost (Conductor does not yet solve PyPSA
  multi-investment-period models), an unexpected default such as unit snapshot
  weightings, and any step needed before a solve.
