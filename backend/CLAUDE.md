# Backend

Python backend for the TZ Power System Composer. Managed with **uv** and built
with **hatchling**. Requires Python >=3.13,<3.14.

## Layout (src layout)

```
backend/
  pyproject.toml          # project metadata, deps, workspace members, all tool config
  Makefile                # common tasks (see below)
  alembic.ini             # exists for `alembic revision`; nothing reads it at runtime
  src/
    tz_ps_composer/       # the application package (import as `tz_ps_composer`)
  libs/                   # the workspace members, one package each (tz_ps_models, …)
  tests/                  # pytest suite; shared fixtures live in tests/conftest.py
  ci_scripts/             # dev/CI scripts (e.g. maintainability_report.py)
  scripts/                # developer entry points (serve.sh)
```

A member library keeps its own `src/` and `tests/` under `libs/<name>/`, so a
contract and the adapters implementing it travel together — see **Package
boundaries** below for which may import which.

This is a **src layout**: the package lives under `src/`, so tests run against the
*installed* package (via `--import-mode=importlib`), not the working tree. There is
no `__init__.py` in `tests/`.

## Commands

Run everything through `uv` / `make` — do not invoke a bare `python`/`pytest`.

| Command | Purpose |
| --- | --- |
| `make install` | `uv sync --all-packages --all-extras` + install the pre-commit hook. |
| `make lint` | Every pre-commit hook but Biome: ruff check, ruff format, mypy (strict), mypy-notebooks, nbstripout, import-linter, trufflehog, check-action-pins and the generic file checks. |
| `make lint-imports` | import-linter alone, for a quick loop. `make lint` already runs it. |
| `make test` | `uv run pytest -n auto` (xdist, one worker per core). |
| `make test-bdd` | The acceptance scenarios only, printed as Given/When/Then. |
| `make test-bdd-postgresql` | The acceptance scenarios with PostgreSQL as the default and the versioned warehouse. |
| `make coverage` | pytest with coverage. |
| `make maintainability` | radon maintainability gate (fails below grade A). |
| `make registry` | Regenerate the PyPSA component registry artifact from the pinned version. |
| `make registry-check` | Verify the committed registry matches the pinned version (CI drift check). |
| `make registry-narrowing-check` | Refuse a bump where an attribute accepts less than before (CI gate). |
| `make calliope-registry` | Regenerate the Calliope registry artefact from the pinned Calliope maths. |
| `make calliope-registry-check` | Check that the committed Calliope registry matches its pinned source and the runtime pin (CI drift check). |
| `make calliope-registry-narrowing-check` | Refuse a Calliope bump that removes a parameter, lookup or setting, changes one's kind, changes a lookup's or setting's dtype, or takes series capability away (CI gate). |
| `make models` | Project the registry into the generated `tz_ps_pypsa` models. |
| `make models-check` | Verify the committed models match the registry (CI drift check). |
| `make release-manifest` | Regenerate `release/pyproject.toml`, the one distribution the workspace members are published as. |
| `make release-manifest-check` | Verify the committed release manifest matches the members (CI drift check). |
| `make release VERSION=X.Y.Z` | Stage `build/release/` from the committed manifest and build the wheel and sdist there. Builds only; publishes nothing. |
| `make release-smoke` | Install the wheel `make release` built into a fresh virtualenv, serve it, and check `/` is the frontend and `/api/projects` answers. |
| `make serve` | Install (with the PyPSA framework, solver and runtime) and start the HTTP API outside Docker. `make serve CALLIOPE=1` also installs the Calliope framework, solver and runtime. |

To run a single tool ad hoc, prefix with `uv run`, e.g. `uv run pytest tests/test_features.py`.

### The gate

Before committing, opening a PR, or reporting work finished, run the whole gate and show
the output: `make lint`, `make test`, `make test-bdd`,
`make registry-check`, `make registry-narrowing-check`, `make calliope-registry-check`,
`make calliope-registry-narrowing-check`, `make maintainability`. Never
report a task done on reasoning alone: a scoped test run plus a grep is not evidence that
nothing else broke, because `src/` and `libs/` are imported widely.

### Two things that will waste a round

- **Stage before `make lint`.** It runs `pre-commit run --all-files`, which stashes
  unstaged work; a hook that reformats then reports "hook(s) made changes" against a tree
  you did not mean to lint. Staging first makes the run mean what it says.
- **A file written through Bash bypasses the formatting hook.** `.claude/settings.json`
  runs `ruff format`/`ruff check --fix`/`mypy` on `Write|Edit`, not on a heredoc or `sed`
  through Bash. Anything written that way reaches the pre-commit hook unformatted, where
  it aborts the commit. Run `uv run ruff format <file> && uv run ruff check --fix <file>`
  yourself after writing a file that way.

## Docstrings

**Write no more than is necessary.** This is the Python application of the root
`CLAUDE.md` **Comments** section and its **Docstrings** rule; read those, they are not
repeated here.

- **No docstring is the normal case.** When the name and signature already say what a
  function or class does, or the body is trivial, write none.
- **Write one only for what the name and code cannot carry:** a trap, a magic value, a
  constraint the code cannot state, or a Protocol or port contract an implementer must
  meet. Use the fewest sentences that carry it.
- **No restating the name, no `Args:`/`Returns:` blocks that repeat the type hints, no
  history, no justification aimed at a reviewer.**
- **The same bar applies in review.** Delete a docstring that paraphrases its name. A
  bot's "Generate docstrings" commit (CodeRabbit) is trimmed to this rule before it is
  accepted.

## Conventions

### Tooling

- **Linting:** ruff with rules `E, F, I, UP, B, SIM`, line length 100, target py313.
  Format with `ruff format`.
- **Typing:** mypy `strict = true`. New code must type-check clean.
- **Maintainability:** keep functions small and simple; every source file must stay
  at grade A (`make maintainability`).
- **Notebooks:** outputs are never committed — the `nbstripout` hook clears them, so a
  notebook diff is only ever a change to its cells. `tests/test_notebook_e2e.py` runs
  every cell in a fresh kernel, which is what proves the notebook still works.

### Tests

- **A test must be shown to fail for the reason its name gives.** A green test proves
  nothing by itself. When adding one to pin a behaviour, name the single change to
  production code that should break it, make that change, and confirm *that* test fails,
  then restore. The failure mode is almost never a missing assertion; it is a fixture too
  thin to discriminate: one matching row where the filter cannot be distinguished from no
  filter, a fixture where every record carrying A also carries B, or an assertion on a
  count where the right number of wrong answers passes. The `prove-the-test` skill carries
  the full loop.
- **Shared fixtures go in `tests/conftest.py`, not in test modules.** A fixture more
  than one member needs goes in `libs/tz_ps_testing`, which registers itself as a plugin
  through a `pytest11` entry point — `--import-mode=importlib` resolves every `tests/`
  directory to the bare module `tests`, so no member can import another's conftest.
  Consumers put `tz-ps-testing` in a dev group, never in `[project.dependencies]`;
  import-linter enforces that no shipped module imports it, by keeping it the top row of
  the layers contract.
- **The test process never resets or replaces an OpenTelemetry global provider.** Each
  can be set only once per process, and `ProxyTracer` caches the first real tracer it
  resolves, so a reset leaves a module-level tracer bound to the old provider. A
  scenario that needs a process with no backend-owned provider, or one where another
  component set a provider first, runs in a child process through
  `tests/support/telemetry_child.py`, which takes a JSON manifest and writes a JSON result
  for the test to read back. Every other telemetry scenario shares one set of providers
  per test worker.
- **BDD acceptance tests:** executable Gherkin for app-level behaviour that crosses
  components or is a user-visible workflow. Describe the behaviour before implementing
  it. `tests/features/*.feature` holds the scenarios, `tests/steps/*.py` their
  pytest-bdd step definitions, and `tests/test_features.py` collects every feature with
  `scenarios("features")`.

  **Star-import a new steps module in `tests/test_features.py`, never plain-import it.**
  The step decorators register each step as a generated `pytestbdd_stepdef_*` fixture
  in the module's globals; `import *` carries it into the collector, a plain `import`
  binds nothing, and every scenario fails with `StepDefinitionNotFoundError`. The step
  function's own name is irrelevant, so `_` is fine.

  **All step modules share one namespace.** A duplicate fixture name or step wording is
  silently overwritten by whichever module is imported last, across the whole suite. Give
  state fixtures feature-specific names (`series_context`, `lifecycle_context`) and
  define shared wording once. Helpers both HTTP steps modules use live in
  `tests/steps/api_client.py`, which defines no steps.

  Keep unit tests, including member-library tests under `libs/*/tests/`, as normal pytest
  tests. BDD is for app-level acceptance behaviour — except the HTTP surface, which is
  covered by scenarios only. HTTP and library scenarios are separate suites with no
  shared driver: an HTTP scenario names the status code, media type and problem slug it
  expects, which a shared driver would hide.

  **A scenario names its warehouse by what it keeps, never by its adapter:** `versioned`
  or `unversioned`, resolved by the `storage_by_backend` fixture. `versioned` is git, and
  PostgreSQL under `--versioned-warehouse=postgresql`, which also makes PostgreSQL the
  default. A step that writes its own config lays it over `default_storage` with
  `api_client.build_config`, or its scenario leaves the run's warehouse. The
  `bdd-postgresql` CI job runs the suite that way. A scenario that fails there until a
  later part of the PostgreSQL warehouse is built is a line of
  `tests/postgresql_expected_failures.txt`, under its reason. Each is a strict expected
  failure, so a scenario that starts to pass fails the job until its line goes, and a
  line no test carries fails a run of the whole file.
- **A guarantee a backend does not keep is asserted, not skipped.** The warehouse
  contract suite reads `keeps_every_version` off the backend fixture and asserts the
  fixed values a `NON_VERSIONED` backend answers; a guarantee nobody asserts quietly
  stops holding.

### Dependencies & packaging

- **Runtime deps go in `[project.dependencies]`, dev-only tools in the `dev`
  dependency-group, then `uv sync`.** `uv.lock` is committed — keep it in sync. A
  workspace member declares a dependency only its own tests import in its own
  `[dependency-groups] dev`, so the member's wheel does not carry it. **Do not add a new
  runtime dependency (or change wheel/packaging config) without confirming with the user
  first** — state which dependency group you intend to use and why before editing
  `pyproject.toml`.
- **A dependency a main path always reaches is a runtime dependency, not an extra.** An
  extra is for an adapter a contract never imports: `sqlite` on `tz-ps-datawarehouse`,
  because nothing reaches the SQLite job store unless a deployment asks for it. The
  series codec runs on every warehouse write, so `duckdb` and `numpy` sit in
  `dependencies`; behind an extra `duckdb` made Protocol methods raise
  `ModuleNotFoundError` on the bare distribution.
  The same rule puts `pandas` in `tz-ps-composer-backend`'s `dependencies`:
  `Network.build_frame` answers a `DataFrame`, and every shipped install already carries
  pandas through a framework extra.
- **One distribution holds one object store backend, and names it.**
  `tz_ps_local_objectstore` holds `LocalObjectStore` and re-exports it; an S3 or GCS
  adapter arrives as `tz_ps_s3_objectstore` or `tz_ps_gcs_objectstore`, not as an extra,
  so a host wanting S3 does not install the local adapter. Each new backend costs a
  layers row, a `root_packages` entry, a coverage source and a `mypy_path` entry.
- **A framework advertises itself by entry point; the composition root discovers it.**
  Each framework package declares `[project.entry-points."tz_ps_composer.frameworks"]`,
  and `dependencies.discover_frameworks()` loads them once per process, logging and
  skipping one that fails. **A framework installed but never discovered fails quietly:**
  creating a network against it is refused (422 `unknown-framework`), but one already
  stored loads with its series intact, every component degrades to a generic
  `ComponentModel`, `validate_values` stops checking value kinds, and a later series
  write is refused as not series-capable without naming the framework as the cause.
- **A network is strict when it is built or imported, and lenient when it is loaded.**
  `Network(name, framework)`, `net.framework_name = ...` and `net.framework = ...` raise
  `UnknownFrameworkError` for a framework nothing registers. A `Framework` instance is
  checked against the registry, so an instance that is not the registered one is refused
  even when its name is registered. A mistyped name then fails at that line.
  `import_network` and `load_network_file` refuse an unregistered name the same way. Given
  a `Framework` instance, `import_network` uses it as given, registered or not. When it is
  not registered, the network's later edits build generic components and its `framework`
  raises `UnknownFrameworkError`. `parse_model`, `Project.get_network` and every warehouse
  read load a stored network on whatever framework it names, without checking it. If the
  framework is not registered, its components are generic `ComponentModel`s. A saved
  network therefore stays readable on a host without its framework. `Network(...)` checks
  the name, then calls the private `Network._build_around(model)`, which does no check.
  `import_network` and `parse_model` call it directly, and `Project.get_network` uses
  `parse_model`. A test that needs a name no framework package owns registers a stub with
  the `register_stub_framework` fixture in `tests/conftest.py`. It reaches generic
  components by loading a network through `parse_model`.
  To build a network on a framework Composer does not support, call
  `Framework.register_unsupported(name)` first. It warns once with
  `UnsupportedFrameworkWarning`, and the network then holds generic `ComponentModel`s with
  no kind checks, and any attribute may hold a series. An HTTP client has no such opt-in,
  so the HTTP refusal does not name it.
  A load is also lenient about a part a registered framework does not declare. A component
  of an undeclared type, or one holding an undeclared attribute, loads as a generic
  `ComponentModel` and warns with `UndeclaredComponentWarning`. The rest of the network
  stays typed, and the part is kept on the next save. Building such a part is still refused.
- **Every registry read discovers first, through a setting the composer installs.**
  `tz_ps_models` sits below every framework and does not load entry points itself
  (`tests/test_framework_discovery.py` checks it), so `Framework.set_discovery` holds a
  function that `get`, `is_registered`, `list_frameworks`, `list_framework_names` and
  `get_framework_or_fallback` call before reading. Importing `tz_ps_composer.dependencies`
  sets it to configure logging and then run `discover_frameworks`, so naming an installed
  framework needs no import of its package, with or without a `Network`. `register` never
  calls it, because discovery registers.
  Consequences:
  - The first registry read in a process configures logging from the config, so the
    package loggers stop propagating: a notebook's own handlers no longer receive
    their records.
  - A config that cannot be read, or a log file that cannot be opened, does not fail a
    registry read. Discovery runs anyway, with a warning, and `get_runner` and
    `get_warehouse` still raise the error.
  - In the pytest process the setting is off: `tz_ps_testing`'s autouse
    `registry_without_discovery` unsets it, so a test that patches `_frameworks` keeps
    the registry it chose, and `caplog` keeps receiving records. A test of discovery on
    a registry read runs in a child process, as `tests/test_framework_discovery.py` does.

### Package boundaries

- **import-linter enforces the boundaries** (`[tool.importlinter]` in `pyproject.toml`),
  where one `layers` contract *is* the architecture: a package may import the layers
  below it, and `|` marks siblings that must not import each other. **A new package must
  be given a position in that list:** import-linter itself says nothing about a root
  package no layer names, so
  `tests/test_import_contracts.py::test_every_root_package_has_a_layer` is what fails.
- **`tz_ps_datawarehouse` owns the warehouse and run-store contracts plus their
  adapters, and depends only on `tz_ps_models`, `tz_ps_ports` and
  `tz_ps_duckdb_filesystem`.** `tz_ps_runner`,
  `tz_ps_durable_runner` and `tz_ps_http` depend on it for those contracts alone, so each
  database driver is an optional extra (`sqlite`, `postgresql`).
- **`tz_ps_ports` is a layer of its own, below `tz_ps_datawarehouse`,** and depends on
  `tz_ps_models` alone. It holds the compute and execution seams (`Solver`, `Executor`)
  and the object store port. Keep that one dependency: no DuckDB and no cloud SDK,
  whatever a port needs to describe.
- **A contract lives with the package that owns the concept.** The storage contracts
  (`NetworkWarehouse`, `ProjectWarehouse`, `RunStore`) live in `tz_ps_datawarehouse`
  beside their adapters, and are reached by depending on it — never by re-export through
  a consumer.
- **Contracts at the package root, adapters behind a factory.** The root
  `tz_ps_datawarehouse` re-exports contracts, config, errors a caller can act on, and
  `build_warehouse`/`build_run_store` with their async forms; it exports no adapter, and
  no wrapper. The `WarehouseKind` branch
  lives in `tz_ps_datawarehouse.factories`. The factories import their adapters inside
  the function bodies, because importing a contract must not pull sqlalchemy in; that is
  the one place an adapter is imported late, and there is no lazy attribute machinery.
  The `only the warehouse library names a storage adapter` import contract holds this. A
  test whose subject *is* a backend reaches it at its full path
  (`tz_ps_datawarehouse.adapters.outbound.sqlite.run_store`); shipped code does not.
- **`adapters/outbound/` has one folder for each database kind.** `git_document_store/`
  holds the `GIT` and `NON_VERSIONED` adapters, `postgresql/` the PostgreSQL adapters and
  `sqlite/` the SQLite stores. Each kind keeps its Alembic revisions in its own
  `_migrations/`. A module that more than one kind imports stays in `adapters/outbound/`.
  A module in a kind folder does not repeat the kind in its name.
- **Only the composition root names an object store adapter.**
  `tz_ps_composer.dependencies.build_object_store(storage)` answers a `LocalObjectStore`
  rooted at `StorageConfig.object_store_path`; every other package holds the port. The
  `only the composition root names an object store adapter` import contract holds it,
  and `tz_ps_testing` is inside it, which is why shared fixtures build an
  `InMemoryObjectStore` and a suite that needs a real one builds it itself.
- **The fsspec bridge is its own distribution, `tz_ps_duckdb_filesystem`.** It
  implements no Protocol — it subclasses fsspec's `AbstractFileSystem` so DuckDB can
  resolve a `handover://` URL — so it is not part of the port, and keeping it out keeps
  `fsspec` off every library that wants a Protocol alone. It has a layers row of its own,
  directly above `tz_ps_ports`, because the warehouse and the solver both reach it. Do
  not fold it into an object store distribution: an S3 adapter would then depend on the
  local one.
- **Each framework is its own package.** Framework packages are siblings in the layers:
  none may import another, and nothing above may name one. How a package declares
  component capability is its own choice — PyPSA generates a typed class per component;
  a framework may instead keep generic `ComponentModel`s keyed by attribute and declare
  capability from a vendored registry. `get_series_fields` resolves both.
- **Code that two frameworks' readers or solvers share goes in a support package that
  names no framework.** `tz_ps_reader_support` holds the NetCDF opener; `tz_ps_solver_support`
  reads an input handover into a model and wide frames and writes the output handover. The `the support
  packages do not know about frameworks` import contract forbids every framework package
  in it, and `tests/test_import_contracts.py` fails when a `tz_ps_*_support` member or a
  package declaring a framework, file loader or solver entry point is missing from it.
- **The OpenTelemetry SDK is configured at the composition root, and nothing below it
  imports the SDK.** `tz_ps_composer.telemetry` sets the global providers once per
  process. A package below the composer takes its tracer, meter or logger from
  `opentelemetry-api` (`trace.get_tracer(__name__)`), declares `opentelemetry-api` in its
  own `pyproject.toml`, and never imports `opentelemetry.sdk`, `opentelemetry.exporter`
  or `tz_ps_composer`. import-linter cannot forbid a subpackage of an external package,
  so `tests/test_import_contracts.py` scans for those imports instead.
- **A plain domain model lives in `tz_ps_models`, not in the consumer that first needs
  it.** A value model of identity plus metadata — `ProjectModel`, like `NetworkModel` —
  goes in the base library and is not re-exported from the consumer's `__init__`. A
  bridging method that needs a consumer type (`ProjectWarehouse.list_network_records()`)
  goes on the consumer's Protocol, not on the model.

### Reaching a dependency

- **`src/tz_ps_composer/dependencies.py` is the composition root.** Everything shared is
  built there, once per process, by a `build_x()` and memoised behind a `get_x()`
  rather than held as a module-level instance (the naming exception is recorded under
  **The exceptions to every rule above**). `clear_dependencies()` is the only way to
  start over and exists for tests. The API builds them all in its FastAPI lifespan, so a
  bad config or an unopenable storage root stops the process starting. Order matters:
  telemetry starts first, just before the lifespan's `try`, so invalid telemetry config
  stops startup before the warehouse opens, and the `finally` stops it; the warehouse
  goes before the runner, so an unopenable root stops startup before the runner recovers
  in-flight jobs against it. The start-up sweep runs while the runner is built, which is
  why the lifespan resolves it rather than the first request.
- **A dependency that starts something process-wide also gets a `stop_x()`,** called
  from the transport's shutdown path and from `clear_dependencies()` — `stop_runner()`,
  `stop_warehouse()` and `stop_telemetry()` so far. `stop_warehouse()` calls
  `Warehouse.stop`, which a backend fills when it starts something, and runs after
  `stop_runner()`, because the runner holds the warehouse.
- **One process owns a storage root.** `start_root_lock()` takes an OS lock on
  `<root>/state/composer.lock` (`flock` on POSIX, `msvcrt.locking` on Windows), so the OS
  releases it however the process ends; a second process on the root gets
  `StorageRootInUseError`. `tz-ps-composer serve` takes it before binding its port, and
  exits with `ROOT_IN_USE_EXIT_CODE` (4), or with uvicorn's startup-failure code (3) when the
  root cannot be created or opened; the HTTP lifespan takes it again (a no-op in
  that process) before the warehouse opens, so `tz-ps-http` and a bare uvicorn hold it
  too. `seed` and a notebook do not take it. `stop_root_lock()` runs last in the lifespan's
  shutdown and in `clear_dependencies()`.
- **A supervising process drives `serve` through its standard streams.** Once the server
  is listening, `serve` prints `Serving Composer at <url>` and then one JSON line,
  `{"event": "listening", "url": "<url>"}`, carrying the bound port, which is the only
  way to learn it under `--port 0`. The url names the address the first socket bound,
  a wildcard as its loopback, never a host name: a name resolving to two addresses gets
  a different port on each under `--port 0`. `--stop-on-stdin-close` shuts down gracefully,
  lifespan and DBOS included, when standard input reaches end of file; it is the stop
  that works on Windows, which has no SIGTERM, and it exposes nothing over HTTP.
  Its watcher reads a private copy of standard input and puts the null device in its
  place, because on Windows a child, such as git, that inherits a pipe with a read
  pending on it hangs at start-up.
- **`GET /version` answers the newest release on the running channel, from
  `tz_ps_composer.update_check`, and never waits for it.** A cold or stale cache starts
  one background lookup (a daemon thread; only one is in flight) and the request answers
  what the cache already holds, so the first read has no `newer_release`. The lookup runs
  `gh api` when `gh` is on the path and exits 0, otherwise one unauthenticated `urllib`
  request, each with a 3 s timeout, and the parsed list is cached for an hour (five
  minutes after a failure). Any failure answers no newer release and logs one warning
  until a lookup succeeds; it never becomes a 5xx. The `updates` section
  (`UpdatesConfig`) has `check_releases`, true by default; false means no lookup ever
  runs. `TZ_PS_COMPOSER_CHECK_RELEASES`, when set, replaces the key. A test never reaches
  GitHub: the autouse `no_release_lookup_reaches_github` points `GH_EXECUTABLE` and
  `RELEASES_URL` at nothing, a scenario fakes `gh` on the path or serves the REST answer
  locally, and `update_check.wait_for_lookup` lets it wait for the background lookup.
