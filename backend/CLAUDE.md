# Backend

Python backend for Conductor. Managed with **uv** and built
with **hatchling**. Requires Python >=3.13,<3.15. `.python-version` keeps a local
environment on 3.13, the floor the shipped builds and pull requests use; the nightly also
tests 3.14.

## Layout (src layout)

```
backend/
  pyproject.toml          # project metadata, deps, workspace members, all tool config
  Makefile                # common tasks (see below)
  alembic.ini             # exists for `alembic revision`; nothing reads it at runtime
  src/
    tz_ps_conductor/      # the application package (import as `tz_ps_conductor`)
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

### Package files

A rule that only a change inside one package can break lives in that package's
`CLAUDE.md`, which loads when a file there is read. A rule a change elsewhere can break
stays here.

- `libs/tz_ps_datawarehouse/CLAUDE.md`: root exports, a folder per database kind, the
  wrappers, the locks and their order, git, the JSON mirror, PostgreSQL rows, guarded SQL
  writes, the log `seq`.
- `libs/tz_ps_runner/CLAUDE.md`: the solve process's pipe and parent watch, the worker's
  record read, no handover for a failed solve, `memory_limit` on a Mac.
- `libs/tz_ps_http/CLAUDE.md`: problem documents and `build_problem_responses`.
- `libs/tz_ps_models/CLAUDE.md`: the LineType cascade.
- `libs/tz_ps_pypsa/CLAUDE.md`: registry tokens, the whitespace strip on import.
- `libs/tz_ps_local_objectstore/CLAUDE.md`: discarding an absent key.
- `libs/tz_ps_solver_support/CLAUDE.md`: no `PIVOT` in `read_wide_frames`.
- `src/CLAUDE.md` (`tz_ps_conductor`): the component handle's dry run, the by-name
  `Project`/`Network` shape.

## Commands

Run everything through `uv` / `make` — do not invoke a bare `python`/`pytest`.

| Command | Purpose |
| --- | --- |
| `make install` | `uv sync --all-packages --all-extras` + install the pre-commit hook. |
| `make lint` | Every pre-commit hook but the two Biome hooks, on every tracked file. |
| `make lint-imports` | import-linter alone, for a quick loop. `make lint` already runs it. |
| `make test` | `uv run pytest -n auto` (xdist, one worker per core). |
| `make test-bdd` | The acceptance scenarios only, printed as Given/When/Then. |
| `make test-bdd-postgresql` | The acceptance scenarios with PostgreSQL as the default and the versioned warehouse. |
| `make coverage` | pytest with coverage. |
| `make pypsa-coverage` | Run the PyPSA coverage notebooks. `docs/examples/pypsa/COVERAGE.md` says how to run them and read the result. |
| `make maintainability` | radon maintainability gate (fails below grade A). |
| `make mutation-check` | Every test that fails only under mutmut, by package (`PACKAGE=<name>` for one). |
| `make registry` | Regenerate the PyPSA component registry artifact from the pinned version. |
| `make registry-check` | Verify the committed registry matches the pinned version (CI drift check). |
| `make registry-narrowing-check` | Refuse a bump where an attribute accepts less than before (CI gate). |
| `make calliope-registry` | Regenerate the Calliope registry artefact from the pinned Calliope maths. |
| `make calliope-registry-check` | Check that the committed Calliope registry matches its pinned source and the runtime pin (CI drift check). |
| `make calliope-registry-narrowing-check` | Refuse a Calliope bump that removes a parameter, lookup or setting, changes one's kind, changes a lookup's or setting's dtype (or a parameter's, when it records one), or takes series capability away (CI gate). |
| `make models` | Project the registry into the generated `tz_ps_pypsa` models. |
| `make models-check` | Verify the committed models match the registry (CI drift check). |
| `make grammar` | Regenerate the expression parser in `tz_ps_expressions/_generated/` from `contracts/grammar/`. Needs Java; fetches the checksummed ANTLR jar. |
| `make grammar-check` | Verify the committed parser matches the grammar (CI drift check). |
| `make release-manifest` | Regenerate `release/pyproject.toml`, the one distribution the workspace members are published as. |
| `make release-manifest-check` | Verify the committed release manifest matches the members (CI drift check). |
| `make release VERSION=X.Y.Z` | Stage `build/release/` from the committed manifest and build the wheel and sdist there. Builds only; publishes nothing. |
| `make release-smoke` | Install the wheel `make release` built into a fresh virtualenv, serve it, and check `/` is the frontend and `/api/projects` answers. |
| `make serve` | Install (with the PyPSA framework, solver and runtime, and the `DATABASE` driver, `git` by default) and start the HTTP API outside Docker, which also serves `/api/mcp` when the config's `mcp.enabled` is true. `make serve CALLIOPE=1` also installs the Calliope framework, solver and runtime. |

To run a single tool ad hoc, prefix with `uv run`, e.g. `uv run pytest tests/test_features.py`.

### The gate

Before committing, opening a PR, or reporting work finished, run the whole gate and show
the output: `make lint`, `make test`, `make test-bdd`,
`make registry-check`, `make registry-narrowing-check`, `make calliope-registry-check`,
`make calliope-registry-narrowing-check`, `make maintainability`. Never
report a task done on reasoning alone: a scoped test run plus a grep is not evidence that
nothing else broke, because `src/` and `libs/` are imported widely.

### Two things that will waste a round

- **Stage a new file before `make lint`.** It runs `pre-commit run --all-files`, which
  checks tracked files only, so an untracked file passes unchecked.
- **A file written through Bash bypasses the formatting hook.** `.claude/settings.json`
  runs `ruff format`/`ruff check --fix`/`mypy` on `Write|Edit`, not on a heredoc or `sed`
  through Bash. Anything written that way reaches the pre-commit hook unformatted, where
  it aborts the commit. Run `uv run ruff format <file> && uv run ruff check --fix <file>`
  yourself after writing a file that way.

## Conventions

### Tests

- **A test must be shown to fail for the reason its name gives.** Name the one change to
  production code that should break it, make that change, watch that test fail, then
  restore. `.claude/skills/nightly/prove-the-test.md` has the loop and the usual ways a
  fixture fails to tell two things apart.
- **A test that needs Calliope is a Calliope test,** which CI runs in a shard of its own,
  the only one that installs Calliope. `conftest.py` marks a test `calliope` when its
  file's path holds `calliope`; a test in another file takes `@pytest.mark.calliope`, and
  a feature file the `@calliope` tag. One that misses its mark fails on every other
  shard. Do not guard one with a `skipif` on `find_spec("calliope")` in `tests/`: the
  mark skips it where Calliope is absent.
- **The PyPSA coverage notebooks run on demand, not in CI, except those marked
  `pypsa_weightings`** (owner, 2026-10-21 and 2026-11-06). The notebooks under
  `docs/examples/pypsa/`, except example-3, back `docs/examples/pypsa/COVERAGE.md`.
  `tests/test_examples_notebooks.py` marks them `pypsa_coverage`, and `tests/conftest.py`
  skips them unless `--pypsa-coverage` is given, which `make pypsa-coverage` passes. Update
  `COVERAGE.md` only when a run shows that a gap closed or changed. Do not record the date
  or commit of a run in it.
- **A test in `tests/` that waits on a solve, an import or a child process waits through
  `tests/support/waits.py`** (`wait_until`, `TIMEOUT_SECONDS`), never a deadline of its
  own (owner, 2026-11-03). Its deadline only catches a hang, so a test never asserts that
  something did not happen by waiting it out.
- **A client of a server `start_server` started is built with `build_server_client`**
  (`tests/acceptance/support/server.py`; owner, 2026-11-20), never with httpx's own client
  or its module calls (`httpx.get`, `httpx.request`), whose five-second default fails a
  test on a stalled runner.
- **A test reaches a file outside its own `tests/` folder through `tz_ps_testing.paths`,
  never by counting the parents of `__file__`.** mutmut runs a suite from a copy one
  folder deeper (`mutation.toml`, `.github/workflows/mutation-tests.yml`).
- **A test that reads names, signatures or stack frames takes
  `@pytest.mark.inspects_code`,** because mutmut's wrappers change all three; a mutation
  run leaves it out. `make mutation-check` lists a test that needs it.
- **A fixture more than one workspace member needs goes in `libs/tz_ps_testing`,** never
  in another member's `conftest.py`. A suite's own shared fixtures go in its
  `tests/conftest.py`, not in a test module.
- **A wrong test-suite setting raises `pytest.UsageError`** (owner, 2026-11-06): an
  option, an environment variable or a list file such as
  `tests/postgresql_expected_failures.txt`. The run then stops before any test, with the
  message and no traceback. Do not add an error type of its own.
- **The test process never resets or replaces an OpenTelemetry global provider.**
  `ProxyTracer` caches the first real tracer it resolves, so a reset leaves a module-level
  tracer bound to the old provider. A scenario that needs a process with no backend-owned
  provider runs in a child process through `tests/support/telemetry_child.py`.
- **A test never asserts an exact count of exported log records.** Any line the
  service logs adds to the count; find the record by its body, as
  `tests/test_log_export.py` does.
- **BDD acceptance tests:** app-level behaviour that crosses components, or is a
  user-visible workflow, is a Gherkin scenario in `tests/features/`, described before it
  is built. Star-import each new steps module in `tests/test_features.py`; its comment
  says why. **All step modules share one namespace,** so a duplicate fixture name or step
  wording silently overwrites another across the suite: give state fixtures
  feature-specific names (`series_context`), and define shared wording once.

  Unit tests, including those under `libs/*/tests/`, stay plain pytest. BDD is for
  app-level acceptance behaviour: a scenario describes behaviour. A check that names a
  route, status code, media type, JSON body or problem slug is plain pytest under
  `tests/contract/`, and a scenario in `tests/acceptance/` names none of them. In
  `tests/features/`, HTTP and library scenarios share no driver: an HTTP scenario there
  names the status code, media type and problem slug it expects.

  **A scenario names its warehouse by what it keeps, never by its adapter:** `versioned`
  or `unversioned`, through the `storage_by_backend` fixture. A step that writes its own
  config lays it over `default_storage` with `api_client.build_config`, or its scenario
  leaves the run's warehouse. A scenario that fails under
  `--versioned-warehouse=postgresql` until a later part of the PostgreSQL warehouse is
  built is a line of `tests/postgresql_expected_failures.txt`, under its reason.
- **A guarantee a backend does not keep is asserted, not skipped.** The warehouse contract
  suite reads `keeps_every_version` and asserts the fixed answers a `NON_VERSIONED` backend
  gives.

### Dependencies & packaging

- **Runtime dependencies go in `[project.dependencies]`, dev-only tools in the `dev`
  dependency group.** A workspace member puts a dependency only its own tests import in
  its own `[dependency-groups] dev`, so its wheel does not carry it. **Confirm a new
  runtime dependency, or a change to wheel or packaging config, with the user first,**
  naming the group and the reason, before editing `pyproject.toml`.
- **A dependency a main path always reaches is a runtime dependency, not an extra.** An
  extra is for a driver a contract never imports, so a package that needs only the
  contract does not carry it: `tz-ps-datawarehouse`'s `sqlite` and `postgresql`. A package
  whose own code builds such an adapter depends on the extra, as
  `tz-ps-conductor-backend` does on `sqlite` for `build_run_store`.
- **A deployment installs one database, the one `DATABASE` names.** The root package's
  `git` and `postgresql` extras hold each one's driver, and `DATABASE` takes the same
  names: `--build-arg DATABASE` for the image, `make serve DATABASE=…` for
  `scripts/serve.sh`. Only the `git` image installs git, and only the `postgresql` image
  and the desktop payload carry the driver and DuckDB's `postgres` extension. `serve.sh`
  syncs with `--no-dev`, because a member's test packages install both databases. The
  published wheel installs `git` with no extra, through `tz-ps-app`, and offers
  `postgresql` as its one extra:
  `PUBLISHED_EXTRAS` in `generate_release_manifest.py` names it, and every other extra is
  folded in. A `POSTGRESQL` warehouse built without its driver raises
  `PostgresqlDriverNotInstalledError`, which names the extra.
- **One distribution holds one object store backend, and names it.** An S3 or GCS adapter
  arrives as its own `tz_ps_s3_objectstore` or `tz_ps_gcs_objectstore`, never as an extra
  of `tz_ps_local_objectstore`.
- **A framework package advertises itself under the `tz_ps_conductor.frameworks` entry
  point,** and nothing imports it by name. A kind of warehouse does the same under
  `tz_ps_datawarehouse.warehouses`.
- **The demo project a start-up writes lives in a package the `pypsa` extra of
  `tz-ps-http` installs,** and the conductor reads it under the `tz_ps_conductor.demo_data`
  entry point. It cannot live in `tz-ps-app`: `scripts/serve.sh` syncs `--package
  tz-ps-http --no-dev`, which uninstalls `tz-ps-app`, so `make serve` would then write no
  demo project (owner, 2026-11-19).
- **A plug-in package declares each third-party library that logs in its process under
  `tz_ps_conductor.library_loggers`** (`LIBRARY_LOGGER_ENTRY_POINT_GROUP`). An undeclared
  library reaches the file through the root, so when a solver lowers its logger for the
  run log, its detail fills the process log too.
- **A network is strict when it is built or imported, and lenient when it is loaded.**
  `Network(name, framework)`, its `framework_name` and `framework` setters, and
  `import_network` and `load_network_file` given a name refuse a framework nothing
  registers with `UnknownFrameworkError`. `parse_model`, `Project.get_network` and every
  warehouse read load a stored network on whatever framework it names, without checking
  it, so a saved network stays readable on a host without its framework; its components
  are then generic `ComponentModel`s. A load also keeps a component of an undeclared type,
  or one holding an undeclared attribute, as a generic `ComponentModel` with
  `UndeclaredComponentWarning`; building one is refused. A test that needs a framework
  name no package owns uses the `register_stub_framework` fixture in `tests/conftest.py`.
- **Every registry read discovers first.** `tz_ps_models` loads no entry points, so
  importing `tz_ps_conductor.dependencies` installs discovery through
  `Framework.set_discovery`. The first registry read in a process therefore configures
  logging from the config, and the package loggers stop propagating: a notebook's own
  handlers stop receiving their records. In the test process the autouse
  `registry_without_discovery` turns discovery off, so a test of discovery on a registry
  read runs in a child process, as `tests/test_framework_discovery.py` does.

### Package boundaries

- **import-linter holds the boundaries** (`[tool.importlinter]` in `pyproject.toml`). The
  `layers` contract is the architecture, and each `forbidden` contract's comment says what
  it protects. A new package needs a row in the layers contract and a place in each
  hand-kept list; `tests/test_import_contracts.py` names what is missing.
- **A contract lives with the package that owns the concept,** and is reached by
  depending on that package, never by re-export through a consumer. The storage contracts
  (`NetworkWarehouse`, `ProjectWarehouse`, `RunStore`) live in `tz_ps_datawarehouse`
  beside their adapters.
- **Only `tz_ps_conductor.telemetry` configures the OpenTelemetry SDK.** A package below the
  conductor that emits telemetry takes its tracer, meter or logger from `opentelemetry-api`
  (`trace.get_tracer(__name__)`) and declares `opentelemetry-api` in its own
  `pyproject.toml`.
- **A plain domain model lives in `tz_ps_models`, not in the consumer that first needs
  it,** and the consumer does not re-export it. A bridging method that needs a consumer
  type (`ProjectWarehouse.list_network_records()`) goes on the consumer's Protocol, not on
  the model.

### Reaching a dependency

- **`src/tz_ps_conductor/dependencies.py` is the composition root.** Everything shared is
  built there by a `build_x()` and handed out by a `get_x()`, never held as a module-level
  instance (the naming exception is recorded under **The exceptions to every rule
  above**). A `get_x()` memoises its object once per process, except
  `get_series_staging_space()` and `get_import_staging_space()`, which build a new one on
  each call. `clear_dependencies()` is the only way to start over, and exists for tests.
- **A dependency that starts something process-wide also gets a `stop_x()`,** called from
  the transport's shutdown path and from `clear_dependencies()`.
- **One `Persistence` holds the warehouse and every store: runs, imports, exports, workflow
  runs and heartbeats.** `get_persistence()` builds it once through `datawarehouse.build_persistence`;
  `get_warehouse()`, `get_import_store()`, `get_workflow_run_store()` and the runner's run
  store read their part of it. For a `POSTGRESQL` warehouse every part shares one engine, so
  `storage.warehouse_settings.limits` sizes one pool for the process. `stop_persistence()` runs
  after `stop_runner()`, because the runner holds the warehouse and the run store.
- **One process owns a storage root,** through `start_root_lock()`. `serve`, the HTTP
  lifespan, `seed` and `backfill-measures` take it; a notebook does not.
- **`serve`'s standard streams and exit codes are the desktop app's contract:** the
  `{"event": "listening", "url": …}` line, `--stop-on-stdin-close`, and exit code 4 for a
  root another process holds. `desktop/src/supervisor.ts` reads them; change both
  together.
- **Pull at a root, push below it.** A `get_x()` may only be called from a composition
  root: `dependencies.py` itself, a `__main__`, a FastAPI dependency, the HTTP app's
  lifespan, or a public entry point such as `Project.create`/`get` and `Network.solve`. A
  caller with its own instance goes through a factory holding it,
  `Project.build_factory(warehouse, staging_space, evaluation_lock)`, which a `Network`
  read through it keeps. Everything deeper takes what it needs as constructor arguments,
  so a test never has to mutate process state.
- **A collaborator is required only when no default could work.** `Runner` requires each
  collaborator the root derives from config, and defaults only `solvers`, because an empty
  registry is a working one.

### Config

- **One JSON document, one top-level key per package.** A package subclasses `Config`
  (tz_ps_models), declares the `key` it is read from, and reads it with
  `get_config(MyConfig)`. A key no package claims is silently ignored, so a retired key is
  refused by name, as the conductor refuses `warehouse`.
- **No environment variable overrides a key,** except `TZ_PS_CONDUCTOR_CHECK_RELEASES` over
  `updates.check_releases` and `TZ_PS_CONDUCTOR_SEED` over `seed.demo_data`. The
  OpenTelemetry SDK's own `OTEL_*` variables stay live, so `OTEL_SDK_DISABLED=true`
  switches telemetry off even when the document enables it.
- **Nothing below the composition root reads config.** The root reads it and hands values
  down: `DuckdbLimits` to each warehouse adapter and to `SolvedNetworkWriter`,
  `SolveLimits` inside `SolverDependencies`. The solver log's settings in `durable` reach
  the run store as one `LogCap` and the solver as `SolverDependencies.log_poll_seconds`,
  never through `StorageConfig`, `SolveRequest` or the sink. `durable.cancel_poll_seconds`
  reaches the solve process as `SolveProcessSettings.poll_seconds`, apart from the log poll.
- **A config value stays inside the package whose code reads it.** A caller in another
  package holds an object built at the root with the value inside, never the value
  itself: `HandoverSpace` takes a `SolvedNetworkWriter`, not `DuckdbLimits` (owner,
  2026-11-02).
- **The frontend's `MAX_IMPORT_BYTES` repeats the default of
  `http_server.max_import_bytes`,** so a raised limit reaches only an API client. Change
  both together.
- **DuckDB always gets a memory cap,** given in bytes, never DuckDB's `"1GB"` spelling, so
  only the code that opens a connection knows that format. The warehouse's cap
  (`storage.duckdb_memory_limit_bytes`) and the solve side's (`compute.memory_limit_bytes`)
  are separate settings.
- **The memory limits must fit the machine:** `durable.worker_concurrency` plus one times
  `compute.solve_memory_limit_bytes`, plus what the API uses, stays below the container's
  limit. The one is the measures backfill's process, which runs on a queue of its own
  beside the solves and takes the solve limit (`MEASURES_BACKFILL_PROCESSES`). An export's
  process takes the same queue (`EXPORT_QUEUE_NAME`), so the two never run at once.

### Errors

- **Each package raises its own typed errors, never a bare `ValueError`,** so a
  transport can map them. The conductor's live in `src/tz_ps_conductor/errors.py` under
  `ConductorError`, and `tz_ps_models`' in `libs/tz_ps_models/src/tz_ps_models/errors.py`
  under `ModelsError`. An exception travels with the contract that documents it as raised
  (`tz_ps_ports` for a plug-in seam, `tz_ps_datawarehouse` for a storage contract);
  otherwise it stays in the library that raises it. How to name one is under **Naming →
  An error type**.
- **A library turns a third-party error into its own typed error,** as `Network` turns the
  framework's `pydantic.ValidationError` into `InvalidComponentAttributesError`. An error
  no transport maps is a 500.

### HTTP resources

`contracts/openapi/core-api.yaml` states each route's path, body, status codes and
problem types, and `tests/features/api_contract_conformance.feature` fails when the
routes and the contract disagree. Each route's `description` in `tz_ps_http/routes.py`
and the docstrings of the `Project` and `Network` methods it calls say the rest. This
section keeps only what none of them states.

- **A route, a request field and a response field are named for the data, not for what
  draws it.** The server draws nothing. Name the keys, the values and the limits, and let
  the client decide which key is a colour and which is a panel.
- **A project name is checked by `validate_project_name` (tz_ps_models `project.py`)
  alone.** `ProjectModel`, the warehouse's `validate_renameable` and
  `tz_ps_http.schemas.ProjectName` call it; do not copy it.
- **A response that answers a network's version carries `version_id` in the body as well
  as in the `ETag`,** and a component is never the bare body, because the SDK cannot read
  headers. A client sends the body's `version_id` back as `If-Match`.
- **Nothing can hang below a component's path.** The name is the rest of the path
  (`{component_name:name_path}`), so it may hold `/`. It may also hold `:`, so a verb on
  one component goes on the network, as `components:referrers` does.
- **A verb in the `{name}` segment also matches a network name that holds it.**
  Starlette's `[^/]+` backtracks to the last `:copy`, so `POST …/a:copy:copy` copies
  `a:copy`, and only a `POST` is routed there, so a `GET` of a network named `x:copy`
  still reaches the network. Check a new `{name}:<verb>` route the same way.
- **The `If-Match` guard is the warehouse's, never the route's.** A route passes it down
  as `expected_version_id` and wraps the write in `_validate_if_match`. A route compares
  it itself, with `_validate_the_if_match_is_current`, only around a refusal that depends
  on the network's content, or when it writes no version: `POST …/runs` is safe that way
  because the run's `NetworkRef` names the version it loaded. Such a refusal belongs to
  the version the conductor read, which the refusal carries, so the route answers 412
  against that version rather than against the one it read itself
  (`_locate_the_item_refusal`, `_build_batch_refusal`). **Which of the two wins is
  `_find_the_stale_version`, read by an item write and a batch alike:** a stale `If-Match`
  wins over the refusal of the write's own edit, and loses to a refusal the version
  carries, which is a value problem of the network and, for a write that sends none, the
  version's own constraints. So a create whose number cannot be read answers 412 while the
  client's version is stale and the number once it is current, and a create whose
  reference names nothing answers 422 whatever `If-Match` names. A project `DELETE` takes no
  `If-Match`, because its storage takes no guard; a network `DELETE` takes none, though
  `NetworkWarehouse.delete` takes `expected_version_id`.
- **A `Project` write that decides a warning returns it in its result,** as
  `Project.slice_timesteps` returns `TimestepsSliceSummary.part_year_investment`, and its
  route builds the `WriteWarning` from that result. Never catch the Python warning with
  `warnings.catch_warnings`: on Python 3.13 it changes process-wide state, so two requests
  at once swap their warnings and can leave every later warning silenced. Never read the
  version back after the write either: a failed read answers an error for a version that
  was written.
- **A stored workflow's write routes are the one exception to that read-back rule,** and
  they take it because the body holds the module's text and its JSON form, which no write
  result carries: `restore_version` answers the version facts alone, and a form that does
  not read back is an answer (`unreadable_reason`), not a failure. The cost is real: a
  project rename takes no `If-Match` and moves the project's workflows, so one that
  commits between the write and the read answers 404 for a version that was written. A new
  route does not join this exception without the same reason and the same cost.
- **A listing that pages takes `PageLimit` and `PageOffset` and answers `total`, `limit`
  and `offset` beside `items`.** `list_components` takes `ComponentPageLimit`
  instead. `RunLogLimit` is not `PageLimit`: its 10,000 is the
  default `LogCap` (1,000 head and 9,000 tail lines), so a whole log takes about one read.
- **A `tz_ps_http` schema that reuses a domain model puts it on the wire** (`RunLogLine`,
  `NetworkRef`), so a change to that model is a contract change. `SolveOption` is the
  exception: its wire type subclasses it to make `description` opt-in and `group`
  required.
- **A route holding a network builds `ComponentTypeSpellings` from that network's
  framework, never from a mapping flattened across frameworks:** flattened, a second
  framework declaring the same `url_token` would silently win. Do not memoise one on a
  framework name, because tests register stub frameworks under the same name.
- **A framework read's `ETag` moves whenever its body would.** It is
  `Framework.revision`; a body that also depends on the machine digests that as well, as
  `solve-options` adds `SolveOptions.revision`. The headers are set by hand, so a new
  framework read answers through `_respond_unless_unchanged`.
- **A part of a body that few readers need is opt-in through a boolean query parameter
  named for it,** as `?descriptions=true` is on `list_framework_component_types`,
  `get_framework_component_type` and `list_framework_solve_options`. Without it the
  property is left out of the body, never sent as null, and the contract makes it
  optional: the schema field is `str | SkipJsonSchema[None]` with
  `Field(exclude_if=...)`, as `OptInDescription` is. The read's `ETag` digests the
  parameter too, as `_build_described_etag` does, with a marker for the absent and the
  present form alike, because the body moves with it and the ETag of an earlier body
  must match neither.
- **`GET /capabilities` answers from the running server, never from the config.**
  `dependencies.build_capabilities()` reads the warehouse the server opened
  (`NetworkWarehouse.keeps_history`), since the server may fall back from what the config
  names. The types live in `backend/src/tz_ps_conductor/capabilities.py`, not in
  `tz_ps_models`, because they describe the server, not the domain. Each capability is
  `{is_available, reason, detail}`, and may carry the list of choices it offers: a new
  `CapabilityReason` is a contract change, and `detail` may be reworded. The route answers an `ETag`, a digest of the body, and
  `Cache-Control: no-cache`.
- **The constraint check reads no series.** `constraints:check` and `PUT …/constraints`
  check a model built without its series, so a framework's lookup must read none.

### Domain model

- **A closed set of values is a `StrEnum`, not a `Literal`:** `WarehouseKind`,
  `RunStatus`, `ValueType`. Callers compare with `is` against a member. Members spell
  their value out, because `auto()` would lowercase the name. `Literal[...]` is for
  discriminators (`component_type`) and type aliases (`ExtendedFloat`). `NetworkStatus`
  stays its own enum, not `JobStatus` or the HTTP `RunStatus`.
- **An identifier is a plain `str`, not a `NewType`.** The parameter name (`run_id`)
  says which id it is. `VersionId` is the exception, a `str` subclass for its `LATEST`
  sentinel.
- **An object store key is `ObjectKey` (tz_ps_models), never a `Path` or a plain
  `str`.** Keep it a `str` subclass: it must write to JSON as a plain string to survive a
  DBOS checkpoint, and a one-field dataclass would write `{"value": "a/b"}`.
- **No stored text holds the NUL character.** `StorableText` / `validate_storable_text`
  is the one check. Apply it to every new stored text, in a model, an HTTP schema or a
  warehouse argument; do not write a second check. Two texts replace each NUL with U+FFFD
  through `normalise_storable_text` instead, because a refusal would lose more than the
  text: a solver log line (`LogLine`), whose refusal would cost its whole batch, and an
  import's failure detail (`ImportOutcome.detail`), which can quote the file and whose
  refusal would cost the import its outcome.
- **Update a frozen model with `model_copy(update=...)`,** never by rebuilding it field
  by field, which silently drops the fields the call does not name.
- **A caller that must notice an edit to a component without holding a copy of it reads
  `ComponentModel.build_change_mark`, never a digest of the component** (owner,
  2026-11-25). A network read without its series' values holds a stand-in of each series,
  and a digest reads a stand-in as numbers, so it expands each to the series' full length;
  that is why `NetworkWithoutSeriesValues` cannot use `NetworkModel.hash_content`. The mark
  reads the stores `ComponentModel.__eq__` compares, and a store added to one and not the
  other would let a save drop an edit, which
  `libs/tz_ps_models/tests/test_component_change_mark.py` fails on.
- **Keep the component sort in `NetworkModel.components`.** It is a `computed_field`,
  so a sort moved into a storage writer would change every HTTP response. **Never sort
  `timesteps` or a series' values:** both are positional, and a sort silently re-indexes
  every series.
- **Classify a held value with the helpers in `values.py`** (`is_series_value`,
  `is_metadata_value`, `is_curve_value`), not with a local `isinstance` test.
- **Read a network problem's `component_type`, `name` and `attribute`; never split its
  `location`,** because a component name may hold a `.`. `validate_values` sorts the
  problems by those three fields with a stable sort, so a network gives the same list in
  memory and after a load.
- **A write validates every component of the network, never only the components it
  writes** (owner, 2026-11-26). A write to one component is refused while another holds a
  required reference that names nothing. Do not scope `Network.validate` or
  `NetworkModel.validate_values` to the written components. The whole-network pass costs
  0.100s of a 1.3s save at 20,001 components, and the owner accepts that cost. Three
  scenarios pin the behaviour on purpose:
  - `tests/features/component_references.feature`: "A write unrelated to a required
    reference that names nothing is refused at that reference".
  - `tests/features/component_references.feature`: "A delete in a network holding a
    required reference that names nothing is refused".
  - `tests/features/component_batches.feature`: "A value problem of a component the batch
    did not write keeps its own location".
- **A caller that must know which references of a stored version name nothing asks the
  warehouse, never a parsed network** (`NetworkWarehouse.list_unresolved_references`,
  designed in
  `docs/specs/2026-11-26-reference-checks-in-the-warehouse-design.md`). Each backend reads
  which attributes can name a component from the version's own framework name
  (`build_component_reference_rules`). Every backend's answer equals the model layer's,
  which `libs/tz_ps_datawarehouse/tests/test_warehouse_references.py` holds on all five
  backend forms.
- **A network holding part of its components resolves a reference against the version as
  well as itself.** `Project.get_components_to_edit` answers one, and its
  `list_unresolved_references` and its save's check ask storage about the components it does
  not hold, less the components it does: what the version stores about those is what the
  write is replacing, so reading it would refuse a write for the state it is fixing. Do not
  check such a network with the model layer's walk alone.
- **A caller that must know which components a stored version holds asks the warehouse**
  (`NetworkWarehouse.list_held_component_keys`), never a read of the components themselves.
- **A script or a notebook that changes components calls
  `Project.update_components_from_edits`, not `get_network` and `save`.** The command reads
  only the components its checks need, where a whole read parses every one of them twice,
  once in and once out. On the PyPSA-EUR network of 43,788 components and 8,760 timesteps,
  one attribute of one component measured 2.0s through the command and 6.8s through a whole
  read and save (load 2.5 and 8.6 to 10.2).
- **A caller that changes components names the changes and `Project` applies them**
  (`Project.update_components_from_edits`, and `build_components_change_from_edits` for a
  caller writing series in the same version). A transport builds a `ComponentEdit` for each
  change and reads the outcome; it does not read a network, apply an edit, or decide which
  components the check needs.
- **A batch of updates to one component type reads only the components it names; every
  other batch reads the whole network.** `Project` decides this, not its caller
  (`Project._get_network_to_edit`, whose docstring lists each reason to read the whole
  network). **A reason a version carries, rather than the edits, is confirmed against the
  version the read answered,** because another write lands between the two reads.
- **That short path narrows the rule above, and the owner has not ruled on the narrowing**
  (Claude, 2026-11-26). A batch of updates does not re-check the stored values of the
  components it does not write. The reference refusal is unchanged, and the scenario that
  pins the value check sends a create, so it keeps the whole-network path. PR #2641 names
  this for the owner to keep or overturn. Until they do, do not widen the short path to any
  other batch.
- **A new Python write path that builds a component from a caller's values wraps the
  build in `validate_numeric_attributes`** (`numeric_attributes.py`), and builds before
  it writes, so a refused call changes nothing.
- **Which attributes take a curve comes from the registry's `curves` block, never from
  the type token** (`capital_cost` takes one while typed `float`). A write path asks
  `can_hold_curve`; `ParameterType.curve` is for a client, and no write path reads it.
  See `docs/specs/2026-09-11-piecewise-curves-design.md`.
- **Every route that brings an output into a `NetworkModel` drops it itself,** because
  `clear_results` returns early on `not_run`. A shape check is not enough: a constant
  on an output is not refused by shape. Keep `document_without_results` beside
  `clear_results` in `network.py`, so the two apply one rule.
- **What a value names is read from `FieldReference`,** through
  `ComponentType.find_reference` and the searches in `tz_ps_models.references`. Do not
  write another search over the references.
- **The component lookups share one naming shape.** Every variant names its first
  parameter `component_type`. Where arity differs they are separate methods
  (`NetworkModel.find_component(key)`, `find_component_of_class(component_class, name)`),
  except `add_component`, `add_or_replace_component`, `remove_component` and
  `remove_component_if_present`: each is one method with two overloads, taking
  `(component_type, name, /)` or a built component. Do not bound the class at
  type-check time: no package may import both `Network` and a framework.

### The component registry

- **When a registry description changes, check whether the code changed too.** No drift
  or narrowing check compares descriptions.
- **Parse Calliope maths with `tz_ps_calliope.math_yaml.load_calliope_yaml`, never plain
  `yaml.safe_load`,** which reads YAML 1.1, so `1e6` becomes a string.
- **Build a Calliope attribute name with `attribute_names.build_attribute_name`, never by
  hand,** so its dimensions take the one canonical order.
- **A `model.yaml` makes Calliope read every file it names, so load only one you trust.**
  Never route an HTTP upload to the YAML reader.

### Storage: shape of the contracts

- **Warehouse or store.** A *warehouse* holds the modelling data: networks, projects,
  and the numbers a solve produced. A *store* holds the bookkeeping of executing a solve.
  Runs and their jobs are one `RunStore`. Results are not a store: they are values on a
  network version, held by the `NetworkWarehouse`.
- **One shape across all of them.** `get` raises rather than answering None, `exists`
  is the question form, and a listing is one `list(filter=None)` rather than a method
  per filter. A lifecycle transition does not raise on a redelivered event: `mark_running`
  answers the status the record holds after the call, and `record_outcome`,
  `record_dispatch` and `record_redispatch` answer a `RecordResult`.
- **One read per shape.** `NetworkWarehouse` has no plain `get`; an adapter that wants
  the model alone uses a private helper. Versions are listed through `list_versions` and
  its filters, on `NetworkWarehouse`, `Project` and `Network`; there is no `list_solves`.
- **`update` takes its content as one union,** `VersionContent` (`NetworkModel |
  SolveResult | StepSave | TimestepsChange | ConstraintsChange | SnapshotWeightingsChange |
  DerivedValuesChange | ComponentsChange | None`), so each form carries its own facts and no call can pass a
  wrong combination. A series change goes through `write_series` instead. The
  `NetworkWarehouse.update` docstring is the contract.
- **Each port has an async form with the same methods as coroutines,** and a rule is
  written once, on the sync form.
  - **A sync PostgreSQL call past its limit raises `StorageTimeoutError`; the async form
    raises the builtin `TimeoutError`.**
  - `libs/tz_ps_datawarehouse/tests/test_async_forms.py` fails when a form or a wrapper
    changes a signature, and the contract suites run each backend directly and through
    both wrappers (`json-through-async`, `git-through-async`, `sqlite-through-async`).

### Storage: versions and the current version

- **On PostgreSQL a run's version names a run the run store holds.**
  `version.authoring_run_id` is a foreign key to `runs.run_id`, so a run's save that names
  a run the run store does not hold raises `RunNotFoundError` and writes nothing.
  `Runner.solve` submits the run before any save names it.
- **A copy's `copied_from` is never rewritten.** A rename of the source's project or a
  delete of the source leaves it naming a version no read reaches.
- **On `NON_VERSIONED` a run's results land on whatever is stored when the publish
  runs,** so an edit made during the solve keeps its components, and the results can sit
  on inputs they do not answer for. Only a versioned backend pairs results with the
  inputs that produced them.
- **Choosing a backend:** `StorageConfig.warehouse_kind` defaults to `GIT`. The library
  never infers it from the machine: without git, construction fails with
  `GitNotInstalledError`. Only the composition root falls back to `NON_VERSIONED`, when
  the document names no `warehouse_kind`, its `warehouse_settings` set nothing but their
  defaults, and `is_git_installed()` is False; that is the predicate the git adapter's own check uses, so the two cannot
  disagree.
- **`GIT` keeps the current version of every record in the layout `NON_VERSIONED`
  reads,** so switching back is a setting, not a conversion.
- **Do not change the git backend's stored document format to make a save faster**
  (owner, 2026-11-26). The format is not the cost: at 20,001 components the stored document
  is 2.9 MB, which git compresses to a 110 KB object, and the one `git hash-object` process
  that writes it costs 29 ms of a 1.3s save. A change also costs more than the speed it
  buys:
  - `NON_VERSIONED` reads the same layout, so a new format breaks switching between the
    two backends.
  - The desktop app ships the backend, so an older app version must still read the data a
    newer one wrote.
  - No change reaches the git history, so both layouts must be read for ever.

### Runs & durability

The run and job contracts are the `RunStore` docstrings
(`tz_ps_datawarehouse/run_store.py`); the workflow is `tz_ps_durable_runner/runtime.py`;
[Durable jobs](README.md#durable-jobs) describes both for an operator.

- **`RunStore.create_job` does not check that the run exists.** No route reaches it;
  give it that guard before one does.
- **Bump `APPLICATION_VERSION` (`tz_ps_durable_runner/runtime.py`) when a step, a
  parameter, or a type a step returns changes in `solve_durably`, `import_durably`,
  `export_durably` or `write_missing_measures_durably`,** a type another package owns
  included (`ImportOutcome`, `NetworkFileWarning`, `ExportOutcome`, `MeasuresWritten`). DBOS
  recovers only a workflow whose version matches, replays by step position and
  deserializes the recorded arguments and results, so a change without a bump replays
  into the wrong step or raises `TypeError`. A change inside a step, such as the solve
  process or the log capture in `_solve_once`, needs none. Start-up fails the solves a
  bump strands and runs the stranded imports again from the staged file (owner,
  2026-10-10).
- **Bump `APPLICATION_VERSION` too when a framework's measures, or how they are worked
  out, change.** The measures backfill records each measure it could not work out under
  that version and does not try it again until the version moves (owner, 2026-11-04).
- **The run store logs its submit and replay lines inside its own `set_log_context`,**
  because `Runner.solve` and the routes hold only the request id, so the run and job ids
  are not yet set where those lines are made.
- **An entry point that can start a solve guards its start-up with
  `if __name__ == "__main__":`,** because each solve runs in a child started with
  `spawn`, which imports the parent's `__main__`. `tz-ps-conductor serve` and `uvicorn`
  do.
- **On a `POSTGRESQL` warehouse, DBOS keeps its checkpoints in the warehouse's database,**
  in its own `dbos` schema, so a deployment has one database and no `state` directory.
  `build_workflows_url`, which the durable runner calls, takes `find_workflows_url`
  and falls back to SQLite. `find_workflows_url` answers `PostgresqlSettings.libpq_url`,
  the warehouse URL without `+asyncpg`, because DBOS connects through psycopg. DBOS creates and migrates
  that schema itself at launch, so the database role needs `CREATE` on the database.
- **The solve process reads its config through the inherited `TZ_PS_CONDUCTOR_CONFIG`.**
  Only `StorageConfig` is passed to it; anything else the API holds in memory and not in
  that variable, the child never sees.
- **A cancel is recorded before its workflow is cancelled.** `Runner.cancel` calls
  `RunStore.mark_cancelled`, then `Executor.cancel_solve`. The start-up sweep fails a job
  with no outcome whose workflow cannot recover, so the other order leaves the run failed.
- **A solver in the calling process may ignore `SolveRequest.cancellation`,** and its
  solve then runs to its end. Only `LocalProcessSolver` kills its process on a cancel.

### Workflow runs

The design is `docs/specs/2026-10-22-workflow-fluent-api-design.md`.

- **A run uses only the steps a `tz_ps_workflow.steps` entry point announces.** An entry
  point names a module, and `tz_ps_workflow._registry.discover_steps` imports each once per
  process and collects every top-level `@step` function defined there, not one it imports.
  A module that fails to import is logged and kept as broken. `Workflow.run` refuses, before
  anything runs, a step of a broken module (`StepPackageBrokenError`, with the cause), a step
  of a module no entry point announces (`UnknownStepError`), and a step whose name two
  modules announce (`DuplicateStepNameError`, naming both packages); `list_steps` leaves the
  last kind out. `add_step` checks none of these, so a workflow can be built and written
  before its package is installed. `tz_ps_testing` announces `tz_ps_testing.workflow_steps`,
  and the workflow tests install a package of their own with `install_step_package`.
- **`@step` wraps the function**, and `functools.wraps` keeps the `__module__` and
  `__name__` the generated module imports it by. A call with `id=` is a step of the active
  run, and one outside a run raises `StepOutsideRunError`; a call with no `id` is a plain
  call, for a test of the step. `@step` refuses a return type that is not a `Network`, a
  plain value, or a frozen pydantic model whose fields are of these; a type it cannot yet
  resolve is checked again at `add_step`.
- **A run is a durable workflow, `run_workflow_durably(run_id)`, on the run queue of the
  process that submits it, `tz-ps-workflow-run:<executor id>`.** `Workflow.run` checks and pins the values (`build_run_values`: a `NetworkRef` with
  no version becomes the current version, a saved `Network` becomes the version it holds,
  a `Network` with unsaved changes is `UnsavedNetworkError`, and a network of another
  framework than its network variable's is `FrameworkMismatchError`), writes the text
  `build_module_text` gives to `workflow-code/<code hash>.py` in the object store, creates
  the record, submits the run through `get_workflow_run_executor()`, and answers a
  `WorkflowRun` at once. The workflow's id is `workflow-run:<run_id>`, and it calls the
  `WorkflowRuns` port (`tz_ps_ports`) with a `DbosStepRecorder`.
- **The composition root reaches the engine through an entry point** (owner, decision 33).
  `tz_ps_workflow` announces `WorkflowEngine` in the `tz_ps_conductor.workflow_runs` group,
  and `get_runner()` loads it with `discover_workflow_runs(workflow_run_store, object_store)`
  into `DurableRuntime.workflow_runs`, so every process with `tz-ps-workflow` installed can
  run a run. The entry point names a callable that takes the two stores, as a solver's takes
  `SolverDependencies`, and the engine reads only the stores it holds. A run recovered into a runtime with none fails with `WorkflowRunsNotBoundError`.
  `tests/test_workflow_engine_announcement.py` checks the announcement.
- **A run keeps its own copy of the module in the object store, even though a stored
  version's code now lives in the workflow's own directory** (`WorkflowWarehouse.read_code`).
  A finished run must stay readable after its workflow or its project is deleted, and a run
  of a workflow nobody saved has no workflow directory to read. So the engine keeps its two
  collaborators and is never given the workflow warehouse. On PostgreSQL the two are one
  object, because the key is the content hash.
- **The engine reads every run from storage, the first attempt too.** `WorkflowEngine.run`
  reads the record, reads the module by its hash, and parses it with `parse_stored_text`,
  so no other Python from storage runs. **`Workflow.load_module` takes neither shim that
  `parse_stored_text` takes.** A module that is missing
  (`StoredModuleNotFoundError`), that has another hash (`StoredModuleChangedError`) or that
  is not the exact generated text (`NotGeneratedCodeError`) fails the run with a
  `WorkflowRunRecord.note`, and runs no step. **Any other error before the first step fails
  the run too,** noted `the run could not start: ...`, because an escape would leave it
  queued or running for good, and `await run` with it. A run that has ended is left as it
  is. The values come back through each variable's type (`parse_run_values`).
- **The engine runs the module on an event loop of its own, in the durable workflow's
  thread.** The entry function runs through `asyncio.to_thread`, and each step call goes
  back to the loop: an async step through `StepRecorder.run_async_step`, a sync step through
  `asyncio.to_thread` and `StepRecorder.run_step`, because the DBOS form of a sync step
  refuses a running loop. Each step runs in the caller's context, so DBOS's context reaches
  each step. **Do not close that loop with DBOS's pool as its default:** an async DBOS step
  makes DBOS's own pool the loop's default, and `run_to_end` puts a pool of its own back
  before the loop closes, or the close shuts DBOS down and waits on its own thread.
  `get_current_step` gives a built-in step its run id and step key.
- **Only a RECORD step, and the end of each pass and each loop, go through the recorder.** A
  RECOMPUTE step runs again on a replay. The recorder gets a function that runs the step and writes its output with
  `StepOutputs.write_output`, and records what that answers: the JSON record, never the
  output. When the step ran in this attempt, the engine passes on the output itself; on a
  replay it reads the record back with `StepOutputs.load_output`, and writes nothing. Either
  way a numpy number of a step that declares `float` or `int` comes as Python's own
  (`StepOutputs.normalise_output`), so a division by zero in a condition raises.
  `DbosStepRecorder` passes `StepOptions(name=<step key>)`, so a replay that meets another
  step at a recorded place raises. **DBOS pickles a RECORD step's error,** and reads it back
  on a replay, so an error that pickle cannot carry there and back reaches the recorder as a
  `RecordedStepError` with the error's type name and message. The engine still raises the
  step's own error when the step ran in this attempt.
- **A workflow submitted inside a DBOS workflow or step is a root workflow of its own.**
  DBOS refuses a workflow started inside a step and makes one started inside a workflow its
  child, so `submit_root_workflow` leaves the caller's DBOS context behind. The `solve` step
  submits `solve_durably` that way.
- **Each process has an executor id of its own, and takes over the work of a process that
  stopped** (owner, decision 29 and #966 decisions 1, 2 and 6). Each launch of the durable
  runtime makes a random executor id, writes a beat to the `executor_heartbeats` table of
  `jobs.sqlite` (`ExecutorHeartbeatStore`, built by `build_heartbeat_store`) before DBOS
  launches, and then every `durable.heartbeat_seconds` (10). Each cycle of `TakeOverLoop`
  (`tz_ps_durable_runner.takeover`) treats an executor with no beat in the last
  `durable.takeover_seconds` (300) as stopped, and recovers its pending workflows with
  DBOS's private `_recover_pending_workflows`, which `tests/test_durable_recovery.py` holds
  a DBOS upgrade to. A restarted process does not know its old id, so its own unfinished
  work continues after the limit. `DurableConfig` refuses a limit no longer than the beat.
- **A workflow run reaches only a process that has its step packages** (owner, decision
  33). Each process takes workflow runs only from a run queue of its own,
  `tz-ps-workflow-run:<executor id>` (`DBOS.listen_queues`), so a recovered run goes back
  to the stopped process's queue, where no process takes it. Each cycle reads every live
  run whose executor is not live (`WorkflowRunStore.list_unowned_runs`), queued and never
  started included. A process that has every step package moves the run to itself with
  `record_takeover`, a write guarded on the old executor, and then onto its own queue with
  `DBOS.resume_workflow(id, queue_name=...)` (`submit_taken_over_run`), or submits it when no
  workflow was ever enqueued. **Claim before you resume:** `resume_workflow` checks no
  executor. A run whose durable workflow ended, while the store holds no end for it, fails
  with the note `its durable workflow ended before the run recorded its end`, because
  `resume_workflow` leaves an ended workflow as it is. A process without a package writes
  the note `waiting for a process with step package '<name>'` with `record_note`, guarded
  on the owner it read, and leaves the run. The engine passes `record_outcome` the executor
  the record named when the run started, so a process that resumes after another took its
  run over records no end. A process has a step's package when an entry point announces the
  step's module, the module imports cleanly, and the installed step's version is the one
  `WorkflowRunRequest.steps` recorded or newer (`StepRegistry.can_run`). SQLite revision 0014
  adds the beats, the run's `executor_id` and its `steps`.
- **`run.cancel()` stops a run before its next step, and stops the solve it runs now**
  (#966 decision 5, refined by decision 6 of #1439).
  `WorkflowRunStore.record_cancel(run_id, since)` marks a live run, and the engine reads the
  mark in the store before each step, so a cancel works from any process; SQLite revision
  0015 adds the mark. **A solve step stops its network run**: it watches the mark while it
  waits, calls `SolveRun.cancel`, and raises the private `RunCancelledError`, so the step
  and the run both read `cancelled`. A solve that began to write its results refuses the
  cancel (`RunWritingResultsError`), keeps its result, and the run stops before its next
  step. Every other step runs to its end and keeps its output. Each loop around a cancelled
  step reads `cancelled` too. Until the run stops, `get_status()` reads `running, cancel
  requested`. A cancel of a run that has ended changes nothing.
- **`get_workflow_run(run_id)` is a handle to a run that any process started.** It starts
  the durable runtime and reads the record. The first read of `values`, of a step output or
  of the node or pass statuses reads the stored module and rebuilds the values and the output
  types from the parsed graph, so the status reads also in a process that cannot parse the
  code.
  `WorkflowRun.get_status()` answers a `WorkflowRunState`, the status and the note, written
  as `failed, the stored code cannot run: ...`.
- **A run is recorded in the workflow run store** (`WorkflowRunStore`): the run's
  `WorkflowRunStatus`, its project, its workflow name, its code hash, the JSON of each
  variable's value and its solve params, and one `StepRecord` for each step, with its error
  type and message when it failed.
  `Workflow.run` creates the record before it answers, and `get_status` and
  `list_step_statuses` read the store. `await run` waits for the end whatever the outcome:
  it wakes on the end in this process, and reads the store each second, as another process
  can end the run. A step key has one part for each loop around the step,
  `<loop key>/<pass>/`, then the step id, as `outer/2/inner/3/solve`. Passes count from 1,
  and a condition adds no part.
- **Step statuses go to the store in batches.** `RunReport` holds each change, and the
  engine writes the batch when a RECORD step starts, when it ends, and when the run ends.
  So a running solve shows as `running`, and a stop loses only the statuses of RECOMPUTE
  steps since the last write, which a replay writes again. The run's end is recorded even
  when the last batch cannot be written, and `await run` then raises the store's error. The
  code hash is the SHA-256 of the generated text, in hex, with no `sha256:` prefix, so it
  can name an object.
- **The engine keeps the output of each RECORD step that answers, and nothing of a
  RECOMPUTE step** (`StepOutputs`). It writes one JSON object at
  `workflow-run/<run_id>/<step key>/recorded/output.json` in the object store, before the
  step's end goes to the store. Each `Network` in the output becomes a handover under
  `.../recorded/value/`, with one more part for each model field around it, as
  `.../recorded/value/network/`. Every other value is JSON. Each node of the object is
  tagged `network`, `model`, `plain` or `loop_result`, and `run.get_step_output(step_key)` reads it back
  through the step's return type, so a tuple, an Enum member and a frozen model come back
  as they were. A `model` node is `{"class": "<module>.<qualname>", "fields": {...}}`. The
  read builds the member of the return type that has that class, with `model_construct`,
  so no validator runs again; a `model` node with no `class` is malformed. A class that is
  not a member is imported by that name, so the read runs its module's top-level code, and
  is built only when it is a subclass of a member. A class defined in a function, or one
  that is not such a subclass, raises `UnreadableOutputError` at the read. A parametrised
  generic model such as `Gen[int]` fails the step with `UnsupportedValueError` unless it is
  a member, as no import resolves the `[int]` in its name. Nothing is pickled.
  A step that kept no output, a RECOMPUTE step or one that failed, raises
  `StepOutputNotRecordedError`. A plain value holds only finite floats, so an infinity or a
  NaN in a RECORD step's output fails the step with `UnsupportedValueError`, and in a pass's
  output fails the pass, also when a RECOMPUTE step gave it: JSON holds
  neither, and pydantic would write each as `null`. A dict with a tuple key fails the step
  the same way, as JSON writes the key `(1, 2)` as the string `"1,2"`.
- **A workflow run's record is where the warehouse kind keeps its runs:** in a `POSTGRESQL`
  warehouse's database, and in `jobs.sqlite` for every other kind. The `workflow_runs`,
  `workflow_steps` and `executor_heartbeats` tables are behind `WorkflowRunStore` and `ExecutorHeartbeatStore`,
  built by `build_workflow_run_store(storage)` and `build_heartbeat_store(storage)`, and
  reached through `get_workflow_run_store()`. A step that a newer vocabulary wrote is logged
  and left out of `list_steps`.
- **`loop_until` and `for_each` run the passes in the module's own thread, and a loop has a
  row of its own:** `succeeded`, `not_converged` at its limit, or `failed`. At its limit an
  `OnLimit.STOP` loop raises the private `PassLimitReachedError`, which ends every loop
  around it as `not_converged` and the run as `not_converged`; the rows of the last pass
  stay. A pass limit below 1 is `InvalidPassLimitError`, and an empty list of items is
  `EmptyLoopItemsError`, each checked when the loop starts.
- **A run recorded before the rows of passes has no pass row,** so `list_pass_statuses`
  reads each of its passes as `not_started`.
- **A run from a step names the objects of the earlier run, and copies none** (decision 9 of
  `docs/specs/2026-11-11-workflow-loop-over-a-list-design.md`). So a deletion of step
  outputs, or of runs, must keep an output while a `reused` row of another run names it in
  `reused_from_run_id`. A run from before `APPLICATION_VERSION` 14 kept no output of a pass
  or a loop, so `run_from` refuses a start that needs one: a start after one of its loops, or
  in any pass but the first.
- **`solve` is a handover run of the runner, and writes no version.** It calls
  `Network.solve_into_handover`, which checks the network and `params` as `Network.solve`
  does, before it writes the input. The input and the target are under
  `workflow-run/<run_id>/<step key>/input/` and `.../output/`, and the idempotency key is
  `workflow:<run_id>:<step key>`, so a replay gets the same run.
  It answers a `SolveResult`: `is_feasible`, `detail`, `objective`, `run_id` and `network`.
  With `OnInfeasible.CONTINUE`, an `INFEASIBLE` outcome is a result whose `network` is the
  input network with the status `infeasible`. Every other failed solve raises
  `SolveFailedError`. `objective` is `float | None`, because a solve that is not feasible has
  none, so the builder refuses an order on it. An option that `params` leaves unchosen takes
  the run's `solve_params` for the network's framework (decision 32 of the design). The run
  keys them by the registered framework name, because a stored network can spell it in
  another case (`pypsa` for `PyPSA`).
- **A test of a name or a shape in an expression at `add_step` imports its framework
  package,** such as `tz_ps_pypsa`. Discovery is off in the test process, so without the
  import the order of the tests decides if the check reads more than the syntax.
- **A step whose output is a `FeasibilityReport` with `is_feasible` False is `infeasible`,**
  and its `StepRecord.detail` holds the reason. `SolveResult` is the one such output.
- **A change is a plain value of a step argument, and a `NetworkRef` is a plain value.**
  A change holds one plain value that is not a collection, or a reference, which the
  generated module writes as `Add(step_mw)`. `StepCall.list_values` gives a change's value
  after the change, so the read set, the loop variables and the imports see the reference
  inside it. A `NetworkRef` is written as `NetworkRef(project=..., name=...)`, so
  `as_new_network` can name a network that does not exist yet; a network variable
  cannot, because a run pins it.
- **`Workflow.load_module` reads a generated module back into its graph.** It takes any
  layout and refuses every other module with `NotGeneratedCodeError`, whose `line` and
  `column` count from 1. The parse reads the module in source order into parsed steps, and
  then builds the graph with the builder's own calls. A builder error becomes
  `NotGeneratedCodeError` at the part that the builder call read, with the builder's error as
  its cause; decision 31 of the design records it. Then it generates the module again and
  compares the two syntax trees, so only the layout, the comments and the order of the
  imports can differ. A refusal names the first part outside the grammar. The exception is a
  part that the graph decides, such as the place of `id=` among the keywords: the comparison
  finds it, and only when nothing else refuses. The builder reads the steps of a pass
  function at its loop call, so a builder refusal there comes before one later in the
  workflow function. One `UserWarning` lists each comment but the
  header, because the next `write` removes them. `parse_generated_text` is the strict check
  of recovery: the text must equal the generated text, byte for byte.
- **The parser imports only the modules that a `tz_ps_workflow.steps` entry point
  announces.** `discover_step_modules` reads the entry points once per process and imports
  nothing, and `discover_steps` imports those modules and no other. Before it imports any
  module, the parser refuses a line `from M import ...` unless an entry point announces `M`,
  or `_WORKFLOW_NAMES` in `_import_parser.py` names `M`. From an announced module
  it takes a step that the module defines, or a class that the module holds. A run refuses a
  step of any other module with `UnknownStepError`, so the two refuse the same modules.

### Network file imports

Design: `docs/specs/2026-10-09-network-file-import-design.md`.

- **An import is a durable job of its own, not a run,** with its own port
  (`ImportExecutor` in `tz_ps_ports`), store (`ImportStore`) and workflow
  (`import_durably`). `NetworkImports` (`tz_ps_conductor.network_imports`) holds the
  steps; the docstrings of `ImportSteps`, `ImportStore` and
  `tz_ps_durable_runner.sweep` state the rest.
- **No sweep removes a staged file whose request was never recorded** (a process killed
  between `write_staged_file` and `ImportStore.submit`).
- **A file reader reports what it could not carry over by logging, never by returning
  it.** It logs at WARNING or above with
  `extra=NetworkFileWarning.build_log_extra(...)`, on the thread that called it: the
  capture (`NetworkFileWarningHandler`) takes only the importing thread's records, so a
  warning logged from a thread the reader starts is lost. A caller's own logging
  configuration that drops a reader logger's WARNING records drops them from the capture
  too.
- **An import leaves out a value the framework refuses, rather than failing the file**
  (owner, 2026-10-13; `tz_ps_pypsa.invalid_values`). Only what the framework's models
  refuse is left out: a dangling reference or a number outside its range imports as it
  stands. A component that cannot be built without the value fails the import as
  `invalid-network-values`.
- **`tests/test_import_memory.py` holds an import to a cost for each value.** A child
  process writes synthetic PyPSA files of about one million and about ten million values.
  Each file goes through `Project.import_network` in a child of its own, on the default
  warehouse, and the test limits the growth of its RSS for each added value. It catches a
  copy that holds every value at once, such as a JSON dump on a write path. It does not
  catch a copy of one series at a time, such as a `tolist()` of one column in the reader,
  because the import releases that copy before the next. The memory tests share
  `tz_ps_testing.rss_growth`.

### Network file exports

Design: `docs/specs/2026-11-11-network-file-export-design.md`.

- **An export is a durable job of its own,** with its own port (`ExportExecutor`), store
  (`ExportStore`) and workflow (`export_durably`). `NetworkExports`
  (`tz_ps_conductor.network_exports`) holds the steps. The write step puts the version into
  an input handover under `exports/<id>/` (`ExportSpace`) and runs the format's writer in a
  solve-sized process (`tz_ps_runner.LocalProcessExporter`, prepared by
  `tz_ps_conductor.export_process`), so the API process never imports a framework's library.
- **An export's objects are deleted by an action, never by a clock:** its input when the
  outcome is recorded, and every object of each ended export by the start-up sweep
  (`discard_ended_export_objects`), which runs before the durable runtime starts.
- **A cancel is recorded before its workflow is cancelled,** as a run's is.

### Results

- **A solver writes the objective and the solve time into the output document's
  `metadata`, under `OBJECTIVE` and `SOLVE_TIME` (`tz_ps_models.run_result`),** and each
  single-row custom constraint's result under `build_constraint_binding_key` and
  `build_constraint_dual_key`. A constraint with a row per cell writes its result to the
  run values instead (`RunValueKind.DUAL` and `BINDING`), and no metadata key. The runner
  reads them only from the version the run authored, never off the solve.
- **A run keeps the project name it was solved under.** Code that reads a run's network
  resolves the key with `tz_ps_runner.worker.read_current_key`, since the project may
  have been renamed since.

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

#### The DuckDB bridge

- **Every `COPY ... TO` through the bridge carries `PARQUET_COPY_OPTIONS`**
  (`tz_ps_duckdb_filesystem`), in whichever package writes it. Without it a retried
  attempt fails with an IO error.
- **A connection over a bridge filesystem takes its settings from
  `build_connection_settings`** (`tz_ps_duckdb_filesystem`), in whichever package opens it,
  so a solve and a publish carry the same ones over the same parquet. A connection a caller
  opens with no limits keeps every DuckDB default: a solve given no `SolveLimits` is the one
  such caller.
- **An ordered aggregate over a whole object is bounded by nothing.** `list(... ORDER BY)`
  and `string_agg(... ORDER BY)` hold every value of every group and do not spill, so a
  statement that groups a whole object must take it in batches sized from the memory limit,
  as `postgresql._crossings` does. The one that does not is
  `series_read._build_series_query`, which a window of timesteps bounds instead, and
  `tests/contract/test_series_read_memory.py` holds its cost. An aggregate that spills,
  such as the `count(DISTINCT ...)` in `ParquetSeriesReader.read_lengths`, is safe over a
  whole object.
- **Do not cap `threads` to make a write fit its limit.** It works, and it is DuckDB's own
  first suggestion, but it leaves a grouped aggregate fewer partitions, each then too large
  for the limit, which fails the PostgreSQL staging write.

#### The handover

- **A handover is deleted by an action, never by a clock.** Each of these deletes every
  handover of the job:
  - `record_outcome`, after it records the attempt.
  - `Runner.cancel`, after `Executor.cancel_solve` succeeds, because a cancelled workflow
    never reaches `record_outcome`.
  - The solve step, when it reads the job as cancelled before the solver starts, and
    again after the solver returns or raises. A solve can write its output handover
    after the cancel's delete.
  - The start-up sweep (`discard_orphan_handovers`), for each job that is gone or ended.
- **A step output is deleted by a clock, once its run has ended.** This is the one
  exception to the rule above, and it holds only for the objects under
  `workflow-run/<run_id>/`, never for a handover under `handover/`. `WorkflowRuns
  .discard_unused_outputs` deletes them a cache time after their last use
  (`durable.step_output_days`, 7). It never lists a run that has not ended, whatever its
  age, so no replay loses an output it reads.
- **A run's `HandoverInput` and `HandoverTarget` belong to their caller, and no action
  deletes them.** `Runner.solve` refuses a key whose first segment is `handover` in any
  case, because a disk that ignores case puts `Handover/` in the folder the sweep empties.
- **A handover run writes its target and no version, in the publish, not the solve
  step,** so a storage failure retries the write and a replay does not solve again.
- **A handover is a copy of the numbers, never a reference to where a version keeps
  them:** git holds series as blobs, and a remote solve cannot reach the warehouse's disk.
- **No `.nc` file passes between packages.** A reader opens one only through
  `tz_ps_reader_support.open_dataset`, whose lock must cover every NetCDF read in the
  process, and discards it.

#### Solvers

- **No solver passes on a param that its framework does not declare.**
  `SolveOptions.validate_params` refuses an unknown key at submission (`Network.solve`,
  which `POST …/runs` calls). A solver guards again for params that skipped that check:
  PyPSA's `_optimize_call.py` reads only declared names, and Calliope fails the run naming
  a key its method does not declare (`tz_ps_calliope.methods`). A new solver does one or
  the other.
- **Add no memory bound for the whole results response:** a results route answers JSON, so
  it makes a Python object per number by design. `GET …/results?series=false` leaves out
  each series of more than one value and reads none of them, and `tests/contract/test_series_read_memory.py` bounds it. Below the
  whole form, a version's load holds its series as arrays, with no Python object per number.
  `libs/tz_ps_datawarehouse/tests/test_warehouse_memory.py` bounds the load, and
  `tests/contract/test_series_read_memory.py` bounds the input series read.

#### The warehouse side of a handover

- **Write no new code that splits a series between document and parquet:**
  `_series_codec.build_version_to_write` does it.
- **A solve into a handover writes its target at `HANDOVER_INLINE_LIMIT`,** in the format
  of an input handover, so a later solve can read it.
- **A network held in memory goes into a handover through `write_network_handover`, and
  back through `read_network_handover`,** both through `_handover_codec`, so the format has
  one implementation.

#### The warehouse write

- **A write never dumps a model's series to JSON.** A write path takes
  `NetworkModel.serialize_with_series_lengths()`, which writes each series as its identity and
  a `length`, and `NetworkModel.iterate_series_values()`, which gives each series' own array.
  `build_version_to_write` takes both. Do not call `model_dump(mode="json")` on a write path:
  it makes a Python float for each value.
- **The values reach DuckDB in parts of `PART_VALUE_COUNT` (one million).** A write that
  copies no stored rows, such as an import, writes each part straight to a file of its own in
  its partition (`_series_view.write_partitions`), named as DuckDB's `PARTITION_BY` names it.
  A write that copies stored rows goes through `_series_view.create_series_view`, which writes
  each part to a parquet file in a scratch folder and reads the files back as one view, so
  DuckDB never holds every value. Open that through `_series_codec.open_series_connection`,
  which removes the scratch folder after the connection closes, because Windows cannot remove
  a file that is open. A part carries a NaN flag, because DuckDB reads a NaN in a numpy array
  as NULL.
- **A partitioned `COPY` sets `partitioned_write_flush_threshold` to 122,880 rows**, DuckDB's
  own row group size. At the default a write of ten million values held about 18 bytes more
  for each value.
- **An inline series spells a non-finite number as a string** of `NON_FINITE_BY_SPELLING`,
  whatever spelling the stored document held: a bare `NaN` token and `null` read back, and
  the next write spells them as strings.
- **`libs/tz_ps_datawarehouse/tests/test_warehouse_memory.py` holds a write, a read and an
  edit to a cost for each value, on every warehouse kind.** A child process writes about one
  million and about ten million values through `NetworkWarehouse.add`, and the test limits
  the median, over three such pairs, of the growth of its RSS for each added value (owner,
  2026-11-03). RSS, because `tracemalloc` does not see what numpy and DuckDB hold. A read, and an edit that saves the whole network, are each measured
  in a child of their own, after the write's child, because a call in the writing process
  reuses the memory the write released and measures too low.

#### The warehouse read

- **A read never makes a Python object of a stored number.** `StoredSeries.read` and
  `ParquetSeriesReader.read_values` give one read-only array for each series, through
  `_series_arrays.read_series_arrays`. `_series_codec.parse_stored_network` gives the arrays
  and the stored document to `NetworkModel.parse_with_series_values`, which copies each array
  into the model. The PostgreSQL warehouse gives each part of the series to
  `NetworkAwaitingSeries` instead, so it holds one part beside the model's copy.
- **The values come back in parts of `PART_VALUE_COUNT` rows of one file.** Each part goes
  straight to its place in one array, at the series' start plus its timestep index, so DuckDB
  neither sorts the values nor holds them all. The filters on `filename` and
  `file_row_number` let DuckDB skip every other file and row group. **Do not add an
  `ORDER BY` to the read:** a sort of ten million values measured 50 to 100 bytes for each
  value.
- **A misindexed stored series is refused, not read.** A gap or a repeated timestep index
  raises `MisindexedSeriesError`, because each value goes to the place its index names. A
  NULL value or index counts as absent, so the series reads as shorter than the document
  says, which is `IncompleteSeriesError`.

## Naming

One vocabulary for the whole backend. A reader must answer two questions from a name
alone: what does this call do, and what happens when the thing is absent?

These rules cover the names this repository owns. A published name is a contract and is
not free to change: an HTTP `operation_id`, a response field, a config key and a stored
JSON key all stay until a decision moves them.

### The verbs

`tests/test_function_verbs.py` reads this table and the domain verbs below it, and fails
on a function in `src/` or `libs/*/src/` whose name leads with any other verb. The names
on `tests/function_verbs_allow_list.txt` broke the table when the test was written; the
list only shrinks. A method that overrides a library's is marked `@typing.override`; the
test skips it (owner, 2026-10-23).

| Verb | Means | When absent | Do not use for |
| --- | --- | --- | --- |
| `list_` | Every known member, as a `list`. A `list_` that pages answers a page with `items` and `total` | empty list | a scalar; one member |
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
| `restore_` | Write a stored record's older content back as its newest, keeping every version in between | raises when the record or the version is absent | a read of an older version, which is `get_` |
| `restart_` | Drop what a stored sequence holds so far, so that its writer can write it again from the start | raises when the sequence's owner is absent; an empty sequence stays empty | removing the owner, which is `delete_` |
| `remove_` | Take a member out of an in-memory container | `None`, or `_if_present` | storage, which is `delete_` |
| `discard_` | Best-effort removal, where absence is not a fault | returns, never raises | anything that must raise |
| `record_` | Write a fact about work that already ran | reports a disposition | a path where a repeat is a fault |
| `mark_` | Advance a stored record to a named state | raises | an in-memory flag |
| `validate_` | A guard. Raises when the thing it names is not valid, and answers that thing or nothing | no absent case | a read whose absence is a fault, which is `get_` |
| `exists` | A storage port's question form: whether the record a key names is there. It creates and changes no record | answers `False` | an in-memory container, which is `has_` |
| `is_` / `has_` / `can_` / `holds_` | A predicate, returning `bool` | answers `False` | anything that raises |
| `normalise_` | The canonical form of a value | raises | a check that returns nothing |
| `serialize_` | A model into its wire or storage shape | no absent case | reading one back, which is `parse_` |
| `encode_` | A value into a restricted alphabet, one way | no absent case | a reversible transform |
| `as_` | The same value in another form | `None` | a conversion whose failure is a fault, which is `parse_` |
| `hash_` | A digest | no absent case | a value a caller must read back |
| `import_` | Ingest an external format into a domain model | raises | internal conversion |
| `export_` | Write a domain model out in an external format | raises | a wire or storage shape, which is `serialize_` |
| `migrate_` | Move stored data to a newer layout | raises | a data change with no revision behind it |
| `configure_` | Apply settings to a process-wide resource | no absent case | a value a caller holds, which is `set_` |
| `start_` | Begin a process-wide resource, and bind what it needs | raises on a second start with different settings | an object a caller holds, which is `build_` |
| `stop_` | End a process-wide resource | returns, never raises | an in-memory slot, which is `clear_` |
| `cancel_` | Ask running work to stop | raises when absent | ending a process-wide resource, which is `stop_` |
| `run_` | Carry out work in this process to its end, and answer its result | raises when the work it names is absent | scheduling work off the caller's thread, which is `submit_` |
| `extract_` | Copy bytes out of a container store, onto the disk | raises | a read that answers the bytes, which is `read_` |
| `locate_` | Wrap a block, and re-raise a refusal it raises against the place that refusal belongs to | a block that raises nothing passes through | a check that decides whether to raise, which is `validate_` |
| `log_` | Write a message to the log about a condition, and change nothing | writes nothing | a path that must also raise |
| `raise_` | Raise the exception it is given, after recording it | raises, always | an exception the caller raises itself |

**Domain verbs:** `solve`, `publish`, `commit`, `submit`, `discover`, `replay`. Each names an
action of the domain, so it takes no row.

**Step verbs:** `check`, `tally`, `slice`. Each names a stage of a workflow, so it may lead
the name of a function that has the `@step` decorator, and of no other function. A step that
leads with a verb of the table keeps the meaning of that row. A `slice` step answers a new
network that holds one part of the time axis of its input, and leaves the input as it is; it
raises when that part holds no timestep.

No cell in the table is empty. **`no absent case`** means the call looks nothing up, so
there is nothing that can be absent. The column answers one question only: what the call
does when the thing it names is not there. It does not say whether the call can fail for
some other reason, and any call that touches the disk can still raise.

Four notes on the table.

- **`record` is also a noun here.** `NetworkRecord` and `_paths.record_lock` hold the noun.
  The verb row applies to a method that writes an outcome, such as
  `RunStore.record_outcome`.
- **`run` is also a noun here.** `Run` and `RunStore` hold the noun. The verb row applies
  to a call that carries out work, such as `StepRecorder.run_step`.
- **A read that substitutes a default is neither `get_` nor `find_`.** It never fails and
  it never answers `None`, so neither row describes it. Name it for the answer it always
  gives. `get_framework_or_fallback` is one of these, and **The exceptions to every rule
  above** records it.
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

On `tz_ps_conductor`'s Python API, the plain name answers the object a caller acts on, and
the name that carries `_record` answers the stored value without building the object's
model. `list_projects()` answers `Project`s and `list_project_records()` answers
`ProjectRecord`s; `get(name)` and `get_project_record(name)` are the same pair. A
record is frozen, so it can be displayed, sorted, compared and serialised.

The web service reads the `_record` form, and so does any caller that serves a listing. A
route reaches for an object only to act on it (create, update, delete, save, solve) or to
read a model, which has no record form. A route that acts builds its body from the record
the object holds after the action, such as `Project.record`, and does not read again. A
`Network` holds no record, so `create_network` reads `get_network_record` after its save.

The rule stops at the conductor. The warehouse ports keep one set of methods under plain
names that answer records or summaries (`ProjectWarehouse.get`, `.list`,
`NetworkWarehouse.get_record`, `.list_summaries`), and must not gain object/record pairs.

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

`SeriesIdentity` in `tz_ps_models` names one series everywhere; do not define a second
tuple for it. Do not name a type `...Set` unless it holds a set.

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

### The exceptions to every rule above

A rule with no written exception gets broken quietly. These cases disagree with the rules
above and stand as they are.

- **An HTTP route function is named by its `operation_id`.**
  `contracts/openapi/core-api.yaml` publishes that name, so the table does not reach it. A
  `list_...` route answering a page envelope rather than a `list` is correct.
- **The composition root keeps `build_x()` and `get_x()`.** `build_x` reads the config and
  `get_x` builds the dependency rather than raising (memoised, but for the two staging
  spaces, under **Reaching a dependency**), and only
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
- **`Var` keeps its short name.** It names a variable of a workflow in the fluent API of
  `tz_ps_workflow`, as in `Var("base")`. Decision 25 of
  `docs/specs/2026-10-22-workflow-fluent-api-design.md` records it. Do not read it as
  licence for a second abbreviation.
- **`step` keeps its noun name.** It is the decorator that makes a function a workflow step,
  as in `@step(name="workflow.load", version=1)`. `tests/test_function_verbs.py` names it in
  `_EXCEPTIONS`.
- **`loop_until` keeps its name.** A generated module calls it to run a loop, as in
  `loop_until(raise_loop_pass, start=..., max_passes=..., id="raise-loop")`, so it reads as
  part of the workflow. `tests/test_function_verbs.py` names it in `_EXCEPTIONS`.
- **`for_each` keeps its name.** A generated module calls it to run a loop over a list, as in
  `for_each(years_pass, start=..., items=..., id="years")`, so it reads as part of the
  workflow, as `loop_until` does. `tests/test_function_verbs.py` names it in `_EXCEPTIONS`.
- **`LoopPass.previous` keeps its name, and so do `Not`, `All` and `Any` of
  `tz_ps_workflow.three_valued`.** A generated module calls them in a loop test, as in
  `previous_wind_mw = current_pass.previous("wind-mw")` and `if Not(change < tolerance):`,
  so the test reads as the fluent test that it came from.
  `tests/test_function_verbs.py` names each in `_EXCEPTIONS`.
- **`bind_arguments` keeps its name.** It gives each argument of a step call under the name
  of its parameter, as `inspect.Signature.bind` does. But each entry of a `**` parameter
  comes under its own name. Decision 21 of
  `docs/specs/2026-11-04-watch-a-workflow-run-design.md` names it.
  `tests/test_function_verbs.py` names it in `_EXCEPTIONS`. Do not read it as licence for a
  second `bind_` call.

## Coding practices

- Before writing tests or new logic against an existing property, method, or
  external library behavior, read its actual implementation first rather than
  assuming how it behaves. Show/confirm the behavior you're relying on if it's
  non-obvious.
