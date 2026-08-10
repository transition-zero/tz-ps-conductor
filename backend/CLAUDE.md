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
| `make lint` | All pre-commit hooks: ruff check, ruff format, mypy (strict), nbstripout, import-linter. |
| `make lint-imports` | Package-boundary contracts only (import-linter). |
| `make test` | `uv run pytest`. |
| `make test-bdd` | The acceptance scenarios only, printed as Given/When/Then. |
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
- **BDD acceptance tests:** use executable Gherkin for app-level behaviour that crosses
  components or represents a user-visible workflow. Describe the behaviour before
  implementing it.

  - `tests/features/*.feature` contains the Given/When/Then scenarios.
  - `tests/steps/*.py` contains their pytest-bdd step definitions.
  - `tests/test_features.py` collects every feature with `scenarios("features")`.

  New feature files are discovered automatically. When adding a new steps module,
  star-import it in `tests/test_features.py`, never plain-import it. The step
  decorators register each step as a generated `pytestbdd_stepdef_*` fixture in the
  steps module's own globals, and that name has to reach a namespace pytest scans:
  `import *` carries it into the collector, a plain `import` does not and binds
  nothing, so every scenario fails with `StepDefinitionNotFoundError`. The step
  function's own name is irrelevant to binding, so naming it `_` is fine. Steps
  defined in a `conftest.py`, or in a module named by `pytest_plugins`, also bind
  without a star-import; this project uses the star-import so that the collector
  names its steps modules explicitly.

  All step modules share the collector's namespace. A duplicate fixture name, or the
  same Given/When/Then wording defined in more than one module, is silently
  overwritten by whichever module is imported last, affecting every scenario in the
  suite rather than just the new one. So give state fixtures feature-specific names
  (`series_context`, `dispatch_context`) and define shared step wording once. A
  duplicate step *function* name is harmless, since binding never uses it.

  Keep unit tests, including member-library tests under `libs/*/tests/`, as normal
  pytest tests. BDD is for app-level acceptance behaviour, not every code path.
- **Dependencies:** add runtime deps to `[project.dependencies]` and dev-only tools
  to the `dev` dependency-group in `pyproject.toml`, then `uv sync`. `uv.lock` is
  committed — keep it in sync. A workspace member declares a dependency only its own
  tests import in its own `[dependency-groups] dev`, so the member's wheel does not
  carry it. **Do not add a new runtime dependency (or change wheel/packaging config)
  without confirming with the user first** — state which dependency group you intend
  to use and why before editing `pyproject.toml`.
- **Notebooks:** outputs are never committed — the `nbstripout` hook clears them, so a
  notebook diff is only ever a change to its cells. `tests/test_notebook_e2e.py` runs
  every cell in a fresh kernel, which is what proves the notebook still works.
- **Maintainability:** keep functions small and simple; every source file must stay
  at grade A (`make maintainability`).
- **Package boundaries:** enforced by import-linter (`[tool.importlinter]` in
  `pyproject.toml`), where one `layers` contract *is* the architecture: a package may
  import the layers below it, and `|` marks siblings that must not import each other.
  A new package must be given a position in that list or it is unconstrained. Run
  `make lint-imports`.
- **A contract lives with the package that owns the concept:** the storage contracts
  (`NetworkWarehouse`, `ProjectWarehouse`, `JobStore`, `ResultStore`) live in
  `tz_ps_datawarehouse` beside the adapters that implement them, so a store is reached
  by depending on the storage package — never by re-export through a consumer.
  `tz_ps_ports` holds the compute and execution seams, `Solver` and `Executor`.
- **Config:** one JSON document, one top-level key per package. A package owns the config
  it consumes: it subclasses `Config` (tz_ps_models), declares the `key` it is read
  from, and asks for it by type with `get_config(MyConfig)`. Nothing sees the whole
  file, so a key no package claims is ignored; `extra="forbid"` still catches a
  misspelt *field*. `TZ_PS_COMPOSER_CONFIG` holds the JSON inline or a path to a file,
  falling back to `~/tz_ps_composer/config.json`, then to each package's defaults, and is
  read once per process. Individual environment variables never override it; a
  deployment ships its own file.