- **Pull at a root, push below it.** A `get_x()` may only be called from a composition
  root: `dependencies.py` itself, a `__main__`, a FastAPI dependency, the HTTP app's
  lifespan, or a public entry point such as `Project.create`/`get` and
  `Network.solve`. A caller with its own instance goes through a factory holding it —
  `Project.build_factory(warehouse, staging_space)`, which a `Network` read through it
  keeps. Everything deeper takes what it needs as
  constructor arguments, so a test never has to mutate process state.
- **A collaborator is required only when no default could work.** `Runner`'s
  `run_store`, `networks`, `projects`, `executor` and `handover` are required because the
  root derives each from config (`HandoverSpace` needs the storage root, which nothing
  below the root knows). Only `solvers` defaults, because an empty registry is a working one:
  `Runner` then builds its `SolverRegistry` from the store its `HandoverSpace` holds, with
  `SolverDependencies.limits` left `None`.

### Config

- **One JSON document, one top-level key per package.** A package subclasses `Config`
  (tz_ps_models), declares the `key` it is read from, and asks for it by type with
  `get_config(MyConfig)`. Nothing sees the whole file, so **a key no package claims is
  silently ignored**; `extra="forbid"` still catches a misspelt *field*. The composer
  rejects the retired `warehouse` key by name for that reason.
- **Where it comes from:** `TZ_PS_COMPOSER_CONFIG` holds the JSON inline or a path to a
  file, falling back to `~/tz-ps-composer/config.json`, then to each package's defaults,
  and is read once per process. Individual environment variables do not override it, with
  one exception, `TZ_PS_COMPOSER_CHECK_RELEASES` over `updates.check_releases`; a
  deployment ships its own file. `scripts/serve.sh` sets the variable to a
  workspace-local `root_path` when it is unset, so parallel checkouts do not share a
  warehouse; setting it yourself turns that off. `tz-ps-composer serve` and `seed` set
  it for one run when given `--root` or `--port`, laying the flags over
  `~/tz-ps-composer/config.json` when that file exists and using them alone when it
  does not, and refuses the flags when the variable is already set.
- **`telemetry`:** `enabled` defaults to `false`, and `enabled` with no `endpoint` is
  refused, so an endpoint alone sends nothing. An endpoint carrying a user name or
  password is refused; collector credentials go in `OTEL_EXPORTER_OTLP_HEADERS`. The
  document decides endpoint, service name and service version; the SDK's own tuning
  variables stay live (`OTEL_EXPORTER_OTLP_TIMEOUT`, `OTEL_EXPORTER_OTLP_HEADERS`,
  `OTEL_SDK_DISABLED`, batch sizes, the metric export interval), so
  `OTEL_SDK_DISABLED=true` switches telemetry off even when the document enables it.
- **`storage.warehouse_url`:** the database of a `POSTGRESQL` warehouse, which needs it;
  every other kind refuses it, so a misread kind cannot be ignored quietly. It starts
  `postgresql+asyncpg://` and carries no password: the driver reads `PGPASSWORD` or a
  password file, as the telemetry endpoint keeps its credentials out of the document.
  Startup logs it as `StorageConfig.warehouse_location`, which leaves out the query
  string, because a `password` key there reaches the driver too.
- **`storage.git_path`:** the git a `GIT` warehouse runs in place of the one on the
  path; every other kind refuses it. `configure_git` expands a `~` and pins a path with a
  directory part to the process's working directory, since git runs in the repository. Set, it turns off the fall-back to
  `NON_VERSIONED`, and a path that is not a runnable git (`is_git_installed`) is
  `GitNotInstalledError` naming it. The factory hands it to the git adapter through
  `_git.configure_git`, which is process-wide like the cached exec-path binary: the last
  `GIT` warehouse built decides which git every git adapter in the process runs.
- **`storage.postgresql_limits`:** the pool size and the time limits of a `POSTGRESQL`
  warehouse's engine, as one `PostgresqlLimits` group; every other kind refuses it. A key
  left out keeps its default. The factory passes the group to `build_engine`, which takes
  it as a required argument, so no PostgreSQL adapter can build an engine that ignores it.
  Section 11.1 of `docs/specs/2026-10-07-postgresql-warehouse-design.md` gives each
  default and its reason.
- **`http_server.allowed_origins`:** empty by default, and only a non-empty list adds
  CORS middleware. `tz_ps_http.build_app` takes the list as an argument and reads no
  config, because the module-level `app` is built at import, before
  `tz-ps-composer serve` lays its flags over the document. The two `__main__`s pass it,
  so `uvicorn tz_ps_http.app:app` never allows a cross-origin caller.
- **`logging`:** with no `file`, the log goes to `<root>/logs/tz-ps-composer.log` at
  INFO, resolved in the composition root, and `"file": null` turns it off. The image's
  `deploy/config.json` sets `console_level` INFO and a file at
  `/data/logs/tz-ps-composer.log`, so a container logs to its console and to the storage
  mounted at `/data`.
- **Nothing below the composition root reads config.** The root reads it and hands
  values down: `DuckdbLimits` to each warehouse adapter, `SolveLimits` inside
  `SolverDependencies`.
- **The solver log's settings are in `durable`** (`DurableConfig`): `log_head_lines`
  (1,000) and `log_tail_lines` (9,000) reach the run store as one `LogCap`
  (`tz_ps_datawarehouse`), through `DurableConfig.log_cap` and
  `build_run_store(storage, log_cap)`; `log_poll_seconds` (1.0) reaches the solver as
  `SolverDependencies.log_poll_seconds`, because it is fixed at creation as `SolveLimits`
  is. Neither goes on `StorageConfig`, `SolveRequest` or the sink.
- **`http_server.max_import_bytes`** (default 1 GiB, at least 1) is the largest file
  `POST …/networks:import` takes. The route reads it through the FastAPI dependency
  `read_max_import_bytes` and passes it to `NetworkImports.submit` as `max_bytes`;
  `ImportStagingSpace` counts the bytes as it writes them. The
  frontend's `MAX_IMPORT_BYTES` repeats the default, so a raised limit reaches only an
  API client.
- **DuckDB always gets a memory cap.** Left alone its `memory_limit` is about 80% of the
  machine, so a query over a year of hourly results grows until the OS kills the
  process. The warehouse's cap is `StorageConfig.duckdb_memory_limit_bytes`, travelling
  with the temp directory as `DuckdbLimits`, because a cap with nowhere to spill fails
  the query. The solve side's is the `compute` section (`ComputeConfig`, owned by
  `tz_ps_composer`, holding `memory_limit_bytes`; `build_limits(root)` puts the spill
  directory under the storage root). They are two settings because a solve on another
  machine is a second process; `DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES` repeats the
  warehouse's figure rather than importing it, so one can move without the other. Bytes,
  not DuckDB's `"1GB"` spelling, so only the code that opens a connection knows that
  format. **The composition root always gives a solver a `SolveLimits`**; `None` on the
  port is for `Runner`'s default registry and a solver that submits its work to a
  service.
- **`compute.solve_memory_limit_bytes` is the hard limit on how much one solve's process
  may grow.** Left out, `ComputeConfig` sets it to `SOLVE_LIMIT_PER_QUERY_LIMIT` (4) times
  `compute.memory_limit_bytes`, 4 GiB by default; a fixed default would refuse a document
  that raised only the query limit. `ComputeConfig` refuses a value at or below `compute.memory_limit_bytes`,
  because a DuckDB query would then fail on the process's limit before its own limit
  could spill it; the refusal is an `InvalidConfigError`, so the API does not start. The
  limits must fit the machine: `worker_concurrency` times this limit, plus what the API
  uses, stays below the container's limit. The composition root reads it into
  `SolveProcessSettings.memory_limit_bytes`, so the API reads it once at start-up, and
  `tz_ps_runner.memory_limit` applies it in the solve process: `RLIMIT_DATA` on Linux
  and macOS, a Job Object with `JOB_OBJECT_LIMIT_PROCESS_MEMORY` on Windows. **The limit
  is set to what the process holds when it applies, plus the configured limit,** because
  each platform counts something a process already holds a lot of: Linux `VmData` (about
  2 GiB of reserved, never used address space in a solve process on an 8-core machine),
  macOS the whole virtual map (about 420 GiB in a bare Python, and it refuses a lower
  `RLIMIT_DATA` with `EINVAL`), and Windows the commit charge (`PrivateUsage`). The
  macOS size is read with the Mach `task_info`; CI has no macOS leg, so test a change to
  it on a Mac.

### Errors & HTTP

- **Each package raises its own typed errors, never a bare `ValueError`,** so a
  transport can map them. The composer's live in `src/tz_ps_composer/errors.py` and
  subclass `ValueError` via `ComposerError`; `tz_ps_models`' live in
  `libs/tz_ps_models/src/tz_ps_models/errors.py` via `ModelsError`. An exception travels
  with the contract that documents it as raised — `tz_ps_ports` for a plug-in seam,
  `tz_ps_datawarehouse` for a storage contract; otherwise it stays in the library that
  raises it. How to name one is under **Naming → An error type**.
- **Error responses are RFC 9457 problem documents**, served as
  `application/problem+json`. `Problem` in `tz_ps_http/app.py` is the one place that
  builds one, and `_PROBLEM_BY_ERROR` is where an exception type earns a status code.
  - `type` is `/problems/<slug>`, and `slug` is a field on `Problem`, never derived from
    `title`: `type` is what a client matches on, and rewording `title` must not move it.
  - `instance` is `urn:uuid:<uuid>`, the correlation id `CorrelationIdMiddleware` stamps
    on the request. The same id is logged with the failure and recorded in the
    description of any warehouse version the request wrote. `get_correlation_id` raises
    rather than minting one when the middleware did not run, since a fresh id would put a
    different value on the wire from the log. Each handler reads it once and passes it
    to both.
  - The body's `status` equals the HTTP status; a scenario asserts it.
  - An unmapped error returns a fixed detail and logs the real one. `str(exc)` never
    reaches the wire.

  FastAPI's own failures — a body that fails validation, an unrouted path, a method the
  path does not serve — do not pass through `_PROBLEM_BY_ERROR`, so `build_app`
  registers a handler for each. Per-field validation failures go in an `errors`
  extension member, one `FieldError` each; the `Error` schema stays open to extension
  members. A `Problem` adds members with its `members` callable, which is how a
  component attribute the framework refuses reaches that same `errors` shape.
- **A library error a transport cannot map is a 500.** `Network._build_component` turns
  the framework's `pydantic.ValidationError` into `InvalidComponentAttributesError`,
  carrying an `AttributeFailure` per field with no transport prefix. `Framework.get` and
  `is_registered` treat a name that is blank once tidied as unregistered, rather than
  raising `normalise_name`'s bare `ValueError`. **Register specific types in
  `_PROBLEM_BY_ERROR`, never `ValueError` itself:** `ComposerError`, `ModelsError` and
  pydantic's `ValidationError` all descend from it.
- **A body the models accept whose network the framework cannot build is 422
  `invalid-network-values`, and it lists every problem.** `validate_values` runs at save,
  so a well-formed component can still be refused: a wrong value count, a kind the
  framework contradicts, a curve the framework cannot build, or a required reference that
  names nothing. Its `detail` gives the count, and its `errors` member holds one entry per
  problem, located as the problem is. The log line gives every message, through
  `Problem.log_detail`, because `detail` does not. A batch moves each problem of a
  component one of its operations wrote to `operations[n].<attribute>`, the last operation
  that wrote it, and leaves every other problem at its own location. A count refused at
  the add is `ValueCountError`, located as `body.<attribute>`, such as `body.p_max_pu`.
- **A route documents its errors with `build_problem_responses(...)`,** which emits a
  `$ref` into `components/schemas`. FastAPI files a schema there only when a route names
  it as `model`, under the route's own media type, so `build_app` wraps `app.openapi()`
  to add `build_problem_schemas()` itself. Do not inline `Error.model_json_schema()`: its
  `#/$defs/...` references resolve nowhere in an OpenAPI document. The same wrapper drops
  FastAPI's default 422 on an operation whose only parameters are path strings, since it
  can never arrive. The repo-root `contracts/openapi/core-api.yaml` must agree with what
  routes declare **both ways**: a status the app serves and the contract omits is drift
  as much as the reverse.
- **`NetworkNotSolvedError` is a composer error**, mapped to 409 `network-not-solved`. It
  carries the project, the network and the status that stands in place of results; its
  `remedy` is Python-only, so the problem detail reads `summary`.
- **An unreadable warehouse record is `CorruptRecordError`**, mapped to 500
  `stored-network-unreadable`. Both network adapters turn pydantic's `ValidationError`
  from a stored body into it.

### HTTP resources

- **A network is addressed by project and name:** `/projects/{project}/networks/{name}`,
  matching the key the warehouse enforces uniqueness on. There is no uuid. A project is
  created by `POST /projects` before a network can go in it. A version written by a
  request is titled with fixed wording (`create network`, `add generators gas`) and
  describes itself with the request's correlation id.
- **A project or network name must fit in a URL path segment.**
  `validate_addressable_name` (tz_ps_models `types.py`) refuses `/`, `?`, `#`, a control
  character, `.` and `..`; `ProjectModel` and `NetworkModel` apply it, `NamedModel` does
  not. The ASGI path is decoded before routing, so a name holding one of these would be
  created and then never be readable. `tz_ps_http.schemas.AddressableName` restates the
  rule so the failure is a 422 with a field entry, and `routes._build_path`
  percent-encodes every `Location` header, because the rule still admits a space.
  `validate_project_name` (tz_ps_models `project.py`) is the whole rule for a project
  name, and it accepts `""`, the reserved project. `ProjectModel`, the warehouse's
  `validate_renameable` and `tz_ps_http.schemas.ProjectName` call it; do not copy it.
- **A component is addressed as `…/components/{type}/{component_name:path}`.** The name
  is the rest of the path, so an imported PyPSA bus named `north/south` is read with the
  slash left in or percent-encoded, and a component name is not an `AddressableName`.
  Only `.` and `..` cannot be reached, since a client resolves them out of the path, so a
  create refuses them with 422 `component-name-reserved`. Nothing can hang below a
  component's path. The component is matched among its type's components, as the
  listing matches them, so a type stored under another casing is still found.
- **Every component response carries the network's `version_id`, and sets it as the
  `ETag`.** A write answers `ComponentWrite {version_id, component, warnings}`, a read
  `VersionedComponent {version_id, component}`, and the listings carry `version_id`
  beside their items. The bare component is never the body, since the SDK cannot read
  the header. A component body carries no series: an array for any attribute is refused
  with 422 `invalid-component-attributes` at that attribute, before the network is read.
- **A listing that pages takes `PageLimit` and `PageOffset` and answers `total`, `limit`
  and `offset` beside `items`,** as `list_projects`, `list_components` and `list_runs` do:
  `limit` 1 to 200, default 50, and `offset` from 0, each out of range a 422
  `validation-failed`. The contract shares them as `components/parameters/PageLimit` and
  `PageOffset`. A list of one component type is in the stored network's order, by name in
  code-point order (`NetworkModel.components`), because no save keeps insertion order.
  `name_prefix` narrows it before the page is taken, so `total` counts what it kept. It
  ignores case and full- or half-width forms, folding both sides with NFKC and then
  `casefold()` (owner, 2026-10-03), although a component's name is still matched exactly
  when it is addressed. `GET …/components` is not paged.
- **A component is changed with a JSON Merge Patch, `PATCH …/components/{type}/{name}`,
  sent as `application/merge-patch+json`.** A JSON body in any other media type is 415,
  checked by a route dependency so it answers before the body is validated. A body that
  is not JSON is 422 whatever its media type, because FastAPI decodes it before
  dependencies run. An omitted key is carried
  forward and a `null` clears the attribute; a curve is replaced whole, not merged. The
  route splits the patch into `Network.update_component(type, name, set=…, clear=…)`,
  which rebuilds the component through the framework from its write body, carries its
  series and explicit constants across (neither is in that body), and replaces it only
  when the rebuilt one differs. A clear of a field `ParameterType.required` marks is
  refused there. A patch naming an attribute that holds a series is refused, set or
  cleared, because the body a client read showed no series. `component_type` may be sent
  only as the component's own. A patch that changes nothing writes
  nothing and answers 200 with the current version, whatever `If-Match` says. A change is
  titled `update {token} {name}`.
- **A different `name` in the merge patch renames the component.**
  `Network.update_component` passes it to the same path as
  `Network.update_component_name(type, name, new_name)`: the component is rebuilt under the
  new name with its series, put in the old one's place in memory (a saved network lists
  its components by name, so it reads back at its new name's place), and every
  referrer `Network.list_referrers` answers is rewritten in the same version. A name its
  type already holds is `DuplicateComponentError`, 409 `component-exists`; a `null` name is
  422 at `body.name`, and `.` or `..` is 422 `component-name-reserved`. A rename is titled
  `rename {token} {old} to {new}`, with ` and update it` when the patch changed anything
  else. The verb is `update_`, not `rename_`, which the table keeps for a stored record,
  nor `set_`, which writes when the slot is absent. **Assigning `name` on a component a
  `NetworkModel` holds raises `AttachedComponentRenameError`:** the network keys it by
  name, so the old key would go stale. `NetworkModel` marks what it holds
  (`ComponentModel._is_attached`) on every path that adds, replaces or removes one, and a
  `model_copy` is never attached.
- **A component is deleted by `DELETE …/components/{type}/{name}`, answering 200
  `ComponentWrite` with `component: null`.** A delete is titled `delete {token} {name}`.
  A component that is not there is 404 `component-not-found`, not a no-op, because the
  client named it. While a `required` reference of another component names it,
  `Network.validate_no_required_referrers` raises `ComponentHasReferrersError`, 409
  `component-has-referrers`, with one `errors` entry per referrer located as
  `Generator.gas.bus`. An `advisory` referrer does not block it and comes back as a
  warning, as every write's do. The route never searches for referrers itself:
  `Network.list_referrers` does, below the transport.
- **`?cascade=true` deletes the component with everything that requires it.**
  `Network.remove_component_and_dependents` removes the component and the closure over
  `required` references (`tz_ps_models.references.list_dependents`, one pass over the
  network), and keeps every `advisory` referrer, left dangling and warned about. A Line
  whose `type` names a deleted LineType is a dependent even when the catalogue holds that
  name, because the Line would otherwise silently take the catalogue's values. It is one
  version, titled `delete {token} {name} and {n} referrers` (`and 1 referrer` for one),
  or the plain title when nothing required it. `ComponentWrite.removed` lists each component deleted as
  `{type, name}`, `type` the url token, the named one first; every other write answers it
  empty.
- **`GET …/components:referrers?type=&name=` previews a delete.** It is a verb on the
  network, beside `series:index`, because a component name may hold `:` and so
  `…/{component_name}:referrers` is another component's path. It answers
  `ComponentReferrers {version_id, required, cascade, advisory}`, with `type` the url token
  throughout: `required` and `advisory` from `Network.list_referrers`, one entry per
  attribute, and `cascade` from `Network.list_dependents`, which is the list
  `remove_component_and_dependents` removes, so the preview and the delete cannot disagree.
  `advisory` holds every referrer that is not `required`, a reference with no `strength`
  included, since a delete keeps each and leaves it naming nothing. It takes `?version=`
  and answers the version as the `ETag`, as the other reads do; an absent component is 404
  `component-not-found`, an undeclared type 422 `unknown-component-type`, a network whose
  framework is not registered 422 `unknown-framework`, and a missing
  `type` or `name` 422 `validation-failed` at `query.<param>`.
- **A required reference that names nothing is refused at save, in Python as over HTTP.**
  An unrelated edit to a network already holding one is refused too. An `advisory` one is
  saved: `Network.list_unresolved_references` answers it, and every component write lists
  the network's in `ComponentWrite.warnings` as `unresolved-advisory-reference`. Not
  checked: a reference with no `strength` and an empty value. An `also_catalogue` field
  (Line and Transformer `type`) is satisfied by a component of its target type or by a name
  in `Framework.list_standard_types` for that type. Adding a component never checks, so a
  network may be built in any order.
- **A negative capacity is saved and warned about.** A framework lists the attributes that
  state a capacity or a bound on one in `ComponentModel.capacities`; PyPSA's come from the
  registry's `capacities`, as `curves` come from its `curves`: each nominal capacity with
  its `_min`, `_max`, `_set` and `_mod`, and a Carrier's `max_growth`.
  `list_negative_capacities` answers each one set below zero. A component write lists those
  of the components it created or changed (a batch, those it left changed) in
  `ComponentWrite.warnings` as `negative-capacity`, not the network's, so a later save, or
  a write that changes nothing, does not repeat it. `import_pypsa_network` logs the same as
  a `NetworkFileWarning`.
- **Several component edits land as one version through `POST …/components:batch`.**
  `edit_components` takes ordered `{op, type, name, body}` operations, `type` the url
  token and `body` the item route's body (a create's attributes, an update's merge
  patch, none for a delete). It applies them in order to one loaded `Network` through
  the methods the item routes call, then saves once, so the references are checked once
  and a forward reference resolves. The batch's optional `title` and `description` name
  the version. A title sent is used as sent; a blank one, or one with a line break, is 422
  `validation-failed` at `body.title`, since a version keeps only its title's first line.
  Left out, the title is the default `edit {n} components` (`edit 1 component` for one).
  A description left out or blank falls back to the request note. The delete guard runs
  after the last operation, against the end
  state. A delete with `cascade: true` runs `remove_component_and_dependents` at its point
  in the order, so a referrer an earlier operation moved away is kept and a later operation
  naming a component it took is 404; `cascade` on a create or update is 422
  `validation-failed`. The default title counts operations, not the components a cascade
  took. `ComponentBatchWrite.removed` lists every component deleted, plain deletes
  included, in operation order with each cascade after its target, as the item route
  lists them. When an operation or the guard refuses and a sent `If-Match` is stale, the
  answer is 412, not the refusal: the client re-reads first. The body checks that run
  before the network is read, and the reference check at save, answer 422 whatever
  `If-Match` says. A batch that changes nothing still answers 200 whatever `If-Match`
  says. An item route's error becomes
  `BatchRefusedError`, which `app.py` reports as the cause's own problem with `detail`
  prefixed `operations[n]: ` and each `body.` location moved to `operations[n].`; an
  error with no `errors` member gets one at the field `_FIELD_BY_ERROR` names. A required
  reference left dangling is located at the operation that last wrote its holder. A
  batch that changes nothing writes nothing, as a no-op patch does; "nothing" is judged
  on the end state against the components as loaded, so operations that undo each other
  write nothing. **Never save inside
  an operation:** the single save is what makes it all or nothing.
- **A URL addresses the collection in the plural, a body names the type in the
  singular.** The `{type}` segment is the component type's `url_token` (`buses`, the
  registry's `list_name`); a body's
  `component_type` is the class name (`Bus`).
  `/frameworks/{framework}/component-types` publishes both (`url_token`,
  `component_type`) because no one rule turns either into the other. Type
  names match lowercased, so a read resolves its stored spelling case-insensitively and
  puts the declared spelling on the wire. `tz_ps_composer` owns the translation in
  `component_type_spellings.py`. It sits below `tz_ps_http` because the series route needs it too and
  stages below the transport, and it may sit there because it names no framework
  package, only `Framework` in `tz_ps_models`. A `ComponentTypeSpellings` is built at call
  time from one framework's
  `component_types`; **a route holding a network uses that network's framework, never a
  dictionary flattened across all of them** — flattened, a second framework declaring
  the same `url_token` would silently win. The framework description routes are nested
  under one framework for the same reason. **Do not memoise a `ComponentTypeSpellings` on a framework name:** tests register stub
  frameworks against the same registry.
