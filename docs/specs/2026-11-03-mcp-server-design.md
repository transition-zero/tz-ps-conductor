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

The answer to `initialize` holds Conductor's version as `serverInfo.version`, the one
`GET /api/version` answers, so a report from an agent says which build it spoke to. The
instructions name every tool, and `test_mcp_reference.py` fails a tool they leave out.

### Whether it is on

Off by default. `mcp.enabled` defaults to false. There is no `serve --mcp` flag: the
setting is the switch. It takes only a JSON boolean (`StrictBool`), so a string such as
`"on"` cannot turn on a server that has no sign-in.

Four failures of MCP do not stop the server: an `mcp` section that does not validate, an
import or export folder that overlaps one the server uses, a default folder the server
cannot make, and port 8081 already taken. Each turns MCP off. The lifespan logs the
error, and the server starts without MCP. Any other error while MCP starts still stops
the server.

`make dev` and `make serve` read it from the default config file. `serve.sh` passes the
checkout's storage folder as `tz-ps-http --root`, which lays it over
`~/tz-ps-conductor/config.json` as `tz-ps-conductor serve --root` does, so every other
setting there applies. An explicit `TZ_PS_CONDUCTOR_CONFIG` is used alone, and `--root`
is then refused.

On a loopback host, `serve` mounts `/api/mcp` on the API's own port.
`is_loopback_host` decides. On any other host it mounts nothing and logs a WARNING
naming the host at start-up, from the app's lifespan, because logging is configured
there and not before.

`mcp.own_port` moves MCP off the API: the same process listens on
`mcp.own_host:8081`, and the API mounts nothing. `mcp.own_host` defaults to `127.0.0.1`,
so a hand-set `own_port` outside a container keeps MCP on loopback. Only the Docker
image's config sets `own_port`, and only it sets `own_host` to `0.0.0.0`: a socket on the
container's own loopback is not reachable through a published port, and the image's docs
publish 8081 on the host's loopback alone. The listener keeps the `Host` and `Origin`
checks, which stop a browser but not another container on the same Docker network, so
that network must be trusted. This changes decision 1-C, which asked for localhost
binding: inside a container, the published port's loopback binding stands in for it.

The image's entrypoint takes `mcp.enabled`, and only that key, from `/data/config.json`,
so a folder mounted at `/data` holds the switch. Every other key there names a place on
the host computer. A blank file is an empty document, as the backend reads it.

`GET /api/capabilities` carries `mcp_server`. `is_available` is true when either
listener is up, and false with reason `configured` when it is not. `detail` names the
port when MCP has its own. Off, it says to set `mcp.enabled` and serve on a loopback
host, or, when `mcp.own_port` is set, to set `mcp.enabled` in `config.json` in the data
folder. When a failure turned MCP off, the reason is `invalid-config`, and `detail` names
the error.

