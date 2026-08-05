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
  "warehouse": {"kind": "JSON", "root_path": "~/tz_ps_composer"},
  "http_server": {"host": "0.0.0.0", "port": 8080}
}
```

A package declares its own config by subclassing `Config` (`tz_ps_models`), naming the
`key` it is read from, and asking for it by type:

```python
from tz_ps_composer import get_config
from tz_ps_datawarehouse import WarehouseConfig

root = get_config(WarehouseConfig).resolved_root_path()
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
- `tz_ps_ports` — the plug-in contracts (`Solver`, `Executor`, `ResultStore`) and the exceptions they raise.
- `tz_ps_pypsa` — the PyPSA framework package: component models generated from the pinned component registry.
- `tz_ps_datawarehouse` — persistence for networks, projects and jobs: the `NetworkWarehouse`, `ProjectWarehouse` and `JobStore` contracts plus their JSON file and in-memory adapters.
- `tz_ps_runner` — the solve seam: submits jobs, dispatches to solvers via the registry, and records outcomes; ships in-memory result-store and executor adapters.
- `tz_ps_solver_pypsa` — the PyPSA solver adapter: pure compute behind the `Solver` contract.
- `tz_ps_http` — the HTTP adapter: a thin FastAPI transport over `tz_ps_composer` (see [HTTP API](#http-api)); FastAPI/uvicorn live only here.
