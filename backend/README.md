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

## Running a release

Conductor installs as one package, `tz-ps-conductor`, that serves the app and its API
from one process. Each release is on [PyPI](https://pypi.org/project/tz-ps-conductor/),
and its wheel is also attached to the GitHub release; the
[Releases page](https://github.com/transition-zero/tz-ps-conductor/releases) lists the
versions. Install it with [uv](https://docs.astral.sh/uv/getting-started/installation/),
then serve it:

```bash
uv tool install tz-ps-conductor
tz-ps-conductor serve
```

`uv tool install` puts `tz-ps-conductor` on the path in an environment of its own, and
fetches a supported Python when the machine has none. `uv tool upgrade tz-ps-conductor`
moves it to the latest release. An install made from a downloaded wheel keeps that wheel
as its source, so `uv tool upgrade` does not move it to PyPI; run
`uv tool install tz-ps-conductor` once to switch it, or
`uv tool install 'tz-ps-conductor[postgresql]'` to keep the PostgreSQL driver.
`pip install tz-ps-conductor` into a virtualenv works too.

The wheel keeps its data in git and SQLite. To keep it in PostgreSQL, install the
`postgresql` extra, which adds the driver, and follow
[A PostgreSQL warehouse](#a-postgresql-warehouse):

```bash
uv tool install 'tz-ps-conductor[postgresql]'
```

`tz-ps-conductor serve` serves http://127.0.0.1:8080/ and opens it in the browser.
`--no-open` leaves the browser alone, `--port N` takes another port (`--port 0` lets the
OS pick a free one), and `--root PATH` keeps the data somewhere else for that run; neither
flag can be used while `TZ_PS_CONDUCTOR_CONFIG` is set, so set them in that document
instead. Only one Conductor can run on a storage root at a time: a second `serve` on the
same root exits with an error naming it.

### Where the data is kept

Everything is kept under `~/tz-ps-conductor`.

| Path | Holds |
| --- | --- |
| `projects/` | The current version of each project and its networks, one directory per record. |
| `.git/` | Every version of each of them. |
| `state/` | The run, job and import records, each run's solver log, the checkpoints that resume a solve or an import after a restart, when the restarted server runs the same workflow version, and the marker that records that the demo project was written. |
| `objects/` | What a solve reads and writes while it runs. |
| `solve-spill/` | Scratch space for a running solve, including the solver's log file under `solver-logs/`. See [The solver log](#the-solver-log). |
| `imports/` | Each uploaded network file while its import waits or runs. The file is deleted when the import ends. See [Import a network file](#import-a-network-file). |
| `logs/tz-ps-conductor.log` | The log, at INFO, rotated at midnight, with 14 days kept. |
| `config.json` | Optional. See [Configuration](#configuration). |

Versions are kept in git when `git` is on the path. Without it, and with
`storage.warehouse_kind` unset and `storage.warehouse_settings` at its defaults,
Conductor still starts: it keeps one version of each network, has no `.git/`, and logs a
warning saying so. A config that sets `warehouse_kind` to `GIT`, or sets any warehouse
setting, needs git, and Conductor will not start without it.
Install git and restart to keep versions from then on; the projects and networks already
stored are taken into git on that start.

### Nightly builds

When `main` has moved, a nightly pre-release is built from it. It
follows the newest release `X.Y.Z` (`0.0.0` before the first), so its tag is
`vX.Y.(Z+1)-nightly.YYYYMMDD` and its wheel's version is `X.Y.(Z+1).devYYYYMMDD`. The two
spell one version, and both sort after `X.Y.Z` and before `X.Y.(Z+1)`. The newest 7 are
kept. A nightly is never the repository's latest release, and installs from its tag. For
example, for the nightly of 19 October 2026 after release `v1.2.3`:

```bash
curl -LO https://github.com/transition-zero/tz-ps-conductor/releases/download/v1.2.4-nightly.20261019/tz_ps_conductor-1.2.4.dev20261019-py3-none-any.whl
uv tool install ./tz_ps_conductor-1.2.4.dev20261019-py3-none-any.whl
```

### Which build is running

A running server says which build it is at `GET /api/version`: `{"version", "channel",
"newer_release"}`, where the channel is `stable` for a release, `rc`, `beta` or `nightly`
for a pre-release with that label, and `dev` for any other build. A source checkout has no installed `tz-ps-conductor`
distribution to read, so it reports `0.0.0+dev` on the `dev` channel.

`newer_release` is the newest release on that channel when it is newer than the running
build, otherwise `null`: a stable install is offered releases, a pre-release install the
pre-releases of its own label and releases, and a `dev` build nothing. The server looks it
up through GitHub's REST API, without a token. The lookup runs in the background, so the
first answer after a start has no `newer_release` and later ones carry it. The server keeps the answer for an hour, or
five minutes after a failed lookup, and logs one line when a lookup finds nothing because it
failed. To switch the check off, see
[Checking for a newer release](#checking-for-a-newer-release).

### The demo project

The first start on an empty storage root writes a project named `Demo`, holding two
networks to solve:

- `dispatch`, a wind farm of 100 MW at 10 EUR/MWh and a diesel unit of 100 MW at 100
  EUR/MWh. An hourly availability gives the wind farm 71 per cent of its 100 MW before
  dawn and 28 per cent in the early afternoon. The diesel unit alone meets the peak, so
  the solve succeeds at the first try. The objective is 74,390 EUR.
- `short-of-supply`, one gas generator of 30 MW at 50 EUR/MWh. 30 MW meets no hour of the
  day, so the solve is infeasible until a person raises the gas; at 110 MW the objective
  is 92,500 EUR. It is the network of
  `docs/examples/workflow/raise_the_gas_until_the_solve_is_feasible.ipynb`.

Both networks run over the 24 hours of 2030-01-01 and carry the same demand: a night
trough of 55 MW, a morning rise, a flat afternoon and an evening peak of 100 MW at 19:00,
1,850 MWh in the day.

Each network has four buses in a ring: `north` for the generators, `south` for the load,
and `west` and `east` between them. Four lines of 200 MW make the ring. The four buses sit
on Burke Island, off the coast of Marie Byrd Land in Antarctica, so the map page draws
each demo as four points and the lines that join them. OpenStreetMap draws Burke Island
with open sea on every side. It joins the other islands of that coast to the ice sheet.
The map page then shows a coast, not an island. A bus with no position reads as
longitude 0, latitude 0. The map page treats that pair as unset and draws no point.

A start writes nothing when the root records that the seed ran, and nothing when the root
holds a project other than `Demo`, so a person who deletes every project keeps an empty
app. The record is a marker file under the root's `state/` directory, written last. A root
that holds `Demo` alone and no marker had its first seed cut short, so the next start
writes the demo networks it lacks.

To switch the seed off, put `{"seed": {"demo_data": false}}` in the config, or set the
environment variable `TZ_PS_CONDUCTOR_SEED` to `0`, which replaces that field.

`tz-ps-conductor seed` writes the same project on demand, whenever `Demo` is absent, even
on a root that holds projects of your own. It refuses while a server holds the root.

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

A `tz-ps-conductor` command exits with:

- **2** when the config or the flags are refused;
- **4** when another process holds the storage root, for `serve` and `seed`,
  which open it.

### Checking for a newer release

`GET /api/version` looks up newer releases on GitHub in the background. Switch it off, so
that no request leaves the machine, with `{"updates": {"check_releases": false}}` or
`TZ_PS_CONDUCTOR_CHECK_RELEASES=false`; the variable wins when both are set.

### Where a time series is stored

Every series is written as parquet beside the network document, so the document holds the
topology alone: its components, their constants and curves, the time axis and the rest.
A constant and a curve are not series and stay in the document whatever their length.

`storage.max_inline_series_length` keeps a series of that length or less in the document
instead, where it still diffs. It is 0 by default, which keeps none:

```json
{"storage": {"max_inline_series_length": 64}}
```

The setting is read when a network is saved, never when one is read, so changing it
disturbs nothing already stored — each series takes the new form the next time its
network is written, and a reader takes a series in either form.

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
solver, and the built frontend (see [Running a release](#running-a-release)).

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

`http_server.max_import_bytes` (default 4 GiB) is the largest file the import takes; a
larger one is refused with 413. See
[Import a network file](#import-a-network-file).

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
`--extra calliope`. The sync is exact, so without it the sync uninstalls Calliope. The serve
syncs into an environment of its own, `.venv-serve`, so it does not change the `.venv` that
`make install` builds for the tests and the git hook.
`make serve TZ_HIGHSPY=1` (or `make dev TZ_HIGHSPY=1`) installs the latest `tz-highspy` and
`tz-highspy-extras` from the private registry after that sync. They overwrite the files of
`highspy` and `highspy-extras`, so a sync that removes them leaves no HiGHS at all. A serve
without `TZ_HIGHSPY=1` finds them and reinstalls the locked pair. uv reads the registry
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

With no `TZ_PS_CONDUCTOR_CONFIG` set, `make serve` stores under `.context/tz_ps_conductor`
in this checkout instead of the shared `~/tz-ps-conductor`. Two checkouts either side of a
change to a stored vocabulary cannot read each other's records, so sharing one folder
across worktrees breaks whichever one is behind. It passes that folder as `tz-ps-http
--root`, which lays it over the default config file, so every other setting there applies,
`mcp.enabled` included. Setting the variable turns this off, and the data of a checkout
goes when the checkout does.

`--root` changes only `storage.root_path`. A `storage.warehouse_kind` and
`storage.warehouse_settings` in the default file still apply, so a `POSTGRESQL` warehouse
there makes `make serve` use that database, and `DATABASE=git` installs no driver for it.

After `make install` you can start a server directly. `--root` picks the same storage root
`make serve` would:

```bash
uv run tz-ps-http --root ../.context/tz_ps_conductor                     # the API alone
uv run python -m tz_ps_http --root ../.context/tz_ps_conductor           # the same
uv run tz-ps-conductor serve --root ../.context/tz_ps_conductor --no-open # the API and the frontend `make bundle` last built
```

`uvicorn tz_ps_http.app:app` serves the API too, but takes its address from uvicorn's
own flags and never allows a cross-origin caller, whatever `http_server` says.

### Run it in Docker

The root `Dockerfile` builds the whole app:

```bash
docker build -t tz-ps-conductor .
docker run --rm -p 8080:8080 -v tz-ps-data:/data tz-ps-conductor
```

**Storage is whatever you mount at `/data`:** a named volume as above, or a host folder
(`-v "$PWD/data:/data"`). By default the server runs as the unprivileged user
`10001:10001`. A named volume works as it is. A host folder must be writable for UID 10001
(`mkdir data && sudo chown 10001:10001 data`), or run the container as the folder's
owner (`--user "$(id -u):$(id -g)"`, which runs it as root when that owner is root);
otherwise it stops at start with a permission error
naming the folder. It holds the git-versioned warehouse, the run store, the
object store, the uploaded files waiting to be imported (`/data/imports`) and the logs
(`/data/logs`), so a container can be replaced and started
again on the same storage. Without a mount, Docker makes an anonymous volume, which
`--rm` deletes with the container.

**Frontend and API, or the API alone:** by default the container serves the frontend
and its API on one port (`tz-ps-conductor serve`). Set `TZ_PS_CONDUCTOR_MODE=api` to serve
the API alone (`tz-ps-http`), under the same `/api` paths and on the same storage, for
example behind a frontend hosted elsewhere. A frontend on another origin also needs that
origin in `http_server.allowed_origins`, so pass a config that names it. An unset or empty
`TZ_PS_CONDUCTOR_MODE` is `app`, which serves both, and a value other than `app` or `api`
stops the container before it serves.

It builds the frontend, assembles the release wheel as `make -C backend release` does
(versioned `0.0.0+local` unless `--build-arg VERSION=…` says otherwise), and installs
that wheel alone, with git, on a slim Python image. Both modes write the demo project at
their first start on an empty `/data`, and `TZ_PS_CONDUCTOR_SEED=0` switches that off; see
[The demo project](#the-demo-project). The image ships its own config,
`deploy/config.git.json`: storage under
`/data` with every version kept in git, listening on `0.0.0.0:8080`, and logs to the
console and to `/data/logs/tz-ps-conductor.log`. The solver's output also reaches the
console, so `docker logs` shows it; each run's own copy is on its page's Log tab. MCP
stays off until `/data/config.json` sets `mcp.enabled`; the entrypoint takes only that
key from it. The image's config sets `mcp.own_port` and `mcp.own_host`, so MCP then listens on
`0.0.0.0:8081` inside the container.
Publish that port on this computer only (`-p 127.0.0.1:8081:8081`).
[docs/mcp/quickstart.md](../docs/mcp/quickstart.md) has the whole setup. To
change the config, for example to the
non-versioned warehouse, mount a replacement and point `TZ_PS_CONDUCTOR_CONFIG` at it
(`-v ./my-config.json:/app/my-config.json -e TZ_PS_CONDUCTOR_CONFIG=/app/my-config.json`),
or pass the JSON itself in that variable.

**An image with another step package:** a workflow run uses only the steps the image
installs. The image installs the release wheel alone, so it carries the built-in steps. To
add a package of your own, build an image from this one:

```dockerfile
FROM tz-ps-conductor:<version>
USER root
RUN pip install --no-cache-dir my-cost-steps==1.2.0
USER 10001:10001
```

A workflow whose code calls a step the server does not install is refused when a run
starts, with 422 `step-not-available`, before anything runs. Such a workflow can only come
from a save in Python, or from an image that lost a package.

**A PostgreSQL image:** `--build-arg DATABASE=postgresql` builds an image without git,
with the PostgreSQL driver and DuckDB's `postgres` extension. Its config,
`deploy/config.postgresql.json`, names no database, so the container stops at start until
you pass a config that names `storage.warehouse_settings.url`, and the password in `PGPASSWORD`
(`-e PGPASSWORD=…`). [A PostgreSQL warehouse](#a-postgresql-warehouse)
lists what the database needs. Any other value of `DATABASE` stops the build.

To try that image on your machine, run `make docker-postgresql`. It starts PostgreSQL 18
in a container named `conductor-db`, builds the image and serves it on
http://localhost:8080/. `POSTGRES_DATA` sets the host folder for the database's files
(default `.context/postgres`), and `POSTGRES_PASSWORD` sets the password (default
`conductor`). Ctrl-C stops the app; the database keeps running.
`make docker-postgresql-stop` removes the database container and keeps its folder.

### Try the API

A server writes the `Demo` project itself at its first start on an empty storage root, so
`make serve` already has a network to solve; see
[The demo project](#the-demo-project). `tz-ps-conductor seed` writes the same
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

### Import a network file

To load a PyPSA NetCDF (`.nc`) file, open a project, select **New network**, then
**Load a model**. Choose the file, set the name and the framework, and select **Import
model**. The network opens with an **Imported** summary: the component counts, the time
axis, and any warnings from the reader. The file becomes version 1 of a new network.

An import is a job. The API accepts the file, stores it in the `imports/` directory
under the storage root (`/data/imports/` in Docker), and answers before it reads the
file. The import then runs in the background. If you close the dialog, the import
continues, and a message tells you when it ends. If the server stops, the import
starts again from the stored file when the server starts again, as long as the new
server runs the same workflow version (`APPLICATION_VERSION`). After an upgrade that
changes it, the import runs again from the stored file when the server starts. The file is deleted when
the import ends, whether it succeeded or failed, unless the server stops between
recording the outcome and deleting the file, which leaves the file in `imports/`.

The server refuses a file larger than `http_server.max_import_bytes`, with 413
`file-too-large`. The default is 4 GiB (4294967296 bytes). To change the limit, set it in
the config, for example `{"http_server": {"max_import_bytes": 8589934592}}`. The app does
not send a file larger than 4 GiB, whatever the server's limit is, so a larger file goes
through the API only.

The same import through the API, with the container above and its `Demo` project:

```bash
curl -s -F file=@backend/tests/fixtures/example_3.nc \
  'localhost:8080/api/projects/Demo/networks:import?name=example_3&format=pypsa-netcdf'
IMPORT_ID=...    # the "id" the upload answered with
curl -s "localhost:8080/api/imports/$IMPORT_ID"    # repeat until "status" is "succeeded" or "failed"
```

The upload answers 202 with the import's `id`, and a `Location` header that points to
`/api/imports/<id>`. The project, the name and the file format are checked before the
file is stored: a missing project is 404, a name that is in use is 409, and a format that
the server cannot import is 422 `unknown-file-format`. `network_files` in
`GET /api/capabilities` lists the formats. A file that the format cannot read does not fail the
upload. The import fails, and `GET /api/imports/<id>` gives `failure_reason`
`network-file-unreadable` with the reader's `error`. When the import succeeds,
`network` holds the new network and `warnings` holds the reader's warnings.

## Windows of timesteps in a custom constraint

A reduction in a custom constraint on a PyPSA network can work over a window of timesteps.
The constraint then has one row for each window, and for each component where a side
keeps components. This section holds the rules for a window. The
[expression language](https://github.com/transition-zero/tz-ps-conductor/wiki/Expression-Language)
page describes the rest of the language.

```
sum(Generator["gas"].p, over=day) <= 1600
sum(Generator["gas"].p, over=month) <= 40000
sum(Generator["gas"].p, over=rolling(24)) <= 1600
```

| Value of `over=` | The constraint has a row for |
| --- | --- |
| `day` | each calendar day |
| `month` | each calendar month |
| `rolling(N)` | each run of N timesteps in a row |

A window reduces time and keeps components. `sum(Generator["gas"].p, over=day) <= 1600`
has one row for each day, and `sum(Generator.p, over=day) <= 1600` has one row for each
generator in each day.

`sum`, `mean`, `count`, `min` and `max` take a window. `min`, `max` and `count` work over
inputs only, as they do with `over=time`. `week` and `year` are not windows.

A windowed side can stand against a number, a value with no time, or a side with the
same window:

```
mean(Generator["gas"].p, over=month) >= 300
sum(Generator["gas"].p, over=day) <= 0.5 * sum(Load["demand"].p_set, over=day)
```

### How a window weights a timestep

A window weights each timestep as `over=time` does, with the `generators` snapshot
weighting.

- `sum` multiplies each timestep by its weighting. The sum of a power is an energy, so
  the limit of 1,600 above is 1,600 MWh on hourly timesteps, and on 3-hourly timesteps
  with a weighting of 3.
- `count` gives the weighted hours of the window.
- `mean` divides the weighted sum by the weighted hours of the window.
- `min` and `max` do not use the weighting.

### Calendar periods

- **Each timestep label must be a date, and the labels must be in order of time.** A
  label is a date, or a date and a time, such as `2030-01-01` or `2030-01-01 06:00`. The
  check, the save and the solve refuse any other label, and the message names it:
  "`over=day` needs a date for each timestep, and `t0` is not one."
- **A period is read from the date and time written in the label,** whatever UTC offset
  the label carries. A chart puts the same timesteps in a day or a month.
- **A month belongs to one year.** January 2030 and January 2031 are two periods.
- **A period's row sits at the period's first timestep.** The results hold the period's
  value, slack, dual and binding there, and nothing at the period's other timesteps.

#### A period that the timesteps cut short

A period holds only the timesteps that are present. Where the timesteps start or end
part-way through a period, the limit of that period covers only part of a day or month,
and a `>=` limit there can be impossible to meet. The check gives a warning, and the save
and the solve continue. For 24 hourly timesteps from 12:00:

> The first day starts part-way through, at `2030-01-01 12:00`, and the last ends
> part-way through, at `2030-01-02 11:00`, so their limits cover only part of a day.

A first or last period counts as cut only when it is short of its length by more than
its largest weighting. For example, hourly timesteps from 01:00 give no warning.

#### Weightings that are not the lengths of the timesteps

On a sampled network, the weighting of a timestep can stand for many days. A `sum` or a
`count` over a period multiplies by that weighting. If the timesteps of one day have a
total weighting of 1,248 hours, `sum(Generator["gas"].p, over=day) <= 1600` limits 52
days of dispatch to 1,600 MWh. The constraint is valid, so the check gives a warning and
does not refuse it. For two such days:

> Days sum 2,496 weighted hours in total, not 48, so each limit covers about 52 days of
> dispatch.

The check follows these rules:

- A period's length comes from the real times of its labels, UTC offsets included. A day
  of 23 hours at a clock change is therefore not a mismatch.
- A period is allowed its largest weighting. It warns only when its weighted hours differ
  from its length by more than the largest weighting in the period. This allows for a
  timestep that crosses the boundary of the period.
- A period that the timesteps cut short is left out of this check, because it has its
  own warning.
- When no remaining period warns alone, the check compares the total over the remaining
  periods, with the largest weighting among them as the allowance.
- A constraint gets one warning, not one for each period.
- Only `sum` and `count` multiply by the weighting, so a constraint with only `mean`,
  `min` or `max` over a period gets no such warning.

Hourly timesteps with a weighting of 1, and 3-hourly timesteps with a weighting of 3,
give no warning. Labels one day apart with the default weighting of 1 do: each day sums
1 weighted hour, not 24.

### Rolling windows

- **The size is a count of timesteps, not a duration.** On 3-hourly timesteps,
  `rolling(8)` covers 24 hours. The labels do not have to be dates.
- **A row at a timestep holds the window that starts there:** that timestep and the
  N-1 timesteps after it. The last N-1 timesteps start no whole window, so they have no
  row. A `>=` limit is therefore never held on part of a window.
- **A rolling constraint has no total.** A timestep counts in up to N windows, so the
  sum of the rows has no meaning. The results API answers `"total": null` for each row,
  and the MCP tool `read_constraint_cells` answers an empty `totals`.
- **The size is a whole number from 1 to 999,999,999, and at most the count of
  timesteps.** A larger size has no whole window. The check, the save and the solve
  refuse it. A slice of a stored network, and new timesteps for it, are refused when
  they leave fewer timesteps than the size. A workflow's `slice_year` step slices a
  network in memory, so the refusal for that slice comes at the solve.
- **A message states the hours where it can.** Where every label is a date and the
  labels are evenly apart, a message gives the length in hours:
  "`over=rolling(5)` needs 5 timesteps (60 hours), and the network has 4 (48 hours)."
- **A rolling window gets no warning for the weightings.** A rolling `sum` still
  multiplies each timestep by its weighting.

### What a window cannot do

| Form | Refusal |
| --- | --- |
| A windowed side against a side for each timestep, such as `sum(Generator["gas"].p, over=day) <= Generator["gas"].p` | "One side has a value for each day and the other a value for each timestep. Reduce the other side with `over=day` too, or over all of time." |
| Two different windows, such as `over=day` against `over=rolling(24)` | "One side has a value for each day and the other a value for each `rolling(24)` window. Use the same window on both sides." |
| A second reduction over time, such as `sum(sum(Generator.p, over=day))` | "This value is already reduced for each day, so `sum` can't reduce it over time again." |
| A window on a value with no time, such as `Generator.p_nom` | "`over=day` needs a value over time." |
| A window in a derived value | "A window such as `over=day` works only in a constraint." |
| A window on a Calliope network | The check accepts it, and the run fails as invalid: "Custom constraint `windowed` uses `over=day`, and Calliope cannot build a window yet." |

The first row is stricter than `over=time`, which accepts
`sum(Generator["gas"].p, over=time) <= Generator["gas"].p`. A second reduction is refused
because an outer sum over time would weight each window again. A reduction over
components is accepted: `sum(sum(Generator.p, over=day), over=components) <= 5000`.

A constraint is stored as text, so a window needs no migration. An app older than
windows refuses a stored window, so it can neither save nor solve that network until the
constraint is rewritten.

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
- `tz_ps_http` — the HTTP adapter: a thin FastAPI transport over `tz_ps_conductor` (see [HTTP API](#http-api)); FastAPI/uvicorn live only here. Its `mcp` subpackage is the MCP server a local AI client connects to at `/api/mcp` when `mcp.enabled` is true and the host is a loopback address, or on port 8081 when `mcp.own_port` is true, as the Docker image sets.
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
| `worker_concurrency` | `2` | How many solves run at once in this process; the rest queue. Each process also has a queue of its own for its workflow runs, with the same limit. With one more for the measures backfill or an export, it also divides the memory a solve may use by default; see [Each solve runs in a process of its own](#each-solve-runs-in-a-process-of-its-own). |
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

### The measures backfill

The measures backfill runs on a schedule, every fifth minute, under the job name
`write-missing-measures`. It gives each stored version that holds results the measures its
framework now declares and the version does not hold, such as a measure an update added.
It works out only what a version lacks, from that stored version, in a process of its own
as a solve does, and adds it to the version. One firing of the schedule fills one version
at a time, so a version imported while the server runs is filled within the next few
minutes without a restart. The process takes `compute.measures_memory_limit_bytes` and not
the solve limit, and the schedule's queue runs one part at a time across every process, so
one such process runs beside the solves. When the backfill cannot work out a version's
measures, it records the reason on the version and does not try that version again while
the service runs. A restart tries each recorded failure once more, and so does a release
that changes how measures are worked out. A version whose statistics do not fit that limit
therefore reports each missing measure as unavailable, and the job leaves the machine's
memory to the user's own work. A PostgreSQL warehouse keeps no measures, so there the job
finds nothing to do.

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
[measures backfill](#the-measures-backfill) or an export, which share the scheduled jobs'
queue and therefore run one solve-sized process between them beside the solves. The
backfill takes `compute.measures_memory_limit_bytes` instead, which this section describes
further down. Budget that slot at the larger of the two limits. A derived solve limit is
never less than the default measures limit, so a deployment that sets neither limit
budgets the slot at the solve limit. The memory the process can see is the container's
cgroup limit when one is set (v2 `memory.max`, v1 `memory.limit_in_bytes`), and otherwise
the machine's total. If that leaves a solve less than 256 MiB, the service does not start,
and its error names the memory it saw. A solve gets at least 4 GiB, but never more than
80% of the visible memory (a fixed share, whatever `solve_memory_fraction` is), so all the
solves together may use more than the fraction. Only the process's own cgroup files are
read. On a host that limits Conductor through a systemd slice without a cgroup namespace,
set `compute.solve_memory_fraction` or `compute.solve_memory_limit_bytes` explicitly. A
`solve_memory_limit_bytes` below 4 is refused, since a quarter of it would leave the
queries no memory.

`compute.memory_limit_bytes` is the memory a solve's queries may use before they spill to
disk. Left out, it is a quarter of the solve limit, and never more than 1 GiB.

`compute.measures_memory_limit_bytes` is the memory the process of the
[measures backfill](#the-measures-backfill) may use, which is not the solve limit. Left
out, it is the lower of 2 GiB and 80% of the memory the process can see. It is a fixed
figure and not a share of the machine, because nobody starts that job and nobody waits for
it, so a large machine does not give it more. Its queries get a quarter of it, never
more than 1 GiB, and `compute.memory_limit_bytes` does not change that. The limit is always
set: `compute.solve_memory_unlimited` leaves it as it is.

The two limits are worked out apart, so a `solve_memory_limit_bytes` that you set below
the default measures limit leaves the job a limit above the slot the solves reserve for it.
On a 4 GiB container with two workers and a 1 GiB solve limit, each solve takes 1 GiB and
the measures job takes 2 GiB, which is the whole container before the API's own memory. Set
`measures_memory_limit_bytes` as well wherever you set a solve limit below the default.

| Memory the process can see | Each solve (2 at once) | Its queries | The measures job | Its queries |
| --- | --- | --- | --- | --- |
| 2 GiB container | 1.6 GiB | 409.6 MiB | 1.6 GiB | 409.6 MiB |
| 8 GiB machine | 4 GiB | 1 GiB | 2 GiB | 512 MiB |
| 16 GiB machine | 4.27 GiB | 1 GiB | 2 GiB | 512 MiB |
| 32 GiB machine | 8.53 GiB | 1 GiB | 2 GiB | 512 MiB |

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
container: `durable.worker_concurrency` times `solve_memory_limit_bytes`, plus one slot for
the measures backfill or an export, plus the memory the API uses, must be less than the
container's limit. That slot takes the larger of `solve_memory_limit_bytes` and
`compute.measures_memory_limit_bytes`, so a small solve limit does not make it smaller.

`compute.solve_memory_unlimited: true` (default `false`) puts no limit on a solve process,
and `solve_memory_fraction` is then ignored; the measures job keeps its own limit. A solve
larger than the machine then uses swap,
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
  its solves and imports, and each workflow run whose step packages it has. The HTTP app's
  lifespan builds the runner when the process starts, so the take-over runs without
  waiting for traffic.
- **The next server on a storage root continues a solve at once.** A server that stops
  ends each solve process and each workflow run, and removes its heartbeat. A server that
  ends without its stop, such as a kill, leaves its executor id in
  `<root_path>/state/conductor.lock`, and the next server on that root removes the
  heartbeat of that id when it starts. A stop during an import, an export or a backfill
  keeps the heartbeat, so all work of that process then continues after
  `takeover_seconds`, 5 minutes by default. So does the work of a notebook that is killed,
  because a notebook takes no root lock.
- **A process paused for longer than `takeover_seconds` looks stopped.** A live process
  then takes over its workflow runs and runs the current step again. When the paused
  process continues, it also runs that step to the end, so the side effects of the step
  happen twice. DBOS keeps one recorded output, and the run store refuses the end that the
  paused process reports. That process logs the run as failed with
  `DBOSWorkflowConflictIDError`.
- **Run a single process.** Four things stop a second process from serving the same
  storage root, with a `POSTGRESQL` warehouse too:
  - **The root lock.** `start_root_lock()` takes an exclusive lock on
    `<root_path>/state/conductor.lock` for every warehouse kind. A second process raises
    `StorageRootInUseError`, and `serve` exits with code 4. On Windows it first waits up to
    five seconds for the lock, because Windows frees the lock of a process that crashed
    some time after the process ends.
  - **The DBOS system database.** With a warehouse other than `POSTGRESQL`, it is a SQLite
    file on one machine. Only the process that owns it can launch DBOS, so use
    `--workers 1`.
  - **The object store.** It is a local folder under `root_path`.
  - **An uploaded import file.** `ImportStagingSpace` keeps it under `root_path`, and the
    reader opens it by its path. Only the process that received the upload can finish that
    import.

  DBOS itself does not stop a second process. Each launch makes a new random executor id,
  and each process beats in the jobs database. A live process takes over the work of an
  executor whose beat lapsed. It recovers the solves and imports through DBOS, and it takes
  each workflow run with `record_takeover` onto its own run queue. Decision 29 of
  `docs/specs/2026-10-22-workflow-fluent-api-design.md` records the plan for more than one
  process. Completion travels the runner's inbound seam, not `DBOS.recv`, so a future
  webhook or queue consumer that reports outcomes need not share the DBOS database.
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
