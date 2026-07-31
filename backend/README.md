# Backend

Backend for the TZ Power System Composer.

## Requirements

- [uv](https://docs.astral.sh/uv/) for dependency and environment management.

## Setup

Install dependencies and wire the pre-commit git hook:

```bash
make install
```

This runs `uv sync` (creating `.venv/` and installing the project plus dev
tools) and `uv run pre-commit install`.

## Development

Common tasks are exposed via the `Makefile`:

| Command            | Description |
|--------------------| --- |
| `make install`     | Sync dependencies and install the pre-commit hook. |
| `make lint`        | Run all pre-commit hooks (ruff check, ruff format, mypy) over the repo. |
| `make test`        | Run the test suite with pytest. |
| `make coverage`    | Run the test suite with coverage reporting. |
| `make maintainability` | Score each source file's maintainability index and fail if any drops below grade A. |

To run a tool directly, prefix it with `uv run`, e.g. `uv run pytest` or
`uv run ruff check .`.

## Configuration

One JSON document, held by `TZ_PS_COMPOSER_CONFIG` either inline or as a path to a
file, falling back to `~/tz_ps_composer/config.json`, then to each package's defaults.
Each top-level key belongs to one package, which owns its schema and ignores the rest;
a key no package claims is ignored.

```json
{
  "warehouse": {"kind": "JSON", "root_path": "~/tz_ps_composer"}
}
```

A package declares its own config by subclassing `Config` (`tz_ps_models`), naming the
`key` it is read from, and asking for it by type:

```python
from tz_ps_composer import get_config
from tz_ps_datawarehouse import WarehouseConfig

root = get_config(WarehouseConfig).resolved_root_path()
```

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
- `tz_ps_ports` — the plug-in contracts (`Solver`, `Executor`, `JobStore`, `ResultStore`) and the exceptions they raise.
- `tz_ps_pypsa` — the PyPSA framework package: component models generated from the pinned component registry.
- `tz_ps_datawarehouse` — persistence for networks and results; currently an empty stub.
- `tz_ps_runner` — the solve seam: submits jobs, dispatches to solvers via the registry, and records outcomes; ships in-memory adapters.
- `tz_ps_solver_pypsa` — the PyPSA solver adapter: pure compute behind the `Solver` contract.