- **A framework read answers an `ETag` and `Cache-Control: no-cache`, and a 304 to a
  current `If-None-Match`.** That covers a framework's component types and its standard
  types (`…/component-types/{type}/standard-types`, the catalogue `list_standard_types`
  answers, by name) too. The tag of one framework's read, and of each of its
  component-type reads, is `Framework.revision` quoted, a digest of everything the
  framework describes, the catalogue included, so it moves whenever a body served from it
  would. The headers are written by hand in `routes.py`, and the contract states them
  per response.
- **`GET /capabilities` answers what a user can do on this server,** built by
  `dependencies.build_capabilities()` from the warehouse the server opened, never from the
  config: a document can name GIT while the server runs on JSON files. `network_history`
  is `NetworkWarehouse.keeps_history`; its `reason` is `git-not-installed` when the
  composition root fell back (the document names no kind and `is_git_installed()` is
  False), else `configured`. A reason is
  a `CapabilityReason` member, whose value a client matches on. It answers an `ETag`, a
  digest of the body, and `Cache-Control: no-cache`, as a framework read does.
- **`GET /frameworks/{framework}/solve-options` publishes `Framework.solve_options` as the
  framework's solver on this machine can honour them** (`Runner.build_solve_options`), in
  declared order, as `SolveOptionPage`. Its tag digests the framework's `revision` with
  `SolveOptions.revision`, because the solver list is a fact about the machine that
  `revision` does not cover. `POST …/runs` takes an optional `{solve_params}` body;
  `Network.solve` checks non-empty params against the same options before it saves, so a
  refusal stores nothing: `InvalidSolveParamsError`, 422 `invalid-solve-params`, one
  `errors` entry per param located as `body.solve_params.<name>` (a raw solver option as
  `body.solve_params.solver_options.<key>`), in location order. A `null` value is the
  option left unchosen. The run stores the params as sent and every run read answers
  them.
- **`GET /frameworks/{framework}/constraint-vocabulary` publishes
  `Framework.constraint_vocabulary`** (`ConstraintVocabulary`: each quantity's `name`,
  `kind` and `filter_keys`, then every key), for the constraint editor's completions.
  Its tag is the framework's `revision`, which digests the vocabulary and
  `supports_constraints`; the framework body carries `supports_constraints`. The default
  is empty; PyPSA's is `tz_ps_pypsa.constraints.build_constraint_vocabulary()`, read off
  `build_vocabulary()`, so it never offers what a save refuses. Calliope's is
  `tz_ps_calliope.constraints.build_constraint_vocabulary()`: `flow_cap`, `storage_cap`
  (kind `investment`), `flow_out` and `flow_in` (kind `dispatch`), each with the
  registry's dimensions other than `timesteps` as its filter keys (`nodes`, `techs`,
  `carriers`; `storage_cap` takes no `carriers`).
- **A framework or component type missing from a path is 404; one named in a body or a
  filter stays 422.** The framework reads turn `UnknownFrameworkError` into
  `FrameworkNotFoundError` (`framework-not-found`), and every route with a `{type}` path
  segment turns `UnknownComponentTypeError` into `ComponentTypeNotFoundError`
  (`component-type-not-found`), since there the path names the resource being read.
  In a body or a filter it is a parameter of another resource, so `unknown-framework` and
  `unknown-component-type` stay 422.
- **`PATCH .../series` changes a network's per-timestep series, and the verb says so.**
  A series the body does not name is carried forward; `PUT` on a network is a replace, so
  a merge under that verb would give one word two meanings. An empty array or `null`
  removes that series, and nothing else does, so an omitted key never deletes. The body is
  keyed as a run's `outputs` are — url token, then attribute, then component name, then
  the series — so a client round-trips results into inputs with one data structure.
- **A write takes an optional `If-Match`, and a network read or write answers an `ETag`.**
  Both carry the network's `version_id` as one strong entity-tag, `"<version_id>"`; a
  client takes it from the body's `version_id`, since the SDK cannot read headers. A route
  takes `if_match: IfMatch = None`, passes it down as `expected_version_id`, and wraps the
  write in `_validate_if_match(if_match)`, which turns the `VersionConflictError` of a
  guarded write into `PreconditionFailedError` (412 `precondition-failed`). An unguarded
  write that loses a race stays 409 `version-conflict`. `ENTITY_TAG_PATTERN` refuses a
  weak tag, a list, `*` and a tag starting with `@` with 422. **The guard is the
  warehouse's, never the route's:** `NetworkWarehouse.update(expected_version_id=...)`
  compares under the same lock or ref transaction as the write. A project or network
  `DELETE` takes no `If-Match`, because its storage takes no guard. A component
  `DELETE` is a network update, so it takes one as every other component write does.
  `POST …/runs` takes one too, and writes no version, so the route compares it with the
  version it loaded (`_refuse_a_stale_if_match`) and queues nothing on a 412. That is
  enough because the run's `NetworkRef` names the loaded version: a save landing after
  the check cannot change what the run solves. Left out, the run solves the version
  current when the request is read.
- **`POST …/networks/{name}:copy` writes one version of a network as the first version of
  a new one,** in the source's project unless the body's `project` names another
  (`_unassigned` included), at the current version unless `version_id` names another.
  `Project.copy_network` loads that version with `get_version`, clears its results, sets
  the new name and project on the model and `add`s it, so every number is read and
  written, and `add` refuses a name the destination holds (409 `network-exists`) and a
  missing destination (404 `project-not-found`). It answers 201 `Network` with a
  `Location`, as `create_network` does, and takes no `If-Match`, since the source is not
  written. The first version is titled `Copy of <network> v<n>` unless a `title` is sent,
  under the batch's title rules, and a description left out or blank is the request note.
  The verb follows `{name}` in the same segment, unlike `timesteps:slice`, and a network
  name may hold `:`: Starlette's `[^/]+` backtracks to the last `:copy`, so
  `a:copy:copy` copies `a:copy`. A `GET` of a network named `x:copy` still reaches it,
  because only a `POST` is routed here. On a file-backed warehouse only the current
  version can be copied; an older id is 404 `version-not-found`.
- **A network's description is a field of `NetworkModel`, so a change saves a version.**
  `PATCH …/networks/{name}` takes `{"description": …}` alone and titles its version
  `change description`. It compares against `get_network_record` first, and a
  description already held writes nothing and answers 200 with the current version,
  whatever `If-Match` says, since there is no write to guard. `Network.description`'s
  setter drops the results, as any edit does. `NetworkRecord.description` is read off
  the stored document, so a listing and a `GET` report it without loading the model.
- **A network body counts its components per type, by url token, without loading the
  model.** `NetworkRecord.component_counts` is read off the stored document and keyed by
  `component_type` as stored, since the warehouse knows no framework; the route maps it
  with `ComponentTypeSpellings.count_by_url_token`, which folds the casings of one
  declared type together and leaves out a type the framework does not declare, or every
  type when the framework is not registered. A type held by no component is absent.
- **`update_network_series` reads its body as bytes and never parses it.** FastAPI would
  make a Python float for each number, which is the cost this route exists to avoid, so
  the route hands the bytes to `Project.write_series` and DuckDB reads them. It is
  `async def` to await the body; the warehouse write blocks, so it goes through
  `asyncio.to_thread`.
- **A network takes `timesteps` when a client creates it**, and `NetworkRecord` reports
  them back. Without them no network created over HTTP has a time axis, every written
  series fails the length check, and the route cannot be used. The labels are checked for
  uniqueness in `schemas.NetworkCreate`, counted in one pass, so a repeat arrives as a 422
  with a field entry rather than a bare `ValueError` from inside a model the route has
  already called.
- **`PUT …/networks/{name}/timesteps` replaces the axis while the network holds no input
  series,** with the labels checked as on create, and answers `NetworkVersion` titled
  `replace timesteps`, taking `If-Match`. `Project.update_timesteps` decides from
  `get_series_index`, so a refusal loads no number. The axis already held writes nothing,
  whatever `If-Match` says. While any input series is held, every change is
  `TimestepsHaveSeriesError`, 409 `timesteps-have-series`, a subset included: the slice is
  its own operation. `errors` names the first `SERIES_IN_THE_WAY_LISTED` (20) as
  `Load.demand.p_set` and `detail` counts them all; a stale `If-Match` is 412 before the
  series are checked, because `update_timesteps` compares it with the version the index
  read. An output does not count (`NetworkModel.list_input_series` skips one), so a network
  solved with no axis can still take one. **The `Network.timesteps` setter keeps the same
  rule,** deciding on `normalise_timesteps`' answer before it writes, so a refusal changes
  nothing; a change it allows drops the results.
- **`POST …/networks/{name}/timesteps:slice` keeps the timesteps `{keep}` names and cuts
  every series to them,** in one version titled `slice timesteps` that holds no results,
  answering `NetworkVersion` and taking `If-Match`. A label not on the axis or out of axis
  order is `TimestepsSliceRefusedError`, which `app.py` reports as 422 `validation-failed`
  at `body.keep.<n>`; a repeated label and an empty `keep` are refused by the schema at
  `body.keep`. A stale `If-Match` is 412 before the labels are checked, as on the
  replace. Keeping every label writes nothing, whatever `If-Match` says.
  `Project.slice_timesteps` maps labels to indexes off the record and writes a
  `TimestepsChange` guarded on the version it read, so a concurrent change is 409
  `version-conflict` rather than a cut at the wrong positions.
  A network holding no series goes the same way. `Network.slice_timesteps` is the
  in-memory twin, and makes a Python float per number.
- **`PUT …/networks/{name}/constraints` replaces a network's custom constraints,** as
  `PUT …/timesteps` replaces its axis: one version titled `replace constraints`, taking
  `If-Match`, answering `NetworkVersion`, the list already held writing nothing whatever
  `If-Match` says, and a stale `If-Match` 412 before the list is checked.
  **No series is read or written:** `Project.update_constraints` checks a model built from
  the stored document by `parse_network_without_series` (components and static values,
  no per-timestep series) and writes a `ConstraintsChange` guarded on the version it read,
  so a concurrent change is 409 `version-conflict`.
  `NetworkModel.constraints` is a tuple of `CustomConstraint {name, expression,
  description}` in the modeller's order; a name held twice, compared ignoring case as
  network names are, is refused by the model and, first, by `schemas.NetworkConstraints`
  at `body.constraints`. `POST …/networks` takes the same optional `constraints` list and
  checks it as the replace does before anything is created. `NetworkRecord` reads them
  off the stored document, so the network body and compare (by name) build no model.
  **The check is `NetworkModel.validate_constraints`,** which `Network.validate` runs at
  every save and solve and `Project.update_constraints` runs before it writes: a
  framework whose `supports_constraints` is False refuses any (422
  `constraints-not-supported`), and otherwise `Framework.check_constraints` answers every
  problem as a `ConstraintProblem {index, name, message, position}`, raised as
  `InvalidConstraintsError` (422 `invalid-constraints`, each entry located
  `body.constraints.<n>.expression` with its `position`). The default `check_constraints`
  parses each expression with `tz_ps_constraints`; a framework adds its own name and
  filter checks on top. A framework that is not registered gets the parse alone.
  **A save refuses only a problem of `ProblemSeverity.ERROR`;** a `WARNING`, such as a
  filter that matches no component, is kept, since filters are evaluated at solve.
- **`POST …/networks/{name}/constraints:check` checks a list against the current version
  and writes nothing.** It takes the PUT's body and answers `ConstraintCheck`, one
  `CheckedConstraint {name, problems, quantities}` per constraint sent: every problem with
  its `severity` and `position`, and for each quantity, in the order written, how many
  components it matches as `variables` and `constants`
  (`Framework.count_constraint_matches`, empty while the constraint holds an error).
  `Project.check_constraints` calls `NetworkModel.check_constraints` on the same
  series-less model, read off `get_document`, so the editor's check as the user types reads
  no partition; it shares the save's check, so a framework's `check_constraints` and
  `count_constraint_matches` must read no series. PyPSA's vocabulary is
  `tz_ps_pypsa.constraints`: `build_vocabulary` takes each type's `p_nom`, `s_nom` or
  `e_nom` that the registry declares with its `_extendable` switch, then the listed dispatch quantities and `Load.p_set`; filter keys are `name`,
  `carrier` where the type declares it, and `bus`, which reads `bus0` on a type with no
  `bus`; such a two-ended type (Line, Link, Transformer, Process) also takes `bus0` and
  `bus1`. `select_matches` resolves one quantity over `(name, values)` pairs, a dict or a
  PyPSA static-frame row, so a solve resolves it as the check does. Both pass the rows
  through `iterate_active_components` first, so an inactive component is neither counted
  nor matched by a filter. Calliope's `list_variable_entries` gives each index of a
  variable from how Composer places techs (a TechNode, or a transmission Tech at both
  ends of its link, with the carriers its `carrier_in`/`carrier_out` flags name), and its
  counts are the components holding an index a quantity matches, with no constants.
  **The counts come from Composer's placement, not from Calliope's maths,** so a
  `Global.math` that changes a variable's `where` is not reflected in them: a check can
  count an index the solve never builds, or miss one it does.
- **Results stop at an axis change and at a restore.** `Project.get_results(name)` with
  neither `run_id` nor `parent_version_id` raises `NetworkNotSolvedError`, and
  `has_results(name)` answers `False`, when the latest succeeded version holds other
  timesteps than the current version, or when a version marked `restored_from` lies between them, so
  `GET …/results` answers 409 after a slice or a restore until the network is solved
  again, however it was edited since; `?version=` still reads the earlier results. "Between"
  is the walk from current back to the nearest version the solve derives from (the solve
  itself, or where their branches meet), so a restore a later solve built on does not
  count, even once that solve is overtaken. A narrowed read is unchanged.
- **`GET …/series` reads a network's input series in the shape `PATCH` takes,** with
  `timesteps` and `version_id` beside them and the version as the `ETag`. No component body
  carries one. `?type=&attribute=&component=` narrow it, each repeatable, ANDed; a `type`
  the framework does not declare is 422 `unknown-component-type`, and a component or
  attribute nothing names narrows to nothing. `?offset=&limit=` take a window of the
  timesteps by index, as a Python slice of `timesteps` would, and cut every series to it.
  `?version=` reads another version. No output a solve wrote is included.
- **The series read streams and makes no Python float per number.**
  `Project.read_series` has the warehouse copy the version's input series into a staged
  parquet object (`NetworkWarehouse.write_input_series`, inline and parquet alike), then
  `NetworkSeriesRead.iterate_json` has DuckDB render each series as JSON text, one row per
  series, and Python only nests the rows. Everything that can refuse, the query included,
  runs before the first byte, so the route answers a problem document rather than a broken
  stream. A failure while a later series is read comes after the 200 has gone, so it ends
  the stream early: the client gets a body cut short, and `app.py`'s catch-all handler logs
  it as `internal-error` with the request's correlation id.
  `tests/test_series_read_memory.py` fails if the peak grows with the count of numbers. The
  staged object is discarded when the stream ends, and by the response's background task
  for a stream that never started.
- **`GET …/series:index` lists which input series a network holds and how long each
  is,** keyed as the read keys them with the count in place of the values, narrowed and
  versioned as the read is, with the version as the `ETag`. `Project.get_series_index`
  answers a `SeriesIndex` from `NetworkWarehouse.get_series_index`, which reads the
  stored document's `form`, `length` and inline `values` tags alone: **an implementer
  must not extract a series or decode a partition to answer it.**
  `tests/test_series_index.py` refuses `duckdb.connect`, `StoredSeries.read` and
  `_git.extract_series` while it lists.
- **`GET …/versions:compare?from=&to=` compares two versions off their stored documents.**
  `Project.compare_versions` reads each with `NetworkWarehouse.get_document` and strips
  outputs with `document_without_results`, so neither version's model is built and no
  partition is read; `tests/test_version_comparison.py` refuses both. Components match by
  url token (a stored casing folded through `ComponentTypeSpellings`) and name, so a
  rename is one removed and one added. Each version is read through its own framework,
  since a save may change it, and a type that framework does not declare is left out, as
  the series index leaves it. A changed field takes the union of both bodies' keys and
  compares JSON text, never `==` (`1` is not `true`), with an unset field `null`. A
  constant or curve held as a parameter is a field value, a curve as `{x: y}` as a read
  shows it. Series compare by identity and length only. An id the network does not hold
  is 404 `version-not-found`, so a file-backed warehouse resolves only its current one.
- **`POST …/versions/{version_id}:restore` saves an old version's content on top of the
  current one.** `Project.restore_version` loads that version's model, drops its results
  with `clear_results`, and writes it with `parent_version_id=VersionId.LATEST`, so the
  new version is a child of the current one whichever branch the old one is on. **Never
  save the loaded `Network` instead:** it carries the old version as its own, so the save
  would branch off it, numbered beside the versions that followed. The new version reports
  `not_run` and carries `restored_from`, passed to `NetworkWarehouse.update`, so an
  unversioned `GET …/results` answers 409 until a later solve succeeds (above). It takes
  `If-Match` as every write does, and answers 200 `NetworkVersion` with the ETag.
  Restoring the current version writes nothing and answers it, whatever `If-Match` says,
  as a no-op patch does. The optional body's `title` follows the batch's rules
  (`VersionTitle`); left out it is `Restore v<number>: <title>`, built in the composer, and
  a description left out or blank is the request note. Every number is read and written
  again, so a restore costs what a save of the network costs. An id the network does not
  hold is 404 `version-not-found`.
- **One series is addressed as `…/series/{type}/{attribute}/{component_name:name_path}`,**
  the component name last for the reason a component's is, so an attribute holding
  brackets and a name holding `@` or `/` are both reachable. `GET` answers
  `NetworkSeriesItem {version_id, timesteps, values}`, versioned and windowed as the
  collection read is. `PUT` takes `{"values": [...]}` as bytes and `write_series` stages it
  as the patch naming that one series (`item=SeriesItem(...)`), so it is checked by the
  same statement; an empty `values` is refused, because removing is `DELETE`'s. `DELETE`
  writes the removal and leaves the attribute unset. Both writes answer `NetworkVersion`,
  take `If-Match`, and save a version even when nothing changed. A url token the framework
  does not declare is 404 `component-type-not-found`; an absent component is 404
  `component-not-found` and an absent series 404 `series-not-found`. **Whether a series is
  held is read off the index, never by loading the network:** only an absence, or a `PUT`
  the warehouse refused, loads it, to tell a missing component from a missing series.
