# Backend

Python backend for the TZ Power System Composer. Managed with **uv** and built
with **hatchling**. Requires Python >=3.11,<3.14.

## Layout (src layout)

```
backend/
  pyproject.toml          # project metadata, deps, and all tool config
  Makefile                # common tasks (see below)
  src/
    tz_ps_composer/       # the application package (import as `tz_ps_composer`)
  tests/                  # pytest suite; shared fixtures live in tests/conftest.py
  ci_scripts/             # dev/CI scripts (e.g. maintainability_report.py)
```

This is a **src layout**: the package lives under `src/`, so tests run against the
*installed* package (via `--import-mode=importlib`), not the working tree. There is
no `__init__.py` in `tests/`.

## Commands

Run everything through `uv` / `make` — do not invoke a bare `python`/`pytest`.

| Command | Purpose |
| --- | --- |
| `make install` | `uv sync` + install the pre-commit hook. |
| `make lint` | All pre-commit hooks: ruff check, ruff format, mypy (strict), import-linter. |
| `make lint-imports` | Package-boundary contracts only (import-linter). |
| `make test` | `uv run pytest`. |
| `make coverage` | pytest with coverage. |
| `make maintainability` | radon maintainability gate (fails below grade A). |
| `make registry` | Regenerate the PyPSA component registry artifact from the pinned version. |
| `make registry-check` | Verify the committed registry matches the pinned version (CI drift check). |

To run a single tool ad hoc, prefix with `uv run`, e.g. `uv run pytest tests/test_example.py`.

## Conventions

- **Linting:** ruff with rules `E, F, I, UP, B, SIM`, line length 100, target py311.
  Format with `ruff format`.
- **Typing:** mypy `strict = true`. New code must type-check clean.
- **Tests:** pytest. Put shared fixtures in `tests/conftest.py`, not in test modules.
- **Dependencies:** add runtime deps to `[project.dependencies]` and dev-only tools
  to the `dev` dependency-group in `pyproject.toml`, then `uv sync`. `uv.lock` is
  committed — keep it in sync. **Do not add a new runtime dependency (or change
  wheel/packaging config) without confirming with the user first** — state which
  dependency group you intend to use and why before editing `pyproject.toml`.
- **Maintainability:** keep functions small and simple; every source file must stay
  at grade A (`make maintainability`).
- **Package boundaries:** enforced by import-linter (`[tool.importlinter]` in
  `pyproject.toml`). `tz_ps_pypsa` and `tz_ps_datawarehouse` may not import each other (either
  direction); `tz_ps_models` is the base layer and may not import either sibling
  (they may import it). Run `make lint-imports`.

## Coding practices

- Before writing tests or new logic against an existing property, method, or
  external library behavior, read its actual implementation first rather than
  assuming how it behaves. Show/confirm the behavior you're relying on if it's
  non-obvious.
- A task is only done once `make coverage`, `make lint`, and `make lint-imports`
  all pass clean — run them before reporting completion, not just once at the end.
