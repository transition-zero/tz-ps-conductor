# Backend

Backend for Conductor.

## Requirements

- [uv](https://docs.astral.sh/uv/) for dependency and environment management.

## Setup

Install dependencies and wire the pre-commit git hook:

```bash
make install
```

This runs `uv sync --all-packages --all-extras` (creating `.venv/` and installing
every workspace member plus dev tools) and `uv run pre-commit install`. That writes two
git hooks: the `pre-commit` one that runs the lint and scan hooks, and the
`prepare-commit-msg` one that adds the `Signed-off-by` trailer every commit needs (see
[`CONTRIBUTING.md`](../CONTRIBUTING.md)).

Run `make install` again after a revision adds a git hook type, as the sign-off hook
did: `pre-commit install` writes one file per hook type, and only another run adds a new
one. Run it again, too, after you change to a revision that removes or renames a
workspace member. `uv run` installs what is missing, but it does not remove a package
that the lock no longer names. The old package keeps its entry points, so an
entry-point lookup can find two packages for one framework.

## Development

Common tasks are exposed via the `Makefile`:

| Command            | Description |
|--------------------| --- |
| `make install`     | Sync dependencies and install the pre-commit hook. |
| `make lint`        | Run all pre-commit hooks (ruff check, ruff format, mypy) over the repo. |
| `make test`        | Run the test suite with pytest. |
| `make coverage`    | Run the test suite with coverage reporting. |
| `make maintainability` | Score each source file's maintainability index and fail if any drops below grade A. |
| `make serve`       | Install (with the PyPSA runtime) and start the HTTP API outside Docker. `make serve CALLIOPE=1` also installs Calliope. `make serve TZ_HIGHSPY=1` also installs the private `tz-highspy` build. |

To run a tool directly, prefix it with `uv run`, e.g. `uv run pytest` or
`uv run ruff check .`.

## Configuration

One JSON document, held by `TZ_PS_CONDUCTOR_CONFIG` either inline or as a path to a
file, falling back to `~/tz-ps-conductor/config.json`, then to each package's defaults.
Individual environment variables do not override it, except `TZ_PS_CONDUCTOR_CHECK_RELEASES` and `TZ_PS_CONDUCTOR_SEED`; the Docker image ships its own
(the repository's `deploy/config.git.json`, or `deploy/config.postgresql.json` for an image built with `DATABASE=postgresql`). Each top-level key belongs to one package, which owns its schema
and ignores the rest; a key no package claims is ignored.

```json
{
  "storage": {"kind": "local", "root_path": "~/tz-ps-conductor"},
  "http_server": {"host": "0.0.0.0", "port": 8080}
}
```

A config file at `~/tz-ps-composer/config.json`, the default before the rename, moves with
its folder on the first config read (see the root README's [storage layout](../README.md#try-it)),
and a `storage.root_path` or `logging.file.path` there that lies under `~/tz-ps-composer`
is rewritten to the same place under `~/tz-ps-conductor`. An empty file is read as `{}`; a
file that cannot be read stops the move. A `storage.root_path` in that old file does not
stop the move; it moves with the file. When `--root`, or a config supplied through
`TZ_PS_CONDUCTOR_CONFIG` that names a `storage.root_path`, overrides the root, nothing moves and the log says the old config
file is ignored. `tz-ps-conductor migrate-root` makes the move alone. It, and every other
command, exits with:

- **2** when the config or the flags are refused;
- **4** when another process holds the storage root, the old one included; nothing moves;
- **5** when the old root could not be moved, for example after waiting 60 seconds for
  another process that is moving it. The folder stays where it was, and the message says
  when its config file was already rewritten.

### Checking for a newer release

`GET /api/version` looks up newer releases on GitHub in the background. Switch it off, so
that no request leaves the machine, with `{"updates": {"check_releases": false}}` or
`TZ_PS_CONDUCTOR_CHECK_RELEASES=false`; the variable wins when both are set.

### Writing the demo project

A server writes the `Demo` project at its first start on a storage root that holds no
projects, and records that it ran under the root's `state/` directory. Switch it off with
`{"seed": {"demo_data": false}}` or `TZ_PS_CONDUCTOR_SEED=0`; the variable wins when both
are set. See [The demo project](../README.md#the-demo-project) for what the project holds.

### Where a time series is stored

A series longer than `storage.max_inline_series_length` (512 by default) is written as
parquet beside the network document; anything shorter stays inline, where it still
diffs. Lower it to send more to parquet:

```json
{"storage": {"max_inline_series_length": 64}}
```

The setting is read when a network is saved, never when one is read, so changing it
disturbs nothing already stored — each series takes the new form the next time its
network is written.

### Choosing a warehouse backend

`storage.warehouse_kind` is `GIT` by default, keeping every version of each network;
`GIT` needs the `git` binary on PATH. When the document names no kind and git is
missing, the process starts `NON_VERSIONED` and logs a warning saying so; when it names
`GIT`, the process fails at start-up rather than quietly storing less. Set it to
`NON_VERSIONED` to opt out.

`NON_VERSIONED` keeps one version instead. That matters once a network is solved. A solve
writes its results as a new version hanging off the version it read. That version becomes
the current model when the network is still on the version the solve started from; if
someone edited it while the solve was running, the version is written off its parent and
the edit stays the current model. The outcome of the solve does not enter into it, so a
run that failed and that nobody overtook also becomes the current model, reporting the
failure and holding no results. `NON_VERSIONED` has no second version to put the results
in: it replaces its one version whatever `parent_version_id` names, so a solve that raced
an edit overwrites that edit — the risk the `GIT` default avoids.

`GIT` also keeps every network's and project's current version mirrored in the
`NON_VERSIONED` layout, so going back is just setting `warehouse_kind` to
`NON_VERSIONED` — nothing else to run. Only the version history is lost, since only git
holds it.

The mirror holds the current version, so it is written whenever a write moves it: every
save a person makes, and every solve that becomes current. A solve that lost the race to
an edit made while it ran writes its version without moving the current one, and so
leaves the mirror where it was — which is what keeps the mirror and `NON_VERSIONED`
agreeing about what the current version is.

Coming back is not a merge, but the newest edit still wins. On every construction a git
warehouse imports a network it has never seen, and for one it already holds, checks
whether the mirror has moved since git last published to it. If it has, that edit is
committed as a new version on top of git's history — logged by name — rather than kept
stale or dropped. A record whose mirror was *deleted* is reconciled the same way, by
carrying that deletion into git; the exception is a project whose networks git still
holds, which is kept, with a warning, rather than orphaning them.

A git warehouse written before the mirror existed holds records it has never published
one for. Those are backfilled on the next construction, so `NON_VERSIONED` reads them
too — there is no separate conversion step to run.

### A PostgreSQL warehouse

`POSTGRESQL` keeps every version of each network in one PostgreSQL database, with the runs,
the jobs and DBOS's checkpoints. It needs:

1. The driver. Install the `postgresql` extra: `tz-ps-conductor[postgresql]` from a release,
   or `DATABASE=postgresql` for `make serve` and the image. Without the driver, the service
   stops at start with `PostgresqlDriverNotInstalledError`, which names the extra.
2. An empty database, and a role that can create tables and a schema in it. The service
   creates and migrates every table when it starts, so there is no migration step to run.
3. The config. `warehouse_settings.url` must start `postgresql+asyncpg://`, must name the
   database and must hold no password. Give the password in `PGPASSWORD` or in a
   `~/.pgpass` file.

   ```json
   {
     "storage": {
       "root_path": "/data",
       "warehouse_kind": "POSTGRESQL",
       "warehouse_settings": {
         "url": "postgresql+asyncpg://composer@db-host:5432/composer"
       }
     }
   }
   ```
4. A writable `root_path`. It still holds the object store, DuckDB's scratch folders and
   the logs, so run one process only (see [Operating notes](#operating-notes)).

DuckDB downloads its `postgres` extension the first time the service reaches the database,
so the machine must reach the internet once. The image installs it when it is built.

`storage.warehouse_settings.keyframe_interval`, 50 by default, is how many changed rows a
read of an old version applies past its nearest keyframe. A lower value makes an old
version faster to read, and each extra keyframe costs another copy of the network's rows.

A package declares its own config by subclassing `Config` (`tz_ps_models`), naming the
`key` it is read from, and asking for it by type:

```python
from tz_ps_conductor import get_config
from tz_ps_datawarehouse import StorageConfig

root = get_config(StorageConfig).resolved_root_path()
```

### Logging

The service writes one log, to the console and to a file, in one format. Three settings
under `logging` control it:

```json
{"logging": {"console_level": "WARNING", "file": {"path": "~/tz-ps-conductor/logs/service.log", "level": "INFO"}}}
```

- `console_level` is the lowest level the console shows. It is `WARNING` by default.
- `file.path` and `file.level` name the log file and its lowest level. `level` is `INFO`
  by default. With no `path`, the file is `logs/tz-ps-conductor.log` under the storage
  root, so `{"file": {"level": "DEBUG"}}` keeps that file and follows the storage root.
- A level is `DEBUG`, `INFO`, `WARNING`, `ERROR` or `CRITICAL`, in any case. The service
  refuses to start with any other level or any other key under `logging`.

When the document has no `file` key, the log goes to `logs/tz-ps-conductor.log` under the
storage root, at `INFO`. Set `"file": null` to write no file. The file rotates at
midnight, and the service keeps 14 days of it.

A line holds the time, the level, the logger, the ids of the work it belongs to, and the
message:

```text
2026-10-24 09:15:02,431 INFO tz_ps_runner.worker [run=3f2a… job=91c4…] job '91c4…' attempt 1 started on 'pypsa'
```

The ids are `request=` for a line made while the service answers a request, `workflow_run=`
and `step=` for a line made in a workflow run, and `run=` and `job=` for a line made for a
run. `step=` is the step key of the step or the pass that runs, such as `years/2/solve`.
Only the ids that apply are shown, so `grep run=<id>` over the file follows one run from its
submission to its outcome, and `grep workflow_run=<id>` follows one workflow run. A solve
that a workflow step starts logs under its own `run=` and `job=`. The line that submits it
holds the ids of the workflow run, the step, the run and the job.

| Level | What you see | Examples |
| --- | --- | --- |
| `DEBUG` | Each operation. Never on by default. | each git command, each lock, each read |
| `INFO` | One line for each change of state. | a save; a run submitted, an attempt started, a solve finished with its objective and seconds, a version written, a job finished; a solve that fails with a `SolveError`; a request answered with a 4xx status; the start and the end of each pass of a workflow run, with its item and seconds, and the end of each recorded step |
| `WARNING` | Something handled that you should still see. | a fallback taken, a retry after a transient failure; a failed workflow run, with the step key and the item that failed |
| `ERROR` | A fault that lost work or needs a person. | a storage failure, a failed publish of results, a request answered with a 5xx status, with its traceback |
| `CRITICAL` | Not used. A failure at start-up stops the process. | |

The PostgreSQL warehouse writes only a network's first version so far. It logs that as
"created network", and no "version written" line for a later save or a solve.

The same handlers write the service's own packages and these libraries: `uvicorn`, `dbos`,
`alembic`, `httpx` and `sqlalchemy`. `sqlalchemy` logs at `WARNING` and above only, because
its `INFO` is every SQL statement. The libraries an installed framework or solver package
declares under the `tz_ps_conductor.library_loggers` entry point, such as `pypsa`, also reach
the console and the file at `WARNING` and above only, including those from a solve process.
The solver's own detail is in the run log, not here: see [The solver log](#the-solver-log).

To export these records to a collector, see [Sending telemetry](#sending-telemetry).

### Sending telemetry

Telemetry is off unless a `telemetry` section turns it on. When on, the HTTP service
exports traces, metrics and logs over OTLP/HTTP to the endpoint:

```json
{"telemetry": {"enabled": true, "endpoint": "http://collector:4318"}}
```

`endpoint` is a base URL: each signal goes to its path plus `/v1/traces`, `/v1/metrics`
or `/v1/logs`, so `http://collector:4318/tenant/otlp` sends traces to
`http://collector:4318/tenant/otlp/v1/traces`. The service refuses to start if `enabled`
has no endpoint, or if the endpoint is not an HTTP URL or carries a query string, a
fragment, or a user name or password. Collector credentials go in
`OTEL_EXPORTER_OTLP_HEADERS`.

The logs are the service's own log records: each one the log file gets, at the file's
level (the console's when `logging.file` is `null`), including those a solve process
sends. A record carries each id of its line in the file as an attribute, such as `run.id`
for `run=`, and one logged with an exception carries `exception.type`,
`exception.message` and `exception.stacktrace`; a solve process's record holds its
traceback in the body instead.

Every signal names the service `tz-ps-conductor`, with the installed package version. The
OpenTelemetry SDK's own tuning variables, such as `OTEL_EXPORTER_OTLP_TIMEOUT`, still
apply, and `OTEL_SDK_DISABLED=true` switches telemetry off even when the section enables
it. The service also refuses to start with telemetry on if another component, such as
`opentelemetry-instrument`, has already installed an OpenTelemetry provider.

Once the service has started it logs one INFO line saying whether telemetry is on:
`telemetry is off`, `telemetry exports to <endpoint>`, or
`telemetry is off: OTEL_SDK_DISABLED is set`.

## HTTP API

`tz_ps_conductor` is usable as a plain library with no web dependency. The HTTP
adapter (`tz_ps_http`) is a separate workspace member that sits on top of it. Because
`tz_ps_http` depends on the conductor, the conductor carries no `http` extra; that would
make the two packages depend on each other. Neither is published on its own: the one
distribution, `tz-ps-conductor`, carries every shipped member, the PyPSA framework and
solver, and the built frontend (see [Try it](../README.md#try-it)).

`contracts/openapi/core-api.yaml` is the whole API. Every path is under `/api`. The
solve flow is:

- `POST /api/projects/{project}/networks/{name}/runs` — run a stored network's latest version; returns a run id.
- `GET /api/runs/{id}` — a run's status.
- `GET /api/runs?project=&network=&limit=&offset=` — one page of runs, newest first.
- `GET /api/runs/{id}/results` — a completed run's results.

A network file is imported the same way, as a job:

- `POST /api/projects/{project}/networks:import?name=&format=` — a `multipart/form-data`
  body whose `file` part is the `.nc` file; returns 202 and the import's id.
- `GET /api/imports/{id}` — the import's status, and on success the new network and the
  reader's warnings.

`http_server.max_import_bytes` (default 1 GiB) is the largest file the import takes; a
larger one is refused with 413. See
[Import a network file](../README.md#import-a-network-file).

### Run it locally (no Docker)

```bash
make serve
```

This runs `scripts/serve.sh`, which syncs the workspace with
`--package tz-ps-http --no-dev --extra pypsa --extra git` and starts the API on
`http://127.0.0.1:8080`. The `pypsa` extra
brings the framework, its solver, and the pypsa runtime, so a submitted run is
solved for real. The `calliope` extra brings the Calliope framework, its solver and the
Calliope runtime, which solves with HiGHS. Calliope is off by default. To turn it on, run
`make serve CALLIOPE=1` (or `make dev CALLIOPE=1` at the repo root), which adds
`--extra calliope`. Without it the sync uninstalls Calliope, even after `make install`.
`make serve TZ_HIGHSPY=1` (or `make dev TZ_HIGHSPY=1`) installs the latest `tz-highspy` and
`tz-highspy-extras` from the private registry after that sync. They overwrite the files of
`highspy` and `highspy-extras`, so a sync that removes them leaves no HiGHS at all. A serve
without `TZ_HIGHSPY=1` finds them and reinstalls the locked pair. Any other sync does not: after
`make install`, run `uv sync --all-packages --all-extras --reinstall-package highspy
--reinstall-package highspy-extras`. uv reads the registry
with `keyring` (`uv tool install keyring --with keyrings.google-artifactregistry-auth`)
and a `gcloud auth application-default login`.
`TZ_HIGHSPY=1` needs `TZ_HIGHSPY_INDEX`, the registry's simple index URL. Maintainers get
the value internally. Without it, the serve stops before it syncs or installs anything. The
URL must include the username part, `oauth2accesstoken@`, because uv asks the keyring only
for a URL that names a username:

```bash
make serve TZ_HIGHSPY=1 \
  TZ_HIGHSPY_INDEX=https://oauth2accesstoken@<region>-python.pkg.dev/<project>/<repository>/simple/
```

Change the address under `http_server` in the config file (see
[Configuration](#configuration)):

```bash
TZ_PS_CONDUCTOR_CONFIG=/path/to/config.json make serve
```

`DATABASE` chooses the warehouse's database and installs only its driver: `git`, the
default, or `postgresql`. With no `TZ_PS_CONDUCTOR_CONFIG`, `postgresql` needs the database
in `WAREHOUSE_URL`; with one, the document names it:

```bash
make serve DATABASE=postgresql WAREHOUSE_URL=postgresql+asyncpg://composer@localhost/composer
```

With no `TZ_PS_CONDUCTOR_CONFIG` set, `make serve` stores under `.context/tz_ps_composer`
in this checkout instead of the shared `~/tz-ps-conductor`. Two checkouts either side of a
change to a stored vocabulary cannot read each other's records, so sharing one folder
across worktrees breaks whichever one is behind. Setting the variable turns this off, and
the data of a checkout goes when the checkout does.

After `make install` you can start a server directly. `make serve`'s sync uninstalls
`tz-ps-app`, which holds the `tz-ps-conductor` command, and the dev tools, so run
`make install` again after it. Each command reads `TZ_PS_CONDUCTOR_CONFIG` as it stands,
so export it first to get the same storage root `make serve` would pick:

```bash
export TZ_PS_CONDUCTOR_CONFIG="{\"storage\": {\"root_path\": \"$(cd .. && pwd)/.context/tz_ps_composer\"}}"
uv run tz-ps-http                       # the API alone
uv run python -m tz_ps_http             # the same
uv run tz-ps-conductor serve --no-open   # the API and the frontend `make bundle` last built
```

`uvicorn tz_ps_http.app:app` serves the API too, but takes its address from uvicorn's
own flags and never allows a cross-origin caller, whatever `http_server` says.

### Run it in Docker

The image is the whole app, built from the `Dockerfile` at the repository root; see
[Run it in Docker](../README.md#run-it-in-docker).

### Try the API

A server writes the `Demo` project itself at its first start on an empty storage root, so
`make serve` already has a network to solve; see
[The demo project](../README.md#the-demo-project). `tz-ps-conductor seed` writes the same
project on demand, into the root `TZ_PS_CONDUCTOR_CONFIG` names, or `~/tz-ps-conductor`
when the variable is unset, so export the variable above first to write into the root
`make serve` uses. It refuses while a server holds that root. A store that already has a
`Demo` project is left as it is, even one without `dispatch`, and the POST below then
answers 404. Start a server, then:

```bash
curl -s localhost:8080/api/runs                               # {"items":[],"total":0,...}
curl -s -X POST localhost:8080/api/projects/Demo/networks/dispatch/runs
curl -s 'localhost:8080/api/runs?project=Demo&network=dispatch' # poll until the run is terminal
```

A network of your own goes in through the library (`Project.create` + `Network.save`)
or the API's project and network routes.

A run is the solve itself, not one attempt at it, so a retried attempt reports under
the same id and its results attach to the run. A run records the network and version
it ran, and the version its results were written as (`output_version_id`), so
`GET /api/runs/{id}` reports both. `output_version_id` can be null on a finished run whose
completion was redelivered; `GET /api/runs/{id}/results` still finds its results by the
version the run authored.

## Layout

```
backend/
  pyproject.toml          # project metadata, deps, and tool config
  Makefile
  src/
    tz_ps_conductor/      # application package
  libs/                   # workspace libraries (uv workspace members)
  tests/                  # pytest suite (fixtures live in conftest.py)
```

## Modules

- `tz_ps_conductor` (`src/`) — the application package: the `Network` API for building and editing power system networks against a framework.
- `tz_ps_models` — the base layer: network, component, framework, and run/job/result models; imports no sibling package.
- `tz_ps_ports` — the plug-in contracts (`Solver`, `Executor`) and the exceptions they raise.
- `tz_ps_pypsa` — the PyPSA framework package: component models generated from the pinned component registry.
- `tz_ps_datawarehouse` — persistence for networks, projects, runs, jobs and imports: the `NetworkWarehouse`, `ProjectWarehouse`, `RunStore` and `ImportStore` contracts plus their JSON, git and SQLite adapters. Results are not separate: a solve writes them as a version of the network it read.
- `tz_ps_runner` — the solve seam: records a run, dispatches a job for it to an `Executor`, and records the outcome. It ships no `Executor`; `tz_ps_durable_runner` holds the only one.
- `tz_ps_solver_pypsa` — the PyPSA solver adapter: pure compute behind the `Solver` contract.
- `tz_ps_http` — the HTTP adapter: a thin FastAPI transport over `tz_ps_conductor` (see [HTTP API](#http-api)); FastAPI/uvicorn live only here. Its `mcp` subpackage is the MCP server a local AI client connects to at `/api/mcp`, mounted only when `mcp.enabled` is true and the host is a loopback address.
- `tz_ps_durable_runner` — durable adapters for the runner's outbound seams (see [Durable jobs](#durable-jobs)); dbos lives only here.
- `tz_ps_files_pypsa` — the PyPSA file package: `PyPSANetCDF`, the `pypsa-netcdf` format class that reads a file with `load_pypsa_network` and writes one with `write_pypsa_netcdf`, and `build_pypsa_network`, which builds a `pypsa.Network` from a `NetworkModel`.
- `tz_ps_calliope` — the Calliope framework package: four component types built from the vendored Calliope registry, the whole-network rules, and both directions of the mapping (`import_network`, `build_model_definition`). Imports neither `calliope` nor `xarray`.
- `tz_ps_files_calliope` — the Calliope file package: `CalliopeNetCDF` reads a NetCDF file with xarray and writes one with `write_calliope_netcdf`, and `CalliopeYaml` reads a `model.yaml` through Calliope. `build_compiled_constraints` compiles the custom constraints to Calliope maths, and `build_calliope_model` builds a `calliope.model.Model` from a `CalliopeModelDefinition`.
- `tz_ps_solver_calliope` — the Calliope solver adapter: checks the Calliope rules, builds and solves the model with Calliope (HiGHS by default), and places each result on the component its dimensions name. This package and three modules of `tz_ps_files_calliope`, the `model.yaml` reader (`_model_yaml.py`), the model build (`calliope_model.py`) and the writer (`writer.py`), are the only code that imports `calliope`. Not in the published wheel.
- `tz_ps_reader_support` — what every file reader does before it knows the framework: refuse a URL or a directory, open the NetCDF file with xarray, and turn a failure into a `LoadFailureReason`. It names no framework.
- `tz_ps_solver_support` — what every in-process solver does around its framework's solve: read the input handover into a `NetworkModel` and wide frames, build the output document, and write the output handover, discarding it if the write fails. It names no framework.
- `tz_ps_local_objectstore` — the local filesystem `ObjectStore` adapter, one object per file under one root.
- `tz_ps_duckdb_filesystem` — the fsspec filesystem DuckDB resolves an `objectstore://` URL through; fsspec lives only here.
- `tz_ps_app` — the `tz-ps-conductor` command (`serve`, `seed`, and `mcp`, the stdio proxy to `/api/mcp`) and the outer app that serves the built frontend beside the API; the only package that imports both `tz_ps_http` and `tz_ps_conductor`.
- `tz_ps_demo_data` — the `Demo` project a server writes at its first start: the two demo networks, built with the domain API, announced under the `tz_ps_conductor.demo_data` entry point. `tz-ps-http`'s `pypsa` extra installs it, so every way of starting a server holds it.
- `tz_ps_workflow` — the fluent API that builds a workflow from `@step` functions and writes the Python module it generates.
- `tz_ps_testing` — the shared pytest fixtures and the object store conformance suite; never a runtime dependency.

## Durable jobs

Every solve, and every network file import, runs through DBOS. It queues the work,
caps how much of it runs at once, re-runs a solve or an import interrupted by a crash,
and counts a solve's retry attempts in a way that survives a restart. There is no non-durable path and no flag to set: `dbos` is a core
dependency.

Tune it with a `durable` section in `TZ_PS_CONDUCTOR_CONFIG`:

```json
{"durable": {"worker_concurrency": 2, "max_attempts": 3}, "storage": {"root_path": "~/tz-ps-conductor"}}
```

| Field | Default | Meaning |
| --- | --- | --- |
| `worker_concurrency` | `2` | How many solves run at once in this process; the rest queue. Each process also has a queue of its own for its workflow runs, with the same limit. With one more for the measures backfill, it also divides the memory a solve may use by default; see [Each solve runs in a process of its own](#each-solve-runs-in-a-process-of-its-own). |
| `import_concurrency` | `2` | How many network file imports run at once in this process, on a queue of their own; the rest queue. |
| `max_attempts` | `3` | How many times a transient failure is tried before the job fails. |
| `backoff_seconds` | `2.0` | Wait before the second attempt. |
| `backoff_rate` | `2.0` | Multiplier applied to the wait after each further attempt. |
| `log_head_lines` | `1000` | How many of an attempt's first solver log lines are kept. See [The solver log](#the-solver-log). |
| `log_tail_lines` | `9000` | How many of an attempt's last solver log lines are kept. |
| `log_poll_seconds` | `1.0` | How often a running solve's log file is read into the run store. |
| `cancel_poll_seconds` | `1.0` | How often a running solve checks if its run is cancelled. See [Cancelling a run](#cancelling-a-run). |
| `heartbeat_seconds` | `10.0` | How often this process writes a heartbeat to the jobs database. |
| `takeover_seconds` | `300.0` | How old the last heartbeat of a process is before a live process takes over its work. It must be longer than `heartbeat_seconds`. |

The three retry fields are read when a job is submitted and travel with it. Changing
them affects jobs submitted afterwards; a job already in flight keeps the policy it
started with, including across a restart.

`worker_concurrency`, `import_concurrency`, `cancel_poll_seconds`, the three log fields and the two
heartbeat fields are fixed when the process launches and cannot be changed without restarting it.

DBOS records which application owns each of its rows. The service was named
`tz-ps-composer` before it became `tz-ps-conductor`, so a start on SQLite that finds rows of
the old name gives them to the new one before DBOS launches. The rename does not resume
their work: this release also moves the application version, and DBOS recovers only a
workflow whose version matches, so start-up fails each solve an older release left
unfinished and starts each unfinished import again from its staged file. A PostgreSQL
deployment starts fresh under the new name: nothing is renamed there.

Before the first start, set `TZ_PS_CONDUCTOR_CONFIG` to the value `TZ_PS_COMPOSER_CONFIG`
held. The new release reads only the new name. With it unset, the release reads
`~/tz-ps-composer/config.json` when that file exists, and its defaults otherwise. If what it
reads selects another root than the old variable did, it finds none of the old networks,
rows or staged imports there, and reports no error. The old root is left as it was, so
setting the variable and starting again recovers it.

### The measures backfill

When the server starts, it queues one more durable job: the measures backfill. It gives
each succeeded run the measures its framework now declares and its version does not hold,
such as a measure an update added. It works out only what a run lacks, from the run's
stored version, in a process of its own as a solve does, and adds it to that version. The
backfill has a queue of its own and works on one run at a time, in a process that takes
the solve memory limit. A restart resumes it without working out a finished run again.
When it cannot work out a run's measures, it records the reason on the run's version and
does not try that run again until a release of the service changes how measures are
worked out. A PostgreSQL warehouse keeps no measures, so
there the server queues no backfill.

To run it by hand, with no server running on the same storage root:

```bash
tz-ps-conductor backfill-measures [--root <path>]
```

It prints how many runs gained measures, names each run that failed on standard error,
and exits 1 when any failed.

Where stored state lives is a separate decision: `storage.root_path` (see
[Configuration](#configuration)) holds a `state` directory with `dbos.sqlite` (DBOS's
checkpoints) and `jobs.sqlite` (the run, job and import records), an `imports` directory
holding each uploaded file until its import ends, and the object store at `objects`. A
`POSTGRESQL` warehouse keeps the run, job and import records in its own database instead,
beside the networks, and DBOS's checkpoints in the `dbos` schema. The object store holds
an attempt's input and output until the attempt is recorded,
and a series upload until it is stored. Results are not kept there: a solve writes them
as a version of the network it read, in the warehouse.

### Each solve runs in a process of its own

The service starts a new process for each solve, and the process exits when the solve
ends. A solve that crashes or uses too much memory therefore fails alone: the API and
the other solves keep running. If the service stops, each solve process stops too, and
DBOS runs the solve again when the service starts.

Each solve process may use `compute.solve_memory_limit_bytes` more memory than it holds
when the solve starts. Left out, the limit is worked out when the service starts:
`compute.solve_memory_fraction` (default `0.8`, from `0.1` to `0.95`) of the memory the
process can see, divided by `durable.worker_concurrency` plus one. The one is the
[measures backfill](#the-measures-backfill), which can run one solve-sized process beside
the solves. The memory the process can see is
the container's cgroup limit when one is set (v2 `memory.max`, v1
`memory.limit_in_bytes`), and otherwise the machine's total. If that leaves a solve less
than 256 MiB, the service does not start, and its error names the memory it saw. A solve
gets at least 4 GiB, but never more than 80% of the visible memory (a fixed share, whatever
`solve_memory_fraction` is), so all the solves together may use more than the fraction.
Only the process's own cgroup files are read. On a host that limits Conductor through a
systemd slice without a cgroup namespace, set `compute.solve_memory_fraction` or
`compute.solve_memory_limit_bytes` explicitly. A `solve_memory_limit_bytes` below 4 is
refused, since a quarter of it would leave the queries no memory.

`compute.memory_limit_bytes` is the memory a solve's queries may use before they spill to
disk. Left out, it is a quarter of the solve limit, and never more than 1 GiB.

| Memory the process can see | Each solve (2 at once) | Its queries |
| --- | --- | --- |
| 2 GiB container | 1.6 GiB | 409.6 MiB |
| 8 GiB machine | 4 GiB | 1 GiB |
| 16 GiB machine | 4.27 GiB | 1 GiB |
| 32 GiB machine | 8.53 GiB | 1 GiB |

A solve fails with reason `out_of_memory`, and is not retried, when the memory it uses
goes over its limit, when an allocation fails in Python (a `MemoryError`) or in a query
(DuckDB's out-of-memory error). It fails the same way when any other error occurs while
the solve is within 64 MiB of its hard limit, because a library that cannot get memory
often reports its own error. A solve limit must be above
`compute.memory_limit_bytes`, or the service does not start:

```json
{"compute": {"memory_limit_bytes": 1073741824, "solve_memory_limit_bytes": 4294967296}}
```

A limit that you set wins over the fraction. Choose it so that it fits the machine or the
container: `durable.worker_concurrency` plus one, for the measures backfill, times
`solve_memory_limit_bytes`, plus the memory the API uses, must be less than the
container's limit.

`compute.solve_memory_unlimited: true` (default `false`) puts no limit on a solve process,
and `solve_memory_fraction` is then ignored. A solve larger than the machine then uses swap,
where the machine has it, and can take a long time; without swap, or inside a container
whose own limit it reaches, the solve is killed and fails as `solver_error` (below).
The queries still spill: left out, `compute.memory_limit_bytes` is a quarter of the memory
the process can see, and never more than 1 GiB. The service does not start when
`solve_memory_unlimited` and `solve_memory_limit_bytes` are both set, or when
`solve_memory_unlimited` is set with `durable.worker_concurrency` above 1. A PyPSA solve
estimated to need more than the memory the process can see writes a warning to its log,
and runs.

The limit counts what the solve adds after it starts, on every platform. On Linux and
macOS it counts the memory the solve uses, not the memory it reserves: the service reads
the solve process's footprint every 0.1 seconds and stops the solve when it goes over.
macOS counts `phys_footprint`, which Activity Monitor shows as Memory, and Linux the
resident anonymous and shared memory and the swap, without the files the process maps. The
hard limit is set at twice the limit, and it stops a single allocation that would take the
solve past twice the limit: Linux counts the data address space against it, and macOS the
whole address space. On Windows the hard limit is the limit itself, and counts the
committed memory.

A solve process that ends with no response cannot report `out_of_memory`, so it fails
with reason `solver_error`. This occurs when a native library stops the
process at a failed allocation, and its error names the exit code. It also occurs when
the operating system kills the process because the machine runs out of memory, and then
its error names the SIGKILL.

### The solver log

While a solve runs, the solver's output (HiGHS, through linopy's `log_fn`) and the
`pypsa` and `linopy` log records are written to `jobs.sqlite`, in the `run_log_lines`
table, kept per attempt. `GET /api/runs/{id}/log` reads the latest attempt's lines, and
the run page's Log tab shows them as they arrive.

- **The cap.** Each attempt keeps its first `log_head_lines` and its last
  `log_tail_lines` lines. The lines between them are dropped, and one line from the
  source `conductor` says how many. When DBOS recovers an attempt after a crash, the
  lines that attempt wrote before are dropped, and a `conductor` line says so.
- **The file.** HiGHS writes to a file in the solve's own directory,
  `<storage.root_path>/solve-processes/<directory>/solver-logs/`, which is read every
  `log_poll_seconds`. The solve process passes the lines to the service through a
  `multiprocessing` pipe, and the directory is deleted when the solve ends. A
  service killed part way through a solve leaves the directory there. At start-up,
  before any solve runs, the service deletes every directory in `solve-processes`.
- **The console.** HiGHS still writes to the server's console too, so the terminal or
  `docker logs` shows every solve's output, interleaved when solves run at once.

### Cancelling a run

`POST /api/runs/{id}/cancel`, or `run.cancel()` on the `SolveRun` that `Network.solve`
returns, cancels a queued or running run. The run reads as `cancelled` at once and
starts no further attempt. A solve that runs now stops within about
`cancel_poll_seconds`, when its solve process is killed, even when a notebook that shares
the storage started it. A cancelled run has no results and writes no network version.

A run that succeeded or failed is not cancelled: the API answers 409 `run-finished`, and
its result stands. A run that began to write its results is not cancelled either: the API
answers 409 `run-writing-results`, and the run reads as `running` until the write ends.

### Retrying a transient failure

A solve is retried only when the solver says the failure was environmental, by raising
`TransientSolveError` (in `tz_ps_ports`). Anything else — infeasible, no solver, a bug
in the adapter — is permanent and is recorded on the first attempt. A solver that
raises nothing new is never retried, so the mechanism ships inert and each solver
adopts it separately.

Attempts are counted by DBOS, which records each one, so stopping the service part way
through does not hand back a fresh allowance. When they run out the job fails with
reason `retries_exhausted`.

### Operating notes

- **Recovery is a take-over, `takeover_seconds` after a process stops.** Each launch has an
  executor id of its own and writes a heartbeat every `heartbeat_seconds`. A live process
  continues the work of a process whose last heartbeat is older than `takeover_seconds`:
  its solves and imports, and each workflow run whose step packages it has. A restarted
  process does not know its old id, so its own interrupted work continues after that
  limit, 5 minutes by default, not at once. The HTTP app's lifespan builds the runner when
  the process starts, so the take-over runs without waiting for traffic.
- **A process paused for longer than `takeover_seconds` looks stopped.** A live process
  then takes over its workflow runs and runs the current step again. When the paused
  process continues, it also runs that step to the end, so the side effects of the step
  happen twice. DBOS keeps one recorded output, and the run store refuses the end that the
  paused process reports. That process logs the run as failed with
  `DBOSWorkflowConflictIDError`.
- **Run a single process.** A SQLite system database is a file on one machine, so
  the process that owns it must be the only one launching DBOS — `--workers 1`.
  A `POSTGRESQL` warehouse does not lift this: every process recovers workflows as the
  same DBOS executor, and the object store is a local folder. This constrains DBOS only:
  because completion travels the runner's inbound seam rather than `DBOS.recv`, a
  future webhook or queue consumer reporting outcomes need not share that database.
- **Results are the network version the run wrote**, so a run that finished before a
  restart still answers for its objective and its outputs afterwards.
  `GET /api/runs/{id}/results` answers 409 `run-unfinished` for a run that has
  not succeeded, and 409 `results-expired` once that version, or its network, is deleted.
  A run that writes its result to a handover answers 409 `result-not-stored`.
- **The application version is pinned, and bumping it is a deliberate act.** DBOS
  recovers a workflow only when its application version matches the current process. Left derived, that version is a hash of the workflow source, so
  any unrelated edit would strand every in-flight job. `runtime.py` therefore pins
  it to a constant. Bump that constant whenever a step is added, removed or
  reordered in the solve workflow, because recovery replays by step position.
  Bumping it does strand whatever was in flight; the start-up sweep fails those
  jobs with a reason rather than leaving them in `RUNNING` for good. An import it
  strands is run again at start-up from its staged file, under a new workflow, so it
  needs no second upload.