- **Every series write takes an optional `title` and `description` in the query**
  (`PATCH …/series`, and an item's `PUT` and `DELETE`), so a client can record how a
  series was made. The title follows the batch's rules (`VersionTitle`, 422 at
  `query.title`); left out it is the server's, `update series`, `update series <url
  token> <component> <attribute>` or `delete series …`, and a description left out or
  blank is the request note. **They stay out of the body:** the route never parses it,
  and a patch's top-level keys are url tokens, so a `title` member would read as one.
- **Every output series is aligned to `snapshots`, and a constant output is one
  number.** `results.py` projects a `RunResult`'s result parameters into `OutputSeries`
  values and nests them into the wire mapping once, at the boundary. A `CONSTANT`
  parameter, such as `p_nom_opt`, goes on the wire as its number, never repeated to the
  snapshot count, so a client tells a constant from a series by its JSON type. Only fields both `is_output_field` and series-capable are reported. A
  non-finite value is left out, checked with `math.isfinite` as well as by its sentinel
  string, because the sentinel is another package's guarantee. Component types are read
  through the framework the `RunResult` names, so a deployment no longer registering it
  still reports the objective and snapshots. The outputs mapping is keyed by url token.
- **`GET /runs/{id}/log` pages by a cursor, not an offset.** `after` (from 0) is the `seq`
  of the last line read and answers the first `limit` lines past it; with no `after` it
  answers the last `limit` lines. `limit` is 1 to 10,000, default 1,000, not `PageLimit`:
  10,000 is the default cap of one attempt, so a download takes about one read. The
  `RunLogPage` answers `lines`, `next_after` (the last line's `seq`, else the `after`
  sent, else `null`), `complete` (the run has ended and the page reaches its last line,
  so a full page read from a cursor is never complete) and `attempt` (`{job_id,
  attempt}`, or `null` before the first line). A client that sees `attempt` change drops
  the lines it read. **The route reads the run's status before the log**, because an
  attempt writes its last line before it ends; read after, a line could slip between.
  The route calls `runner.runs.read_log` directly. The line's wire schema is the domain
  `RunLogLine`, so a change to that model changes the body. An unknown
  run is 404 `run-not-found`.
- **`POST /projects/{project}/networks:import` takes a network file as a job and answers
  202 `NetworkImport` with a `Location` of `/api/imports/{id}`.** The body is
  `multipart/form-data` with one file part, `file`, which must carry a `filename`; any
  other part is skipped. `name`, `framework`, `title` and `description` travel in the
  query, and a description left out or blank is the request note. Before a byte is
  staged, `NetworkImports.submit` refuses an unregistered framework or one with no file
  reader (422 `unknown-framework`), a missing project (404 `project-not-found`) and a name
  the project holds (409 `network-exists`). A file over `max_import_bytes` is 413
  `file-too-large` and leaves nothing staged; a body that is not a form is 415
  `unsupported-media-type`; a missing `file` part is 422 at `body.file`. A file the
  framework cannot read is not refused here: the import fails in the job.
  - **The route parses the form itself** (`tz_ps_http.multipart.open_file_part`, over
    `python_multipart.MultipartParser`) rather than through `UploadFile`.
    Starlette's parser spools the whole file to the system temp directory before
    the route runs, so the size limit could not stop it and the file would land outside
    the storage root. `open_file_part` reads the body up to the file part's headers, so
    the project, name and framework are checked after those headers arrive, and the limit
    counts the file's bytes, not `Content-Length`. The request body is declared by hand
    in `openapi_extra`, as `update_network_series`' is.
  - **`GET /imports/{id}`** answers the record: `status` (`queued`, `running`,
    `succeeded`, `failed`), the request's fields, `submitted_at`, `started_at`,
    `finished_at`, `error`, `failure_reason`, `load_failure_reason`, `warnings` (always a
    list) and `network`. `network` is the `Network` at the version the import wrote, and
    `null` until it succeeds, or once that version or network is renamed or deleted. An
    unknown id is 404 `import-not-found`.

### Domain model

- **A closed set of values is a `StrEnum`, not a `Literal`:** `WarehouseKind`,
  `RunStatus`, `ValueType`. Callers compare with `is` against a member. Members spell
  their value out; `auto()` would lowercase the name. `Literal[...]` is for
  discriminators (`component_type`) and type aliases (`ExtendedFloat`).
- **An identifier is a plain `str`, not a `NewType`.** A parameter named `run_id` says
  which id it is. `VersionId` is a `str` subclass, because it carries the `LATEST`
  sentinel; pydantic sees it as a plain string through its
  `__get_pydantic_core_schema__` hook.
- **An object store key is `ObjectKey`, a `str` subclass in `tz_ps_models`** (which
  never uses it itself, the position `SERIES_COLUMNS` holds). A `str` subclass writes to
  JSON as a plain string and survives a DBOS checkpoint; a one-field dataclass would
  write `{"value": "a/b"}`. It needs `__get_pydantic_core_schema__` or pydantic builds no
  schema. Its constructor refuses, with `InvalidObjectKeyError`: an empty key, a leading
  or trailing `/`, a backslash, a colon (`C:/x` and `C:x` make a join discard the store
  root on Windows), a `.` or `..` segment, and an empty segment. Never use a `Path` or a
  plain `str` where a key belongs.
- **No stored text holds the NUL character, because PostgreSQL cannot store it.**
  `validate_storable_text` / `StorableText` (tz_ps_models) is the one check; the models and
  the HTTP request schemas apply it. The warehouse checks its own text arguments with
  `validate_version_text` and `validate_renameable`, and each series change's attributes.
- **Frozen models:** update with `model_copy(update=...)`, never by rebuilding
  field-by-field, which silently drops fields the call does not name.
- **A model serializes deterministically: equal content gives equal bytes.** A
  network's components serialize in key order and a component's extra fields in name
  order; `indent=2` and a trailing newline make one changed number a one-line diff. The
  sort stays in `tz_ps_models` (`NetworkModel.components`), stated in storage-neutral
  terms; `_git.write_network_tree` documents why git needs it, and
  `TestAVersionIsStoredDeterministically` fails if it goes. `components` is a
  `computed_field`, so moving the sort into a writer would change every HTTP response.
  **Never sort `timesteps` or a series' values:** both are positional, and sorting
  silently re-indexes every series.
- **How a held value is classified lives in `values.py`.** A scalar is metadata; an
  ordered sequence is a series and belongs in a `Parameter`. `ComponentModel` and
  `NetworkModel.metadata` (network-level values a solve produces, such as the objective)
  go through the same door, and both refuse a series in metadata.
- **A parameter is identified by its attribute alone.** Two spellings differing only by
  case are refused rather than one silently winning.
- **An attribute holds one value, of one kind, and a removal leaves it unset.** A series
  is encoded in the component field and a constant or a curve is an explicit `Parameter`,
  but the two are one logical slot: writing either empties the other, and a series holding
  no values clears the slot. A write therefore *replaces* what was there rather than
  covering it, so `remove_parameter` has one answer whatever kind it removed, and a caller
  who wants an earlier value back sets it again or reads an earlier version. Occupy both
  and the attribute holds two parameters with one identity, which saves and then fails to
  load.

  A curve is the exception on the model. `ComponentModel.set_parameter` and assignment
  refuse a series or a constant while the attribute holds a curve, so a caller must
  `remove_parameter` the curve first. A series change through the warehouse needs no such
  step: it replaces whatever the stored document held under that identity.

  There was a second rule here, and it is gone: a series used to remember the scalar it
  displaced and restore it on removal. That made a removal answer two ways, made a held
  model disagree with a reloaded one (the memory was never on the wire), and gave a client
  no way to unset an attribute at all. `_build_document_without_dropped` drops the
  component's own field as well as the parameter, so the stored document cannot carry both
  either.
- **A network check finds every problem, then raises once.**
  `NetworkModel.validate_values()`, which `Network.validate()`, `save` and `solve` call,
  checks each value's kind and count, each curve's rules and each required reference. It
  raises one `InvalidNetworkValuesError` holding every problem in `problems`. A reference
  that names nothing is an `UnresolvedReference`; every other problem is an
  `Inconsistency`. Every problem carries `component_type`, `name` and `attribute` as
  fields, and `location` (`Generator.wind.bus`) and `message`. Read the three fields and
  do not split `location`: a component name may hold a `.`. The problems are sorted by
  component type, name and attribute, and problems at one location keep the order the
  checks ran, so a network gives the same list in memory and after a load. A check that
  others depend on reports alone: a curve on an attribute that takes none runs no other
  curve rule, and a kind the framework contradicts is not counted. The error refuses an
  empty list, and `__reduce__` rebuilds it from the list, because `Exception` rebuilds
  itself from its message. A constant or series that carries x values is a
  `MalformedParameterError`. An advisory reference is not a problem. A parameter attached
  to a component is not checked, because a component cannot see the network's timesteps.
  The keyword form of an add and `ComponentHandle.set` check a count at the call once the
  timesteps are known, and a pandas `Series` must be indexed by those timesteps in order.
- **A framework adds whole-network rules through `Framework.list_network_problems(model)`.**
  It answers `[]` by default, and `validate_values` adds its answer to the same
  `InvalidNetworkValuesError` when the framework is registered. A problem of a component
  as a whole is located at its `name`, which a batch moves to `operations[n].name`. It
  runs in every save and nothing catches what it raises, so an implementer must not
  raise for any network it can describe, whatever value kind a generic component holds.
- **No framework default is resolved or stored.** A component holding nothing, or a
  non-numeric value, for an attribute reads as `None`. `ParameterType.default`
  describes what the framework fills, for a client to show; nothing resolves it into
  a component or stores it.
- **A framework declares series capability with one three-valued `SeriesSupport`.**
  `NONE` refuses a series, `REQUIRED` accepts nothing else, `OPTIONAL` permits either —
  no opinion for `validate_values` to contradict, so `find_declared_kind` answers `None`.
- **Whether an attribute may carry a series a caller writes is
  `is_writable_outside_a_solve`.**
  False for one the framework declares `SeriesSupport.NONE` and for one it declares
  `is_output_field`, since only a solve writes an output. A member of a declared family
  answers as its base, through `ComponentType.find_parameter_type`: `efficiency2` as
  `efficiency`, `bus2` as `bus1` (refused), `p2` as `p1` (refused). True where the
  framework declares nothing at all, so a misspelt attribute is stored rather than
  refused. The attribute is matched exactly and the component type case-insensitively.
- **A component cannot reach its framework.** `get_series_fields` and
  `find_declared_kind` live in `framework.py` and take the framework name;
  `set_parameter` takes an optional `capable` set so a caller that already resolved
  capability can hand it in.
- **A component handle edits the object the network holds, and refuses once it is
  gone.** `Network.get_component_handle` returns a `ComponentHandle` holding the network
  and the component it found. Every member first checks with `is` that the network still
  holds that object. A handle to a removed or replaced component raises
  `ComponentNotFoundError` rather than editing the new one. An edit tries every attribute
  on a `model_copy` first. When any is refused, it raises one `ValueShapeError` naming
  each refusal, and nothing is written. Do not swap the copy in: the identity check would
  then fail. Series and curve writes go through `Network.set_parameter`.
- **A boolean in an `INT` or `FLOAT` attribute is refused for every Python caller.**
  Pydantic reads `True` as `1.0`. `numeric_attributes.py` checks around
  `Network.add_component`, `add_or_replace_component`, `update_component`, and the
  handle's `set` and `set_curve`, and lists the booleans after the framework's own failures
  in one error. Each of these builds first and writes after the check, so a refused call
  changes nothing. The component routes check the whole body as well, because a refused
  build of the values never reaches a curve's breakpoints.
- **A piecewise linear curve is a third `ValueKind`, written through `set_curve`.**
  `get_component_handle("Link", "ccgt").set_curve(efficiency={0.0: 0.0, 1.0: 0.6})`
  stores a `Parameter` with `ValueKind.CURVE`, `x_values` and `values`, and clears the
  field. The keyword form of `add_component`, `add_or_replace_component` and the
  handle's `set` refuse a mapping with `ValueShapeError` naming `set_curve`. A curve
  shares the explicit-parameter slot with a constant. `find_value` answers `None` for
  one; `ComponentHandle.find_curve` reads it. Which attributes accept a
  curve comes from the registry's `curves` block, never the type token (`capital_cost`
  takes a curve while typed `float`), read through `curve_fields` / `can_hold_curve`,
  which a multi-port model overrides. `ParameterType.curve` describes the same capability
  for a client, with the axis `x` its breakpoints measure; no write path reads it.
  `validate_values` checks a curve by its own rules, not by kind: `SeriesSupport.NONE`
  resolves to `CONSTANT`, which would refuse every curve. See
  `docs/specs/2026-09-11-piecewise-curves-design.md`.
- **What counts as an output is asked of the `ComponentType`, in one place.**
  `is_output_attribute` answers whether `find_parameter_type` finds an `is_output_field`,
  so a member of an output family (a three-port link's `p2`, as `p1`) is one. It takes an
  attribute name, because a stored result has no component object to read names off.
- **Editing the inputs drops the results.** `NetworkModel.clear_results` runs on every
  edit the network owns, so a model can never claim results for inputs it no longer
  has. A framework this deployment does not register cannot say what an output is, so
  an edit leaves the values alone. `clear_results` returns early when the status reads
  `not_run` and the metadata is empty, so **every route that brings an output in drops
  it itself**: `add_or_replace` (through `clear_results_including`), `set_components`,
  the model validator, and `clear_results_including` for a caller editing a held
  component in place. Never add a route without the same drop. A constant on an output
  is not refused by shape, so a shape check is not enough. `ComponentModel.drop_outputs`
  covers both places a component keeps a value: a parameter (`remove_parameter`) and a
  pydantic extra (`delattr`). `document_without_results` sits beside `clear_results` in
  `network.py` and applies the same rule to a JSON document; keep them in one file.
- **A network carries the status of the solve that made it.** `NetworkStatus` —
  `NOT_RUN`, `SUCCEEDED`, `FAILED`, `INVALID`, `INFEASIBLE` — is its own `StrEnum`, not
  `JobStatus` or the HTTP `RunStatus`. A network stored before the field reads back as
  `NOT_RUN`.
- **What a value names is read from `FieldReference`, the one declaration.**
  `ComponentType.find_reference(attribute)` answers a declared field's reference, or, for
  an attribute a family's `pattern` matches in full (`bus2`), the family's.
  `tz_ps_models.references` holds the searches over it:
  `list_incoming_references` for a type (the framework route's `referenced_by`),
  `list_referrers` for one component of a network, and `list_dependents` for what a
  cascade delete removes. A `type_from_field` reference (a
  Shape's `idx`) names a component of the type its other field holds, so at type level it
  is listed for every type. An `attribute` reference names no component and is skipped.
- **Looking a component up by its class:** `network.find_component(Bus, "b1")` and
  `network.list_components(Bus)` overload the string forms and return the
  concrete class. They match on `isinstance`, so a component stored as a plain
  `ComponentModel` is invisible to them, and `remove_component` /
  `remove_component_if_present` treat it as absent. The class is validated against the
  network's framework, so an undeclared type raises `ValueError`. Every variant names
  its first parameter `component_type`; where arity differs they are separate methods
  (`NetworkModel.find_component(key)`, `find_component_of_class(component_class, name)`),
  except `add_component`, `add_or_replace_component`, `remove_component` and
  `remove_component_if_present`. Each of those is one method with two overloads, taking
  `(component_type, name, /)` or a built component, and the model form refuses any keyword.
  The class is not constrained at type-check time, because no package may import both
  `Network` and a framework.

### The component registry

- **A new registry `type` or `status` token gets its own `FieldType` or `Status`
  member, never mapped onto an existing one.** `vocabulary.py` is the single place a
  raw row becomes typed; where two tokens mean the same thing, `SERIES_CAPABLE_TYPES`
  says so once.
- **What a field names is a hand-kept table, because the registry declares no
  references.** `FIELD_REFERENCES` and `PORT_FAMILY_REFERENCES` in
  `generate_pydantic_models.py` fill `ParameterType.references` and
  `PortFamily.references`; a key naming a component type wins over one that does not.
  `tests/test_generate_pydantic_models.py` fails when an input string field named
  `bus<n>` or `carrier`, or the `bus` port family, has no entry, so a registry bump adding
  one stops until it is named. `strength` decides what a save does with a reference
  that names nothing. `referenced_by` on the type description is worked out per request.
- **Which fields a client shows by default is a hand-kept overlay too,**
  `registry/default_fields.py`, because the registry does not say. `DEFAULT_INPUTS` and
  `DEFAULT_OUTPUTS` list each type's fields in rank order, inputs and outputs apart;
  `find_default_rank` reads them and the generator writes the rank into
  `ParameterType.default_rank`, so a change to a list needs `make models`.
  `libs/tz_ps_pypsa/tests/test_default_fields.py` fails when a listed name is not a field
  the registry declares for its type, so a registry bump that drops one stops until the
  list is fixed. A framework may rank no field.
- **A registry bump may loosen what an attribute accepts, never narrow it.**
  `make registry-narrowing-check` refuses a lost shape, a removed input, one newly
  required with no default, a dropped port-expansion family or standard type, and an
  unrecognised type token. Each makes stored data unreadable; a series on an attribute
  that no longer accepts one is dropped at import with no warning.
- **The Calliope registry is generated from Calliope's built-in maths files**
  (`ci_scripts/generate_calliope_registry.py`, artefact
  `libs/tz_ps_calliope/src/tz_ps_calliope/registry/calliope.gen.json`). It parses them
  with `tz_ps_calliope.math_yaml`, which reads YAML 1.2 as Calliope does, so `1e6` is a
  float; never parse Calliope maths with plain `yaml.safe_load`. A parameter is
  series-capable when it has a `resample_method` and an expression indexed over
  `timesteps` names it. The generator imports `tz_ps_calliope`, so its CI job syncs the
  workspace first. Its skew check compares the artefact with the `calliope==` pin in
  `libs/tz_ps_solver_calliope/pyproject.toml`, the Calliope the solver runs. Calliope's
  packages are in `_NOT_RELEASED` in `generate_release_manifest.py`, so the published
  wheel holds none of them.
- **When a registry description changes, check whether the code changed too.** The
  checks compare type, status and default only. PyPSA's `fix(docs):` usually means the
  old description was wrong rather than the behaviour new.
- **Multi-port components:** PyPSA grows a Link or Process extra ports per network —
  `bus2`, `efficiency2`, `p2` — from a rule in its Python, not a row in
  `component_attrs`. The registry carries the *rule*: a `port_expansion` block naming
  the families, the base attribute each expands from, and whether it is an input.
  `generate_registry.py` declares it (PyPSA's `_coefficient_attr` / `_unsuffixed_attrs`)
  and `tests/test_generate_registry.py` checks it against the installed PyPSA.
  - **Resolve the base at generation time, never in a consumer:** `efficiency2` expands
    from `efficiency` on Link but `rate2` from `rate1` on Process.
  - A multi-port model is emitted with `extra="allow"` plus a validator refusing anything
    outside the declared family, because `extra="forbid"` rejects before any validator
    runs. The validator also runs from `model_copy`, which pydantic does not validate,
    and removes a refused value before raising — left in place it would reach the wire.
    There is no upper bound on the port number.
  - A port attribute is series-capable exactly when its base is:
    `ComponentModel.can_hold_series` is the hook, checked *alongside* a resolved
    `capable` set, which is incomplete for an expandable type, never a denial.
  - **`ComponentType.port_families` describes every family, input and output,** as
    `{name, base, input, pattern}`: a member is a name `pattern` matches in full, and
    is described as its base is, so `bus2` as `bus1` and the solved flow `p2` as the
    output `p1`. Without the output family the solver computes the flow and the API
    drops it. The generator writes each `pattern` as
    `^<name><port_pattern>(?![\s\S])` from the registry's `port_expansion` block; the
    end anchor reads the same in Python and ECMAScript, where Python's `$` would also
    match before a final newline. The generated `_PORT_ATTRIBUTE` validator on each
    multi-port model keeps its own regex.
  - **A refused port attribute reports under its own name.**
    `ComponentModel._raise_attribute_errors` raises through
    `ValidationError.from_exception_data` with one `InitErrorDetails` per attribute
    carrying `loc`, so `invalid-component-attributes` names `body.bus02` and two strays
    are fixed in one round trip. The generated port validator and
    `ComponentModel._validate_metadata` both raise through it, so a value refused for
    the NUL character, a series, a curve or its type names `body.carrier`.
  - **mypy sees a multi-port model through a generated constructor stub.** The
    generator writes an `__init__` under `if TYPE_CHECKING:` naming every declared
    field, then `**kwargs: Any`, so `Link(..., bus2="c")` type-checks with no ignore.
    **Keep it under `TYPE_CHECKING`:** a real `__init__` makes pydantic treat the class
    as having a custom constructor. The cost: on Link and Process, mypy accepts a
    misspelt keyword, and only the runtime validator refuses it. A base field of
    `ComponentModel` reaches the stub through `_INHERITED_FIELD_ANNOTATIONS`, and
    generation fails until a new one is named there. See
    `docs/specs/2026-09-29-typed-expanded-ports-design.md`.
- **Calliope** (`tz_ps_calliope`) builds four types, `Global`, `Node`, `Tech` and
  `TechNode`, and their pydantic classes from the registry at runtime; nothing is
  generated. See `docs/specs/2026-10-01-calliope-framework-design.md`.
  - **A value Calliope indexes is one attribute named `family[dimension=label,...]`**,
    such as `cost_flow_cap[carriers=power,costs=monetary]`. The dimensions are written in
    one canonical order (`attribute_names.sort_dimensions`: the base maths' order, then
    alphabetical), so one value has one spelling. A label holds no `[`, `]`, `,`, `=` or
    whitespace. Build a name with `build_attribute_name`, never by hand.
  - **Every input is declared on all four types** except `base_tech`, carriers and links
    (`Tech` only), `latitude` and `longitude` (`Node` only) and the inputs Calliope works
    out itself (on none). `UNNAMEABLE_DIMENSIONS` says which dimensions a type may not
    name, because the component already is that node or tech.
  - **The component checks run when a component is written**, in the class's validator: a
    value's kind, a series only where the base takes one, the name's grammar, family
    and order, scalars only in `unmapped`. Each refusal is 422
    `invalid-component-attributes` naming the attribute.
  - **The whole-network checks run in `validate()`, and so at every save and solve**, through
    `CalliopeFramework.list_network_problems` (`rules.py`): at most one `Global`, named `global`;
    a `TechNode` named `{tech}@{node}` and not of a transmission tech; links
    set on a transmission tech alone, to two different nodes, and no `Tech` input naming
    `nodes`; the shape of `Global.math` and only declared dimensions; one set
    of dimensions per family per tech; one level per family. A problem about
    a component as a whole is located at its `name`. The rules read every value as held,
    because a component that failed to build its class can hold any kind, and they must
    not raise.
  - **Renaming a `Tech` or `Node` does not rename its `TechNode`s.** The references
    follow, the name does not, and the `TechNode` naming check refuses the save; rename both in one
    `components:batch`.
  - **A file becomes a network in two steps.** `tz_ps_reader_calliope` reads a NetCDF
    file with xarray, no Calliope, into a `ReadModel`, refusing what Composer cannot
    represent with `NetworkLoadError` naming why. `CalliopeFramework.import_network`
    then trusts it: a value over nodes and techs goes on the `Tech` when every active
    node holds it exactly equal, otherwise on each `TechNode`. Every explicit value is
    kept, including one equal to the default, because custom maths can change a default.
    The reader warns, by logging with `NetworkFileWarning.build_log_extra`, about two
    things it can carry over: a file written by another Calliope version than the
    registry's (located at `Global.global.calliope_version`, naming both versions), and
    an input that neither Calliope nor the model's custom maths declares (kept in
    `unmapped`, located at its component and attribute). An undeclared input that
    varies over timesteps cannot go in `unmapped`, so it is left out with a
    `value_left_out` warning. It still refuses a bad label, a mode other than `base`,
    time clustering or resampling, and a custom input that varies over timesteps.
    The reader also refuses a file whose tech and node pairs compose to one `TechNode` name
    (tech `a@b` at node `c` and tech `a` at node `b@c` both give `a@b@c`), naming both pairs.
  - **A `model.yaml` is read by Calliope itself** (`_model_yaml.py`, the one reader module
    import-linter lets import `calliope`, behind the `yaml` extra), because only Calliope
    resolves its `import` list, templates, data tables on disk and `math_paths`. Its
    inputs and attributes then go through the same checks and `ReadModel` builder as a
    NetCDF file (`_read_model.py`). No scenario or override is applied, and Calliope reads
    every file the definition names, so load only a `model.yaml` you trust.
    An HTTP upload is never read as one: staging names every upload `<id>.nc`, and
    `NetworkImports.submit` refuses a file name ending `.yaml` or `.yml` before a byte is
    staged (`UnsupportedImportFileError`, 415 `unsupported-media-type`).
  - **`export.build_model_definition` resolves inheritance itself**, so no two data
    tables set one Calliope coordinate and table order cannot undo a node override. It
    writes no file: `math_files` carries each custom maths file for the solver to write.
    Calliope resolves `math_paths` against `definition_path` itself unless that path is
    an existing file, so pass the directory the files are in.
  - **`tz_ps_solver_calliope` runs the whole-network checks again before it builds anything**, because
    a handover may come from a client that never called `validate()`. It places each
    result by its dimensions: over `nodes` on the `Node`, over `techs` on the `Tech`, over
    both on the `TechNode`, or on a transmission `Tech` with `nodes=` in the name, and
    over neither in the solved version's `metadata`, a non-finite value as its sentinel.
    A result goes only on a component the network holds, and only when the registry
    declares it an output. Calliope is imported inside the solve, so the entry point loads
    and `is_provisioned()` answers `False` on a host without it.

### Storage: shape of the contracts

- **Warehouse or store.** A *warehouse* holds the modelling data: networks, projects,
  and the numbers a solve produced. A *store* holds the bookkeeping of executing a solve.
  Runs and their jobs are one `RunStore`; results are not a store at all — they are
  values on a network version, held by the `NetworkWarehouse`.
- **One shape across all of them.** `get` raises rather than answering None, `exists`
  is the question form, and a listing is one `list(filter=None)` rather than a method
  per filter. **In every contract and implementer, a method annotated `list[...]` must
  sit above `def list`:** after it, `list` in an annotation resolves to the method. A
  lifecycle transition is the exception: `mark_running` and `record_outcome` report a
  `RecordResult` disposition instead of raising, because a redelivered event is normal.
- **A read answers in one call what the caller needs, and there is one read per
  shape.** `NetworkWarehouse` reads a network four ways: `get_version` (the model with
  its `VersionInfo`, as `NetworkVersion`), `get_record` (everything the stored document
  says about one version, at `version_id` or current, without the values it holds —
  **an implementer may not build a `NetworkModel` or touch a partition to answer it**),
  `get_document` (that version's stored document as written, with its record and the
  series `get_series_index` lists, on the same terms), and `list_records` for those
  across a project. There is no plain `get`. An adapter
  wanting the model alone internally uses a private helper. `list` walks keys only,
  because a `NetworkRecord` costs more git calls.
- **Versions are listed through one method with filters.** `list_versions` on
  `NetworkWarehouse`, `Project` and `Network`, narrowed by `solved`, `status`, `run_id`
  and `parent_version_id`. There is no `list_solves`.
- **`solved` is provenance, `status` is content.** An unedited copy of a solved version
  keeps `SUCCEEDED` with no authoring run, and a failed attempt authors a version with no
  outputs. A read that wants results narrows on `status`, which is also the only one a
  `NON_VERSIONED` backend can answer.
- **A network's `created_at` belongs to the record, not to a version.** `NetworkRecord`
  (tz_ps_models) carries the key, framework, creation time, the version it was read at
  and that version's metadata. The JSON adapter stores the creation time in the record
  document and carries it forward; the git adapter reads it off the first commit
  reachable from current. It is a required field of the stored document
  (`stored_network.py`); a document missing it is `CorruptRecordError`.
- **`update` takes the new version's content in whichever form the caller has it** —
  `NetworkModel | SolveResult | SeriesChange | TimestepsChange | ConstraintsChange |
  None` — and the `NetworkWarehouse.update` docstring is the contract. Each form
  carries its own facts, so the signature cannot express a wrong combination: a `SolveResult` holds the run's
  `RunAttempt` and its handover, or no handover for a solve that produced no results, and
  a `SeriesChange` holds one parquet object of input series and the series to remove. A
  `SeriesChange` version is the parent carrying the change with the parent's outputs
  dropped, so a change is an edit and the status reads `not_run` again. A series the
  change does not name is carried from the parent's own parquet. A `TimestepsChange`
  holds the parent's timestep indexes a slice keeps: the document's axis, inline values and
  parquet `length` tags are cut by `build_document_with_kept_timesteps`, and the parent's
  parquet is filtered and renumbered in the copy (`SeriesToCopy.kept_timesteps`), so no
  stored number becomes a Python object. A series stays in the form it had, so a sliced
  parquet series can be shorter than the inline limit. A `ConstraintsChange` holds the
  new list: the parent's document with `constraints` replaced
  (`build_document_with_constraints`) and its results dropped, over the parent's own
  partitions, which no form but this one leaves unread and unwritten. The JSON adapter
  keeps the record's series directory and removes the partitions the document no longer
  names; git carries each partition blob by its sha
  (`_git.write_network_tree_over_partitions`); the mirror keeps its own files only
  while its publish marker names the parent, and otherwise publishes the whole commit.
  The traps:
  - `status` wins over the content's own status; left None it comes from the content. A
    call carrying neither numbers nor status raises `ValueError` in
    `validate_update_arguments`, which keeps the return `VersionInfo` rather than
    `| None`.
  - `key` is the caller's, never the content's: `build_network_as_written` stamps it into
    the stored document.
  - One method and not three, so the current-version rule, the per-attempt guard and the
    parent lookup exist once. See `docs/specs/2026-09-10-warehouse-write-api-design.md`.
- **`ProjectWarehouse.update` is deliberately unguarded on both adapters:** it writes in
  place and carries no version, so the last writer wins; guarding it in git alone would
  fail a write the JSON adapter accepts.
- **Each port has an async form beside it, with the same methods as coroutines.**
  `AsyncNetworkWarehouse`, `AsyncProjectWarehouse` and `AsyncDurableRunStore` keep the
  contract their sync namesakes document, so a rule is written once, on the sync form.
  `build_async_warehouse` and `build_async_run_store` answer the async form.
  - **The git, JSON and SQLite adapters are sync.** `build_warehouse` and
    `build_run_store` answer them unwrapped, and the async form wraps them in a
    `Threaded…` class, which runs each call whole in one worker thread, so the per-record
    locks hold.
  - **A `Sync…` class is the sync form of an async adapter.** It runs every call on one
    `EventLoopThread`, a loop in a daemon thread that runs for one `with` block, because a
    driver's connection pool binds to the loop that opened it. It has no `start` or `stop`.
    Never run a call with `asyncio.run`: that makes a loop for each call and fails inside a
    running loop.
    `run_until_complete` keeps asyncio's own name. A call from the loop's own thread
    raises `RuntimeError`, because it would wait forever. Closing the block cancels each
    call still running on the loop thread, and its caller gets `CancelledError`.
  - **The PostgreSQL warehouse is the one async adapter.** `build_warehouse` wraps it in
    the `Sync…` classes on one `EventLoopThread` of its own, held open on an `ExitStack`,
    and its `Warehouse.stop` closes that stack: it disposes of the engine on that loop, then
    ends the loop's block. `build_async_warehouse` answers it unwrapped, with its own engine,
    whose connections open on the caller's loop. The end of the block waits
    `EventLoopThread(stop_seconds=10.0)` for a call that blocks the loop, then leaves the
    daemon thread to end with the process. The engine close waits the same time.
    It also cancels each call that still waits, so its caller gets `CancelledError`, and a
    later call raises `RuntimeError`. **Do not remove the cancel:** Python does not end the
    process while a non-daemon caller thread, such as an AnyIO worker, still waits.
  - **The PostgreSQL engine tests each pooled connection before use,** so a connection
    a restart left stale is replaced at its next checkout. A call already running when the
    server restarts still fails. The driver limits each connect and each statement, and the sync form
    limits each call with `EventLoopThread(call_seconds=...)`; `storage.postgresql_limits`
    sets each limit and the pool size. A sync call that passes a limit raises
    `StorageTimeoutError`; the async form still raises the builtin `TimeoutError`.
  - The contract suites run each backend directly and through both wrappers
    (`json-through-async`, `git-through-async`, `sqlite-through-async`), and
    `tests/test_async_forms.py` fails when a form or a wrapper changes a signature.

### Storage: versions and the current version

- **A version becomes the current version when the current version is still the one
  its writer built on.** That is the whole rule; the outcome of the solve does not enter
  into it. A person's save raises `VersionConflictError` (409 `version-conflict`) when
  current moved first. A run's save (a `SolveResult`) does not raise: its
  version stays in history and current stays where the other writer put it. So a run
  nobody overtook takes current whether it succeeded or not, and a failed run leaves a
  current version with status `FAILED` and no results. Earlier results stay reachable
  because `Project.get_results` searches for the most recent version holding a
  successful solve.
- **`SolveResult.authored_by` is a value object, not a `becomes_current` flag,** and its
  `parent_version_id` is required: defaulting to the tip would attach the results to
  whatever a person saved.
- **One version per attempt, not per run.** A versioned adapter writes one version per
  `RunAttempt.attempt_id` however often the publish replays. A failed attempt authors a
  version too, so a guard keyed on the run would answer a retry with that empty version.
  The git adapter claims a ref for the attempt and writes an `Authoring-Attempt` commit
  trailer; the trailer keeps two attempts that fail the same way in the same second as
  two commits.
- **A restore is marked on the version it writes.** `VersionInfo.restored_from` (git: a
  `Restored-From` trailer, absent for any other write) names the version copied;
  `update(restored_from=...)` is how a writer passes it, and the JSON adapter stores none.
- **The run-to-version edge is held on both sides.** `VersionInfo.authoring_run_id`
  (git: an `Authoring-Run` trailer, absent for a person's save) and
  `Run.output_version_id`, written in the same statement as `finished_at` and recorded
  for a failed run too. Without the second, naming a run's results is a history scan.
- **A copy's first version names its source,** `VersionInfo.copied_from`
  (`CopiedFrom {project, network, version_id}`), passed to `NetworkWarehouse.add` as
  `copied_from`. Git writes it as three trailers on that commit alone
  (`Copied-From-Project`, empty for the unassigned project, `Copied-From-Network`,
  `Copied-From-Version`), read back by `_git._parse_message` wherever a `VersionInfo` is
  built from a commit, so a later version of the copy names none. It is not rewritten
  when the source's project is renamed or the source deleted, so it can name a version
  no read reaches.
- **An imported network's first version names its import,**
  `VersionInfo.authoring_import_id`, passed to `NetworkWarehouse.add` as
  `authoring_import_id`. Git writes it as an `Authoring-Import` trailer
  on that commit alone.
- **A `NON_VERSIONED` backend keeps one version and no genealogy,** and
  `NetworkWarehouse.keeps_history` says so (git True, JSON False), which
  `GET /capabilities` reports as `network_history`. It accepts a `SolveResult`, `parent_version_id`,
  `title`, `description`, `restored_from` and `copied_from` because the Protocol requires
  them, and stores none; its answer names no run and no parent, a replay
  rewrites the one version, an `authoring_import_id` is kept until the next write so a
  replayed import finds the network it saved, and `update()` is last-write-wins: a solve that raced an
  edit overwrites it. A person's save that names an `expected_version_id` is checked
  against the record's `version_id` under the record lock, and refused when another
  write landed first. A run version is authored onto whatever is stored when the publish
  runs, so an edit made during the solve keeps its components, and results can land on
  inputs they do not answer for; only the git adapter pairs them correctly. Reading a
  JSON record back synthesizes a fixed `VersionInfo` (`version_number=1`, empty title
  and description, no parent) with the record's `version_id`.
- **Consequently `Network`-scoped results cannot be answered on `NON_VERSIONED`:**
  `network.get_results()` always raises `NetworkNotSolvedError` and `has_results()` is
  always False, even straight after a successful solve. Read by name —
  `project.get_results(name)` — which is what `GET /results` does.
- **Choosing a backend:** `StorageConfig.warehouse_kind` defaults to `GIT`, because a
  solve needs a version that is not the latest. The library never infers it from the
  machine: without git, construction fails with `GitNotInstalledError`, which names both
  ways out. The composition root alone falls back, passing `NON_VERSIONED` with a
  warning when the document names no kind, no `git_path`, and
  `tz_ps_datawarehouse.is_git_installed()` is False. That predicate is the one the git
  adapter's construction check uses, so the fall-back and `GitNotInstalledError` cannot
  disagree. It trusts any git on the path, except macOS's `/usr/bin/git`: that is a stub
  until the Command Line Tools are installed, and running it asks the user to install
  them, so it asks `xcode-select -p` instead. **Never run `/usr/bin/git` to find out.**
  It sits beside `kind` rather than extending it: a git warehouse is still a local root, and the
  `jobs_url` property still puts the runs and jobs database under it.

### Storage: the JSON adapters

- **A record is a directory, and its document names its own partitions.** A network
  lives at `<root>/projects/<project>/networks/<name>/` (`network.json` plus a
  `series-<hex>` directory of parquet); a project at
  `<root>/projects/<project>/project.json`. A save writes a *fresh* partition directory
  and then the document naming it, so `write_atomically` is the only step that publishes
  new numbers. **Do not write partitions in place:** `StoredSeries.write` clears its
  location first, so a failed document write would leave the old document reading the
  failed save's numbers.
- **A JSON record's `version_id` is a token its write stored.** Each write stores a
  fresh `uuid4().hex` under the record's `version_id` key, beside `network`, so two writes
  inside one clock tick still differ. A record written before the token has none, and
  its mtime in nanoseconds stands in until its next write.
- **A version's own parquet stays on local disk.** `StoredSeries` keeps its
  `location: Path`; the object store is the wire between warehouse and solver, not where
  a version lives.
- **The parquet is not deterministic, and no version shares a partition.** DuckDB's
  parquet writer runs in parallel. Do not add an `ORDER BY` to make stored parquet
  byte-stable: it would cost the write's whole speed.
- **Warehouse names:** an adapter stores every name a `NamedModel` can serialize,
  verbatim, and never normalises, case-folds or refuses one. The storage path holds a
  lossy lowercase slug plus a digest of the exact name (`_paths.encode_segment`); the
  authoritative name is in the stored body, so listing reads bodies.
  `_paths.encode_project_segment` maps `""` to `_unassigned`, which `ProjectModel`
  refuses as a name.
- **The JSON adapters lock each record** with `_paths.record_lock`: a `threading.RLock`
  (re-entrant, because `write_atomically` takes it again) outside a `filelock.FileLock`,
  **in that order** — filelock is thread-local by default and an OS lock is per process,
  so two threads would each take it. The lock file is `<record>.lock`, hence
  `_paths._LONGEST_SUFFIX` is `.json.lock`. It makes one call's read-then-write atomic
  and guards nothing above that call.
  - **A read takes the same lock**, including the `exists` in front of it, so it excludes
    `write_atomically`'s rename. On Windows an open of a delete-pending file fails and
    `Path.exists` answers `False`. `JsonNetworkWarehouse._read` and
    `JsonProjectWarehouse._read` are where it goes. The lock is exclusive: the pinned
    filelock's `ReadWriteLock` counts its level per instance, so a reader thread makes a
    writer thread in the same process raise `RuntimeError`.
  - **A lookup of a record never stored takes no lock.** Acquiring creates the lock file
    and a permanent cache entry, and names come from the URL.
    `_paths.record_lock_if_present` is what every `exists` and `_hold_existing_record`
    guard goes through: neither the record nor its lock file present means absent.
  - **The lock file is opened for writing,** so a read-only mount raises `OSError`
    (EROFS), which `_paths` reports as `StorageUnwritableError` (503
    `storage-unavailable`). Only the acquire is guarded.
  - **`write_atomically` waits out a rename Windows refuses** (a virus scanner holding
    the file): `_replace_with_retries` retries for five seconds, only when
    `_paths._IS_WINDOWS`, so a real permission problem elsewhere raises at once.
  - **The lock order: a project before its networks.** `add` and project `delete` nest
    network locks inside the project lock; a cascade takes each network's in turn. A rename takes both project locks sorted
    by path, then the old project's network locks sorted by path and listed under those
    locks, then the alias lock, and holds them all to the end. Anything that nests locks
    takes them in this order.
- **A project rename moves records, never a directory.** Each partition directory moves
  with `os.replace`, and each document is rewritten with its token and its mtime put
  back. The version id that every run's `output_version_id` holds is the token, or the
  mtime for a record written before it, and the git mirror's publish marker records the
  mtime. The old directories
  stay, holding their lock files, because Windows cannot rename a directory with a
  handle open inside it. An intent in `projects/_renames/` is written first and cleared
  last, and every step is safe to repeat. **`renamed_at` is taken once every network
  lock is held**: a read takes its network's lock, so no run reads the old name after it.
  Construction finishes a pending intent, and so does **a `create`, `update`, `rename` or
  `delete` naming either side of it, and a network `add` into either side**, since another
  process may have stopped mid-rename. See `docs/specs/2026-09-28-rename-project-design.md`.
- **One unreadable warehouse record fails the whole read,** unlike a job row. A file
  that does not parse, and a body the model refuses, are both `CorruptRecordError`,
  for both record kinds and both backends. **Both backends of a record kind must
  answer alike for the same file** (`_git._migrate_project_file` and
  `JsonProjectWarehouse._read`).

### Storage: the git adapter

The git adapter commits the `NetworkModel` document alone, split by the same series
codec as the JSON adapter, so the two documents cannot drift. Genealogy (`title`,
`description`, `version_number`, `parent_version_id`, `copied_from`,
`authoring_import_id`) lives in commit trailers and the commit graph.

- **A write guards on the old value, not on a read.** It passes the expected old sha to
  `git update-ref --stdin`, then re-reads the ref to tell a lost update from git
  failing — it does not parse git's message. A create guards on `_git.UNBORN`: absent
  then present means another writer created the record, which is
  `NetworkAlreadyExistsError` / `ProjectAlreadyExistsError` (the JSON adapter's answer);
  only a ref moved from a real sha is `VersionConflictError`; a ref that did not move is
  rethrown. `api_problem_documents.feature` runs the duplicate slugs against a
  versioned warehouse too, which is git in the `bdd-git-sqlite` job.
- **Refs that mean something only together** — a version ref and the `current` ref
  naming it — are written or deleted in one `git update-ref --stdin` transaction
  (`_git.update_refs`/`delete_refs`).
- **Start git through `_git._build_git_command`, never as `["git", ...]`.** It runs the
  binary `git --exec-path` names, found once per process, and falls back to the `git` on
  PATH when that directory holds none. On Windows the `git` on PATH is Git for Windows'
  launcher, which starts that binary as a second process on every call.
- **Do not materialise a version with `git checkout`.** `HEAD` is unborn, every ref
  sits under `refs/tz-ps-warehouse/` with one `current` per network, and each commit
  holds one network's files at the top of its tree, so two checkouts would overwrite
  each other.
- **The adapter unpacks a commit's parquet into a temporary directory before a handover
  operation reads it;** `_git.py` stays git plumbing. `_git.extract_series` and
  `write_git_output` write each blob straight to a file, so no partition becomes a
  Python object. The directory stays open across a handover write, because the commit
  tree and the mirror both copy from it.
- **`_Save` carries a document and never a `NetworkModel`,** and the status comes from
  `document["status"]`. `_Save.carried_from` is the parent version's unpacked parquet.
  One `_WriteRequest` carries what an `update` call asked for, and
  `_build_document_for_write` is the single place the three content forms differ.
- **The lock.** `_write_version` takes the record lock for every save, around the ref
  transaction and, when the write advances current, the mirror publish. **The commit
  stays outside it,** since a solve's publish may be writing a year of hourly results;
  so does `_get_version_sha`, so a parent a concurrent delete removed still reports
  `VersionNotFoundError`. A run-authored save rechecks existence under the lock, or a
  delete landing between its check and its refs would leave a version ref and an attempt
  ref for a record with no current, which a same-named network created later would then
  report as its own. `GitJsonProjectWarehouse.update` holds the lock across its existence
  check and `_commit_project`, since that unguarded write would otherwise resurrect a
  project a concurrent delete removed. `delete()` holds it across its existence check,
  ref deletion and mirror removal.
- **A project rename is one ref transaction** (`_git_rename`). Each network gains a
  `Rename project` commit that rewrites only the document and reuses the parent's other
  tree entries by sha, so no parquet is extracted. Under the JSON lock order it writes an
  intent ref, moves the mirror with `_json_rename`'s steps, then one `update-ref --stdin`
  moves every ref and rewrites the alias ref. **The alias is then restamped, still under
  the locks**: a git read takes no lock, so a run can read the old name until the
  transaction commits. The rename records the restamp time in the intent (`restamped_at`),
  then restamps the mirror's copy and then git's, deleting the intent ref with git's
  restamp, so a stop after the record is rolled forward to that same time. **A
  roll-forward never stamps with its own time**: the locks were released when the rename
  stopped, so NON_VERSIONED may have made a project under the old name, whose runs a later
  stamp would send to the new name. A rename finished from before its ref transaction, or
  from before the record, keeps the first stamp. **Construction finishes a pending intent
  before the forward scan** (`before_the_scan`), or the scan imports the half-moved mirror
  as new records. The JSON steps rerun only while their own alias or intent says they did
  not finish, so a project NON_VERSIONED made under the old name since is not swept in.
  Writes finish a pending intent as on JSON, and construction imports aliases found only
  in `projects/_aliases.json`. **A network save checks for the intent again under its
  network lock**, since a rename stopped before its ref transaction leaves the old refs
  beside a moved mirror: `_write_version` raises `_PendingRenameError`, and
  `_write_after_any_pending_rename` finishes the rename above every lock and restarts the
  write; `add` checks under its project lock the same way. Never finish one under a
  network lock. **A roll-forward discards an intent whose old project NON_VERSIONED
  changed since:** neither side's mirror record is there, but the old one has a publish
  marker, so the scans carry that newer edit into git. The mirror root's presence is read
  before `hold_both_projects`, whose locks create it.
- **A project delete with `cascade` is one ref transaction.** Under the project lock it
  holds every network lock, sorted by path, then removes the mirror records and every ref
  of the project and its networks, with their attempt refs. It checks for the project's
  rename intent under the project lock, as a network save does, and finishes the rename
  above the lock before it starts again. The JSON cascade deletes network by network, so
  a stopped one is finished by running it again.
- **A save whose network went while it waited is `NetworkNotFoundError`**, as on JSON.

#### The JSON mirror

`GIT` keeps a live mirror of every record's *current* version in the layout
`NON_VERSIONED` reads (`adapters.outbound.git_document_store._json_mirror`), so **switching back is a
setting, not a conversion**: flip `warehouse_kind` and run nothing. Only history is
lost.

- **The mirror follows the tip.** `NetworkMirror`/`ProjectMirror` publish on every write
  that moves current, from `_write_version` and `_commit_project`; a run-authored save
  that loses its race publishes nothing. The publish is under the same record lock as
  the ref move. An advancing write publishes the save's own document, handover and
  carried parquet (`save.document`, `save.handover`, `save.carried_from`), with no read
  back from git. A mirror write that fails raises; the next construction repairs it.
- **No caller builds a `NetworkModel` for the mirror, the repair path included.**
  `NetworkMirror.save_network` takes a document, and `_publish_the_current_version`
  copies the commit's own document and parquet. `test_the_backfill_decodes_no_partition`
  refuses `StoredSeries.read`.
- **Each publish writes a marker** at a `mirror` ref beside `current`
  (`_git.record_mirror_publish`, `_git.MirrorPublish`): the version published and the
  mtime it left the file holding. The mtime lets the forward scan tell an untouched
  mirror from an edited one; the version lets the reverse pass tell an untouched mirror
  from one a failed publish left behind. Reading a stale mirror as an edit would commit
  it over the version git kept. `record_mirror_publish` is its own transaction, so a
  stale marker is possible: the scan then compares the document against the tip
  (`_is_network_at_git_tip`/`_is_project_at_git_tip`) and refreshes the marker with no
  new version when they match.
- **The forward scan runs on every construction, and the newest edit wins.** There is no
  completed-once marker: a root can move to `NON_VERSIONED`, gain or change records, and
  move back. `_git._migrate_network_file` skips a record whose mtime matches its marker
  (one `stat`, no lock, no git call); a mismatch reads the key, then the document, and
  commits it off the tip titled `"Imported an update made outside git"`. A record whose
  `authoring_import_id` is not the one on current's first commit was deleted and
  imported again under `NON_VERSIONED`: it is committed with no parent, and its old
  version and attempt refs are deleted in the same ref transaction, as a delete then
  create would leave them. A record with no import id cannot be told apart from an
  edit. An unparseable
  file raises `CorruptRecordError`, as the JSON adapter does; `_git._validate_string`
  checks each extracted name is a `str` before `encode_segment`, because `NetworkKey`
  validates nothing and the encoder fails with different builtin errors per type.
- **Markers are read in bulk, never a pair per record.**
  `_git.read_published_mirror_markers` uses one `for-each-ref` per record kind and one
  `cat-file --batch`; each record then compares mtimes (`_is_unchanged_since_publish`).
  The git call count must not grow with the record count, and a test asserts that. Pass
  the refs in when the caller has already listed them. The pre-filter can only skip
  work, so it is safe outside the lock; every other answer falls through to the check
  under the lock, where any write is decided.
- **The reverse pass** (`GitJsonNetworkWarehouse._reconcile_a_missing_mirror` and its
  project twin, after `create_repository_if_absent`'s scan) asks whether the mirror holds
  git's current version:
  - no mirror record, a marker → **deleted** under `NON_VERSIONED`; carry the deletion
    into git, or the record is resurrected;
  - no mirror record, no marker → never mirrored (an old root, or a first create whose
    mirror write failed); publish it now;
  - a marker naming a non-current version → a publish that never completed; republish
    over it. The forward scan must not handle this case: it would commit the stale
    mirror as the newest version.

  When both sides moved, the forward scan runs first, imports the mirror edit and
  refreshes the marker, so this pass does nothing. It lives in the adapters because
  publishing needs their `max_inline_length` and `DuckdbLimits`. The project pass runs
  after the network one; a project whose networks git still holds is kept with a
  warning rather than deleted (`ProjectHasNetworksError`).
- **A missing mirror root suppresses deletions and nothing else,** so an unmounted
  volume does not read as every record deleted, while an old root that was never
  mirrored is still backfilled. **The suppression is decided before the record lock is
  taken,** because `record_lock` creates the parent directory whose absence it is
  reacting to.
- **The migration functions hold the record lock for the whole check,** and recheck the
  record still exists right after taking it (the file list was built before any lock).
- **`delete()` removes the mirror record before git's refs,** so a failed mirror
  removal leaves current untouched; the scan cannot tell "deleted, cleanup pending" from
  "new". `delete()` does not sweep up an orphan file on its way to raising
  `NetworkNotFoundError` / `ProjectNotFoundError`: a call reporting absence deletes
  nothing.

### Storage: the PostgreSQL warehouse

- **Only the revisions in `adapters/outbound/postgresql/_migrations` create or change the
  schema,** an Alembic environment of its own beside the SQLite run store's. Both factories
  migrate to head before they answer, under one transaction-level advisory lock
  (`MIGRATION_LOCK_KEY`), so processes that start together apply each revision once. Change
  `postgresql/_schema.py` and add a revision together; `test_postgresql_migrations.py`
  fails if they disagree. Author one from `backend/` with
  `uv run alembic -n postgresql revision -m "..."`, adding
  `-x url=postgresql+asyncpg://...` and `--autogenerate` against a running database.
