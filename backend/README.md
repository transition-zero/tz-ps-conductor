# Backend

Backend for the TZ Power System Composer.

## Requirements

- [uv](https://docs.astral.sh/uv/) for dependency and environment management.

## Setup

Install dependencies and wire the pre-commit git hook:

```bash
make install
```

This runs `uv sync --all-packages --all-extras` (creating `.venv/` and installing
every workspace member plus dev tools) and `uv run pre-commit install`.

## Development

Common tasks are exposed via the `Makefile`:

| Command            | Description |
|--------------------| --- |
| `make install`     | Sync dependencies and install the pre-commit hook. |
| `make lint`        | Run all pre-commit hooks (ruff check, ruff format, mypy) over the repo. |
| `make test`        | Run the test suite with pytest. |
| `make coverage`    | Run the test suite with coverage reporting. |
| `make maintainability` | Score each source file's maintainability index and fail if any drops below grade A. |
| `make serve`       | Install (with the PyPSA runtime) and start the HTTP API outside Docker. |

To run a tool directly, prefix it with `uv run`, e.g. `uv run pytest` or
`uv run ruff check .`.

## Configuration

One JSON document, held by `TZ_PS_COMPOSER_CONFIG` either inline or as a path to a
file, falling back to `~/tz_ps_composer/config.json`, then to each package's defaults.
Individual environment variables do not override it; the Docker image ships its own
(`deploy/config.json`). Each top-level key belongs to one package, which owns its schema
and ignores the rest; a key no package claims is ignored.

```json
{
  "storage": {"kind": "local", "root_path": "~/tz_ps_composer"},
  "http_server": {"host": "0.0.0.0", "port": 8080}
}
```

A package declares its own config by subclassing `Config` (`tz_ps_models`), naming the
`key` it is read from, and asking for it by type:

```python
from tz_ps_composer import get_config
from tz_ps_datawarehouse import StorageConfig

root = get_config(StorageConfig).resolved_root_path()
```

## HTTP API

`tz_ps_composer` is usable as a plain library with no web dependency. The HTTP
adapter (`tz_ps_http`) is a separate package that sits on top of it and exposes the
solve flow over HTTP — install it with `pip install "tz-ps-http[pypsa]"` (the
`pypsa` extra adds a solver so runs actually solve). Because `tz_ps_http` depends on
the composer, the composer carries no `http` extra; that would make the two packages
depend on each other. It exposes:

- `POST /projects/{project}/networks/{name}/runs` — run a stored network's latest version; returns a run id.
- `GET /runs/{id}` — a run's status.
- `GET /runs` — list runs.
- `GET /runs/{id}/results` — a completed run's results.

### Run it locally (no Docker)

```bash
make serve
```

This runs `scripts/serve.sh`, which syncs the workspace with
`--package tz-ps-http --extra pypsa` and starts the API on `http://0.0.0.0:8080`.
The `pypsa` extra
brings the framework, its solver, and the pypsa runtime, so a submitted run is
solved for real. Change the address under `http_server` in the config file (see
[Configuration](#configuration)):

```bash
TZ_PS_COMPOSER_CONFIG=/path/to/config.json make serve
```

If the workspace is already synced you can start the server directly — all three
are equivalent:

```bash
uv run tz-ps-http
uv run python -m tz_ps_http
uv run uvicorn tz_ps_http.app:app --host 0.0.0.0 --port 8080
```

### Run it in Docker

Build and run from this `backend/` directory (the workspace root):

```bash
docker build -t tz-ps-http .
docker run --rm -p 8080:8080 tz-ps-http
```

The image installs the HTTP adapter plus the PyPSA solver and its runtime, so a
submitted run is solved for real. It ships its own config at `deploy/config.json`;
to change the bind address, mount a replacement and point `TZ_PS_COMPOSER_CONFIG` at
it (`-v ./my-config.json:/app/my-config.json -e TZ_PS_COMPOSER_CONFIG=/app/my-config.json`).

### Try it

The API runs networks that are already in the warehouse, so create one first with the
library (`Project.create` + `Network.save`), then:

```bash
curl -s localhost:8080/runs                                   # []
curl -s -X POST localhost:8080/projects/acme/networks/baseline/runs
curl -s localhost:8080/runs                                   # poll until the run is terminal
```

A run records the network and version it ran, so `GET /runs/{id}` reports which stored
network produced it. There are no endpoints for creating networks or components yet.

## Layout

```
backend/
  pyproject.toml          # project metadata, deps, and tool config
  Makefile
  src/
    tz_ps_composer/       # application package
  libs/                   # workspace libraries (uv workspace members)
  tests/                  # pytest suite (fixtures live in conftest.py)
```

## Modules

- `tz_ps_composer` (`src/`) — the application package: the `Network` API for building and editing power system networks against a framework.
- `tz_ps_models` — the base layer: network, component, framework, and job/outcome models; imports no sibling package.
- `tz_ps_ports` — the plug-in contracts (`Solver`, `Executor`) and the exceptions they raise.
- `tz_ps_pypsa` — the PyPSA framework package: component models generated from the pinned component registry.
- `tz_ps_datawarehouse` — persistence for networks, projects, jobs and results: the `NetworkWarehouse`, `ProjectWarehouse`, `JobStore` and `ResultStore` contracts plus their JSON, SQLite and in-memory adapters.
- `tz_ps_runner` — the solve seam: submits jobs, dispatches to solvers via the registry, and records outcomes; ships the in-process executor.
- `tz_ps_solver_pypsa` — the PyPSA solver adapter: pure compute behind the `Solver` contract.
- `tz_ps_http` — the HTTP adapter: a thin FastAPI transport over `tz_ps_composer` (see [HTTP API](#http-api)); FastAPI/uvicorn live only here.
- `tz_ps_durable_runner` — durable adapters for the runner's outbound seams (see [Durable jobs](#durable-jobs)); dbos lives only here.

## Durable jobs

Job records are always SQLite-backed (`storage.root_path`, see
[Configuration](#configuration)), so they survive a restart whether or not the
`durable` extra is enabled. What it adds instead is a DBOS-backed `Executor`: without
it, a solve interrupted by a crash stays stuck at its last recorded status; with it,
the solve is re-run when the process comes back.

The service image and `scripts/serve.sh` both install it, so switching it on is a
config change rather than a rebuild. Installing the library directly, it is an extra:

```bash
pip install "tz-ps-composer-backend[durable]"
```

Switch it on with a `durable` section in `TZ_PS_COMPOSER_CONFIG`:

```json
{"durable": {"enabled": true}, "storage": {"root_path": "~/tz_ps_composer"}}
```

| Field | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Build the runner on the DBOS-backed `Executor`. |

Where the databases live is a separate decision: `storage.root_path` (see
[Configuration](#configuration)) holds a `state` directory with `dbos.sqlite` (DBOS's
checkpoints) and `jobs.sqlite` (the job records).

Installing the extra costs nothing until the flag is set: the `durable` section is
declared in `tz_ps_composer.durability` and the package is imported only inside the
enabled branch, so dbos is loaded only once `enabled` is true. A deployment that omits
the extra entirely and sets the flag anyway fails with a `ModuleNotFoundError` when
the runner is first built.

### Operating notes

- **Recovery happens at startup, not on first request.** The HTTP app's lifespan
  builds the runner when the process starts and releases it on shutdown, so a
  service that restarts overnight gets its interrupted solves moving again without
  waiting for traffic.
- **Run a single process.** A SQLite system database is a file on one machine, so
  the process that owns it must be the only one launching DBOS — `--workers 1`.
  Moving to Postgres is a connection-string change. This constrains DBOS only:
  because completion travels the runner's inbound seam rather than `DBOS.recv`, a
  future webhook or queue consumer reporting outcomes need not share that database.
- **Results are not durable yet.** `ResultStore` is still in memory, so after a
  restart a job that *completed before* the crash reads `SUCCEEDED` but its
  results are gone. Jobs that DBOS re-runs repopulate them.
- **Deploys and `dbos` upgrades are handled, not avoided.** DBOS recovers a
  workflow only when its executor id *and* application version match the current
  process, and it derives that version from the workflow source plus the dbos
  library version. So editing the workflow, upgrading dbos, or landing on a host
  with a different `DBOS__VMID` all put in-flight work outside DBOS's reach.
  Start-up reconciliation covers the gap: it forks a replacement workflow from
  step zero, which copies the job's inputs but none of its step checkpoints, so
  the work re-runs under the current code. Jobs it genuinely cannot re-run — never
  enqueued, or cancelled, or already exhausted DBOS's retries — are failed with a
  reason rather than left hanging. Re-running a solve is safe because the inbound
  seam absorbs a duplicate completion.