`mcp.allow_deletes` lets an agent delete what no version brings back (owner, 2026-12-08,
#3187). It is off by default and takes only a JSON boolean. While it is off, the server
has no `delete_network` tool, and the instructions say that the user deletes a network
in the UI. It is read at start, as `mcp.enabled` is, so a change needs a restart. The
`mcp_server` capability answers it as `allows_deletes`, which is false whenever
`is_available` is false. The owner chose this switch over a read-only mode, which would
hide every write tool.

`is_mcp_served(host)` is the API mount. `is_mcp_on_its_own_port()` is the dedicated
listener. Both `tz-ps-http` and `tz-ps-conductor serve` use them.

### What a request must be

DNS-rebinding protection is on. `Host` and `Origin` must be loopback: `127.0.0.1`,
`localhost` and `[::1]`, with or without a port. A foreign `Origin` is 403. A foreign
`Host` is 421. A page the browser serves from any other origin cannot reach the
endpoint.

The Origin check accepts a loopback origin on any port (owner, 2026-12-08). A browser page
served from one, such as `http://localhost:3000`, can write only when
`http_server.allowed_origins` names its origin. The endpoint takes a POST only as
`application/json`, so the browser sends a CORS preflight first, and the server answers
that preflight with CORS headers only for an origin the list names. The list is empty by
default. A page on a loopback
port comes from a program on this machine, and that program can call the endpoint with
no browser, so a check of the port would stop nothing it cannot do already. The check
stops only what it can: a page from another site.

### How a client that speaks only stdio finds the server

`tz-ps-conductor mcp` takes the first of these as the MCP URL:

1. `--url`, which may be the base URL or the MCP URL itself.
2. Port 8081, when `mcp.own_port` is true.
3. The URL the running server recorded in `state/served-url.json` under the storage root,
   or under `--root`. `tz-ps-conductor serve` writes it once it listens and removes it as it stops. The
   record holds the server's pid, and a record whose process has ended is ignored. This
   finds the desktop app's backend, whose port the app picks and the config does not
   hold. Two records are trusted when they are stale: on Windows, which cannot test a pid
   without ending its process, every record is, and on POSIX one whose pid a new process
   took. Such a record wins over the configured port until a server stops cleanly. A
   failed write or removal of the record logs a WARNING and does not stop the server.
   `tz-ps-http`, which `make dev` and `make serve` run, writes no record, so for them the
   bridge reaches the configured host and port.
4. The configured host and port.

It then sends a `GET` to that URL, accepting only JSON. Each failure exits with code 1:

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

A refusal says what to change, in the client's own words (#3254, #3258):

- A call its schema refuses answers each argument and what that argument takes, as
  `limit: Input should be less than or equal to 200`, joined by `; `. The SDK's own
  answer is pydantic's report, which names a model no client sent, repeats the input and
  links to pydantic's site; `RefusalServer.call_tool` writes the answer again from the
  same failures. A validator's sentence that starts with its argument's name stands
  alone, as `name must be non-empty`. Any other keeps its argument in front, as
  `description: 'a\x00b' holds the NUL character, which no text may hold`.
- A tool passes a framework or a method on as plain text. Its schema makes each an enum
  member, whose repr a refusal would print.
- A refused series change names the cause of each of its first ten series, as
  `Generator.solar.p_max_pu: the series holds 2 value(s) and this network has 3
  timestep(s)`, and counts the rest. The warehouse's own message holds the count alone,
  because a change can refuse thousands of series.
- A solve option the method does not declare is refused with the names of the options it
  does declare. `SolveOptions.validate_params` writes that text, so `POST …/runs` and a
  workflow's solve params answer it too. Until a client reads the options as a resource,
  the refusal is where it learns that PyPSA's `solver_name` is `solver` here.

- `list_projects` lists one page of projects: name, description, when it was created,
  and how many networks it holds. It does not embed the networks.
- `list_networks` lists one page of networks, by project then name, with no values. Each
  row holds its project, so a project with no network shows only in `list_projects`.
  `project` and `network` keep only the names that hold the text. The warehouse takes the
  page (`list_summaries`, in project order), and the tool reads the record and the
  versions of the networks of that page alone (#3193). The warehouse filters on a
  network's name only, so with a `project` the tool reads every summary, which is a row
  of the warehouse's listing and no record, and keeps those of the projects whose name
  holds the text. A warehouse that keeps no history builds its summaries from every
  record, so there the read is no smaller.
- `get_network` reads one network's facts, the same facts as one row of `list_networks`,
  and no values. `project` and `network` are exact names. `version_id` omitted reads the
  current version.

A tool that answers a network's version names it as the History tab does (#3164):
`version_number` and `version_title` stand beside each `version_id` an answer holds.
An id with a prefix takes the prefix on its names: a run answers `input_version_number`
and `output_version_title`, a results read `current_version_number`, and `copy_network`
`source_version_title`. `list_versions` names the parent, the version a restore copied
(`restored_from_version_number`) and the version a copy came from, inside `copied_from`.
`test_version_names.py` fails a new answer that holds an id alone.

The instructions tell the agent to name a version by its number and title, and never to
write a `version_id` in a reply to the user (owner, 2026-12-09): Conductor's UI shows no
id. The answers keep each id, because a tool takes one as `version_id` or
`expected_version_id`, and a number is not unique.

A run, an import, an export and a `copied_from` keep the project and network names they
started under. After a rename or a delete those names reach no network, and the answer then holds null
for the number, the title and `version_number_is_shared`. A page of `list_runs` lists
the versions of each network one time.

A version number is not unique in a network (owner, 2026-12-08). In Git a version takes its
parent's number plus 1, so two children of the same parent share a number. PostgreSQL
assigns the next number for the network, including when two versions share a parent. The numbers stay as they are, and the
storage does not change. Each answer that gives a `version_number` also gives
`version_number_is_shared`, which is true when another version of the network holds
that number, and the instructions tell the agent to then name the time the version was
made as well. Each such answer lists the network's versions to find this out, which
reads no model. `list_networks` lists them for the networks of its page only. A tool
that saves a version lists them after the write, so a network deleted between the two is
a tool error for a version that was written.

#1425 adds the tools that build a network. Each calls `Project` in this process, and a
refusal writes nothing. Each version a tool saves over HTTP is described by its request
note, `request urn:uuid:<correlation id>`, as a REST write's is; `copy_network` and
`import_network_file` take the caller's description instead when it is not blank, as the
copy and import routes do. A client in
the same process, such as the tests' in-memory one, sends no HTTP request, so its
versions carry no note. A tool that takes a `framework` offers the frameworks this server
registers, read when the server is built.

- `create_project` creates a project. It refuses the empty name before any write, with
  the text a name of spaces gets: `validate_project_name` keeps the empty name, because
  that is the unassigned project, which no client creates. A project name has no length
  limit (owner, 2026-12-08, #3251): a warehouse on files names a project's folder by a
  slug of bounded length and a digest of the name (`encode_segment`), and a name of 300
  characters is accepted.
- `create_network` creates a network with no components as version 1. It takes one time
  axis or none: `timesteps`, the labels themselves; `span`, a start, then a length or an
  end, and a step, as the page's Define tab takes them; or `csv`, one column of a CSV
  file, named by its header or its number. An axis holds at most 100,000 timesteps, and
  a CSV is read to at most one row more, so a series file named by mistake is refused
  before it is parsed. A label named twice in `timesteps` is refused by name. A CSV
  column is refused when each of its cells is a number and one or more is not whole,
  because that is a column of values named as the timesteps by mistake; a column of whole
  numbers, as 1, 2, 3, is an axis. A file split by semicolons reads `0,5` as a number, as
  the page does. A first cell of text above a column of numbers is a
  header, not a timestep (owner, 2026-12-08). It answers what `get_network` reads of the
  stored network, plus what to do next.
- `copy_network` copies one version of a network as version 1 of a new one, and answers
  what `get_network` reads of the copy plus the version it copied.
- `rename_network` gives a network a new name within its project, over
  `Project.rename_network` (#3179). It takes `expected_version_id`. Every version, its
  results and the runs that solved it go with the network, and a warehouse that keeps
  history saves the rename as a new version. It answers what `get_network` reads under
  the new name. Its annotations mark it as neither read-only nor destructive. A
  PostgreSQL warehouse cannot rename a network, and the tool answers that refusal.
- `delete_network` deletes a network and every version of it, over
  `Project.delete_network` (#3180). It is a tool only while `mcp.allow_deletes` is true.
  It takes `expected_version_id`, carries `destructiveHint`, and answers how many
  versions it deleted.
- `set_timesteps` replaces the time axis as a new version, while the network holds no
  series.
- `add_components` adds a batch of components as one version. Each component passes the
  checks the component routes apply, shared in `tz_ps_http.component_checks`: a name
  other than `.` or `..`, no series among the attributes, and finite numbers. One refused
  component writes none of them. A static value that is not finite is sent as one of the
  strings `"NaN"`, `"Infinity"` and `"-Infinity"`, and is accepted, as the REST API and an
  import accept it: only the framework's models refuse a value, and PyPSA's `p_nom_max`
  is unbounded by default (owner, 2026-12-08).
- `write_series` writes series onto components that exist, as one version. `null`
  removes a series; an empty list is refused, since the warehouse reads it as a removal,
  and so is a series named twice. The tool refuses a series for an attribute the type
  does not declare (owner, 2026-12-09), as its `csv` form does. The warehouse accepts
  one, so that a network of a framework this server does not register stays writable,
  and the REST API does too. A removal of such a series passes, so a series written
  before the check can be removed.
- `import_network_file` submits the same durable import the REST API uses, and answers an
  import id. `get_import` waits up to `wait_seconds`, at most 50, under the 60 seconds
  after which the clients tested give up on a call, and sends progress while it waits.
  `wait_seconds` must be a finite number.

#1426 adds the tools that read a network's components and series, edit it, and work with
its history. Each edit batch is one version, and one that changes nothing writes none.

- `list_components` reads one page of one type's components, by name, with the static
  attributes each sets, and each series' length under `series_lengths` but none of its
  values. It answers the version it read, which an edit takes as `expected_version_id`,
  and `advanced` and `listed_under`: where the UI shows the type (see below). A page
  holds at most 200 components, as the HTTP listing does; it defaults to 50.
- `summarise_series` answers each input series' length, how many of its values are NaN
  or infinite, and the minimum, maximum, mean and total of the rest, narrowed by type,
  attribute and component and paged at most 500 to a call. One DuckDB query over the
  staged series (`NetworkSeriesRead.read_summary_page`) orders, pages and counts them,
  takes one stored spelling of a type as the series read does, and leaves out an
  undeclared type, so only the five numbers of each series on the page become Python
  floats. A mean or total that overflows is null, and `total` is the plain sum of the
  finite values, which ignores the snapshot weightings. The query still aggregates every
  selected series, so a page costs as much as the whole selection. No tool reads a whole
  input series: an hourly year is about 50,000 tokens of JSON, which would crowd out
  everything else a client holds. `read_input_series` reads one window of it, as
  `read_output_series` below reads an output series.
- `add_components`, `update_components` and `remove_components` build `ComponentEdit`s
  and let `Project.update_components_from_edits` apply them, as the component routes
  do, so one sequence serves both transports.
- `update_components` sets and clears static attributes, and renames through `name`. It
  refuses to set or clear an attribute that holds a series, as the component routes do.
- `remove_components` refuses a component another one requires unless the batch removes
  that one too, or `cascade` removes every component that requires it. An entry an
  earlier entry's cascade already took out is passed over; without `cascade`, an entry
  named twice is refused as named twice, before the edits are applied, since the second
  removal would otherwise answer that the network holds no such component. It answers
  each component it took out, once, and a warning for
  each advisory reference the removal leaves naming nothing.
- `slice_timesteps` writes as `POST …/timesteps:slice` does, and both answer the same
  three warnings (#3252, #3192). Decision 10 of the snapshot weightings design gave the
  first. The second says that investment costs are charged in full while the slice
  changed the hours the timesteps stand for: PyPSA charges a `capital_cost` in full
  whatever those hours are, so a year cut to a week weighs a year of investment against a
  week of operating cost. It needs a component whose capacity the solve chooses holding
  that cost, which a framework declares with `unscaled_cost_attribute` and
  `is_extendable`. A component that holds `part_year_cost_attribute` does not count,
  because PyPSA charges its `overnight_cost` instead and scales it by those hours, and
  PyPSA chooses no capacity for a component that is not `active`. The third says that
  `keep` leaves a gap, and counts the places: a limit that links one timestep to the next
  then links two that were not next to each other. A cut at the start or the end of the
  axis leaves no gap.
  `TimestepsSliceSummary` holds one field for each warning (owner, 2026-12-08), and the
  REST types are `part-year-investment`, `unscaled-investment` and `timestep-gaps`.
  `update_constraints` changes
  the constraints by name and writes the list that results as `PUT …/constraints` does;
  "The reads before an edit" below says how.
- `copy_component_values` copies the attributes it names from one component onto others,
  static values and series alike, as one version. The server reads the source's series
  and writes it onto each target, so no value passes through the client. An attribute
  the source leaves unset is cleared on a target, and a target's series is replaced by
  the source's constant or series. It refuses `name`, a curve, and an attribute a target's
  type does not declare. Its edits go through the same sequence; a copy that writes a
  series hands them to `write_series` with `build_components_change_from_edits`.
- `list_versions`, `compare_versions` and `restore_version` read and restore the history.
  `list_versions` lists one page of versions, newest first, and names the version a
  copied network's first version came from. `compare_versions` answers names and changed
  fields, not the whole bodies the HTTP comparison answers: one page of `changes`, each a
  component, a series, a constraint, a derived value or a snapshot weighting in its
  group, and `counts`, which holds how many members each change of each group holds,
  whatever the page. `group` keeps the changes of one group: a component type, `series`,
  `custom_constraints`, `derived_values` or `snapshot_weightings`.

### The reads before an edit

#3188 to #3191 add the reads an agent needs before it edits constraints, series and
timesteps. No read runs on an edit: an agent calls one only when it needs the answer.
The owner chose each shape on 2026-12-08.

- `list_constraints` answers one page of a version's custom constraints, each whole. An
  agent that sent one changed constraint of two to `update_constraints` removed the
  other, and no tool let it read the list first.
- `update_constraints` takes `set` and `remove` in place of the whole list. `set` adds a
  constraint or replaces the one of that name where it stands, `remove` takes a name out,
  and a constraint neither names stays. A name the network does not hold is refused in
  `remove`, and so is a name sent twice. A name is compared ignoring case, as the network
  compares it, so `CAP` replaces or removes `cap`. The tool reads the list at
  `expected_version_id` and writes the list that results at that version, so a change
  that lands between the two is refused by the warehouse.
- `update_constraints` takes `dry_run`, `false` by default (#3410). With `true` it checks
  the list the edit would leave as a save would, through `Project.check_constraints`,
  writes no version, and answers `checked`: each constraint of that list with its errors
  and warnings, their positions, and how many components each quantity matches. The
  version fields name the version checked, with `created` false. The tool and
  `POST …/constraints:check` build that body with one function. A client that asks the
  user before each write asks before each check too, because MCP annotations describe a
  whole tool; a read-only `check_constraints` tool would avoid that, but costs about 2,800
  bytes of the tool list.
- `read_input_series` reads one input attribute of up to 20 named components over a
  window of at most 500 timesteps, with the limits and the value cap of
  `read_output_series`. It refuses an attribute the type does not declare, and names the
  components that hold no series under `missing_components`.
- `read_timesteps` answers the count of timesteps, the first and the last label, and a
  window of at most 500 labels on request; with no `limit` it answers no label. No tool
  answered the labels of a version with no results, and `slice_timesteps` takes labels.
  It also answers each snapshot weighting as the count of timesteps at each of its
  values, at most five, so a weighting that is equal at every timestep is one value and a
  count. A weighting that is not equal also answers its values over the window.
- `export_series` writes one input attribute's series as the wide CSV of
  `POST …/series:csv` into the export folder, and answers the file's path. The file is
  named for the network, its version number, the type and the attribute, then 8 hex
  digits of a digest of the project, the network, the version and the components asked
  for, so two exports of different values never share a file, even on a disk that ignores
  case. A later call replaces it only when it reads the same version and asks for the
  same components. The
  agent names the file to the user by the readable part, and gives the path only when
  the user asks where the file is (owner, 2026-12-09).
- `export_components` writes the table of one component type at a version as a CSV file
  into the export folder, and answers the file's path and its columns. It writes at
  once, as `export_series` does, and starts no durable export (owner, 2026-12-09). The
  cells are those of the Components tab's export of every column: a `name` column, then
  each input, then each output of a solved version; a component's own value, and an
  empty cell where it holds none; `series · <timesteps>` for a series and
  `curve · <points> points` for a curve; a leading `'` on a text that a spreadsheet
  would run as a formula; a number as ECMAScript writes it. The inputs are in the tab's
  order: by group, then by rank, each followed by the members of its port family that a
  component holds. The outputs follow the inputs, where the tab puts each output beside
  its input. `mcp/component_table.py` holds these rules a second time, beside the
  frontend's. The file is named for the network, its version number and the type, then
  8 hex digits of a digest of the project, the network and the version, and a later call
  for the same three replaces it.
- `write_series` reads such a file through `files`, the CSV and Parquet input of
  `docs/specs/2026-12-10-mcp-writes-from-files-design.md`, which drops a final unit in
  square brackets from a header that names no component whole (owner, 2026-12-14).
- `compare_versions` takes `series_values`: one type and attribute, and the components
  to keep if not all. `Project.read_series_value_differences` stages that selection of
  both versions and one DuckDB query joins them by url token and timestep index, each
  version's series under the spelling of its type that a read of that version answers,
  so only the five numbers of each series that differs become Python floats. It takes the
  comparison itself, and refuses a network deleted and created again since the
  comparison. The answer names each such
  series as `changed_values` with how many timesteps changed, the first and the last of
  them, the largest absolute difference and the mean signed difference across all timesteps
  with two finite values. If no series matches in both versions, the answer gives a
  `series_values_note`. One call compares
  one attribute, so no call reads every series of the network. Two versions with
  different timesteps are refused, because the join is by index.
- `compare_versions` also lists a derived value by name in `derived_values`, and a
  snapshot weighting with another value at a timestep both versions hold in
  `snapshot_weightings`, with the count of timesteps at each of its values in each
  version.
- `tz_ps_http/tests/test_read_sizes.py` holds each of these answers to
  `DEFAULT_MAX_RESPONSE_BYTES` on a network of 8,760 timesteps and 240 generators.

Every tool that changes a network requires `expected_version_id`, `add_components`,
`write_series` and `set_timesteps` included, so a client always reads a network before it
changes it. A tool that creates a project or a network takes none. A write checks the
version against the current one before it reads anything, and a stale one is a tool error
that names the current version. The write then passes the version it read to the
warehouse, so one that lands in between, such as an edit in the UI, is refused rather
than written over. `destructiveHint` marks
the removals, the restore and the edits that replace values.

Each tool that saves a version of a network that exists takes an optional `title` and
`description` (#3178): `add_components`, `update_components`, `remove_components`,
`write_series`, `set_timesteps`, `slice_timesteps`, `update_constraints` and
`copy_component_values`. A `title` is one line, as a route's is. Without one the version
takes the tool's general title, such as `update 3 component(s)`, and without a
`description` it takes the request note. The instructions tell the agent to give a title
that says what the change does.

The instructions name the tools that discard data and tell the agent to say what a call
discards and to confirm with the user first (#3187): `remove_components`,
`set_timesteps` and `slice_timesteps` drop data the next version does not hold, and
`restore_version` replaces the current inputs. Each carries `destructiveHint`.

A solve that fails, or that finds no solution, saves a version too, and that version
becomes the current version (owner, 2026-12-08) unless the solve read an older version or
an edit was saved meanwhile: a run's save moves the current version only from the version
it read. It holds no results. The instructions
say so, and `get_results_summary` with no `version_id` answers the newest version that
holds results and names it, so an agent does not report the results of an earlier solve
as those of the failed one.

A function under `@server.tool` is named by the tool name it publishes, so the verb test
skips it, as it skips a route. The checks the component routes and the edit tools share
are in `tz_ps_http.component_checks`, and the tools' own shared code is in
`mcp/tool_support.py`.

#1427 adds the tools that solve a network and read its results. Its own design,
`2026-11-26-mcp-read-results-design.md`, holds each contract, the caps and the decisions.

- `solve_network` runs one method of the network's framework on one stored version, which
  the client must name, and answers the run at once. It takes each method the framework
  declares, so a client can optimise, fix the dispatch and then run a power flow.
  `Network.solve` checks the method, its options and its preconditions, as `POST …/runs`
  does. `idempotency_key` is optional.
- `get_run` answers at once unless the client sends a wait, which is bounded as
  `get_import`'s is, and answers the run's state, `writes` (whether
  the version it wrote holds results or new inputs) and one page of the log. `list_runs`
  finds a run whose id the client does not hold, and `cancel_run` is `Runner.cancel`.
- `get_results_summary` answers the objective, each constraint and each component's
  output constants, by group. With no `version_id` it reads the version
  `Project.get_results` answers, and says so in `selection_reason`. A constraint with a
  row for each cell answers how many rows it holds and how many cells bind.
- `read_output_series` reads one output attribute of up to 20 named components over one
  window of timesteps, with the snapshot weightings of that window.
- `read_constraint_cells` reads the value, slack, dual or binding cells of up to 20 rows
  of one custom constraint, through `Project.read_run_values` grouped by component type,
  component and bus, so each group is one row.
- `export_network` submits the durable export the REST API uses, in the format of
  the network's framework whose file holds results, and `get_export` waits for it and
  writes the file into the export folder (see below). It exports any version: a version
  with no results gives a file of its inputs. Its name was `export_results` while it
  refused a version with no results (owner, 2026-12-09). It takes an optional
  `file_name`. `cancel_export` stops an export that has not ended, through
  `NetworkExports.cancel`, and refuses one that succeeded or failed.
- `show_chart` answers the grouped values of one formula, through
  `Project.read_grouped_values`, and names an MCP Apps view that draws them with the
  Visualisation tab's chart components. A client that shows views shows the chart at the
  place of the call; any other client gets the same numbers. Its design is
  [MCP: Show a chart](2026-12-03-mcp-chart-view-design.md).
- `show_map` answers what a map of a network holds, through
  `Project.read_component_columns`, and names an MCP Apps view that draws the network as
  the Map tab does. A client that shows views shows the map at the place of the call; any
  other client gets the counts and the names of the components with no place. Its design
  is [MCP: Show a map](2026-12-08-mcp-map-view-design.md).

A response's text holds at most 60,000 bytes, and an exact read at most 3,000 numbers,
so one fits the smallest tool-output limit of the clients measured so far (Claude Code:
25,000 tokens by default). A capped tool sends its text block as compact JSON, not the
SDK's indented form, so the cap measures the text a client receives. A page that would
be larger comes back with fewer whole rows, and every page answers `next_offset`, which
is null on the last one. A listing of projects, networks, versions or changes takes a
`limit` of 50 by default and 200 at most, as an HTTP listing does, and its `total` counts
every row.

A response keeps both its text and its `structuredContent` (owner, 2026-12-08). The two
hold the same result, so a response is about 2 times its text on the wire: a `get_run`
of 16,240 bytes of text was 34,422 bytes in all. The caps count the text only, because
the text is what the clients measured so far give the model. `structuredContent` is what
a view and a client's own code read, and a tool with an output shape must answer it.

`tools/list` holds at most 130,000 bytes (owner, 2026-12-09), and `test_mcp_tools.py`
fails a list that holds more. No client measured so far caps the list, but a client holds all of it in the
context of every session. With every tool registered the list holds 128,757 bytes: the
output shapes are 46% of it, the input shapes 24% and the descriptions 25%. The
`expressions` resource took the measures and example charts out of the description of
`show_chart`'s `expression` (−1,161 bytes), and `dry_run` with its `checked` answer added
1,975 bytes to `update_constraints`, so the list grew by 814 bytes. The resource itself is
8,447 bytes for PyPSA, under `mcp.max_response_bytes`. The limit is
there to make a new tool or a longer description a choice; raise it and this paragraph
together.

### Where the UI shows a type

The UI lists a network's component types by default, except those whose
`display.visibility` is `on_expand`, which it keeps under Advanced fields. For PyPSA
those are Process, ShuntImpedance, Shape, LineType under Lines and TransformerType under
Transformers. A client that does not know this can make an edit the user then looks for
in the wrong place: a line's `type` is a field of the line, while a LineType's own values
are under Advanced fields, and a `type` that names no LineType the network holds is a
standard type from the framework's catalogue, which no table lists.

So the server's instructions name each framework's Advanced fields types, built from the
same `display` data the UI reads, and tell the client to ask the user which they mean
when an edit could be either. What a type's split means for one framework, such as
PyPSA's line `type` against its LineTypes, is in that framework's guide, not in the
instructions. `list_components` answers `advanced` and `listed_under` for the type it
reads.

### Reference material

The client models against the framework version this server runs, not the newest one it
knows. #1424 serves the framework description as resources, one template for each body,
under `conductor://frameworks/{framework}/`, for every framework the server registers:

| Resource | The same JSON as |
|---|---|
| `component-types` | `GET /api/frameworks/{framework}/component-types?descriptions=true` |
| `component-types/{component_type}` | `GET …/component-types/{type}?descriptions=true` |
| `component-types/{component_type}/standard-types` | `GET …/component-types/{type}/standard-types` |
| `methods` | `GET …/methods?descriptions=true`, each method with its solve options |
| `constraint-vocabulary` | `GET …/constraint-vocabulary` |
| `guide` | none: the framework's `Framework.guide` |
| `expressions` | none: `Expression.g4` as it stands, each function of `functions.json`, the framework's measures, the senses a saved constraint holds, `Framework.constraint_examples` and the chart presets' formulas |

The resources and the routes build each body with the same functions,
`tz_ps_http.framework_bodies`, whole pages included, so the two cannot drift. A resource takes a component type
by any spelling, where the route takes only its url token. An unknown framework or type is
refused with the framework's own message. The server's instructions send the client to a
type's resource before it writes a component of that type.

The `expressions` resource (#3410) has no route. An agent writing a constraint or a chart
formula through MCP cannot read `contracts/grammar/`, so it guessed the syntax, and each
guess that parsed saved a version. The resource gives it the grammar as the parsers read
it, so the two cannot drift: `make grammar` copies `Expression.g4` into
`tz_ps_expressions/_generated/` for the wheel, and `make grammar-check` fails a stale copy.
The grammar leaves three things to the check, which the resource adds: the function names,
the three senses a saved constraint holds (`>`, `<` and `=` reach the parser only to be
refused), and what each function does. It points to `constraint-vocabulary` for the
quantities and leaves out `messages.json`, because the check answers the message that
applies. Each framework declares its examples as `Framework.constraint_examples`. The
instructions send a client to the resource before it writes a formula, and tell it to
check a list with `dry_run` before it saves the list.

Three prompts carry the workflows a client most often gets wrong: `build_network_from_csvs`,
`explain_solve` and `import_network_file_prompt`, named apart from the tool it drives.
Each names the tools in order.

**What is true only of one framework lives in that framework's package, never in
`tz_ps_http`.** A framework answers it as `Framework.guide`, a `FrameworkGuide` of notes
keyed by workflow name and the docs of the version it pins, as it answers `view_presets`.
`tz_ps_http` names the keys it reads (`building`, `solving`, `importing`), so a new workflow
is a new key, not a change to `tz_ps_models`. `tz_ps_pypsa/guide.py` holds PyPSA's. So a
new framework package adds its own material without changing `tz_ps_http`, and one with no
guide gets none. **A note describes the framework's own models and never names a Conductor
screen, tool or limitation:** what Conductor cannot do is said by Conductor's own code, as
PyPSA's import refusal says that Conductor does not yet solve a model with more than one
investment period.

- A prompt adds the notes for its workflow from the guide of its network's framework: the
  one the caller names for a network not yet built or imported, and for `explain_solve` the
  record of the version it names, since a network's framework can change.
- `build_network_from_csvs` and `import_network_file_prompt` refuse an unknown framework by name
  and do not check the project; the first creates it when it is missing. `explain_solve`
  reads the project and the network's record to find the framework, and refuses a missing
  one by name. A stored network on a framework this server does not register renders with
  no notes, not a refusal.
- The guide resource serves the whole guide. The instructions hold no framework's notes,
  because a client reads them before it names a network; they send it to the guide of
  the network's framework before it edits, imports or explains one. That is how a note
  keyed `editing`, which no prompt adds, reaches a client. What the server knows as data
  it says once for every framework: the instructions say what a reference's
  `also_catalogue` means, and `_build_advanced_types_note` which types the UI lists under
  Show advanced types.
- `get_import` answers an ended import's `problems`, `warnings` and `dropped_warnings`,
  as the REST import does. When an import is refused, the instructions and the import
  prompt have the client tell the user each problem, offer a change to the file, and
  write no file until the user answers. After an import, they tell the user each warning.
  That refusal's text stays as it is (owner, 2026-12-08, #3181).
- An import says what it left out and what it kept (#3253). The PyPSA reader gives one
  warning for each type and attribute that holds a value that is not finite, with the
  count, and keeps each value. The warning reaches the UI's import too. An import that
  the reader refuses gives no such warning, because it keeps nothing. A file that holds
  the results of a solve gives no warning: the import keeps the results (#3334), and
  reports a result it cannot place, as
  `docs/specs/2026-12-08-import-a-solved-pypsa-network-design.md` decides. A value the framework's models accept, such as an unknown `control`, is kept and
  not named (owner, 2026-12-08): PyPSA's registry types `control` as a string, and an
  import leaves out only what the framework's models refuse.
- `create_network` and `set_timesteps` leave each snapshot weighting at 1. When a client
  makes an axis other than hourly, the instructions send it to the framework guide for
  what that does and what the user must set before a solve.
- A prompt is text built in memory from the registry and, for `explain_solve`, one read of
  storage. The server fetches nothing from the web, and a client that cannot browse loses
  only the links.
- Left to a later part: a framework adds notes to the three workflows, not a prompt of
  its own. A framework name goes into a `conductor://` URI unescaped, so a name
  holding a space or an `&` would build a broken link; no shipped framework has one.
- Framework knowledge still outside its package, for whichever work next reaches each:
  `_INHERITING_FRAMEWORKS` in `tz_ps_conductor/value_queries.py`, which belongs on
  `Framework` as `snapshot_weighting_names` does; the create-network message in
  `mcp/server.py`, which names PyPSA's component types; and `LogSource.PYPSA`,
  `LogSource.LINOPY`, `OBJECTIVE_CONSTANT` and the `spores` display member in
  `tz_ps_models`.

The resources and prompts read only what an installed build carries. The ported PyPSA
notebooks under `docs/examples` and their `COVERAGE.md` are not in the wheel, the image or
the desktop app, so the server neither reads nor links them.

### The import folder

A tool reads a file, a network file or a timestep CSV, only from the import folder. The
folder is `mcp.import_folder`, or the storage root's `mcp-imports` folder when that is
unset. A server that serves MCP creates the default folder at start-up if it is missing,
so a user can drop files there at once. It never creates a configured folder, so a
mistyped path leaves the tools finding no file rather than an empty folder that looks
right. A relative path is read from the folder. A path that resolves outside it, through
`..` or a link, is refused before a byte is read.

The folder may not be, hold or sit inside the storage root's `imports` folder, where the
server stages uploads and deletes them, so such a setting turns MCP off at start-up. A user who
tidies the import folder then cannot delete a staged file, and a tool cannot read one.

### The export folder

`get_export` writes a file only into the export folder: `mcp.export_folder`, or the
storage root's `mcp-exports` folder when that is unset. The server creates the default
folder at start-up and never a configured one, as for the import folder. It may not be,
hold or sit inside the `imports` staging folder or the import folder.

The server names the file `<project>/<network>-v<version number>-<token>.<extension>`,
with the format's own extension and each character of the two names outside letters,
digits, `.`, `_` and `-` written as `_`. The token is eight hexadecimal digits made for
the export, because two names can share one safe name and two versions can share one
number. A `file_name` from the caller takes the place of the whole name: it is made safe
the same way, and takes the format's extension. So no argument of a tool is a path, and
no file leaves the folder. The name is fixed when the export is submitted, as the
request's `file_name`, so `get_export` builds the same path after a restart.

`get_export` writes the export's file over any file at its path (owner, 2026-12-09). An
agent that exports a network again under the name of an earlier export so replaces that
export's file, which is the common case: a second export after an edit. A new name
keeps both files. The answer holds the size of the file it wrote, never of a file that
was there before. Once the export's object is gone, `get_export` answers the file at its
path only when the file is newer than the export's end, since a file it wrote for that
export always is; an older file is an earlier export's, and the export is refused as
gone. One limit stays: the server holds no record of which export wrote a
file, so `get_export` for the earlier export then answers the later export's file.

`get_export` takes `<file>.part`, opened exclusively, copies to `<file>.copy.part`,
renames the copy, deletes the export's object, and only then removes `<file>.part`. So
a file that exists is whole, and of two calls for one path only one copies. A copy that
outlasts its call goes on: that call, and any call during the copy, answers the status
`writing`, and a later call answers the file. Start-up removes each `.part` file.

An export the server has not written out is kept only until the server restarts, as an
export nobody downloaded is: `get_export` is then refused, and the client exports again.

### Size limits

An HTTP upload keeps `http_server.max_import_bytes`, 1 GiB by default, as the network file
import design decided. An import by path has no limit beyond the disk, as decision 6 of
the epic chose a path so that a multi-GB `.nc` file needs none.

### The lists in the frontends

A network an MCP client creates shows in the frontends without a reload. Every list that
shows networks or projects polls every 5 seconds, but only while the `mcp_server`
capability is available, so a server with MCP off is not polled. A pending or failed read
of the capabilities counts as not served, and a 4xx answer stops the poll.

An edit an MCP client makes shows in the open network without a reload. While the
capability is available, the network's pages read its version on the same poll, and when
it moves they read again what the open tab shows (`useFollowNetwork`). An open draft
stays on the version it was drafted on, and the Draft behind band offers to move it to the latest version.
With MCP off nothing is read again, so a dialog that reads at the version its own write
left is never read under.

A solve an MCP client starts shows in the frontends without a reload (#3183). While the
capability is available, the Activity tray reads the newest runs on the same poll, with or
without a run in flight, so its count and its row show the status the run holds at each
read. A run can move through more than one status between two reads, and the tray then
shows only the last. When that read finds a run that the read before it did not hold, in
flight or already ended, every other list of runs on the page is read again, so the
network's own pages follow the run and say when it ends. The frontends listen to no
event of the server, and the run list carries each run's status, so this needs no backend
part. It adds no new notice: the tray, the toast for a solve that ends on the open network
and the desktop notification are the notices the design has.

## Tests

- `tests/features/mcp_server.feature` drives the tools through the SDK's in-memory
  client: the exact tool list and which tools are read-only, `list_projects`,
  `get_network`, a network built through the tools that the API reads and solves, an
  import from the import folder at version 1, a refusal of a path outside it, a batch of
  edits as one version, a stale `expected_version_id` refused after an edit in the
  UI, a solve followed to its end, its results read as a summary and in pages, and an
  export written into the export folder.
- `tests/contract/mcp_endpoint.py` holds the route checks: the endpoint answers beside
  the API's own 405 over a streamed response, is absent and reported unavailable when
  off, accepts a loopback `Host` without a port, refuses a foreign `Origin` with 403,
  reads its folder from the config, turns MCP off for a folder, the default one included,
  that overlaps the staged uploads, describes a saved version and a submitted import by their
  request note, and takes
  any framework the server registers.
- `tz_ps_http`'s own tests cover each tool's answers, refusals and schema, the progress
  `get_import` sends, the time axis, and the start-up warning; `tz_ps_app`'s cover the
  proxy's two failure messages. `test_edit_networks.py` covers the edit, history, copy
  and summary tools and the Advanced fields instructions. `test_solve_networks.py`,
  `test_read_results.py`, `test_export_network.py` and `test_component_files.py` cover the
  run, result and export tools. `test_refusals.py` holds the text of each refusal that once carried no cause. `test_mcp_reference.py` checks each framework resource against its route, that the
  `expressions` resource holds `Expression.g4` as the file holds it, names every function
  and fits one response, that every framework's constraint examples pass the check, and
  the prompts' arguments and links.
- The frontend's `use-follow-network.test.tsx` and `version-history.test.tsx` check that
  an open tab shows a new version within one poll, with and without a draft, and that
  nothing is polled with MCP off.

## Desktop settings

The settings window's AI clients tab holds the switch, which writes `mcp.enabled`. While
it is ticked, the tab shows the address, `<backend origin>/api/mcp`, and a snippet for
Claude Code, Cursor and Claude Desktop (through `mcp-remote`). The Claude Code snippet
adds the server with `--scope user`, so it is there in every folder. The address comes
from the running backend, because the app picks its port at the first launch; with the
backend down the tab says so instead. Whether clients can connect now comes from the
running backend's `mcp_server` capability, not the settings file: a save that waits for
running solves writes `mcp.enabled` at once and restarts later, so until then the tab
says clients can connect once the saved settings apply.

The tab also holds **Let AI agents delete networks**, which writes `mcp.allow_deletes`.
The tab shows it only while **Let AI agents connect** is ticked, with a sentence that
says a deleted network cannot be brought back.

## Left to a later part

- A change of the title or the description of a version that is saved (#3178). No tool
  and no route changes one.
- A read-only mode that hides every write tool (`mcp.read_only`), which the owner set
  aside for `mcp.allow_deletes`.
- A delete of a project or of one version by an agent. `delete_network` is the one tool
  that `mcp.allow_deletes` adds.
- A delete bound to the network the user confirmed. `delete_network` checks
  `expected_version_id`, but a PostgreSQL warehouse gives a network created again under a
  name the version ids of the network before it. A network deleted and created again
  between the user's answer and the delete can then match, and the delete removes it.
  The warehouse's delete must take a mark of the network's creation and check it in the
  same transaction.

- A switch in the frontend that turns MCP on and off while Conductor runs, with no
  restart. Until then `mcp.enabled` and a restart are the switch.
- A measurement, in a real client, of how many tokens a full page of each exact read
  costs. The two caps are estimates until then.
- The Components tab's place for each output, beside its input, in the file
  `export_components` writes.
- An export of one component type as a durable export, for a table too large to build
  in one call.
- A record of which export wrote a file, so `get_export` for an earlier export does
  not answer the file of a later export under the same name.
- Diagnostics (ENG-8530), as optional fields of `get_run`, `get_export` and `get_import`.
- A check in the warehouse writes (`build_document_with_snapshot_weightings`,
  `build_snapshot_weightings_change`) that each snapshot weighting is finite.
  `Project.update_snapshot_weightings` refuses a weighting that is not finite, so only a
  direct call to the warehouse stores one, and `read_timesteps` then answers `Infinity`,
  which is not JSON.
- A comparison of series values between two versions with different timesteps, by label.
- An export of an output series to a CSV in the export folder.
- The empty project name over the REST API, which was not tested for it.
- A bound on the length of an export folder or file name. A project name has no length
  limit, but `get_export` and `export_series` name a folder for the whole safe name of the
  project, so a name over 255 bytes fails to export on a disk that takes 255 bytes for
  one name. `get_export` has done this since #2958.
- A copy of a curve between components.
- A copy of a series between components that decodes no value. `copy_component_values`
  reads the source's series as JSON, so each of its values becomes a Python float; one
  component's series is small, so this was left.
- A `list_summaries` that filters on the project's name and holds the description, so
  that `list_networks` reads no summary outside its page and no record at all.
- In the UI, telling a standard type from a network's own LineType in the type picker,
  and showing which standard types the lines use. Both change what the design draws, so
  the epic decides them first.
- A manual matrix of clients and model sizes.
- Tests of what the agent tells the user. They check that it explains a timestep it
  changed to import a model and what can no longer be modelled or solved, any
  investment-period structure lost (Conductor does not yet solve PyPSA
  multi-investment-period models), an unexpected default such as unit snapshot
  weightings, and any step needed before a solve.