- **The reserved project is a row,** which the first revision writes, so a network of the
  unassigned project references it like any other.
- **The row locks hold the contract's lock order.** A network write takes its project's row
  `FOR KEY SHARE` before it touches the network; a project delete takes it `FOR UPDATE`, and
  a rename takes it `FOR UPDATE` before it reads `renamed_at`. Without the shared lock, a
  network added during a rename lands under the new name, and one added during a delete
  fails on the foreign key rather than with `ProjectNotFoundError`. A write then takes the
  network row `FOR UPDATE`; a read of one version (`get_version`, `get_record`,
  `list_versions`) takes the same project lock and the network row `FOR SHARE`. So a rename
  waits for a read, and no write lands between a read's statements.
- **A network is lineage rows (design sections 4 and 5).** Each attribute value is one
  `value` row, each component one `component` row, and a removal is a row of its own,
  because two branches can remove one row. A version's live rows are a snapshot's rows plus
  the rows its segment added, less the rows its segment removed
  (`postgresql._lineage.build_live_rows_query`). The segment is the version's ancestors
  numbered above its keyframe's version, and every read, a record's counts included, goes
  through that one builder: for one version with bound values, or correlated to the
  `version` row of a records query (`VERSION_ROW_LINEAGE`). Every snapshot is a keyframe, and every
  version, the current one included, is read from its nearest keyframe; there is no current
  snapshot (design section 4.3). The first version is its own keyframe, and nothing changes
  a keyframe once it is written.