- **Errors:** each package raises its own typed errors, never a bare `ValueError`, so a
  transport can map them to status codes. The composer's live in
  `src/tz_ps_composer/errors.py` and subclass `ValueError` via `ComposerError`. An
  exception travels with the contract that documents it as raised — `tz_ps_ports` for a
  plug-in seam, `tz_ps_datawarehouse` for a storage contract; otherwise it stays in the
  library that raises it. `tz_ps_models` errors live in
  `libs/tz_ps_models/src/tz_ps_models/errors.py` and subclass `ValueError` via
  `ModelsError`.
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
  verbatim, and never normalises, case-folds, or refuses one. Both adapters put a
  lossy lowercase slug plus a digest of the exact name (`_paths.encode_segment`) in
  the path they store under — a filename for the JSON adapter, a ref path segment for
  the git one. The authoritative name is in the stored body, so listing reads bodies
  rather than paths. `_paths.project_segment` maps `""` to the reserved
  `_unassigned`; every other name goes through the digest, so a project actually
  named `_unassigned` cannot collide with it. Ports stay fixed, adapters conform.
- **Choosing a warehouse backend:** `WarehouseConfig.kind` defaults to `JSON` and is
  never inferred from the machine. Selecting `GIT` imports the directory into git,
  which is one-way, so it is opted into in config or not at all.
- **The git adapter's on-disk mirror:** every successful commit also writes the
  current version as a `JsonNetworkWarehouse`/`JsonProjectWarehouse` record, at the
  path that adapter would use (`_records.dump_network_record` is shared so the two
  shapes cannot drift). That keeps a git-backed warehouse readable after a switch
  back to `JSON`. It is one-way: git never reads the mirror, holds no older version
  there, and a write made through the JSON adapter is invisible to git.
- **Migrating an existing warehouse into git:** `_migration` reads each record's
  names from its body, skips any record whose refs already exist, and writes the
  `refs/tz-ps-warehouse/meta/migrated` marker only once every record has succeeded —
  so an interrupted import resumes instead of being mistaken for a finished one. A
  file it cannot parse raises `CorruptRecordError`, matching what the JSON adapter
  does with the same file, rather than being skipped past the marker.
- **Refs that mean something only together** — a version ref and the `current` ref
  naming it — are written or deleted in one `git update-ref --stdin` transaction
  (`_git.update_refs`/`delete_refs`), never a call each, so they are never
  observable apart.
- **Idempotent submission:** a caller passes an optional `idempotency_key` to
  `Network.solve` / `Runner.solve`. The claim happens inside `JobStore.create`, in the
  same atomic step as the job record, so concurrent retries cannot both create;
  `JobCreateResult.is_new` is what stops `Runner.solve` dispatching twice. A key reused for
  a different network raises `IdempotencyConflictError` rather than silently running
  something other than what was asked for. Deduplication is per process: the key map
  lives in the `JobStore`, so it does not survive a restart and does not span replicas.
- **Looking a component up by its class:** `network.get(Bus, "b1")` and
  `network.of_type(Bus)` sit alongside the string forms as overloads, and return the
  concrete class. They match on `isinstance`, so a component stored as a plain
  `ComponentModel` is invisible to them; the string form still returns it. The write
  path follows the same rule: `remove_component` and `remove_component_if_present`
  treat such a component as absent, so the first raises `UnknownComponentError` and the
  second returns `None`. The class is validated against the network's framework, so an
  undeclared component type raises `ValueError` instead of answering `None` / `[]`.
  Every variant names its first
  parameter `component_type`, so a keyword call dispatches; where the variants differ in
  arity they are separate methods rather than one overload, which is why `NetworkModel`
  has `get(key)` and `get_of_class(component_class, name)`. The class is not constrained
  to the network's framework at type-check time: a bound naming one framework's classes
  would have to be declared in a class that imports both `Network` and that framework,
  and no package may do that.

## Coding practices

- Before writing tests or new logic against an existing property, method, or
  external library behavior, read its actual implementation first rather than
  assuming how it behaves. Show/confirm the behavior you're relying on if it's
  non-obvious.
- A task is only done once `make coverage`, `make lint`, and `make lint-imports`
  all pass clean — run them before reporting completion, not just once at the end.
