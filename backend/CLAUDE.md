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
| `make install` | `uv sync --all-packages --all-extras` + install the pre-commit hook. |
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
  (they may import it). `tz_ps_datawarehouse` owns the warehouse and job-store
  contracts plus their adapters and depends only on `tz_ps_models`; `tz_ps_runner`,
  `tz_ps_durable_runner`, and `tz_ps_http` depend on it for those contracts alone,
  which is why its database driver is an optional extra (`sqlite`) and its adapters
  resolve lazily on first attribute access rather than at import time. Run
  `make lint-imports`.
- **Storage contracts stay with their adapters:** `JobStore`, `NetworkWarehouse`, and
  `ProjectWarehouse` live in `tz_ps_datawarehouse`, next to the adapters that implement
  them, not in `tz_ps_ports`. `tz_ps_ports` holds only the contracts implemented
  outside their owning package — `Solver`, `Executor`, `ResultStore`.
- **Config:** one JSON document, one top-level key per package. A package owns the config
  it consumes: it subclasses `Config` (tz_ps_models), declares the `key` it is read
  from, and asks for it by type with `get_config(MyConfig)`. Nothing sees the whole
  file, so a key no package claims is ignored; `extra="forbid"` still catches a
  misspelt *field*. `TZ_PS_COMPOSER_CONFIG` holds the JSON inline or a path to a file,
  falling back to `~/tz_ps_composer/config.json`, then to each package's defaults, and is
  read once per process. Individual environment variables never override it; a
  deployment ships its own file. `storage` replaced the old `warehouse` key when the
  job store merged into `tz_ps_datawarehouse`; because an unclaimed key is otherwise
  silently ignored, the composer rejects `warehouse` by name rather than let a stale
  config file go quiet.
- **Errors:** each package raises its own typed errors, never a bare `ValueError`, so a
  transport can map them to status codes. The composer's live in
  `src/tz_ps_composer/errors.py` and subclass `ValueError` via `ComposerError`. An
  exception belongs in `tz_ps_ports` only if a port contract documents it as raised;
  otherwise it stays in the library that raises it.
- **Reaching a dependency:** `src/tz_ps_composer/dependencies.py` is the composition
  root. Everything shared is built there, once per process, behind a `get_x()` accessor
  rather than a module-level instance. `reset_dependencies()` is the only way to start
  over and exists for tests. A new dependency gets a `build_x()` and a `get_x()` there.
- **Pull at a root, push below it.** A `get_x()` may only be called from a composition
  root: `dependencies.py` itself, a `__main__`, a FastAPI dependency, or a public entry
  point such as `Project.create`/`get` and `Network.solve`. A caller with its own
  instance goes through a factory holding it — `Project.using(warehouse)` — rather than
  passing it to every call. Everything deeper takes what it needs as constructor
  arguments and keeps it, so a test never has to mutate process state.
- **Frozen models:** update with `model_copy(update=...)`, never by rebuilding
  field-by-field, which silently drops fields the call does not name.
- **Warehouse names:** an adapter stores every name a `NamedModel` can serialize,
  verbatim, and never normalises, case-folds, or refuses one. The JSON adapter's
  filename is a lossy lowercase slug plus a digest of the exact name
  (`_paths.encode_segment`); the authoritative name is in the file body, so listing
  reads bodies rather than filenames. Ports stay fixed, adapters conform.
- **Durability is opt-in:** `tz_ps_durable_runner` holds a DBOS `Executor` behind the
  existing ports and is the only package that declares `dbos`. It is the one exception
  to "a package owns its config": the `durable` section is declared in
  `src/tz_ps_composer/`, because reading it from the package would import the
  optional dependency the flag exists to avoid. `build_durable_runner` imports
  everything else lazily — keep it that way, or every deployment starts paying for
  dbos. The service image and `scripts/serve.sh` install the extra, so `enabled` is a
  config change rather than a rebuild; the laziness is what stops that install costing
  anything until the flag is set. See [Durable jobs](README.md#durable-jobs). Where the databases live is a
  separate decision, owned by `tz_ps_datawarehouse.StorageConfig` (`storage` section,
  a single `root_path` for both the job store and DBOS's checkpoints).
- **Idempotent submission:** a caller passes an optional `idempotency_key` to
  `Network.solve` / `Runner.solve`. The claim happens inside `JobStore.create`, in the
  same atomic step as the job record, so concurrent retries cannot both create;
  `JobCreateResult.is_new` is what stops `Runner.solve` dispatching twice. A key reused for
  a different network raises `IdempotencyConflictError` rather than silently running
  something other than what was asked for; an empty string raises
  `EmptyIdempotencyKeyError` instead, since a caller wanting no deduplication passes
  `None`, not `""`. How far deduplication reaches is the store's
  property, not the caller's: the SQLite backend keeps the key in a unique column, so a
  claim survives a restart and is shared by whatever shares the database, and that
  uniqueness — not a lock — is what settles two concurrent claims.

## Coding practices

- Before writing tests or new logic against an existing property, method, or
  external library behavior, read its actual implementation first rather than
  assuming how it behaves. Show/confirm the behavior you're relying on if it's
  non-obvious.
- A task is only done once `make coverage`, `make lint`, and `make lint-imports`
  all pass clean — run them before reporting completion, not just once at the end.