- **A value row reads back as the type the document held.** An integer goes in
  `integer_value` as well as `number_value`, because a float rounds past 2**53, and an
  entry of a component's `unmapped` is marked `is_unmapped`. `StoredValue` holds a
  non-finite number as its sentinel, so an unchanged NaN is not written again.
- **No series is stored yet, and no version after the first.** `add` leaves every series
  out; `update`, the handovers, the series reads and `delete_version` raise
  `NotImplementedError`.
- **Names sort `COLLATE "C"`,** which is the order Python sorts them in, whatever locale the
  database was created with.
- **The tests run against a real server from the `embedded-postgres` wheel,** on Linux and
  Windows alike: one server for each pytest-xdist worker (`postgresql_server`), one
  empty database for each test (`postgresql_url`), both from `tz_ps_testing`. The contract suites reach it as the
  `postgresql` param of `_both_warehouses`, through `build_warehouse`. A backend whose
  `_Warehouses.stores_series`, `saves_versions` or `deletes_versions` is False skips,
  through `needs_series`, `needs_saves` or `needs_version_deletes`, the tests that need it;
  that marks a backend still being built, not a guarantee it does not keep. `records_a_rename_version` is a guarantee: only
  git writes a "Rename project" version.
- **A paused write in the project suite pauses SQL too.** `_the_first_write_paused` holds
  the first `INSERT`, `UPDATE` or `DELETE` once it has run, so its row locks are held, and
  waits off the event loop, which the other thread's call needs.

### Storage: the run store

- **SQLite holds runs and jobs because the durable path writes from many processes;**
  the unique idempotency column is what settles two concurrent claims. DBOS keeps its
  own checkpoints in a second SQLite database. `StorageConfig` owns where both live (one
  `root_path`); a caller needing its own database asks `StorageConfig.build_url` rather
  than composing the scheme.
- **Guarded writes, not read-modify-write.** A SQL adapter changes a record with one
  statement whose WHERE clause carries the precondition, and reads back only to report.
  pysqlite emits BEGIN before DML only, so a SELECT inside `engine.begin()` runs outside
  the transaction and a read-then-write is last-write-wins however it is locked.
- **Schema changes are migrations.** The tables are only created or changed by the
  alembic revisions in `tz_ps_datawarehouse/adapters/outbound/sqlite/_migrations`, run to head
  at construction; there is no `create_all`. Change `sqlite/_schema.py` and add a
  revision in the same commit with `uv run alembic revision --autogenerate -m "..."` from
  `backend/`. `test_migrations.py` fails if they disagree. A database with no version
  row is refused.
- **The database is a file.** `SqliteRunStore` refuses a url with no path and an
  in-memory one (`:memory:`, `?mode=memory`): SQLAlchemy pools those per thread, so each
  gets its own empty database. Opening retries a SQLite I/O error for a few seconds,
  because Windows does not release a killed process's file straight away.
- **An unreadable row costs its own row, not the query.**
  `sqlite._records.parse_model_or_none` logs a row a newer vocabulary wrote and reports
  it absent. The status column is authoritative: a FAILED row still reports a failure
  (`UNKNOWN`, fixed wording) and a SUCCEEDED row reports no outcome.
- **The solver log is rows of `run_log_lines`, written by `RunStore.append_log(job_id,
  attempt, lines)` and read by `RunStore.read_log(run_id, *, after=, limit, attempt=)`.**
  Its line types (`LogLine`, `RunLogLine`, `LogSource`, `JobAttempt`, `RunLog`) live in
  `tz_ps_models.run_log`, because the solver sink in `tz_ps_ports` needs `LogLine` too.
  - `seq` is one sequence over the whole table, never per attempt, so a cursor runs on
    across a restart and a new attempt without meeting a number it already passed.
  - `read_log` with no `attempt` reads the attempt that wrote the run's most recent line,
    so a retry shows the previous attempt until its own first line. An unknown run raises
    `RunNotFoundError`; an unknown job on a write, `UnknownJobError`.
  - A marker is a line with the source `composer`, not a field: one where the cap
    dropped lines (counting them in its `dropped` column), and one when `restart_log`
    dropped a recovered attempt's lines. `restart_log` writes nothing for an attempt with
    no lines, so a caller may call it before every attempt's first write. The cap counts
    every line except the drop marker.
- **An import's record is the `imports` table in `jobs.sqlite`, behind its own
  `ImportStore` port** in `tz_ps_datawarehouse`, with
  `SqliteImportStore` built by `build_import_store(storage)` and reached through
  `get_import_store()`. It is not a run: a run solves a stored version, and an import has
  none until it ends. Revisions 0006 (the table), 0007 (dispatch, times and outcome) and
  0008 (`warnings`, JSON text) are its migrations, and 0006 revises the solver log's
  0005. Its writes are guarded as the run store's are: `record_dispatch` claims with
  `workflow_id IS NULL`,
  `mark_running` keeps the first `started_at` and never reopens a finished import, and
  `record_outcome` never replaces an outcome.

### Runs & durability

- **A run is the solve; a job is one attempt to execute it.** A run records the network
  and version it solved and its params; a job keeps the DBOS workflow id and outcome. A
  retry is a second job against the same run. Results key to the run, which is what
  `/runs/{id}` carries. `Runner.get_status`/`find_outcome` report the latest attempt.
- **A run is read with the attempt that reports its state.**
  `RunStore.get_latest_job` answers one run's latest attempt in one statement, and
  `RunStore.list` answers `RunView` (a `Run` with its `latest_attempt`), so no caller
  reads a job per run. There is no `Run`-only listing. A caller reporting one run reads
  `RunStore.get_view`, never `get` and `get_latest_job` apart: `record_outcome` can land
  between those two reads, and the pair then reports `succeeded` with no
  `output_version_id` or objective.
- **The run store pages in its query.** `RunStore.list(filter, offset=, limit=)` takes the
  window in SQL, newest first, and `RunStore.read_count(filter)` answers the `total` for the
  same `RunFilter`, so `GET /runs` never reads every run to slice one page.
- **One store owns a run and its attempts,** because they are written together:
  `submit` claims the idempotency key, creates the run and its first job in one
  transaction; `record_outcome` writes a successful attempt's outcome and the run's
  `finished_at` in another. A run no job attempts cannot exist.
- **`finished_at` means the results are readable.** The results are published before
  the outcome is recorded, and only a success stamps `finished_at`; a run whose attempts
  all failed keeps None and reports through its latest attempt. A completion that failed
  before recording is repaired by redelivery.
- **An attempt keeps its own times.** `mark_running` stamps the job's `started_at` once,
  so a redelivered start keeps the first, and `record_outcome` stamps the job's
  `finished_at` on every terminal outcome, a failure included. `/runs` reports the latest
  attempt's two as the run's `started_at` and `finished_at`, beside the run's `created_at`
  as `submitted_at`. A run that fails before a solver takes it, such as one whose network
  record cannot be read or whose solver cannot be resolved, never starts. Revision 0004 copied a succeeded run's `finished_at` onto
  its succeeded jobs; every other time recorded before it is null.
- **A run's network names the version it solved.** `RunStore.submit` refuses a
  `NetworkRef` with no `version_id`. Params are stored with the run, so `Network.solve`
  and `Runner.solve` take them typed as JSON.
- **Solving stores the network first.** `Network.solve` saves it, filing a network that
  names no project under `UNFILED_PROJECT`. The run's `NetworkRef` is authoritative:
  the worker writes the authored version at that key, not at whatever names the model
  carries.
- **Idempotent submission.** An optional `idempotency_key` on `Network.solve` /
  `Runner.solve` claims the *run*, inside `RunStore.submit`'s transaction, so concurrent
  retries cannot both create; `RunSubmission.is_new` stops a second dispatch. A key
  reused for a different `RunRequest` raises `IdempotencyConflictError`; `""` raises
  `EmptyIdempotencyKeyError` (no deduplication is `None`). **A replayed key never starts
  a further attempt:** a key whose run failed answers with that failed run; a caller
  wanting another attempt submits with no key or a new one, as
  `contracts/openapi/core-api.yaml` says. `RunStore.create_job` does not check the run
  exists; give it that guard if a route ever reaches it.
- **A job carries the workflow dispatched for it**, None until one is. An executor
  records it before enqueuing, so None means nothing accepted the job: `Runner.solve`
  reads that to dispatch a replayed submission whose first attempt was lost, and the
  start-up sweep to fail one nothing will run. That read is a pre-check;
  **`record_dispatch` is the guard** — it claims with `workflow_id IS NULL` in the WHERE
  clause and reports `DUPLICATE`, and the executor then enqueues nothing.
- **Each solve runs in a process of its own, and the process exits when the solve
  ends.** `build_solvers` gives `SolverRegistry` an adapter, so each solver it discovers
  is wrapped in a `LocalProcessSolver` (`tz_ps_runner`). The solver inside stays in the API
  process and answers only `is_provisioned` and `build_solve_options`. `solve` makes a
  directory under `<root_path>/solve-processes/`, the solve's spill directory, and starts
  a `multiprocessing` child with the `spawn` method, never `fork`: a forked child keeps any
  lock that DBOS's threads held. The child calls `SolveProcessSettings.build_prepared_solve`,
  a `PreparedSolveFactory`, which the composition root sets to
  `tz_ps_composer.solve_process.build_prepared_solve`, because only the composition root
  names an object store adapter and `tz_ps_runner` may not import it. The factory is a
  module-level function, or a `functools.partial` of one, because the child imports it by
  name. The composition root binds the API's `StorageConfig` to it with
  `functools.partial`, so the child builds its object store from the same storage as the
  API, and reads the rest of its config as the API did, through `TZ_PS_COMPOSER_CONFIG`,
  which the child inherits. It creates only the request's framework's solver
  (`SolverRegistry.discover_framework`), with the directory as its spill directory,
  imports the framework's solve runtime, and answers a `PreparedSolve`, the solver and
  the request. `tz_ps_runner` then applies
  `SolveProcessSettings.memory_limit_bytes` and solves. The messages are the port's:
  `SolveRequest.build_record(framework)` gives a `SolveRequestRecord`,
  `SolveRequest.build_from_record` rebuilds the request in the child, and the child
  answers a `SolveResponse`: `SolvedResponse`, or the `SolveErrorResponse` or
  `TransientSolveErrorResponse` that carries the error the factory or the solve raised.
  A solve on another machine would exchange the same messages. The local transport is
  one `multiprocessing` pipe, from the child to the parent: the log lines as the solver
  writes them, which `LocalProcessSolver` passes to `SolveRequest.log` as they arrive, the
  child's log records, and then the response. The parent stops reading at the response,
  not at the pipe's end, because a non-daemon thread that a library leaves running keeps
  the child, and its end of the pipe, open. It then waits `_EXIT_GRACE_SECONDS` for the
  child to exit and kills it.
  - **The child's log records go to the parent.** `tz_ps_runner` puts a handler on the
    child's root logger that sends each record through the pipe as plain fields, the
    message with its traceback as text, and the parent hands it to the logger it names.
    `configure_forwarded_logging` gives each package logger in the child no handler of its
    own, so the parent's console and log file write every record once, and no second
    process rotates the log file.
  - **Nothing travels on stdout:** HiGHS writes from C to file descriptor 1. The
    process's stdout and stderr are the API's, so HiGHS stays on the server's console.
  - **The child exits when the parent ends.** Before it calls the factory, `tz_ps_runner`
    starts a thread in the child that waits on `multiprocessing.parent_process().sentinel`
    and ends the child with `PARENT_GONE_EXIT_CODE`, so a solve left running cannot write
    to the objects that the recovered attempt writes. The thread waits on a handle and
    reads nothing, so on Windows it does not block a DLL that loads later.
  - **With `spawn`, the child imports the parent's `__main__` module.** An entry point
    that starts a solve must guard its start-up with `if __name__ == "__main__":`, as
    `tz-ps-composer serve` and `uvicorn` do.
  - **A `MemoryError` is `FailureReason.OUT_OF_MEMORY`,** with the limit in the detail,
    and is not retried. So is DuckDB's `OutOfMemoryException`, which is not a
    `MemoryError`: `tz_ps_solver_support` turns it into a `SolveError` at its two DuckDB
    entry points, `read_wide_frames` and `write_output_handover`. **Any other error raised
    while the process is within `_NEAR_THE_LIMIT_BYTES` (64 MiB) of its limit is
    `OUT_OF_MEMORY` too** (`memory_limit.is_near_the_memory_limit`), because a library that
    cannot get memory raises its own error: Python's `can't start new thread`, DuckDB's
    `OutOfMemoryException` in `connect`. A `TransientSolveError`, and a `SolveError` whose
    reason is neither `SOLVER_ERROR` nor `OUT_OF_MEMORY`, keep their own. DuckDB's
    out-of-memory error near the limit therefore reports the limit, and away from it,
    at DuckDB's own query limit, keeps DuckDB's detail. A process that ends with no response,
    such as a native library that stops the process when an allocation fails (DuckDB
    aborts in `connect` under a 1 MiB allowance), is `SOLVER_ERROR`, naming the exit code. A child that SIGKILL ended, as the
    operating system's out-of-memory killer does, stays `SOLVER_ERROR`, since another
    process can send SIGKILL too, but its detail names that cause.
  - **Each solver package names its solve module in the `tz_ps_composer.solve_runtimes`
    entry-point group, under its framework's name** (`pypsa = "tz_ps_solver_pypsa.solve"`).
    The factory imports it before the limit applies, because a library loaded
    under `RLIMIT_DATA` can fail to reserve its memory, and OpenBLAS then ends the
    process. It is a declaration and not a method on the `Solver` port, because only
    this way of limiting memory needs it: a solve host in a container has a cgroup
    limit, which counts memory in use, from before the process starts.
    `tests/test_solve_process.py` fails when a `tz_ps_runner.solvers` entry has no
    entry here.
  - **`Runner`'s default registry solves in the calling process.** Only the composition
    root wraps solvers, and the tests construct `Runner` with in-process solvers.
  - The process is a change behind the `Solver` port only: no step, parameter or
    returned type of the workflow changed, so it needed no `APPLICATION_VERSION` bump.
- **Durability is the only execution path.** `tz_ps_durable_runner` holds a DBOS
  `Executor` behind the ports, is the only package that declares `dbos`, and owns its
  `durable` config section and `build_workflows_url`. See
  [Durable jobs](README.md#durable-jobs).
- **A solve that answers is three `@DBOS.step`s: `_solve_once`, `_publish_attempt`,
  `_record_outcome`.** A fourth, `_record_retries_exhausted`, records the failure when
  the last transient attempt fails, in place of the other two. Once the solve is
  checkpointed a replay reads its result rather than solving again, so a full disk at
  publish does not discard an hour's solve. `_publish_attempt` runs before
  `_record_outcome`, which is what makes `finished_at` mean readable.
  - **The steps pass values, not exceptions.** `LocalSolveWorker.publish` reports a
    storage failure in `Published.is_storage_failure`; retrying and how the run reads are
    the workflow's decisions. `LocalSolveWorker.solve` is the exception: only
    `TransientSolveError` leaves it, and an outer guard turns every other escape into an
    outcome, because an escape would strand the job in RUNNING.
  - **A storage failure records itself and then raises** (`PublishFailedError`), so DBOS
    marks the workflow ERROR. An infeasible model, a refused model and a vanished
    network are answers, not faults, and do not raise. `DurableConfig` carries a second
    retry policy for the publish.
  - **No terminal outcome is replaceable,** a storage failure included:
    `RunStore.record_outcome` refuses every write over a terminal status.
- **A failure to store the results is `STORAGE_ERROR`, never `SOLVER_ERROR`.**
  `LocalSolveWorker.publish` catches `Exception` rather than `OSError`, because the
  worker may not import the adapters whose driver errors it would have to name. A
  network or version that is gone is not a storage failure: the outcome stands and no
  version is written.
- **Bump `APPLICATION_VERSION` when the workflow's steps or parameters change.** DBOS
  recovers a workflow only when its application version matches; `runtime.py` pins it so
  an unrelated edit does not strand in-flight jobs. Recovery replays by step position and
  deserializes the recorded arguments, so adding, removing or reordering a step or a
  parameter of `solve_durably` or `import_durably` without a bump replays into the wrong
  step or raises `TypeError`. A change to a type a step returns needs one too, because
  DBOS replays the recorded value: `ImportOutcome` gaining `warnings` was the bump to 8.
  `mark_stranded_jobs_failed` fails whatever a bump strands of the solves.
  `submit_stranded_imports` runs again whatever it strands of the imports, under a new
  workflow, from the staged file (owner, 2026-10-10).
- **The retry loop lives in the workflow body, not in the step.** Each attempt is a
  separate step, so the attempt count survives a restart. **Do not turn on
  `retries_allowed`:** it is an in-process count that neither survives a restart nor
  composes with the loop — the two multiply. `DbosExecutor` resolves
  `DurableConfig.retry_policy()` once at submission and enqueues it with the workflow;
  reading `max_attempts` inside the body would let a config change land a replay on the
  wrong step.
- **`SolveRequest.solve_id` is the run id,** so it stays the same across retries. The
  worker reads it through `JobLifecycle.get_run_of_job`.
- **The worker picks its solver from `get_record`, never from `get_version`,** so no
  input number becomes a Python object in this process.
- **The worker keeps a solve's output through `RunLogWriter`** (`tz_ps_runner.worker`:
  `append_log`, `restart_log`), which `RunStore` satisfies: `Runner` hands the worker its
  own `run_store`. The log methods are not on `JobLifecycle`. Per
  attempt it calls `restart_log` before the solve, every time, so a recovered attempt that
  writes nothing still loses its stale lines, and it hands the solver a `SolverLog` that
  writes to that (job, attempt). A failed log write is a warning, never a failed solve.
  The capture sits inside `_solve_once`, so it changed no step and needs no
  `APPLICATION_VERSION` bump.

### Network file imports

- **An import is a durable job of its own, not a run.** `NetworkImports`
  (`tz_ps_composer.network_imports`) stages the file, records the request with the
  `ImportStore`, and hands the id to an `ImportExecutor`. `ImportExecutor.submit_import`
  is a port of its own in `tz_ps_ports`, beside `Executor`, because a
  solve-only executor owes an import nothing; `DbosImportExecutor` claims the import with
  `record_dispatch` and enqueues `import_durably` on the `tz-ps-import` queue, whose
  `worker_concurrency` is the solve queue's, so an import never waits behind a long
  solve. An executor that raises fails the import at once with `dispatch-error`, so the
  POST can answer 202 already `failed`.
- **`import_durably(import_id)` is three steps: `_mark_import_running`,
  `_import_staged_file`, `_record_import_outcome`.** It takes the id alone, so a replay
  reads the request and the staged file again. The steps call an `ImportSteps`
  (`tz_ps_ports`), which `NetworkImports` satisfies;
  `_build_import_steps()` in `dependencies.py` builds it, importing `NetworkImports` inside
  the function because `project.py` imports `dependencies.py`. `DurableRuntime.imports` is
  optional, and an import recovered into a runtime without one raises
  `ImportStepsNotBoundError`.
- **The staged file waits under `<root>/imports/<uuid>.nc`** (`ImportStagingSpace`,
  `IMPORT_STAGING_DIRECTORY`), not the object store, because the reader opens a path,
  and not the system temp directory, which may be small or the container layer.
  `record_outcome` records first and then discards the file, success or failure. Nothing
  yet sweeps a file whose request was never recorded (a kill between the two).
- **Start-up submits again every import with no outcome that no workflow will run.**
  `submit_stranded_imports` (`tz_ps_durable_runner.sweep`), called by
  `start_durable_runner` right after `mark_stranded_jobs_failed`, reads
  `ImportStore.list_pending_dispatches()`. An import claimed under a
  `NetworkImport.workflow_id` that DBOS does not know is submitted under that same id
  through `submit_import_workflow`, so DBOS starts one workflow however many submit it; an
  unclaimed one goes through `DbosImportExecutor.submit_import`. It checks for an outcome
  first, because the listing is a snapshot.
  An import whose workflow is live but not recoverable here, because another application
  version or executor wrote it (the predicate `mark_stranded_jobs_failed` uses), is run
  again under a new workflow id: `ImportStore.record_redispatch(import_id, held_by,
  workflow_id)` moves the claim in one write guarded on the old id and on no outcome, so
  it stays the guard as `record_dispatch` is; then the old workflow is cancelled and
  `import_durably` is enqueued under the new id. **Claim before you cancel:** a stop
  between the two leaves a claim DBOS does not know, which the next start-up submits; a
  cancelled workflow is not live, so no sweep would take it. A save that landed before the
  bump is answered by its `authoring_import_id`, as the next bullet says, so in the git
  warehouse the re-run succeeds without a second version. A live, current workflow is
  left alone. `record_redispatch` is a delegated convention (spec decision 23).
- **A replayed save answers the network it saved, not `network-exists`**.
  `Project.import_network` takes the `import_id` and passes it to
  `NetworkWarehouse.add` as `authoring_import_id`. `NetworkImports._save_network` treats
  `NetworkAlreadyExistsError` as success when the network's first version carries this
  import's id, and re-raises otherwise. A `NON_VERSIONED` backend keeps the id only until the
  network's next write, so a replay before then finds the saved network; after a later write
  it reads `network-exists`.
- **`import_staged_file` reports a failure, never raises it,** or the import would stay
  `running`. `Project.import_network` loads the file under the requested name, which the
  framework's `import_network(network, name=...)` gives the model before validating it, so
  the name inside the file never decides the import, even when empty. It saves version 1,
  titled `Import <file_name>` unless the request has a title. `_REASON_BY_ERROR` maps the error,
  first match winning: `NetworkLoadError` is `network-file-unreadable` with its
  `LoadFailureReason` as `load_failure_reason`; `NetworkAlreadyExistsError`
  `network-exists` (another write took the name while the import waited, not a replay of this import's own save);
  `ProjectNotFoundError` `project-not-found`; `InvalidNetworkValuesError`
  `invalid-network-values`; a leftover `ValueError` or `TypeError`
  `network-file-unreadable` (a file that reads but cannot be modelled). Anything else is
  `unknown` with a fixed detail, and the log holds the cause. `ImportFailureReason`
  spells each as the problem slug a refusal at submit uses. The `error` text is the
  reader's own, with the staged path replaced by the uploaded file name.
- **A reader reports what it could not carry over by logging, with a location.** It logs
  at WARNING or above with `extra=NetworkFileWarning.build_log_extra(component_type,
  name, attribute)`; a record without that extra is not reported.
  `import_staged_file` captures those records on its own thread with a
  `NetworkFileWarningHandler`, through `logging_config.add_log_handler`, which attaches a
  handler to the root
  and to each package logger `configure_logging` stopped propagating; a root-only handler
  would see nothing from `tz_ps_pypsa`. Each becomes a `WriteWarning` of type
  `network-file-warning`, located as `Type.name.attribute` with the framework's type
  name, on a failed import too. An INFO record, such as an empty unnamed row, is not
  reported. A new reader warning must pass the extra, or the import does not report it.
  The capture is complete under `configure_logging`, which never sets a package logger
  above WARNING, and under Python's default logging. A caller's own configuration that
  drops WARNING records from a reader's logger drops them from the capture too.
- **A successful read logs one INFO line on `tz_ps_composer.network`.**
  `Network.load_network_file` gives the file, the framework, the network, and the counts
  of components, timesteps, series (`ValueKind.SERIES` parameters), captured warnings and
  those of them with `value_left_out`. It names the file by `file_name`, which the import
  job sets to the uploaded name, so the staged `<uuid>.nc` never appears, and by the
  path's own name when none is given. The line means the file was read, not that the
  network was saved: a save can still fail after it. A failed read, and
  `Network.import_network`, log no line. Its warning counts hold under the same terms as
  the capture.
- **An import leaves out a value the framework refuses, rather than failing the file**
  (owner, 2026-10-13). `tz_ps_pypsa.invalid_values` holds it. A static value refused at
  one field of one component is left unset, so the framework's default applies; a series
  holding a refused value is left out whole. Each is logged with
  `build_log_extra(..., value_left_out=True)`, which `NetworkFileWarning.value_left_out`
  carries and the import resource reports as type `network-file-value-left-out`, for a
  person to put right in the editor. A component that cannot be built without the value
  (a required field such as `bus`) fails the import as `invalid-network-values`. An error
  located at no single field keeps the generic-component fallback, which still holds
  none of the values left out. An unreadable file and a time axis the reader refuses
  still fail the import. Only what the framework's models
  refuse is left out: a dangling reference or a number outside its range imports as it
  stands, as before.
- **A PyPSA import strips the whitespace at the start or end of a component name**
  (owner, 2026-10-21), because a component refuses such a name and the generic
  fallback refuses it too. `tz_ps_pypsa.component_names` runs before the static pass. It
  renames the component's static row, its series and curve columns, and each reference
  value that names it, read from the framework's `FieldReference`s. When two names of one
  type are the same once stripped, the name already clean is kept, else the first in the
  file, and each other component is left out. Each change is a `network-file-warning`
  located at the new name. A name in a custom constraint's expression is not changed.
- **A PyPSA import reads custom constraints from `n.meta["composer"]["constraints"]`.**
  PyPSA writes `n.meta` into a `.nc` file as one JSON attribute, which
  `tz_ps_reader_pypsa` reads onto `ReadNetwork.meta`. The key is a list of
  `{name, expression, description?}`, nested under `composer` as a PyPSA user writes it;
  a dotted `"composer.constraints"` key is not read. `tz_ps_pypsa.constraint_import`
  checks the list as a save does, through `NetworkModel.check_constraints`. A constraint
  with an error is left out and reported, and one with only warnings is kept and
  reported, each as a `network-file-warning` located `constraints.<name>.expression`. A
  `composer` that is not an object is one warning at `constraints`. A
  key that is not a list, `null` included, is one warning at `constraints`, and a member
  that is not a constraint object, or that repeats a name in any case, is one warning
  each. A `meta` attribute that is not JSON, or not a JSON object, is one warning at
  `meta`, and the import goes on as if it were empty. The import never fails for them. "Custom constraints aren't carried by .nc files" is not a warning: the
  frontend's import summary shows it when a `.nc` import holds no constraints.

### Results

- **Results are the network version a run authored; there is no results store.**
  `Runner.get_result` reads the version `Run.output_version_id` names and projects it
  through `tz_ps_runner.fold.build_run_result`, which needs the framework registered.
  A run whose authored version has been deleted raises `UnknownResultError` (409
  `results-expired`). The write never makes a Python float per number; the read does,
  by design, because `get_version` materialises the model — a year of hourly results is
  about 3.5 GB of floats.
- **A run keeps the project name it was solved under.** `get_result` and the worker's
  publish resolve it with `worker.read_current_key`. A publish meeting
  `NetworkNotFoundError` retries once if the name now resolves differently, or a rename
  landing mid-publish would drop a succeeded solve's version.
- **The objective and the solve time are network metadata, not an outcome.** A solver
  writes them into the output document's `metadata` as `OBJECTIVE` and `SOLVE_TIME`;
  `build_solved_document` copies them, and `build_run_result` reads them back as
  `RunAttribute` values. The runner never reads either off the solve.
- **A custom constraint's result is network metadata too.** A solver writes
  `build_constraint_binding_key(name)` (a bool) for each constraint it applied, and
  `build_constraint_dual_key(name)` (a number) when the solve has a dual, which a MILP does
  not. `build_run_result` reads them back in the network's order as
  `RunResult.constraints`, which both results routes answer as `constraints: [{name, dual,
  binding}]`. The PyPSA solver compiles each constraint in
  `tz_ps_solver_pypsa._custom_constraints` through `extra_functionality`, named
  `Composer-<name>`, leaving inactive components out and counting a quantity that matches
  nothing as 0. A constraint left with no decision variable fails the run before the solve
  with `FailureReason.INVALID`, naming it, and the version that run authored reads
  `invalid`. The Calliope solver compiles them in
  `tz_ps_solver_calliope._custom_constraints` to one maths file applied after
  `Global.math` as `composer_constraints` (`tz_ps_calliope.rules.CONSTRAINTS_MATH_NAME`,
  which `Global.math` may not hold, so a save naming it there is refused), each
  constraint named `composer_<n>` by its
  place in the list (Calliope takes one snake_case word). A filter's matches become a
  boolean lookup `composer_<n>_term_<p>` in `data_definitions`, declared in that maths file
  and applied as `where(variable, lookup)`, so no label reaches a string Calliope parses,
  whose parser refuses one that is not a plain word or that names a maths component. A
  flow is weighted by `timestep_weights`. The dual is `backend.shadow_prices.get`, which
  answers NaN for a MILP, and is then left out.
- **A run keeps a copy of both, so a listing reads no version.**
  `LocalSolveWorker.record_outcome` reads them off the authored version's record
  (`get_record`, never the model) and passes them to `record_outcome` as
  `RunMeasurements`, which the run store writes beside `output_version_id` and keeps
  only for a success. A failed read or conversion costs the measurements, not the
  outcome. The objective is stored as
  text, so a non-finite one keeps its `ExtendedFloat` sentinel.
- **`Project` owns the by-name method; `Network` offers the self-named call over it.**
  `Network.save` delegates to `Project.save_network`, `_save_before_solving` to
  `save_network_version`, and `get_results`/`has_results`/`list_versions`/
  `load_current_network` follow.
- **A `Network` answers for the version it holds:** `get_results` answers the solve
  that ran against it, or the version itself when a solve wrote it. `list_versions` is
  unscoped. A `Network` carries the `VersionInfo` it was read at, and a stale one is
  refreshed by rebinding — `load_current_network` answers a new object, so a read never
  drops unsaved edits.
- **`get_results` takes no status and no version.** `SUCCEEDED` is the question, and the
  only arguments narrow the search: `run_id` and `parent_version_id` on `Project`,
  nothing on `Network`. Another outcome is found with `list_versions(name, status=...)`;
  one version is read with `get_network(name, version_id=...)`.

### Handover & object store

Design: `docs/specs/2026-09-10-object-store-port-design.md`,
`2026-09-14-warehouse-handover-codec-design.md`,
`2026-09-15-runner-passes-keys-design.md`, `2026-09-15-solver-handover-design.md` and
`2026-09-15-composer-object-store-design.md`.

A year of hourly results is about 110 million numbers, so **on the write path none may
become a Python object in either direction.** A solver reads the two streams of its
input handover and writes the two of its output handover; it names no file.
`tz_ps_models.SERIES_COLUMNS` is the whole agreement on the parquet; the solver's use of
DuckDB binds that solver alone.

#### Object store

- **One `ObjectStore` reads and writes any object, addressed by `ObjectKey`,** with no
  factory. The warehouse and the solver each receive a store, never an adapter.
- **A read answers `SeekableBinaryStream`, a write `WritableBinaryStream`; neither is a
  `BinaryIO`,** which lists both `seek` and `write`, so a checker would accept a stream
  that raises when used. A parquet reader seeks to the footer first. A real file object
  satisfies both. Do not widen `WritableBinaryStream` to promise `seek`: it would close
  off a streaming upload.
- **A write is a context manager; a read is not.** `open_for_write()` changes the object
  only when the block exits without an exception, so a crashed solve never leaves a
  half-written object that reads as whole.
- **`ObjectStore.discard` removes and never raises;** an object store repeats a delete
  after a crash.
- **`LocalObjectStore`:**
  - validates that a key resolves under its root (`Path.resolve`, to catch a symlink),
    and `_iterate_keys_below` skips a symlink too, or the sweep that lists then discards
    would strand on it;
  - writes to `<object>.<32 hex>.part` and then `os.replace`, and a listing skips that
    form, because a caller lists while a solve writes and would delete a key that is not
    an object. It does not retry a refused rename, and cannot reach
    `_paths.write_atomically` across the layers contract;
  - maps `FileNotFoundError`, `NotADirectoryError` and `IsADirectoryError` on a read to
    `ObjectNotFoundError`, and `exists` asks `is_file`;
  - `discard` removes each directory it emptied, never the root, stops on any `OSError`,
    and removes nothing for an absent key, so a repeat cannot remove a directory another
    write is about to use;
  - does not create its root until the first write.

#### The DuckDB bridge

- **DuckDB reaches a stored object by two fixed names, so no key leaves it.**
  `StoredObjectFileSystem` is bound to a series `StoredObject` and an optional topology
  one, and serves `SERIES_URL` (`handover://series`), plus `TOPOLOGY_URL` when it holds a
  topology, in modes `rb` and `wb` only (`ab` would truncate and `xb` would replace).
  `build_for_handover` binds both objects of a `NetworkHandover`.
