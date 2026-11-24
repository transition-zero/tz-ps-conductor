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
- The desktop Settings window that shows the URL. That is a later part.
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

The endpoint is stateless and answers each request with one JSON body
(`json_response=True`). The read tools send no progress notifications, so nothing is
lost. A later tool that reports progress while it waits, such as `get_import`, needs
streamed responses, because a JSON body drops those notifications; that part switches
the setting.

### Whether it is on

Off by default. `mcp.enabled` defaults to false. `serve` mounts `/api/mcp` only when
that setting is true and `http_server.host` is a loopback host, as
`is_loopback_host` decides. A public host with the setting on still mounts nothing.
There is no `serve --mcp` flag: the setting is the switch.

`GET /api/capabilities` carries `mcp_server`. `is_available` is true when the endpoint
is mounted, and false with reason `configured` when it is not. The capability follows
the mount, not the setting alone: a true setting on a non-loopback host is still
unavailable. `detail` says to set `mcp.enabled` and serve on a loopback host.

`is_mcp_served(host)` makes the decision for both `tz-ps-http` and
`tz-ps-conductor serve`. A true setting on a host that is not loopback logs a WARNING
naming the host at start-up, from the app's lifespan, because logging is configured
there and not before.

### What a request must be

DNS-rebinding protection is on. `Host` and `Origin` must be loopback: `127.0.0.1`,
`localhost` and `[::1]`, with or without a port. A foreign `Origin` is 403. A foreign
`Host` is 421. A page the browser serves from any other origin cannot reach the
endpoint.

### How a client that speaks only stdio finds the server

`tz-ps-conductor mcp` derives the MCP URL from `--url`, or from the configured host
and port. `--url` may be the base URL or the MCP URL itself. It then sends a `GET` to
that URL, accepting only JSON. Each failure exits with code 1:

- Nothing answers: the message names the URL and says to start Conductor or pass
  `--url`.
- A 404 or any 2xx: something answers, but not the MCP endpoint, which answers such a
  `GET` with an error status. A Conductor with MCP off answers 404, and a server with a
  fallback page answers 200. The message names the URL and says to set `mcp.enabled` to
  true and serve on a loopback host.

Any other status means the endpoint is there.

The proxy keeps the stdout stream open until the relay's task group has exited, then
closes it before the stdio server itself exits, so the writer can finish.

## Tools

Each tool calls the composer in this process. A read tool sets `readOnlyHint` and
declares an output schema from its return type. A listing reads records
(`list_project_records`, `list_network_records`), never a whole `Project`, and opens a
project only to list the networks of one that matches.

A failure the tool expects, such as a project, network or version that does not exist,
is raised as the SDK's `ToolError`, so the client reads the reason. The SDK reports any
other exception as a crash, with a generic message.

- `list_projects` lists every project: name, description, when it was created, and how
  many networks it holds. It does not embed the networks.
- `list_networks` lists each project's networks, with no values. `project` and
  `network` keep only the names that hold the text.
- `get_network` reads one network's facts, the same facts as one entry of
  `list_networks` plus the project name, and no values. `project` and `network` are
  exact names. `version_id` omitted reads the current version.

Tools that create or change a network also call `Project` in this process. A file they
read has to be inside the import folder, which is the storage root's `imports` folder
unless `mcp.import_folder` names another.

## Tests

- `tests/features/mcp_server.feature` drives the tools through the SDK's in-memory
  client: the tool list, `list_projects` and `get_network`.
- `tests/contract/mcp_endpoint.py` holds the route checks: the endpoint answers beside
  the API's own 405, is absent and reported unavailable when off, accepts a loopback
  `Host` without a port, and refuses a foreign `Origin` with 403.
- `tz_ps_http`'s own tests cover each tool's answers and schema, and the start-up
  warning; `tz_ps_app`'s cover the proxy's two failure messages.

## Left to a later part

- The desktop Settings window, the image notes, and the quickstart.
- A switch in the frontend that turns MCP on and off while Conductor runs, with no
  restart. Until then `mcp.enabled` and a restart are the switch.
- Framework resources and prompts.
- Paged reads of a solve's results.
- A manual matrix of clients and model sizes.