- **A write through the bridge commits on close, and does not carry the atomic-write
  rule:** fsspec gives `close` no exception state, and DuckDB closes the handle itself.
  **A caller whose DuckDB write raises must `discard`** — `NetworkHandover.discard`
  removes both objects and never raises. Both `write_handover` implementations hold this
  in the adapter, not the codec, and `tz_ps_solver_support.write_output_handover` holds it
  for every solver.
- **Every `COPY ... TO` through the bridge carries `PARQUET_COPY_OPTIONS`**
  (`FORMAT PARQUET, USE_TMP_FILE FALSE`). Without it DuckDB writes `tmp_<name>` beside an
  existing target and renames, which neither filesystem serves, so a retried attempt
  fails with an IO error.
- **`_WriteThroughStream` reports its wrapped stream's capability:** `seekable()` answers
  from the stream, and `seek`/`tell` raise `io.UnsupportedOperation` when it cannot.

#### The handover

- **A handover key derives only from the job id and the attempt number.** One attempt
  holds `handover/<job_id>/<attempt>/input/` and `.../output/`, each with
  `topology.json` and `series.parquet`, under the object store root
  `<root_path>/objects` (`StorageConfig.object_store_path`). A uuid or a timestamp would
  make a replayed publish read what the solve never wrote. `handover` is a constant in
  `tz_ps_runner` that nobody configures; the root is not `<root_path>` itself, or a bad
  key could write over `state/jobs.sqlite`.
- **It is deleted by an action, never by a clock.** `record_outcome` deletes it once the
  attempt is recorded, and the start-up sweep (`discard_orphan_handovers`) discards those
  whose job is gone. `discard_handovers` and `list_job_ids` scan a prefix, and
  `iterate_keys_under` matches whole segments, so `handover/job-21` is not under
  `handover/job-2`.
- **The runner makes both handovers, and a solver makes no key.** `SolveRequest`
  carries `input_handover` and `output_handover`, from
  `HandoverSpace.build_input_handover(job_id, attempt)` and `build_output_handover`, so a
  retry is given its predecessor's handover. `build_handover_from_record(record)` is the
  way back from a checkpoint; `HandoverSpace` is the one holder of the store in
  `tz_ps_runner`. `solve_id` names the work for logs and remote solvers and decides no
  key.
- **A `NetworkHandover` holds one `ObjectStore` and two private keys, and gives out
  neither.** Topology is JSON and series are parquet, whatever the network's size.
- **A handover crosses a checkpoint as a `NetworkHandoverRecord`.** `as_record` and
  `build_from_record(record, object_store)` are the only code that reads or builds a key.
  Do not pickle a handover: it would carry the dead process's storage root, and the
  store class's import path, so a rename breaks every in-flight workflow.
- **A handover is a copy, never a reference to where the numbers sit.** Git keeps series
  as blobs, and a remote solve cannot reach the warehouse's disk. Git storage itself does
  not use the object store.
- **Neither direction of a handover copy makes a Python object of a number.** Stored
  parquet goes to the handover in one `COPY` and back the same way; only a series held
  inline passes through Python, at most `DEFAULT_MAX_INLINE_SERIES_LENGTH` long.
- **No `.nc` file passes between packages.** A reader opens one at the edge with
  `tz_ps_reader_support.open_dataset` and discards it.

#### Solvers

- **The composition root creates a solver through `SolverFactory`; no caller of `solve`
  creates one.** `SolverRegistry` loads each from the `tz_ps_runner.solvers` entry-point
  group and calls its factory once with the one `SolverDependencies` (an `ObjectStore`
  and an optional `SolveLimits`). A fact about the machine goes in at creation
  (`SolveLimits`); a fact about the work goes in with the call (`SolveRequest`). A caller
  of `tz_ps_runner` must never need a solver's memory limit. `SolveLimits` names a
  memory budget and a spill directory, not DuckDB; `spill_directory` is local scratch,
  never a storage address.
- **A solver reports its output to `SolveRequest.log`, a `SolverLog`,** whose default
  discards. An implementer of `SolverLog.write` must accept a call from any thread and
  must not raise; a solver may ignore the sink. The PyPSA solver passes `log_fn` a file
  under `<spill_directory>/solver-logs/` (the system temp directory with no
  `SolveLimits`), reads it every `log_poll_seconds` on a thread, and routes the `pypsa`
  and `linopy` records to the solve that made them through a contextvar, not a thread
  filter, lowering those loggers to INFO while any solve runs. **Do not
  pass `log_to_console=False`:** the owner chose to keep HiGHS on the server's console.
  HiGHS writes from C to file descriptor 1, so never redirect it to capture the output;
  that would take every concurrent solve's and the server's own.
- **A framework declares its solve options; its solver narrows what depends on the
  machine.** `Framework.solve_options` (`tz_ps_models.SolveOptions`) lists each option's
  type, default, description, allowed values, minimum and the conditions it applies
  under; it is part of `revision`. A solver that is also a `SolveOptionsBuilder`
  (`tz_ps_ports`) narrows it in `build_solve_options`, reading the machine once at
  creation: `PyPSASolver` narrows `solver`, which PyPSA declares open, to
  `linopy.licensed_solvers` (`available_solvers` is only what is installed), and `method`
  to the values a throwaway `highspy.Highs()` accepts, because linopy ignores a refused
  HiGHS option and solves with the default. A solver that is not one publishes the
  declared options unchanged. The PyPSA solver maps `SolveRequest.params` onto `optimize`
  in `_optimize_call.py`, reading only names the framework declares, so an unknown key
  never reaches PyPSA; the HiGHS options go into `solver_options` under HiGHS's names.
  With no params the call is `optimize(include_objective_constant=False)`. The call it
  makes, without `log_fn`, is the solver log's first line, source `composer`.
- **A raw solver option is accepted only by name, from an allow list** (owner,
  2026-10-13). A `mapping` option admits only its `allowed_keys`, so a key it does not
  list is 422 at `body.solve_params.solver_options.<key>`. A raw option reaches the
  solver unchecked, and HiGHS's `solution_file` and `write_*` options write to the
  server's disk. `HIGHS_SOLVER_OPTIONS` (`tz_ps_pypsa.solve_options`) is the HiGHS list,
  and an addition must touch no file, log, clock or process and repeat no declared
  option; another solver takes no raw option until it has a list of its own.
  `_optimize_call.py` passes only listed keys too, so params that skipped the check
  never reach HiGHS.
- **The PyPSA solver deletes every file in `<spill_directory>/solver-logs/` when it is
  created** (owner, 2026-10-10). A file is left there by a process killed mid-solve, or
  on Windows when HiGHS still held it as the solve ended; the delete at the solve's end is
  best effort and logs a warning. The composition root creates the solver once, in
  `build_runner`, before `start_durable_runtime` launches DBOS, so no solve of this
  process is running yet; a file that cannot be deleted logs a warning and is skipped.
  Each solve process creates a solver of its own, whose spill directory is that solve's
  directory, so its sweep finds nothing of another solve's.
  **Never create a second solver with the same `SolveLimits` while the first can be
  solving:** its sweep would delete the running solve's file. With no `SolveLimits`
  nothing is swept, because the system temp directory is shared.
  `tests/test_dependencies.py` checks that the files are gone when DBOS launches. The
  same holds for `discard_left_solve_directories`, which `build_solvers` calls on
  `<root_path>/solve-processes/` before the runtime launches: it deletes a running
  solve's directory too.
- **A solver writes status `succeeded` and no other.** A failed solve raises and writes
  no handover (`SolveAttempt.handover = None`); the runner then writes the failed
  attempt's version as `update` with content None and a status. The runner must not
  write a failure handover itself, which would teach it the warehouse's document format.
  Where a handover exists, the publish passes no status and the document decides.
- **A solver accepts a closed set of run-parameter keys and fails the run naming any
  other**, with `FailureReason.SOLVER_ERROR` and the accepted keys in the detail,
  so a misspelt option never solves with the default. Calliope's set is
  `tz_ps_solver_calliope.parameters.ACCEPTED_PARAMETERS`; PyPSA applies the rule when it
  takes params (#39). The run route takes no params, so only `Network.solve` passes any.
  `solver_options` is closed the same way, by an allow list of option names
  (`ACCEPTED_SOLVER_OPTIONS`), because several HiGHS options write files on the solving
  host; PyPSA must apply the same list when #39 lets params reach its solver.
  Calliope runs on the HiGHS backend only (`ACCEPTED_BACKENDS`): `solver` and `solver_io`
  are not accepted, because only Calliope's Pyomo backend reads them and there `solver`
  names a program to run on the solving host. Both the run check at submission and the
  solver refuse any other backend. `shadow_prices` is not accepted either, until solve
  options can hold a list.
- **A solved frame may hold NaN, and the output handover keeps its row.** DuckDB reads a
  pandas NaN as NULL and a plain `UNPIVOT` drops a NULL, so a timestep would go missing
  and the warehouse would refuse the series. `_output_handover` unpivots with `INCLUDE
  NULLS` and writes NaN back; the results read then leaves that series out whole.
- **A solver reads series from the parquet object, never from the document.** When it
  rebuilds a `NetworkModel` from the topology it keeps the fields `Parameter` declares
  (`tz_ps_solver_support._input_document._PARAMETER_FIELDS`) — an allow list, not a deny list of the
  warehouse's tags.
- **Sort before you reshape, and sort the column list the same way.**
  `tz_ps_solver_support.read_wide_frames` reshapes one `fetchnumpy` array into wide frames
  (a `PIVOT` cannot spill). A
  reshape over physical order puts one component's numbers in another's column **and
  reports no error**, because `DISTINCT … ORDER BY` is lexical (`gen_10` before
  `gen_2`). `_wide_frames._read_values` carries `ORDER BY timestep_index,
  component_name` and `_read_component_names` the matching `ORDER BY component_name`;
  delete either and the other is wrong. A row count other than `components × timesteps`
  raises `RaggedSeriesError`.
- **The memory bound measures the publish path, not a PyPSA solve.**
  `tests/test_solve_memory.py` solves 8,760 snapshots over twenty generators and reads
  the `tracemalloc` peak, which counts Python's allocator and not NumPy buffers. The
  bound is a fixed number with its measurement beside it. **Add no memory bound for the
  results read path:** a results read makes a Python object per number by design. The
  input series read is the exception, with its own bound (see `GET …/series` above).

#### Changing a network's series

- **`Project.write_series` stages the body to parquet, and the transport never sees
  parquet.** The body keys components by the plural url token and storage keys them by
  the singular component type, so `tz_ps_composer` is where the two meet: above the
  warehouse, which must never see a url token, and below `tz_ps_http`, which would need
  DuckDB in its wheel. One DuckDB statement reads the staged JSON, maps the token through
  the framework's `ComponentTypeSpellings`, and writes the parquet the warehouse already
  takes.
- **Do not carry the raw JSON value through the levels of that statement.** It is one blob
  per row, so the cost grows with the series count times the document size, and a year of
  hourly values for forty generators exhausted the DuckDB memory limit that way. Cast the
  document to a nested `MAP` once, then unnest it. `tests/test_series_patch_memory.py` fails if
  that goes, because it asserts the peak does not grow with the count of numbers rather
  than asserting an absolute bound — DuckDB's JSON reader takes a fixed read buffer of
  about 33 MB through the fsspec bridge, so a small bound would fail on the buffer alone.
- **`write_series` takes a stream of bytes or a `SeriesPatch` mapping.** A stream keeps
  every number out of Python, because DuckDB reads it; a mapping cannot, because its
  numbers are Python floats before the call. A union rather than two methods, for the
  reason `update`'s content is a union.
- **The route streams the body to staging.** `update_network_series` hands
  `write_series` an iterator that awaits each chunk of `request.stream()` on the event
  loop from the worker thread, so Python never holds the body whole. DuckDB does: it
  parses the one JSON object within its memory limit, and the staging sets
  `maximum_object_size` to the bytes written, because the 16 MiB default refuses a larger
  body.
- **A staged object never outlives the call that made it.** One change stages
  `upload/<staging_id>/series.json` and `upload/<staging_id>/series.parquet`, never
  anything under `handover/<job_id>`, which `discard_orphan_handovers` sweeps by job — a
  change names no job. `write_series` discards both in a `finally`. There is no sweep,
  because only a process killed mid-call leaves an object behind, and the route passes the
  correlation id as the `staging_id` so the key names that request's log line.
  `tz_ps_composer` owns `STAGING_KEY_PREFIX` as `tz_ps_runner` owns `handover`, and nobody
  configures either.
- **A written series is refused as a whole where a solve's is filtered.**
  `build_version_with_incoming_series` drops a solved series naming a component the network no
  longer holds, because the solve still produced results. A person's is refused by
  `_series_change_validation.ValidatedSeriesReader` when any series names an absent
  component, names an attribute that cannot carry one, holds a count that is not the
  network's timestep count, or indexes those timesteps as anything but 0 to n-1, with
  `SeriesChangeRefusedError`.
  A removal naming an absent component is refused the same way, and so is a change that
  writes and removes one series. The staging refuses, before the warehouse, a url token the
  framework does not declare (located in the caller's own spelling, because no component
  type answers it), a series the body names twice, and a series holding `null`. DuckDB
  keeps both entries of a repeated JSON key, which is why the repeat needs its own check.
  So is a value that is not a JSON number or one of `"Infinity"`, `"-Infinity"` and
  `"NaN"`: a boolean, any other string, an array or an object. Each value is read as JSON
  and converted in the statement, because casting the document to `DOUBLE` takes `true`,
  `"1.5"` and `"inf"` as numbers. A
  body that is not the series shape, or that names no series, is
  `MalformedSeriesChangeError`, 422 `malformed-series-change`.
  Every series refused by one of the first three is reported together, so a client fixes a
  body in one round trip. Misindexed series are reported together too, but before the other
  checks run, because `read_lengths` raises before it answers any length. No client can
  cause that, since the route generates `timestep_index` with `generate_subscripts`.
- **`ValidatedSeriesReader` reads the lengths once and holds them**, because
  `build_version_with_incoming_series` tags the document from that answer and the merge
  has to see exactly what was validated.
- **Removed series reach the warehouse as a Python value**, because a removal carries no
  numbers. `build_version_without_removed_series` drops each from the document, the
  values that left it and the series kept from the previous version alike, writing
  nothing in its place.
  Both warehouse adapters and the git adapter's JSON mirror apply it.

#### The warehouse side of a handover

- **The warehouse names no solve and builds no key.** It writes an input handover with
  `write_handover(key, handover, version_id)` and reads incoming parquet with
  `ParquetSeriesReader`; who produced the numbers is a `RunAttempt`.
- **A run's version is built by `_solved_document.build_solved_document`:** the
  parent's parameters with its outputs dropped, plus the solved output parameters,
  metadata and status, and the parent's timesteps or the solved ones when the parent
  declares none. The status comes from the handover, never from an `Outcome`.
- **A handover's format is fixed and a stored version's is not.**
  `_handover_codec.HANDOVER_INLINE_LIMIT` is 0, so every series leaves the handover's
  document; `DEFAULT_MAX_INLINE_SERIES_LENGTH` governs a stored version. A constant and a
  curve stay in the document (`is_a_series`). **Write no new code that splits a series:**
  `build_version_to_write` does it.
- **The split reads the `form` tag before it counts anything.** A stored document holds
  `"form": "parquet"` and a `length` for a series it sent to parquet; a split that
  counted first would retag it `inline` with no numbers. Such a parameter keeps its tag
  and length and is named in `VersionToWrite.series_to_copy_from_previous_version`.
- **A version authored from a stored document copies the parent's parquet, by name.**
  `_write_record` writes a fresh partition and then discards the parent's, so that is the
  only moment they cross. `StoredSeries.write` takes `SeriesToCopy[StoredSeries]`
  (built by `SeriesToCopy.build_if_any`) as a third source,
  `UNION ALL BY NAME` with a `SEMI JOIN`. The caller supplies the parent's `StoredSeries`; the codec never derives
  one. **Never take the parent's directory whole:** it holds the parent's results. A
  name the update supplies is dropped from both the kept list and the document, or one
  identity is held twice.
- **A handover series naming a component the network does not hold is left out** by
  `build_version_with_incoming_series`. Kept, every later read of the network would be refused.
  Nothing above the warehouse filters a solver's series.

#### The warehouse write

- **A write never dumps a model's series to JSON.** A write path takes
  `NetworkModel.serialize_with_series_lengths()`, which writes each series as its identity and
  a `length`, and `NetworkModel.iterate_series_values()`, which gives each series' own array.
  `build_version_to_write` takes both. Do not call `model_dump(mode="json")` on a write path:
  it makes a Python float for each value.
- **The values reach DuckDB in parts of `PART_VALUE_COUNT` (one million).**
  `_series_view.create_series_view` writes each part to a parquet file in a scratch folder
  and reads the files back as one view, so DuckDB never holds every value. Open it through
  `_series_codec.open_series_connection`, which removes the scratch folder after the
  connection closes, because Windows cannot remove a file that is open. A part carries a NaN
  flag, because DuckDB reads a NaN in a numpy array as NULL.
- **A partitioned `COPY` sets `partitioned_write_flush_threshold` to 122,880 rows**, DuckDB's
  own row group size. At the default a write of ten million values held about 18 bytes more
  for each value.
- **An inline series spells a non-finite number as a string** of `NON_FINITE_BY_SPELLING`,
  whatever spelling the stored document held: a bare `NaN` token and `null` read back, and
  the next write spells them as strings.
- **`libs/tz_ps_datawarehouse/tests/test_write_memory.py` holds a write to a cost for each
  value.** A child process writes about one million and about ten million values through
  `NetworkWarehouse.add`, and the test limits the growth of its RSS for each added value.
  RSS, because `tracemalloc` does not see what numpy and DuckDB hold.

## Naming

One vocabulary for the whole backend. A reader must answer two questions from a name
alone: what does this call do, and what happens when the thing is absent?

These rules cover the names this repository owns. A published name is a contract and is
not free to change: an HTTP `operation_id`, a response field, a config key and a stored
JSON key all stay until a decision moves them.

### The verbs

| Verb | Means | When absent | Do not use for |
| --- | --- | --- | --- |
| `list_` | Every known member, as a `list` | empty list | a scalar; one member |
| `iterate_` | Every known member, one at a time, as an `Iterator` | yields nothing | a set a caller always holds whole, which is `list_` |
| `get_` | Fetch one existing thing by key | **raises** | a read that can answer nothing, which is `find_` |
| `find_` | Fetch one thing by key | **returns `None`** | a lookup whose absence is a fault |
| `read_` | Bytes, rows or fields from a named source | raises | an in-memory projection |
| `open_` | A stream onto one named source, which the caller reads or writes through | raises on a read | a call that answers the content itself, which is `read_` |
| `load_` | A whole model from a source, parsed and checked | raises | raw bytes, which is `read_` |
| `parse_` | Text or a raw mapping into an object | raises | anything that touches a source |
| `build_` | Assemble a new value or a wired object, in memory | no absent case | anything that writes to storage, which is `create_`; a number worked out by arithmetic, which is `calculate_` |
| `calculate_` | Work a number out by arithmetic | no absent case | a number read from a source or looked up, which is `read_`, `get_` or `find_` |
| `create_` | Write a new record to storage | raises when it exists | a value built in memory, which is `build_` |
| `save_` | Write the whole current state of a record | creates it | a change to one field, which is `update_` |
| `write_` | Persist bytes or an object to a named place | no absent case | an in-memory change, which is `set_` |
| `add_` | Attach a new member to a container that exists | raises on duplicate | creating the container |
| `append_` | Write new members after the last one of an ordered, stored sequence | raises when the sequence's owner is absent | a member that must be unique, which is `add_` |
| `set_` | Replace the value of a named slot, in memory | writes it anyway | storage |
| `clear_` | Empty a named slot, in memory | returns, never raises | storage |
| `update_` | Change something that already exists | raises when absent | creating |
| `rename_` | Give a stored record a new identity, keeping its history | raises when absent | an in-memory relabel |
| `copy_` | Write a new record from an existing one, under a new identity | raises when the source is absent or the target exists | moving a record, which is `rename_` |
| `delete_` | Remove from storage, permanently | raises when absent | an in-memory container |
| `restart_` | Drop what a stored sequence holds so far, so that its writer can write it again from the start | raises when the sequence's owner is absent; an empty sequence stays empty | removing the owner, which is `delete_` |
| `remove_` | Take a member out of an in-memory container | `None`, or `_if_present` | storage, which is `delete_` |
| `discard_` | Best-effort removal, where absence is not a fault | returns, never raises | anything that must raise |
| `record_` | Write a fact about work that already ran | reports a disposition | a path where a repeat is a fault |
| `mark_` | Advance a stored record to a named state | raises | an in-memory flag |
| `validate_` | A guard. Raises when the thing it names is not valid, and answers that thing or nothing | no absent case | a read whose absence is a fault, which is `get_` |
| `is_` / `has_` / `can_` / `holds_` | A predicate, returning `bool` | answers `False` | anything that raises |
| `normalise_` | The canonical form of a value | raises | a check that returns nothing |
| `serialize_` | A model into its wire or storage shape | no absent case | reading one back, which is `parse_` |
| `encode_` | A value into a restricted alphabet, one way | no absent case | a reversible transform |
| `as_` | The same value in another form | `None` | a conversion whose failure is a fault, which is `parse_` |
| `hash_` | A digest | no absent case | a value a caller must read back |
| `import_` | Ingest an external format into a domain model | raises | internal conversion |
| `migrate_` | Move stored data to a newer layout | raises | a data change with no revision behind it |
| `configure_` | Apply settings to a process-wide resource | no absent case | a value a caller holds, which is `set_` |
| `start_` | Begin a process-wide resource, and bind what it needs | raises on a second start with different settings | an object a caller holds, which is `build_` |
| `stop_` | End a process-wide resource | returns, never raises | an in-memory slot, which is `clear_` |
| `extract_` | Copy bytes out of a container store, onto the disk | raises | a read that answers the bytes, which is `read_` |
| `log_` | Write a message to the log about a condition, and change nothing | writes nothing | a path that must also raise |
| `raise_` | Raise the exception it is given, after recording it | raises, always | an exception the caller raises itself |

No cell in the table is empty. **`no absent case`** means the call looks nothing up, so
there is nothing that can be absent. The column answers one question only: what the call
does when the thing it names is not there. It does not say whether the call can fail for
some other reason, and any call that touches the disk can still raise.

Four notes on the table.

- **`record` is also a noun here.** `NetworkRecord` and `_paths.record_lock` hold the noun.
  The verb row applies to a method that writes an outcome, such as
  `RunStore.record_outcome`.
- **A read that substitutes a default is neither `get_` nor `find_`.** It never fails and
  it never answers `None`, so neither row describes it. Name it for the answer it always
  gives. `get_framework_or_fallback` is one of these, and **The exceptions to every rule
  above** records it.
- **A domain verb is not in the table.** A name may use a domain verb when it names an
  action of the domain: `solve`, `publish`, `commit`, `submit`, `discover`. Every other
  verb must come from the table. **Adding a verb** below says what to do when none fits.
- **`calculate_` says the brackets are earned.** A property promises a cheap read of what
  the object already holds, so a number a reader could mistake for one must say that it is
  worked out. `RetryPolicy.calculate_backoff_seconds(attempt)` raises a number to a power;
  `RetryPolicy.backoff_seconds` is the field it starts from.

### Making a new thing: `build_`, `create_`, `add_`

The three split by where the new thing goes. `make_` is not one of them, and neither is a
second verb for the same step.

- **`build_` assembles a value in memory and writes nothing.** A framework builds a
  component from a mapping, so that call is `build_component` in the contract and in every
  framework package that implements it.
- **`create_` writes a new record to storage, and raises when the record exists.**
  `ProjectWarehouse.create` and `RunStore.create_job` hold this meaning.
- **`add_` attaches a new member to a container that already exists, and raises when the
  member is already there.** `Network.add_component` adds to a network, and
  `NetworkWarehouse.add` adds a network to a project. A call that overwrites instead of
  raising must say so, as `NetworkModel.add_or_replace` does.

### A read that can answer nothing

`get_` is absolute. Every `get_` raises when the thing is absent, which the storage
contracts already hold to (see **One shape across all of them** above). `find_` is the word
for a read that answers `None`.

A caller who wants to know whether a thing is there asks the predicate: `exists` on a
storage contract, or `has_...` elsewhere. Do not widen a `get_` to `X | None` to save that
second call.

Results follow the same rule. `Project.get_results(...)` answers a `Network` and raises
when the network holds none, and `Project.has_results(...)` is the question form.
`Network` carries the same pair, scoped to the version it holds.

`get_` promises a read, so a `get_x()` that builds `x` on first call breaks it. The
composition root is the one place that does, recorded under **The exceptions to every
rule above**.

### An object read and a record read

On `tz_ps_composer`'s Python API, the plain name answers the object a caller acts on, and
the name that carries `_record` answers the stored value without building the object's
model. `list_projects()` answers `Project`s and `list_project_records()` answers
`ProjectRecord`s; `get(name)` and `get_project_record(name)` are the same pair. A
record is frozen, so it can be displayed, sorted, compared and serialised.

The web service reads the `_record` form, and so does any caller that serves a listing. A
route reaches for an object only to act on it (create, update, delete, save, solve) or to
read a model, which has no record form. A route that acts builds its body from the record
the object holds after the action, such as `Project.record`, and does not read again. A
`Network` holds no record, so `create_network` reads `get_network_record` after its save.

The rule stops at the composer. The warehouse ports keep one set of methods under plain
names that answer records (`ProjectWarehouse.get`, `.list`, `NetworkWarehouse.get_record`,
`.list_records`), and must not gain object/record pairs.

### One word for a guard

A call that checks a condition and raises is `validate_`. Do not spell it `refuse_`,
`reject_`, `verify_` or `require_`. Name the thing it checks, so
`_validate_attribute_spelling` reads as one sentence.

A `validate_` may answer the thing it checked, or nothing. `validate_addressable_name`
answers the name it was given, and `_validate_attribute_spelling` answers nothing. The
name of the thing is the same either way, so a reader does not have to learn a second
verb for the second shape.

A call that checks a condition and answers a value that is not the checked thing is not a
guard. Name it for the value it answers.

A read that raises when the thing is absent is not a guard either, however much checking
it does to decide that. That is `get_`, and `Framework.get_component_type` is one.

A pydantic validator takes the same word with a leading underscore. The underscore is what
separates the two: a reader calls `validate_...`, and only pydantic calls `_validate_...`.

### A preposition goes after the verb, never in front of it

A call takes a verb from the table at the front of its name. A preposition can follow the
verb and its object, and only when the preposition names the relation:
`list_paths_under(root, commit)`, `iterate_keys_under(prefix)`, `get_run_of_job(job_id)`.

A name that is a noun and a trailing preposition takes a verb. The preposition on its own
says nothing about what the call does, or about what happens when the thing is absent:

- `results_of(network)` becomes `build_run_result(network)`.
- `values_of(identities)` becomes `read_values(identities)`.
- `backoff_for(attempt)` becomes `calculate_backoff_seconds(attempt)`.
- `network_record_at(root, project, name)` becomes
  `build_network_record_path(root, project, name)`.

`_at` is the word that fails hardest: the same suffix can name a path built from segments
and the segments parsed back out of a path, which do the opposite. A leading verb
separates them: the first is `build_`, and the second is `parse_`.

### An error type

**Every exception class ends in `Error`.** Do not spell it `Failure`, `Fault` or
`Problem`. `SolveError` and `TransientSolveError` are the pair a solver author reads
together, so they end in the same word.

**Say what happened, never what an infrastructure word could also mean.** Several domain
words are also software words: *network*, *connection*, *link*, *node*, *bus*, *load*,
*store*. `UnknownNetworkError` reads as a network error of an unknown kind;
`NetworkNotFoundError` reads one way. Do not name an error
`<DomainWord><VagueNoun>Error`. `UnreportableObjectiveError` (`tz_ps_http/errors.py`) is
the right shape.

**`Unknown` and `NotFound` are different.** `Unknown` means a name is not in a
vocabulary, so nothing was searched for: `UnknownFrameworkError`, `UnknownSolverError`,
`UnknownComponentTypeError`, `UnknownAttributeError`. `NotFound` means a lookup ran and
found nothing, which is every storage read: `NetworkNotFoundError`,
`ProjectNotFoundError`, `VersionNotFoundError`, `ComponentNotFoundError`,
`RunNotFoundError`.

**The slug is the check on that pair.** A class in `_PROBLEM_BY_ERROR` named
`Unknown...` must not publish `...-not-found`, nor a `...NotFound...` class `unknown-...`.
Other classes and slugs may use different words (`DuplicateComponentError` publishes
`component-exists`). Do not fix a mismatch by changing the slug, which clients match on;
the class name is the free half.

### The series nouns

These types carry a set of numbers between a client, a solver and storage, and each one
belongs to a different step of that path. The qualifier says which step.

| Step | Noun | Package |
| --- | --- | --- |
| What a solve reads its input from and writes its output to | `NetworkHandover` | `tz_ps_ports` |
| One object in the object store, reached without its key | `StoredObject` | `tz_ps_ports` |
| What a person's change to series is, as the warehouse takes it | `SeriesChange` | `tz_ps_datawarehouse` |
| What a person's slice of the time axis is, as the warehouse takes it | `TimestepsChange` | `tz_ps_datawarehouse` |
| The directory a solve wrote | `SolvedSeriesFile` | `tz_ps_models` |
| The parquet that one stored version owns | `StoredSeries` | `tz_ps_datawarehouse` |
| Incoming parquet, from a solve or a change, as the warehouse reads it | `ParquetSeriesReader` | `tz_ps_datawarehouse` |
| A change's parquet, validated against the document it is written onto | `ValidatedSeriesReader` | `tz_ps_datawarehouse` |
| One output on the HTTP wire: one number per snapshot, or one number for a constant | `OutputSeries` | `tz_ps_http` |
| Which series a read keeps, by type, attribute and component | `SeriesSelection` | `tz_ps_models` |
| A network's input series staged for a read, streamed out as JSON | `NetworkSeriesRead` | `tz_ps_composer` |
| One input series a version holds, with the count of its values | `HeldSeries` | `tz_ps_models` |
| Every input series one version holds, with that version's record | `SeriesIndex` | `tz_ps_models` |
| One series as the item route addresses it, by url token, attribute and component name | `SeriesItem` | `tz_ps_composer` |

Each noun reuses a word this backend already uses. `StoredSeries` matches
`StoredNetwork`. `OutputSeries` matches the wire alias `OutputsByType`.
`ParquetSeriesReader` reads the parquet that a `StoredObject` holds, whichever of a solve
or a change supplied it. `ValidatedSeriesReader` takes "validated" from the guard verb
`validate_`. `SeriesIdentity` in `tz_ps_models` names one series everywhere;
do not define a second tuple for it.

Do not name a type `...Set` unless it holds a set.

### Properties and lookups

- **A property takes a noun name.** `Project.name` and `NetworkModel.components` are the
  shape. A property that answers `bool` takes `is_` or `has_`.
- **A call with parentheses takes a verb.** The test is what the caller writes, and not how
  many arguments the signature holds. `run.status` is right and `run.status()` is wrong. A
  bare noun in front of a bracket reads as a property that it is not, whether the brackets
  are empty or full. `Project.get_network_record(name)` says the read that
  `Project.network_record(name)` would hide.
- **A noun-named method therefore has two ways out, and the first is usually right.**
  - **Make it a property.** Take this way when the call answers a question, takes no
    argument, costs almost nothing and changes nothing. `StorageConfig.state_path` joins
    two paths, so it is a property.
  - **Give it a verb.** Take this way when the call does more than a property may promise,
    which is a cheap read of what the object already holds. `SolveRun.get_status()`
    reaches the run store and `ParquetSeriesReader.read_lengths()` runs a DuckDB query, so both
    keep their brackets behind a verb.

  On a pydantic model use a plain `@property`, never `@computed_field`, unless the value
  belongs in the response body: a `computed_field` is part of the wire contract and
  changes `contracts/openapi`.

- **A pytest fixture takes a noun name.** A test addresses a fixture by its parameter
  name and never calls it, so it reads as a value: `isolated_home`, `object_store`,
  `run_store`, `networks`, `projects`. A fixture that answers a callable takes a verb,
  because the test does call that: `build_durable_runner`.

### A name must not abbreviate

Write the whole word. `pt` for a `ParameterType` and `ct` for a `ComponentType` are not
allowed in new code (the surviving uses are listed under the exceptions). A single letter
is for a small loop and for nothing else.

A name that mirrors an external vocabulary is not ours to rename. PyPSA declares the
attribute `idx`, so the generated model carries `idx`.

### A loop variable names what it holds

`each` is not a name. It says only that something is being iterated, which the `for`
already says, so a reader has to find the iterable to learn what the variable is. Name
the element for what it holds — `record`, `project`, `component`, `path` — in a `for`,
a comprehension, a `lambda` and a parameter alike. Where that noun is already bound in
the scope, take the next most specific one (`entry`, `resource`), never `item`. A
single letter stays allowed only in the small loop the abbreviation rule above admits.

### A name must not say the wrong thing

- **A factory must say that it builds.** A classmethod called `at(root)` or
  `using(warehouse)` reads as a setting applied to the class. It does not tell the reader
  that a second object comes back. When a call makes an object in memory, the name must
  start with `build_`, and the rest of the name must say what it makes. A call that makes
  a new record in storage is `create_`, not `build_`.
- **A converter that opens a file must say that it reads.** `parse_` and `as_` take a value
  the caller already holds, so neither hides anything. A name like `from_json(...)` makes
  the same promise, and when the call also opens a file on the disk, a caller cannot see
  that the call can fail on the disk. A call that reads a source and returns a whole model
  is `load_`.

### Adding a verb

The table is the whole vocabulary. A verb that is not in it, and is not a domain verb,
must not appear in a name.

When you need a verb the table does not hold, add it to the table in the same pull request
that first uses it. Never use it first and write it down later, because the next author
reads the table and not the code.

A new verb must earn its row. Two questions decide it.

1. **Does a verb in the table already hold this meaning?** If one does, use that verb. A
   second word for one meaning is the problem this vocabulary exists to remove. `fetch_`,
   `retrieve_` and `lookup_` are all `get_` or `find_`. `make_` and `construct_` are
   `build_`. `verify_`, `reject_`, `refuse_` and `require_` are all `validate_`.
2. **Can the new row answer both questions the vocabulary asks?** Say what the call does,
   and say what happens when the thing is absent. A verb that cannot answer the second
   question is too vague to name anything.

Write the new row with all four columns filled in, and say in the pull request description
which existing verb you rejected and why it does not fit.

The same rule holds for a noun. A type that joins the series family takes a row in **The
series nouns** above.

### The exceptions to every rule above

A rule with no written exception gets broken quietly. These cases disagree with the rules
above and stand as they are.

- **A storage contract keeps `exists`** as its question form, rather than `has_...`.
- **An HTTP route function is named by its `operation_id`.**
  `contracts/openapi/core-api.yaml` publishes that name, so the table does not reach it. A
  `list_...` route answering a page envelope rather than a `list` is correct.
- **The composition root keeps `build_x()` and `get_x()`.** `build_x` reads the config and
  `get_x` memoises: it builds the dependency on first call rather than raising, and only
  a bad config, an unopenable storage root or, for a `GIT` backend the document names, a
  missing git binary (`GitNotInstalledError`) makes it fail.
- **`get_framework_or_fallback` keeps `get_`.** It answers a generic framework rather than
  raising. The name says the fallback, so no caller is surprised. Do not read it as
  licence for a second `get_` that answers `None`.
- **`RunResult.attribute(name)` keeps a noun name.** It reads one solved scalar and raises
  `UnknownAttributeError` when the run produced none, so it behaves as a `get_`. Do not
  read it as licence for a second noun-named call.
- **`UnknownResultError` publishes `results-expired`.** The class says `Unknown` for a
  lookup that ran; the slug is published and stays. Known deviation.
- **`UnknownJobError(KeyError)` names a lookup failure `Unknown`.** It should read
  `NotFound` by the rule above. Known deviation.
- **`pt` and `ct` survive as comprehension variables** in `tz_ps_models/framework.py`
  and `component.py`. Do not copy them.

## Coding practices

- Before writing tests or new logic against an existing property, method, or
  external library behavior, read its actual implementation first rather than
  assuming how it behaves. Show/confirm the behavior you're relying on if it's
  non-obvious.
- A task is only done once `make coverage` and `make lint` both pass clean — run them
  before reporting completion, not just once at the end.
