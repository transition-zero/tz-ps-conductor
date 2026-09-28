# Backend

Python backend for the TZ Power System Composer. Managed with **uv** and built
with **hatchling**. Requires Python >=3.11,<3.14.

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
  deploy/, Dockerfile     # deployed config.json and the container build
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
| `make lint` | All pre-commit hooks: ruff check, ruff format, mypy (strict), nbstripout, import-linter. |
| `make lint-imports` | Package-boundary contracts only (import-linter). |
| `make test` | `uv run pytest -n auto` (xdist, one worker per core). |
| `make test-bdd` | The acceptance scenarios only, printed as Given/When/Then. |
| `make coverage` | pytest with coverage. |
| `make maintainability` | radon maintainability gate (fails below grade A). |
| `make registry` | Regenerate the PyPSA component registry artifact from the pinned version. |
| `make registry-check` | Verify the committed registry matches the pinned version (CI drift check). |
| `make registry-narrowing-check` | Refuse a bump where an attribute accepts less than before (CI gate). |
| `make openapi` | Project the PyPSA registry into the OpenAPI component schemas. |
| `make openapi-check` | Verify the committed schemas match the registry (CI drift check). |
| `make models` | Project the same registry into the generated `tz_ps_pypsa` models. |
| `make models-check` | Verify the committed models match the registry (CI drift check). |
| `make serve` | Install (with the PyPSA runtime) and start the HTTP API outside Docker. |

To run a single tool ad hoc, prefix with `uv run`, e.g. `uv run pytest tests/test_features.py`.

## Conventions

- **Linting:** ruff with rules `E, F, I, UP, B, SIM`, line length 100, target py311.
  Format with `ruff format`.
- **Typing:** mypy `strict = true`. New code must type-check clean.
- **Tests:** pytest. Put shared fixtures in `tests/conftest.py`, not in test modules.
  A fixture more than one member needs goes in `libs/tz_ps_testing`, which registers
  itself as a plugin through a `pytest11` entry point — `--import-mode=importlib`
  resolves every `tests/` directory to the bare module `tests`, so no member can import
  another's conftest. Consumers put `tz-ps-testing` in a dev group, never in
  `[project.dependencies]`; import-linter enforces that no shipped module imports it.
  The test process never resets or replaces an OpenTelemetry global provider: OpenTelemetry
  lets each one be set only once per process, and `ProxyTracer` caches the first real
  tracer it resolves, so a reset would leave a module-level tracer bound to the provider
  that came before it. A scenario that needs a process with no backend-owned provider, or
  one where another component set a provider first, runs in a child process instead,
  through `tests/support/telemetry_child.py`. Like `tests/support/durable_child.py`, it is
  a child process the test starts and reads back through files, and it takes its manifest
  and writes its result as JSON. Every other telemetry scenario shares one set of
  providers per test worker.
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
  (`series_context`, `lifecycle_context`, `vocabulary_context`) and define shared step
  wording once. A duplicate step *function* name is harmless, since binding never
  uses it.

  Keep unit tests, including member-library tests under `libs/*/tests/`, as normal
  pytest tests. BDD is for app-level acceptance behaviour, not every code path — except
  the HTTP surface, which is covered by scenarios only.

  HTTP and library scenarios are separate suites and may exercise the same path. There
  is no driver shared between them: an HTTP scenario names the status code, media type
  and problem slug it expects, which a driver written to serve both would have to hide.
  Helpers both HTTP steps modules use live in `tests/steps/api_client.py`, which defines
  no steps — that is what keeps a wording defined once.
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
  A new package must be given a position in that list or it is unconstrained.
  `tz_ps_datawarehouse` owns the warehouse and job-store contracts plus their adapters
  and depends only on `tz_ps_models`; `tz_ps_runner`, `tz_ps_durable_runner` and
  `tz_ps_http` depend on it for those contracts alone, so its database driver is an
  optional extra (`sqlite`). Run `make lint-imports`.
- **The OpenTelemetry SDK is configured at the composition root, and nothing below it
  imports the SDK.** `tz_ps_composer.telemetry` sets the global providers once per process.
  A package below the composer that records a signal takes its tracer, meter or logger
  from `opentelemetry-api` (`trace.get_tracer(__name__)`) and declares `opentelemetry-api`
  in its own `pyproject.toml`; it never imports `opentelemetry.sdk`,
  `opentelemetry.exporter` or `tz_ps_composer`. import-linter cannot forbid a subpackage
  of an external package, so `tests/test_import_contracts.py` scans the packages below
  the composer for those imports instead.
- **A framework advertises itself by entry point; the composition root discovers it.**
  Each framework package declares `[project.entry-points."tz_ps_composer.frameworks"]`, and
  `dependencies.discover_frameworks()` loads them once per process, logging and skipping one
  that fails. A framework installed but never discovered is the failure to watch for.
  Creating a network against it is refused by name (422 `unknown-framework`), but one
  already stored loads with its series intact, because the restore path trusts the
  validation done when they were written. What breaks is quieter: every component
  degrades to a generic `ComponentModel`, `validate_values` stops checking value
  kinds because nothing declares one, and a later series write is refused as not
  series-capable without naming the framework as the cause.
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
- **Each framework is its own package.** Framework packages are siblings in the
  import-linter layers: none may import another, and nothing above may name one. How a
  package declares component capability is its own choice - PyPSA generates a typed class
  per component, and a framework may instead keep generic `ComponentModel`s, holding
  their parameters keyed by attribute, and declare capability from a vendored registry.
  `get_series_fields` resolves both.
- **A contract lives with the package that owns the concept:** the storage contracts
  (`NetworkWarehouse`, `ProjectWarehouse`, `RunStore`)
  live in `tz_ps_datawarehouse` beside the adapters that implement them, so a contract
  is reached by depending on the storage package — never by re-export through a
  consumer. `tz_ps_ports` holds the compute and execution seams, `Solver` and
  `Executor`.
- **Warehouse or store.** A *warehouse* holds the modelling data the system exists to
  hold: networks, projects, and the numbers a solve produced. A *store* holds the
  bookkeeping of executing a solve: which solve was asked for, and each attempt at
  running it. That is why runs and their jobs are one `RunStore`, and why results are not
  a store at all: they are values on a network, so the `NetworkWarehouse` holds them.
- **One shape across all of them.** `get` raises rather than answering None, `exists`
  is there for the question form, and a listing is one `list(filter=None)` rather than
  a method per filter — including the ordering rule that a method annotated `list[...]`
  must sit above `def list`. A lifecycle transition is the exception: `mark_running`,
  `record_outcome` report a `RecordResult` disposition instead of raising, because a
  redelivered event is normal on those paths rather than a fault.
- **Contracts at the package root, adapters behind a factory:** the root
  `tz_ps_datawarehouse` re-exports contracts, config, errors a caller can act on, and
  `build_warehouse`/`build_run_store`; it exports no adapter. A composition root asks
  the library to build a backend and never names one — the `WarehouseKind` branch
  lives in `tz_ps_datawarehouse.factories`, next to the enum it reads. The factories
  import their adapters inside the function bodies, because importing a contract must
  not pull sqlalchemy in; that is the one place a deferred import is
  correct, and there is still no lazy attribute machinery. The
  `only the warehouse library names a storage adapter` import contract holds this.
  A test whose subject *is* a backend still reaches it at its full path
  (`tz_ps_datawarehouse.adapters.outbound.sqlite_run_store`); shipped code does not.
- **A run is the solve; a job is one attempt to execute it.** A run records which
  network and version it solved and what it was asked to do; a job keeps the DBOS
  workflow id and the outcome. A retry is a second job against the same run, so asking
  a network for its runs returns one entry per solve however many attempts it took, and
  nothing has to guess by taking the most recent row. Results key to the run, which is
  also what the API's `/runs/{id}` carries. The run's most recent attempt is what
  `Runner.status`/`outcome` report.
- **A run is read with the attempt that reports its state.** `RunStore.get_latest_job`
  answers one run's most recent attempt in one statement, and `RunStore.list` answers
  `RunView` (tz_ps_models: a `Run` with its `latest_attempt`) rather than `Run`. Both
  exist because a run's reported state is its latest attempt's, so a read answering runs
  alone is always followed by a read per run — which is what `Runner.latest_attempt` and
  the `/runs` listing each did, one per poll and one over the whole jobs table. The
  listing does not keep a `Run`-only sibling, for the same reason `NetworkWarehouse` has
  no plain `get`.
- **What a run-authored version guarantees depends on whether the backend keeps
  genealogy.** A versioned adapter answers `update(..., authored_by=...)` with a
  version naming the run and its parent, readable by its own id, and writes one
  version per *attempt* however often the publish replays. Per attempt, not per run: a
  failed attempt authors a version too, carrying its status and no outputs, so a guard
  keyed on the run would answer a retry with that empty version and the run would name
  results it does not hold. `RunAttempt.attempt_id` is that key, and the git adapter
  both claims a ref for it and writes it as an `Authoring-Attempt` commit trailer — the
  trailer is what keeps two attempts that fail the same way in the same second two
  commits rather than one. Becoming the current version is a further condition, not a
  consequence of being versioned: it holds only when the record's current version is
  still the parent the run read and the network's status is `SUCCEEDED`; a person's edit
  in between, or a solve that did not succeed, leaves the version written and current
  unmoved, without raising. A `NON_VERSIONED` adapter accepts `authored_by` and
  `parent_version_id` because the Protocol requires them and stores neither, the
  same rule `update` follows for `title` and `description`: its answer names no run and
  no parent, it validates no parent, and a replay rewrites the one version. Only the
  results survive, as the stored network. The contract suite reads
  `keeps_every_version` off the backend fixture and asserts the fixed values for the
  other one, rather than skipping — a guarantee nobody asserts is a guarantee that
  quietly stops holding.
- **One store owns a run and its attempts.** `RunStore` holds both because the two are
  written together and a crash between two writes is what the split would cost: `submit`
  claims the idempotency key, creates the run and creates its first job in one
  transaction, and `record_outcome` writes a successful attempt's outcome and the run's
  `finished_at` in another. So a run whose results are stored can never read as
  unfinished, and a run that no job attempts cannot exist. The results are published
  before the outcome is recorded, which is what makes `finished_at` mean the results are
  readable. A completion that failed before it recorded is repaired by a redelivery: the version
  was written first, so only the record is left to write. Only a success stamps
  `finished_at`, so a
  run whose attempts all failed keeps None and reports through the latest attempt's
  status.
- **A failure to store the results is `STORAGE_ERROR`, never `SOLVER_ERROR`.** The solve
  has already returned by the time `LocalSolveWorker.publish` writes the version, so
  anything raised there is the storage layer, and reporting it under the solver's reason
  would tell an operator the network is wrong when the disk is full. It catches
  `Exception` rather than `OSError`, because the worker may not import the adapter whose
  driver errors it would otherwise have to name. One case is not a storage failure at
  all: a network or version that is gone means there is nothing to author against, so the
  outcome stands unchanged and no version is written.
- **A solve is three steps: compute, publish, record.** A solve can take an hour and a
  publish can fail on a full disk, so one step would discard the hour to report the disk.
  Each is a separate `@DBOS.step`, so once the compute is checkpointed a replay reads its
  result instead of solving again. `_publish` runs before `_record`, which is what makes
  `finished_at` mean the results are readable.

  **The steps pass values, not exceptions.** `LocalSolveWorker.publish` reports a storage
  failure in `Published.is_storage_failure` rather than raising it. Whether to try again,
  and whether the run reads as a system failure, are the workflow's decisions; an
  exception crossing the seam would answer both at once. `compute` is the exception: it
  raises `TransientSolveError` and nothing else, and an outer guard turns every other
  escape into an outcome, because an escape would strand the job in RUNNING.

  **No terminal outcome is replaceable, a storage failure included.** A run that could
  not store its results has to be solved again; there is no way to publish what it
  computed. `RunStore.record_outcome` refuses every write over a terminal status.

  **A storage failure records itself and then raises**, so DBOS marks the workflow ERROR
  rather than leaving a run that failed on a successful workflow. An infeasible model, a
  model the solver refuses, and a network that is gone do not raise: they are answers,
  not faults. `DurableConfig` carries a second retry policy for the publish, because the
  first describes a licence server refusing a connection and this one describes a full
  disk.
- **A solve hands its bulk series over through a `NetworkHandover`, and names no file.**
  A year of hourly results is about 110 million numbers, so none of them may become a
  Python object in either direction. A solver reads the two streams of the input
  handover it is given, and writes the two streams of the output handover it returns.
  `RunResult` is no longer what `Solver.solve` answers: `Runner.result` answers one too,
  and that read path fills `result_parameters` with one Python object per solved number,
  so a type on both paths takes the weaker of the two rules. Parquet is still the
  contract and a writer is not: `tz_ps_models.SERIES_COLUMNS` is the whole agreement,
  and `tz_ps_solver_pypsa` choosing DuckDB binds that solver alone.

  Values covering the whole horizon, `p_nom_opt` and its siblings, are constants and
  stay in the handover's topology document. They have no snapshot axis and there are a
  few thousand of them, so the publish path still folds those onto the model. It no
  longer sees a per-timestep value at all.
- **The handover is durable state, not a temporary directory.** It lives at
  `<root_path>/handover/<job_id>/<attempt>/`, derived from the job id and the attempt
  number and from nothing else: a uuid or a timestamp would make a replayed publish read
  a directory the solve never wrote to. Nobody configures the root — a path an operator
  has to set is a way to get a deployment wrong.

  **It is deleted by an action, never by a clock.** `record` deletes it once the attempt
  is recorded, whether or not a version was written, and the start-up sweep discards the
  handovers whose job is gone.
- **A replayed idempotency key never starts a further attempt.** A key whose run failed
  answers with that failed run, because the key claims the run and the run already
  exists. There is no retry route: a caller wanting another attempt submits again with
  no key or with a new one, and the repo-root `contracts/openapi/core-api.yaml` says so
  on both the `Idempotency-Key` parameter and `create_run`. `RunStore.create_job` is the internal
  way to add an attempt, and it does not check that the run exists; give it that guard
  if a route ever reaches it.
- **A job carries the workflow dispatched for it**, and None until one is. An
  executor records the workflow before it enqueues, so None means nothing ever accepted
  the job: that is what `Runner.solve` reads to dispatch a replayed submission whose
  first attempt was lost between the store and the executor, and what the start-up sweep
  reads to fail one nothing will ever run. That read is only a cheap pre-check;
  `record_dispatch` is the guard. It claims the job with `workflow_id IS NULL` in the
  WHERE clause and reports `DUPLICATE` when another dispatch already holds it, and the
  executor then enqueues nothing. Without the claim, two concurrent replays of one
  submission both read the job as undispatched and each start a workflow for it.
- **Results are the network version a run authored; there is no results store.** A
  solved output value is a parameter on a component, stored the way an input is, which is
  why nothing holds results separately. `Runner.result` reads the version
  `Run.output_version_id` names and projects it back through
  `tz_ps_runner.fold.build_run_result`. Reading results
  therefore needs the framework registered, because only a `ComponentType` can say which
  parameters are outputs. A run whose authored version has been deleted reports
  `UnknownResultError`, which is the 409 `results-expired`.

  **The write and the read are deliberately asymmetric.** A per-timestep value goes to
  storage as a file and never becomes a Python float; it comes back as one, because
  `get_version` materialises the whole model. Reading a year of hourly results therefore
  still builds about 3.5 GB of floats.
- **Solving stores the network first.** A run writes its results as a version of the
  network it read, so a network that was never saved has nowhere for them to go.
  `Network.solve` saves it, filing a network that names no project under
  `UNFILED_PROJECT`. The run's `NetworkRef` is authoritative for which stored network the
  results belong to: the worker writes the authored version at that key, not at whatever
  names the in-memory model happens to carry.
- **SQLite holds the records because the durable path writes from many processes.** The
  crash-recovery test writes job records from a second process, the unique idempotency
  column is what settles two concurrent claims, and DBOS keeps its own checkpoints in a
  second SQLite database. The records are also what has a Postgres future, per the
  comment on `StorageConfig.kind`. DuckDB is a separate extra (`parquet`) of the same
  package, claimed by the codec that stores a long series as a parquet file. It is
  imported inside the functions that open a connection, never at module level, so a
  deployment reading a warehouse of short series alone does not need it installed.
- **A run's network names the version it solved.** `NetworkRef.version_id` is optional,
  so a solve against "latest" would record no version and its results could never be
  tied back to the input they answer for; `RunStore.submit` refuses one. Because the
  params are stored with the run, `Network.solve` and `Runner.solve` take them typed as
  JSON.
- **A version becomes the current version when the current version is still the one its
  writer built on.** That is the whole rule, and the outcome of the solve does not enter
  into it. `NetworkWarehouse.update` writes a run's version off its `authored_by`
  argument, and asks the current ref to move from the parent the run read. A person's
  save raises `VersionConflictError` when the current version moved first. A run's save
  does not raise: losing that race is ordinary, and a solve that finished while someone
  edited still produced results, they are just not the tip.

  Whether a write was authored by a run or by a person rests on
  `authored_by: RunAttempt | None`, a value object, rather than on a `becomes_current`
  flag — a flag deciding whether the tip moves is the boolean flag argument the coding
  rules refuse. Its `parent_version_id` is required, not defaulted, when `authored_by` is
  given: a solve always knows the version it read, and defaulting to the tip would attach
  the results to whatever a person saved instead.

  **A run that nobody overtook takes the current version whether it succeeded or not.**
  The earlier rule added a second condition, that the status be `SUCCEEDED`. It is gone.
  After a failed run on a network nobody edited, a plain read answers that failed
  version: status `FAILED`, and no results, because a version written with no content
  drops the parent's outputs. Earlier results stay reachable, because
  `Project.get_results` searches for the most recent version holding a successful solve
  rather than reading the current one.

  The git adapter writes the version ref and the attempt ref always, and the current
  ref only when the write wins its race. The JSON adapter keeps one version, ignores
  `parent_version_id`, and replaces that version, so a solve that raced an edit overwrites
  the edit. Keeping the edit as a version of its own needs genealogy, which is what
  `NON_VERSIONED` does not have.
- **The run-to-version edge is held on both sides, on purpose.**
  `VersionInfo.authoring_run_id` says which run wrote a version, and
  `Run.output_version_id` says which version a run wrote. Without the second, naming a
  run's results is a scan of the network's whole history. It is written in the same
  statement as `finished_at`, so the two cannot disagree, and it is recorded for a failed
  run too, because a failure authors a version to carry its status. Only a success still
  stamps `finished_at`, so that keeps meaning the results are readable. The git adapter
  carries the run in an `Authoring-Run` commit trailer, absent when a person saved the
  version, which is what `None` means.
- **A network carries the status of the solve that made it.** `NetworkStatus` is a new
  `StrEnum` — `NOT_RUN`, `SUCCEEDED`, `FAILED`, `INVALID`, `INFEASIBLE` — not a reuse of
  `JobStatus` or the HTTP `RunStatus`, neither of which has an `INVALID` and both of
  which carry states a stored model has no use for. It denormalises the run's outcome so
  a version answers for itself without its run being read. `INFEASIBLE` is spelt as
  `FailureReason.INFEASIBLE` already spells it, since the rule is one word per concept.
  A network stored before the field reads back as `NOT_RUN`.
- **Editing the inputs drops the results.** `NetworkModel.clear_results` runs on every
  edit the network owns — `set_components`, `add_or_replace`, `remove_if_present` — so a
  model can never be stored claiming results for inputs it no longer has. What counts as an output is asked
  of the `ComponentType`, which already holds that rule for the solver and the results
  reader. A framework this deployment does not register cannot say what an output is, so
  an edit leaves the values alone rather than failing.
- **How a held value is classified lives in `values.py`, not in whatever holds it.** A
  component and a network both keep a bag of attribute-to-value pairs and both split it
  the same way: a scalar is metadata, an ordered sequence is a series and belongs in a
  `Parameter`. That rule was written inside `ComponentModel`, where only a component
  could reach it; `NetworkModel.metadata` — the network-level values a solve produces,
  such as the objective — goes through the same door, and refuses a series for the reason
  a component does.
- **A model serializes deterministically: equal content gives equal bytes.** A network's
  components serialize in key order and a component's extra fields in name order; neither
  followed insertion order, so two identical models used to differ. `indent=2` and a
  trailing newline are what make one changed number a one-line diff.

  **The sort stays in `tz_ps_models`, and the storage library owns the reason.** Only the
  git warehouse needs the rule — it compresses a version history only if a small change
  makes a small textual change — but `tz_ps_models` must not know a git warehouse exists,
  and moving the sort into each writer would duplicate it across adapters that share
  `_diffing.py`. So `NetworkModel.components` keeps key order and states the rule in
  storage-neutral terms; `_git.write_network_tree` documents why git needs it, and
  `TestAVersionIsStoredDeterministically` in `tz_ps_datawarehouse` is the test that fails
  if the order goes away. Moving the sort to the writer was rejected: `components` is a
  `computed_field`, so it would change the component and `parameters` order in every HTTP
  response.

  **Two things must never be sorted:** `timesteps`, which is the model's time axis, and a
  series' values, which are positional against it. Sorting either silently re-indexes
  every series, and both are what someone tidying up the ordering would reach for.

  **The parquet is not deterministic, and no version shares a partition with another.**
  DuckDB's parquet writer runs in parallel, and three identical writes of 1.05 million
  numbers gave three different digests. A single-threaded write would make it stable and
  would cost the whole speed of the write, so each version holds its own partitions
  instead. Do not add an `ORDER BY` or a sort of the rows to get the old claim back:
  it never held at any size DuckDB parallelised, which is every size that matters.
- **DuckDB gets a memory cap, and `StorageConfig` owns it.** Left alone, DuckDB's
  `memory_limit` is about 80% of the machine's memory, so a query over a year of hourly
  results grows until the operating system kills the process. `duckdb_memory_limit_bytes`
  and the temp directory travel together as `DuckdbLimits`, because a cap with nowhere to
  spill fails the query rather than slowing it. The composition root reads the config and
  hands the limits to each adapter; nothing deeper reads config itself. Bytes, not
  DuckDB's `"1GB"` spelling, so only the code that opens a connection knows that format.
- **Schema changes are migrations.** The runs and jobs tables are only ever created or
  changed by the alembic revisions in
  `tz_ps_datawarehouse/adapters/outbound/_migrations`, which the SQLite stores run to
  head at construction; there is no `create_all`. Change
  `_sqlite_schema.py` and add a revision in the same commit, with
  `uv run alembic revision --autogenerate -m "..."` from `backend/` (the root
  `alembic.ini` exists for that and nothing reads it at runtime).
  `test_migrations.py` fails if the two disagree. A database written before migrations
  existed has no version row and is refused at construction rather than upgraded.
- **The runs and jobs database is a file.** `SqliteRunStore` holds both tables, and it
  refuses a url with no path and an
  in-memory one in either spelling (`:memory:`, `?mode=memory`): SQLAlchemy pools those
  per thread, so each one gets its own empty database, and it is gone once the last
  connection closes. Opening it retries a SQLite I/O error for a few seconds and any
  other failure not at all: a process killed mid-write does not release the file
  straight away on Windows, so the restart after a crash can meet an error that clears
  on its own.
- **Guarded writes, not read-modify-write:** a SQL adapter changes a record with one
  statement whose WHERE clause carries the precondition, and reads the row back only to
  report what happened. pysqlite emits BEGIN before DML only, so a SELECT inside
  `engine.begin()` runs outside the transaction and a read-then-write is last-write-wins
  across processes however it is locked in Python.

  The git adapter holds this rule with the tools it has, and `NetworkWarehouse.update`
  documents it: a write carries what the record held when the call read it, and
  `VersionConflictError` (409 `version-conflict`) says another writer got there first.
  The git adapter passes the expected old value to `git update-ref --stdin`, then
  re-reads the ref to tell a lost update from git failing for its own reasons — it does
  not parse git's message. The JSON adapters hold `_paths.record_lock` across the read
  and the write: a `threading.RLock` (re-entrant, because `write_atomically` takes it again)
  outside a `filelock.FileLock`, in that order, because filelock is thread-local by
  default and an OS file lock is held per process, so two threads of one process would
  each take it and neither would exclude the other. The lock file is `<record>.lock`,
  which is why `_paths._LONGEST_SUFFIX` is `.json.lock` rather than `.json.tmp`.

  **A read of a JSON record takes that same record lock**, including the `exists` check
  in front of it, so a read excludes `write_atomically`'s rename. On Windows an open of a
  delete-pending file fails and `Path.exists` answers `False`, so an unguarded read of a
  network being written raises a raw `PermissionError` or reports the network as
  unknown; on Linux and macOS the reader keeps the old file open and neither happens.
  The lock is exclusive, so two readers of one record serialise: the pinned filelock
  does offer a shared `ReadWriteLock`, and it counts its lock level per instance rather
  than per thread, so a reader thread holding it makes a writer thread in the same
  process raise `RuntimeError` instead of waiting. `JsonNetworkWarehouse._read` and
  `JsonProjectWarehouse._read` are the single points every read passes through, which is
  where the lock goes.

  **A lookup of a record that was never stored takes no lock.** Acquiring the lock creates
  the lock file and its parent directory, and puts a permanent entry in `_paths`'s two
  lock caches. Record names come from the URL, so a lookup that did that would let a
  caller fill the storage root with lock files for records nobody created.
  `_paths.record_lock_if_present` is what every `exists` and every `_existing` guard goes
  through: neither the record nor its `<record>.lock` file present means absent, and
  nothing is taken. That keeps the Windows guarantee, because `write_atomically` takes the
  same lock, so the lock file is there for the whole of the rename a read has to be
  excluded from.

  **The lock file is opened for writing, so a read needs a writable directory.** filelock
  opens it `O_RDWR|O_TRUNC|O_CREAT`; a read-only mount raises `OSError` with errno EROFS,
  which Python does not make a `PermissionError`. `_paths` reports that as
  `StorageUnwritableError`, mapped to 503 `storage-unavailable`, rather than letting an
  unexplained 500 reach the client. Only the acquire is guarded — an `OSError` out of the
  read itself is the read's own failure.

  **`write_atomically` waits out a rename Windows refuses.** Windows refuses a rename while
  any handle is open on either file, and a virus scanner opens a file it has just seen
  written, so `Path.replace` can raise `PermissionError` with no other writer of ours
  involved. The record lock cannot exclude a process outside the application, so
  `_replace_with_retries` retries for the same five seconds `_sqlite_engine`
  gives the jobs database for the same class of refusal. A refusal that outlasts the
  deadline is raised, so a real permission problem still reports itself. Only on Windows:
  nowhere else does an open handle refuse a rename, so `_paths._IS_WINDOWS` is what stops
  a permanent permission problem holding the record lock for five seconds.

  The two adapters differ on a stale `parent_version_id`, and correctly. Git keeps every
  version, so a parent that is no longer the tip is a branch it supports; only the
  current ref moving is a conflict, and that is `VersionConflictError`.
  `JsonNetworkWarehouse` stores no version genealogy at all — there is always at most
  one version, so `parent_version_id` is accepted (the Protocol requires it) and
  ignored, and `update()` is last-write-wins. `record_lock` still makes one call's own
  read-then-write atomic, but it guards nothing above that call: a caller's read taken
  before `update()`, then raced by a concurrent writer, is silently overwritten rather
  than refused.

  **A guard that fails says which failure it was, and the answer is the caller's, not
  the mechanism's.** A create guards on `_git.UNBORN`, so a ref that was absent and is
  now present means another writer created the record: that is
  `NetworkAlreadyExistsError` / `ProjectAlreadyExistsError`, the same answer the JSON
  adapter gives and the same `network-exists` / `project-exists` the contract publishes.
  Only a ref that moved from a real sha is `VersionConflictError`. Read the ref back to
  tell the two apart, and rethrow when it did not move at all — that is git failing for
  its own reasons, and reporting it as a duplicate would hide it. A duplicate must not
  depend on which backend a deployment configured, so
  `api_problem_documents.feature` runs the duplicate slugs against a git-backed
  warehouse as well as the default one.

  `ProjectWarehouse.update` is deliberately unguarded on both adapters. It documents an
  in-place write and carries no version for a caller to hold, so the last writer wins;
  guarding it in git alone would fail a write the JSON adapter accepts.
- **A record the models cannot read costs its own row, not the query.** The stored
  models forbid unknown fields and unknown enum members, so a row written by a newer
  vocabulary fails to validate; `_sqlite_records.parse_model_or_none` logs it with the stored
  value and reports it as absent, rather than letting one row fail a listing of every
  job. The status column is authoritative for what replaces an unreadable outcome: a
  FAILED row still reports a failure, with `UNKNOWN` and fixed wording, and a SUCCEEDED
  row reports no outcome, since the reference to its results is what was lost. The stored
  value stays in the log, as it does for an unmapped error.

  **A warehouse record on disk is the opposite: one unreadable file fails the whole
  read.** A listing of records raises rather than reporting the readable ones as the
  answer, because a warehouse record is the modelling data the system exists to hold,
  where a job row is bookkeeping about one attempt. What "unreadable" means is a
  per-record-kind rule, and the two differ deliberately. A **network** separates them:
  a parse failure — bad JSON, bad bytes, a missing key, a malformed timestamp or
  series name — is `CorruptRecordError` (`StoredNetwork.load`/`payload_in`), while a
  body the *model* refuses stays pydantic's `ValidationError`, one `except` away and
  carrying the field detail. A **project** cannot draw that line:
  `ProjectModel.model_validate_json` reports a JSON syntax error and a refused field
  as the same exception, so both are `CorruptRecordError`, and separating them would
  mean reading pydantic's error types. What must hold either way is that a record
  kind's two backends agree — `_git._migrate_project_file` and
  `JsonProjectWarehouse._read` answer alike for the same file, as do the network pair.
  Neither `CorruptRecordError` nor pydantic's `ValidationError` is in
  `_PROBLEM_BY_ERROR`, so both reach the transport as an unmapped 500; give
  `CorruptRecordError` a slug if a route ever needs to distinguish them.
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
  config file go quiet. `scripts/serve.sh` sets the variable to a workspace-local
  `root_path` when it is unset, so parallel checkouts do not write one warehouse and one
  jobs database; setting it yourself turns that off. Only that script does this — the
  default in `StorageConfig` is what a deployment gets. `telemetry` is a section like any
  other: `enabled` defaults to `false`, and `enabled` with no `endpoint` is refused, so
  an endpoint alone sends nothing. An endpoint with a user name or password is refused;
  collector credentials go in `OTEL_EXPORTER_OTLP_HEADERS`. Individual environment
  variables still never override what the document decides for `telemetry`: the
  endpoint, the service name and the service version. The OpenTelemetry SDK's own tuning
  variables stay live (`OTEL_EXPORTER_OTLP_TIMEOUT`, `OTEL_EXPORTER_OTLP_HEADERS`,
  `OTEL_SDK_DISABLED`, batch sizes, the metric export interval), because passing each one
  explicitly would copy the SDK's defaults into this repository. `OTEL_SDK_DISABLED=true`
  therefore switches telemetry off even when the document enables it.
- **A closed set of values is a `StrEnum`, not a `Literal`:** a field whose value comes
  from a fixed vocabulary — `WarehouseKind`, `RunStatus`, `ValueType` — declares that
  vocabulary as a `StrEnum`, and callers compare with `is` against a member rather than
  against a string. Members spell their value out; `auto()` would lowercase the member
  name. Pydantic validates the plain string out of JSON either way, so this changes no
  config file or wire format. `Literal[...]` is for discriminators (`component_type`)
  and type aliases (`ExtendedFloat`), where there is nothing to branch on.
- **An identifier is a plain `str`, not a `NewType`.** A run id and a job id were once
  `NewType`s, so mypy refused a job id where a run id belonged. That is real protection,
  but it costs an import: `job.py` took `RunId` from `run.py`, so `RunView` — a `Run`
  with its `latest_attempt`, whose subject is the run — could not sit beside `Run`
  without a cycle. The tests cover the confusion those types guarded against, and a
  parameter named `run_id` says which id it is. `VersionId` is a `str` subclass instead,
  because a `NewType` cannot carry the `LATEST` sentinel a plain `str` value can: it is
  still not one of a confusable pair, and it still crosses no module boundary that would
  form a cycle. Pydantic sees it as a plain string through its own
  `__get_pydantic_core_schema__` hook, so this changes no wire format or config file.
- **Errors:** each package raises its own typed errors, never a bare `ValueError`, so a
  transport can map them to status codes. The composer's live in
  `src/tz_ps_composer/errors.py` and subclass `ValueError` via `ComposerError`. An
  exception travels with the contract that documents it as raised — `tz_ps_ports` for a
  plug-in seam, `tz_ps_datawarehouse` for a storage contract; otherwise it stays in the
  library that raises it. `tz_ps_models` errors live in
  `libs/tz_ps_models/src/tz_ps_models/errors.py` and subclass `ValueError` via
  `ModelsError`.
- **An error name must read one way only, and it must match its published slug.** Two
  rules, and the second is what catches the first.

  **Say what happened, never what an infrastructure word could also mean.** Several
  domain words here are also software words: *network*, *connection*, *link*, *node*,
  *bus*, *load*, *store*. Put one in front of a vague noun and the name parses twice.
  `UnknownNetworkError` read either as an energy network nobody can find, or as a
  network error of an unknown kind, and the second reading won because it is the
  stronger idiom. `NetworkNotFoundError` reads one way. So do not name an error
  `<DomainWord><VagueNoun>Error`; name it for the thing that happened, and let the domain
  word qualify that. `UnreportableObjectiveError` (`tz_ps_http/errors.py`) is already in
  the right shape.

  **`Unknown` and `NotFound` are different, and the difference decides the name.**
  `Unknown` means a name is not in a vocabulary, so nothing was searched for:
  `UnknownFrameworkError`, `UnknownSolverError`, `UnknownComponentTypeError`,
  `UnknownAttributeError`, `UnknownParameterError`. `NotFound` means a lookup ran and
  found nothing, which is every storage read: `NetworkNotFoundError`,
  `ProjectNotFoundError`, `VersionNotFoundError`, `ComponentNotFoundError`,
  `RunNotFoundError`.

  **The slug is the check.** An exception in `_PROBLEM_BY_ERROR` and the slug it maps to
  must use the same word, because two words for one concept is what the
  one-word-per-concept rule forbids. A class named `Unknown...` that publishes
  `...-not-found` is the drift to look for. Do not fix it by changing the slug: the slug
  is the identifier a client matches on, so renaming it breaks callers, and the class
  name is the free half.
- **Error responses are RFC 9457 problem documents**, served as
  `application/problem+json`. `Problem` in `tz_ps_http/app.py` is the one place that
  builds one, and `_PROBLEM_BY_ERROR` is where an exception type earns a status code.
  Four rules hold:
  - `type` is the relative reference `/problems/<slug>`, and `slug` is a field on
    `Problem`, never derived from `title`. `type` is the identifier a client matches on;
    `title` is prose that may be reworded, and rewording it must not move the identifier.
  - `instance` is `urn:uuid:<uuid>`, the correlation id `CorrelationIdMiddleware` stamps
    on the request. Absolute and opaque, so it implies no `/requests/{id}` resource. The
    same id is logged with the failure and recorded in the description of any warehouse
    version the request wrote, so a client quoting it reaches both. `get_correlation_id`
    raises rather than minting one when the middleware did not run: a fresh id would put
    a different value on the wire from the one in the log, which is what the id exists to
    prevent. Each handler reads it once and passes it to both.
  - The body's `status` is the same integer as the HTTP status. A scenario asserts it
    rather than the code assuming it.
  - An error the app did not map returns a fixed detail and logs the real one.
    `str(exc)` never reaches the wire (RFC 9457's security considerations).

  FastAPI's own failures — a body that fails validation, an unrouted path, a method the
  path does not serve, anything unmapped — do not pass through `_PROBLEM_BY_ERROR`, so
  `build_app` registers a handler for each. Per-field validation failures go in an
  `errors` extension member, one `FieldError` each; the `Error` schema stays open to
  extension members because RFC 9457 requires a client to ignore what it does not
  recognise. A `Problem` adds extension members with its `members` callable, which is
  how a component attribute the framework refuses reaches that same `errors` shape:
  one client-side shape whether the schema or the framework refused the field.

  **A library error a transport cannot map is a 500.** Two boundaries hold the line.
  `Network._build_component` turns the framework's `pydantic.ValidationError` into
  `InvalidComponentAttributesError`, carrying an `AttributeFailure` per field with the
  attribute path and no transport prefix — the composer does not know the attributes
  arrived in a request body. `Framework.get` and `is_registered` treat a name that is
  blank once tidied as unregistered, rather than raising the bare `ValueError` that
  `normalise_name` raises. Register specific types in `_PROBLEM_BY_ERROR`, never
  `ValueError` itself: `ComposerError`, `ModelsError` and pydantic's `ValidationError`
  all descend from it.

  **A body the models accept whose network the framework cannot build is 422
  `invalid-network-values`.** `validate_values` runs at save, so a well-formed component
  can still be refused after the body has been read: a value whose kind or length the
  framework contradicts (`ValueKindError`, `ValueCountError`), or a piecewise curve it
  cannot build a model from. Both errors map to the one problem type, because the cause
  is named per value in `detail` and a client has nothing to branch on. Left unmapped
  they reached the client as a 500 that said the server had failed, with the real reason
  in the log alone.

  A route documents its error responses with `problem_responses(...)`, which emits a
  `$ref` into `components/schemas`. FastAPI only files a schema there when a route names
  it as `model`, and that would file it under the route's own media type rather than
  problem+json — so `build_app` wraps `app.openapi()` to add `build_problem_schemas()` itself.
  Do not inline `Error.model_json_schema()` instead: it emits `#/$defs/...` references
  for anything `Error` names, and nothing resolves those in an OpenAPI document.

  The same wrapper drops the 422 FastAPI describes on every operation that takes a
  parameter at all: an operation whose only parameters are path strings can never serve
  one, and publishing it would advertise an error that cannot arrive. What a route
  declares in `problem_responses(...)` is therefore what the document says, and the
  repo-root `contracts/openapi/core-api.yaml` must agree with it **both ways** — a status
  the app serves and the contract omits is drift as much as the reverse, and only the
  reverse was checked until a 422 reached `list_components` and not the contract.
- **A network's `created_at` belongs to the record, not to a version.** `NetworkRecord`
  (tz_ps_models) carries the key, framework name, creation time and current version, and
  is what `NetworkWarehouse.get_record` / `list_records` answer with. The JSON adapter
  stores the creation time in the record document and carries it forward on update
  rather than restamping it; the git adapter reads it off the first commit reachable from
  the current one. Reading it back off version history instead would report the last save
  on a `NON_VERSIONED` backend, which keeps one version and overwrites it, and
  the network listing's documented newest-first order would follow whatever was edited
  last. `created_at` is a required field of the stored JSON document (`stored_network.py`):
  there is no version block left to fall back to for a record written before this field
  existed, so a document missing it is `CorruptRecordError`. The `NON_VERSIONED` adapter
  has no separate "version" timestamp at all — `current_version.created_at` is the same
  carried-forward record timestamp, not a per-write stamp.

  In `NetworkWarehouse` and every implementer, a method annotated `list[...]` must sit
  above `def list`: after it, `list` in an annotation resolves to the method.
- **A read answers in one call what the caller needs from it, and there is one read per
  shape.** `NetworkWarehouse` reads a network four ways and no more: `get_version` for
  the model with the `VersionInfo` it was read at (`NetworkVersion` in tz_ps_models),
  `get_summary` for what one version says about itself without the values it holds
  (`NetworkSummary`: key, framework name, version, status and metadata, every one of them
  off the stored document), `get_record` for the record-level facts without the model,
  and `list_records` for those across a project. `get_summary` is what the network
  endpoint reads to report a status without building a whole model, through
  `Project.get_network_summary`. An implementer may not build a `NetworkModel` or touch a
  partition to answer it. There is no plain `get`: it returned a strict subset of `get_version`,
  so every implementer carried a method the port did not need. An adapter wanting the
  model alone internally — the git adapter's `diff`, which would otherwise pay a
  `cat-file` for metadata it drops — uses a private helper, not a public method. The
  mirror of the rule holds too: `list` walks keys only, because a `NetworkRecord` costs
  three more git calls per network and none of them survive into a key.
- **A network is addressed by project and name over HTTP**, matching the key the
  warehouse enforces uniqueness on: `/projects/{project}/networks/{name}`. There is no
  uuid. A project is created explicitly by `POST /projects` before a network can go in
  it. A version written by a request is titled with fixed wording (`create network`,
  `add generators gas`) and describes itself with that request's correlation id.
- **A URL addresses the collection in the plural, a body names the type in the
  singular.** The `{type}` path segment is the registry's `list_name` (`buses`); the
  `component_type` a request or response body carries is the singular class name
  (`Bus`), which is what the data model stores. `/component-types` publishes both
  spellings per type (`url_token`, `component_type`) because no one rule turns either
  into the other across frameworks. The data model matches type names lowercased, so
  reading a component resolves its stored spelling case-insensitively and puts the
  declared spelling on the wire - a body that is read back is one the write path,
  which compares exactly, still accepts. `tz_ps_http`
  owns the translation, in `vocabulary.py`, because a framework package is the one thing
  it may not import. A `Vocabulary` is built at call time from one framework's
  `component_types`, so no type name is written down here and adding one to the registry
  changes what the API accepts with no change to this package. A route that holds a
  network uses that network's framework, never a dictionary flattened across all of them:
  flattened, a second framework declaring the same `list_name` would silently win.
  `/component-types` reports the union across registered frameworks and digests exactly
  what it reports for `registry_revision`. The two spellings must pair up one to one
  across that union, compared lowercased: a url token naming two types, or a type
  addressed by two url tokens, raises `AmbiguousComponentTypeError` rather than letting
  registration order decide which entry a client's map keeps. Do not memoise a
  `Vocabulary` on a framework name: tests register stub frameworks against the same
  registry.
- **Every output series is aligned to `snapshots`.** `results.py` projects a
  `RunResult`'s result parameters into `OutputSeries` values — url token, field,
  component, one number per snapshot — and nests them into the wire mapping once, at
  the boundary. A parameter whose kind is `CONSTANT` covers the whole horizon and is
  repeated to the snapshot count. Only fields that are both `is_output_field` and
  series-capable are reported, because the contract shapes outputs as series and a
  scalar-only result has no snapshot axis. A non-finite value is left out rather than
  widening the contract's numeric series, and is checked with `math.isfinite` as well as
  by its sentinel string, because that sentinel is another package's guarantee. The component types are read
  through the framework the `RunResult` names, so a deployment that no longer registers
  it still reports the objective and the snapshots rather than failing the read. The
  outputs mapping is keyed by the url token, which is why `OutputSeries` names that
  field rather than `component_type`.
- **What counts as an output is asked of the `ComponentType`, in one place.**
  `is_output_attribute` is a declared `is_output_field`, or a name matching
  `expanded_output_pattern`, the multi-port half, which is how a three-port link's `p2`
  is reported when no parameter type names it. `NetworkModel.clear_results` asks it of
  every parameter a component holds. It takes an attribute name rather than a component,
  because a stored result has no component object to read names off.
- **Reaching a dependency:** `src/tz_ps_composer/dependencies.py` is the composition
  root. Everything shared is built there, once per process, behind a `get_x()` accessor
  rather than a module-level instance. `clear_dependencies()` is the only way to start
  over and exists for tests. A new dependency gets a `build_x()` and a `get_x()` there.
  The API builds them all in its FastAPI lifespan, so a bad config or an unopenable
  storage root stops the process starting rather than failing the first request that
  needs one; the warehouse goes first so an unopenable storage root stops startup
  before the runner recovers in-flight jobs against it.
  A dependency that starts something process-wide also gets a `stop_x()`, called from
  the transport's shutdown path and from `clear_dependencies()` — `clear_runner()` and
  `stop_telemetry()` are the two so far. Telemetry starts first in the lifespan, just
  before its `try`, so invalid telemetry configuration stops startup before the warehouse
  opens; the `finally` stops it, so a later startup failure still stops telemetry.
- **Pull at a root, push below it.** A `get_x()` may only be called from a composition
  root: `dependencies.py` itself, a `__main__`, a FastAPI dependency, the HTTP app's
  lifespan, or a public entry point such as `Project.create`/`get` and `Network.solve`. A caller with its own
  instance goes through a factory holding it — `Project.build_factory(warehouse)` — rather than
  passing it to every call. Everything deeper takes what it needs as constructor
  arguments and keeps it, so a test never has to mutate process state.
- **A collaborator is required only when no default could work.** Being a deployment
  decision is not the test: `Runner`'s five collaborators all are. `run_store`,
  `networks`, `executor` and `handover` are required because the composition root
  derives each of them from config — the first three are an adapter choice a default
  would hard-wire inside the seam, and `HandoverSpace` needs the storage root and the
  DuckDB limits, which nothing below the root knows. Only `solvers` defaults, because
  an empty registry is a working one. Do not read the asymmetry as an argument for
  making that one required too.
- **A parameter is identified by its attribute alone.** Two attribute spellings differing
  only by case are refused rather than one silently winning.
- **A series is encoded in its component field; a constant is kept as an explicit
  `Parameter`.** For any attribute the field and the explicit entry are one logical slot:
  writing either empties the other, and a series holding no values clears the slot
  rather than occupying it. Occupy both and the attribute holds two parameters with the
  same identity, which saves and then fails to load.
- **A series holds one value per timestep, a constant exactly one, and a parameter's kind must
  match what its framework declares.** All three are checked by
  `NetworkModel.validate_values()`, called explicitly and by save and solve - not
  when a parameter is attached, because a component cannot see the network's timesteps.
- **No framework default is resolved or stored.** A component holding nothing for an
  attribute reads as `None`, and so does one holding a non-numeric value. `ParameterType`
  carries no default field; add one with the code that reads it, not before.
- **A framework declares series capability with one three-valued `SeriesSupport`**, not
  with a pair of booleans. `NONE` refuses a series, `REQUIRED` accepts nothing else, and
  `OPTIONAL` permits either kind - which is no opinion for `validate_values` to
  contradict, so `find_declared_kind` answers `None` for it.
- **A component cannot reach its framework.** `get_series_fields` and
  `find_declared_kind` live in `framework.py` and take the framework name;
  `set_parameter` takes an optional
  `capable` set so a caller that has already resolved capability can hand it in.
- **A new registry `type` or `status` token gets its own `FieldType` or `Status`
  member, never mapped onto an existing one:** `vocabulary.py` is the single place a
  raw row becomes typed, and where two tokens do mean the same thing to a consumer,
  `SERIES_CAPABLE_TYPES` says so once rather than at each call site.
- **A piecewise linear curve is a third `ValueKind`, written as a mapping.** A
  caller sets `efficiency={0.0: 0.0, 1.0: 0.6}`; `ComponentModel` lifts that into a
  `Parameter` with `ValueKind.CURVE`, `x_values` for the coordinates and `values`
  for the y values, then clears the field, because a field holds one sequence and
  a curve is two. It shares the explicit-parameter slot with a constant, so a curve
  and a scalar exclude each other with no new rule. `find_value` answers `None`
  for one: a curve has no value in force until a solve chooses the x. Which
  attributes accept a curve comes from the registry's `curves` block, never from
  the type token - every `capital_cost` takes a curve while typed `float` - and is
  read through `curve_fields` / `can_hold_curve`, which a multi-port model overrides
  exactly as it overrides `can_hold_series`. `validate_values` skips a curve: both of
  its checks are about time, and `SeriesSupport.NONE` resolves to `CONSTANT`, which
  would refuse every curve on a statically typed attribute.
- **A registry bump may loosen what an attribute accepts, never narrow it:**
  `make registry-narrowing-check` refuses an attribute that loses a shape it used to
  accept, an input that is removed, one that becomes required with no default, a dropped
  port-expansion family or standard type, and a type token it does not recognise. Each
  makes data already stored unreadable: a series on an attribute that no longer accepts
  one is dropped at import with no warning, and the rest stop a stored network
  validating at all.
- **When a registry description changes, check whether the code changed too:** type,
  status and default are what the drift and narrowing checks compare, so a change that
  lives only in the prose is invisible to both. Read the changelog prefix first - PyPSA's
  `fix(docs):` usually means the old description was wrong rather than the behaviour new.
- **Multi-port components:** PyPSA grows a Link or Process extra ports per network
  instance - `bus2`, `efficiency2`, `p2` - from a rule in its Python, not a row in
  `component_attrs`. The registry therefore carries the *rule*: each multi-port
  component type gets a `port_expansion` block naming the expandable families, the
  base attribute each expands from, and whether it is an input. `generate_registry.py`
  declares the rule (PyPSA's `_coefficient_attr` / `_unsuffixed_attrs`, which its CSVs
  do not expose) and `tests/test_generate_registry.py` checks the declaration against
  the installed PyPSA, so a version bump that moves the rule fails there rather than
  silently. **Resolve the base at generation time, never in a consumer**: `efficiency2`
  expands from unsuffixed `efficiency` on Link but `rate2` expands from `rate1` on
  Process, and duplicating that resolution is how the two projections drift apart.
  A multi-port model is emitted with `extra="allow"` plus a validator that refuses
  anything outside the declared family: `extra="forbid"` rejects before any validator
  runs, so it cannot admit them. That validator also runs from `model_copy`, which
  pydantic does not validate, and it removes a refused value before raising - left
  in place it would reach the wire and break every later assignment. There is no
  upper bound on the port number. A port attribute is series-capable exactly when
  its base is, which no fixed `series_fields` can express: hence
  `ComponentModel.can_hold_series`, the hook a multi-port model overrides. It is
  checked *alongside* any resolved `capable` set rather than instead of it: such a
  set is incomplete for an expandable type, never a denial.

  **A port's solved flow is an output no parameter type can name.** The write models
  carry the *input* families; `ComponentType.expanded_output_pattern` is the other half
  of the same declaration, generated from the families marked `input: false`, and
  `_is_expanded_output_attribute` matches a name against it. `is_output_attribute` adds
  those to the outputs `parameter_types` declares, so a three-port link reports `p2` and a
  four-port one `p3`. Without it the solver computes the flow and the API drops it. The
  question is asked of the `ComponentType` rather than of the component class, because a
  result read back from storage has no component object at all.

  **A refused port attribute reports under its own name.** A model validator's own
  raise reports the model rather than the field, so the generated `_refuse` helper
  raises through `ValidationError.from_exception_data` with one `InitErrorDetails` per
  attribute, each carrying `loc`. That is what lets `invalid-component-attributes` name
  `body.bus02`, and what lets two stray attributes be fixed in one round trip rather
  than one each. Keep the refused value out of the model before raising, as the
  `extra_forbidden` branch already did.
- **Frozen models:** update with `model_copy(update=...)`, never by rebuilding
  field-by-field, which silently drops fields the call does not name.
- **Warehouse names:** an adapter stores every name a `NamedModel` can serialize,
  verbatim, and never normalises, case-folds, or refuses one. Both adapters put a
  lossy lowercase slug plus a digest of the exact name (`_paths.encode_segment`) in
  the path they store under — a filename for the JSON adapter, a ref path segment for
  the git one. The authoritative name is in the stored body, so listing reads bodies
  rather than paths. `_paths.encode_project_segment` maps `""` to the reserved
  `_unassigned`; `ProjectModel` refuses `_unassigned` as a project name, so nothing
  can be stored under a name that collides with it. Ports stay fixed, adapters conform.
- **A project or network name must fit in a URL path segment.**
  `validate_addressable_name` (tz_ps_models `types.py`) refuses `/`, `?`, `#`, a control
  character, and the names `.` and `..`; `ProjectModel` and `NetworkModel` apply it, and
  `NamedModel` itself does not. The ASGI path is decoded before routing, so no encoding
  reaches a name holding one of these: the resource is created, stays in the listing,
  and can never be read, run or deleted. It binds on those two models only because a
  component name never reaches a path — refusing one there would refuse an imported
  PyPSA network whose bus is named `north/south`. `tz_ps_http.schemas.AddressableName`
  restates the rule so the failure arrives as a 422 with a field entry rather than as an
  exception from inside a model the route has already called, and `routes._path_of`
  percent-encodes every `Location` header, because the rule still admits a space.
- **Choosing a warehouse backend:** `StorageConfig.warehouse_kind` defaults to `GIT`,
  because it puts a version that is deliberately not the latest and `NON_VERSIONED` has
  nowhere to put one — that is what a solve needs. It is never inferred from the
  machine: without git installed, construction fails with `GitNotInstalledError` rather
  than quietly keeping one version per network, and that error names both ways out.

  **Switching back is a setting, not a conversion.** `GIT` keeps a live mirror of every
  network's and project's *current* version in the layout `NON_VERSIONED` reads
  (`adapters.outbound._json_mirror`), published on every write that moves current, so
  `warehouse_kind` can flip to `NON_VERSIONED` with nothing else to run. Only the version
  history is lost, since only git holds it — including a results version that is not
  current, which the mirror never carried in the first place.

  It sits beside `kind` rather than extending it: a git warehouse is still a local
  root, and `jobs_url()` still puts the runs and jobs database under it.
- **A record is a directory, and its document names its own partitions.** A network
  lives at `<root>/projects/<project>/networks/<name>/`, holding `network.json` and a
  `series-<hex>` directory of parquet; a project lives at
  `<root>/projects/<project>/project.json`. A save writes a *fresh* partition directory
  and then the document naming it, so `write_atomically` is the only step that can publish
  new numbers — the previous document goes on naming the previous partitions until it is
  replaced, and nothing removes those until it has been. Do not write the partitions in
  place: `StoredSeries.write` clears its location first, so a document write that then
  fails would leave the old document reading the failed save's numbers.

- **A network's stored JSON file carries no version metadata at all** —
  `stored_network.StoredNetwork.dump` writes only the `NetworkModel` and the record's
  `created_at`, which `JsonNetworkWarehouse` reads and writes. The git adapter commits
  the `NetworkModel` document alone, split by the same series codec, so the two
  documents cannot drift.
  Version genealogy — `title`, `description`, `version_number`, `parent_version_id` —
  lives in git commit history alone: the commit message trailer and the commit graph
  for the git adapter, nowhere at all for `JsonNetworkWarehouse`. Reading either file
  back synthesizes a fixed `VersionInfo` (`version_number=1`, `title=""`,
  `description=""`, `parent_version_id=None`); `version_id` is derived from the file's
  own mtime, since nothing else distinguishes one write from the next once no
  genealogy is stored.
- **A git warehouse writes a `JsonNetworkWarehouse`/`JsonProjectWarehouse` record on
  every write that moves current** — `_json_mirror.NetworkMirror`/`ProjectMirror`,
  called from `_write_version` and `_commit_project`. `update` called with `authored_by`
  publishes one too when it wins its race to become current, and none when it loses it —
  the mirror follows the tip, not the call that moved it. Git commits first; the mirror
  publish is held under the same record lock as the ref transaction that moved current,
  so a second writer reading the new tip and starting its own write still waits for the
  first writer to finish publishing, rather than racing to overwrite its mirror record.
  A mirror write that then fails is left to raise: the version is already committed to
  git, so the caller sees the failure rather than a silently stale mirror. Nothing is
  left permanently stale by it, and no retry is required — the next construction
  repairs it, because the marker still names the version published before the failure
  while `current` has moved on, which is exactly the mismatch the reverse
  reconciliation below republishes. A retry does repair it sooner where one is
  possible: `update()`'s write is unguarded and always commits, so a retry commits a
  second version and heals the mirror as a side effect. A fresh `_insert()`'s git ref
  already exists from the failed attempt, so a retry is rejected as
  `NetworkAlreadyExistsError` before it ever reaches the mirror again; that record has
  no marker at all, and is backfilled rather than republished.

  The mirror carries no version genealogy, the same restriction `JsonNetworkWarehouse`
  always had — but every publish does also write one small blob into git, at a
  `mirror` ref beside `current` (`_git.record_mirror_publish`): the version it
  published and the mtime it left the mirror file holding (`_git.MirrorPublish`). Both
  halves are load-bearing and they answer different questions. The mtime is what lets
  the migration scan tell an untouched mirror from one edited outside git without
  loading the document; the commit is what lets the reverse pass tell a mirror nobody
  has touched from one a failed publish left behind a tip that moved on without it.
  An mtime alone cannot separate those two, and reading a stale mirror as an edit
  would commit it over the version git kept.
- **Migrating an existing warehouse into git runs on every construction, not once,
  and the newest edit always wins.** There is no completed-once marker: a root can
  move back to `NON_VERSIONED` and gain new records — or move an existing one — between
  one construction and the next, and a marker that trusted "already scanned" would hide
  those from every later construction. `_git._migrate_network_file` starts on the
  cheapest question there is: the mirror file's current mtime against the one
  `record_mirror_publish` recorded the last time this warehouse published to it
  (`_json_mirror`'s `NetworkMirror.put`/`ProjectMirror.put`, the reverse
  reconciliation, and the migration import itself). A match means nothing has moved
  since git last published, and the record is skipped for one `stat` — no lock and no
  git call, since the markers were read in bulk beforehand (see below). Only a
  mismatch pays for anything more: the record's key, read the same cheap, model-free
  way a listing reads it, and then the full document with its parquet. That document
  is neither discarded nor silently kept stale — it is committed as a new version off
  git's current tip, titled `"Imported an update made outside git"`, the same outcome
  `update()` would leave. That gradient is what keeps rerunning the scan on every
  construction affordable once the mirror holds every record git does, while still
  catching a genuine out-of-band edit. A file it cannot parse raises
  `CorruptRecordError`, matching what the JSON adapter does with the same file — which
  is why the scan checks each extracted name is a `str` (`_git._a_string`) instead of
  handing it straight to `encode_segment`. `NetworkKey` is a `NamedTuple` and validates
  nothing, and the encoder fails differently depending on what it is given: iterating a
  number raises `TypeError`, but hashing a list raises `AttributeError`. Turning the
  check into one `TypeError` up front is what makes every malformed record arrive as a
  corrupt record rather than as whichever builtin error the value happened to trip.

  A fresh import's commit carries fixed, empty title/description — the pre-migration
  JSON file stores neither — while a reconciled one is dated now, when the
  reconciliation happened, not whenever the file on disk was last touched.

  **The markers are read for the whole warehouse, never a pair per record.**
  `_git.published_mirror_markers` collects every record's marker with one
  `for-each-ref` per record kind and one `cat-file --batch`, and each scanned record
  then starts on an mtime comparison against that snapshot
  (`_unchanged_since_publish`) — one `stat` and no subprocess. Six git calls for a
  whole construction as this stands, and the number does not move with the record
  count, which is the property to keep; a test asserts it rather than the six.
  Rerunning the scan on every construction is only affordable that way: a ref read
  and a marker read per record put a few hundred networks into seconds of start-up,
  twice over, since both adapters construct. Pass the refs to
  `published_mirror_markers` when the caller has already listed them, as both reverse
  passes do, or it lists them again.

  The pre-filter can only ever *skip* work, so it is safe to read outside the record
  lock — a marker recorded for exactly the mtime on disk says git holds what the file
  holds, whoever wrote it and however stale the snapshot is. Every other answer, a
  missing file included, falls through to the authoritative check under the lock,
  which is where any decision to write is still made.

- **Whether the mirror holds what git holds is reconciled in the other direction**, by
  `GitJsonNetworkWarehouse._reconcile_a_missing_mirror` and its project twin, run at
  construction after `create_repository_if_absent`'s scan. The two passes ask different questions and
  neither can answer the other's: the forward scan asks whether the mirror *file* has
  moved since the last publish, and this one asks whether the mirror holds git's
  current version at all. The publish marker separates three cases.

  No mirror record and **a marker**: it was **deleted** under `NON_VERSIONED`, so the
  deletion is carried into git — the same newest-edit-wins rule an out-of-band edit
  gets, and without it the record is resurrected on the next construction.

  No mirror record and **no marker**: it was never mirrored at all — every record in a
  root written before the mirror existed, and also a fresh `_insert` whose mirror write
  failed. Its current version is published now; without this it stays invisible to
  `NON_VERSIONED` until some later write happens to touch it, and the conversion tool
  that used to cover that case is gone.

  A mirror record whose **marker names a version that is no longer current**: a publish
  that never completed. Git moved and the mirror did not, so git's current version is
  published over it. The forward scan is blind to this by construction — the mirror
  file it compares is untouched, so its mtime still matches the marker — which is why
  the marker records the version it published and not the mtime alone. Reaching this
  through the forward scan instead would be actively harmful: it would find the mirror
  differing from git's tip and commit that *stale* content as the newest version,
  destroying the edit git kept.

  **A mirror root that is missing altogether suppresses the deletions and nothing
  else.** An unmounted volume would otherwise present every record as deleted and
  carry a wholesale deletion into git. But a missing `projects` tree cannot be told
  from a root this warehouse has never mirrored — one written before the mirror
  existed has no such tree, since only the JSON adapter writes it — so refusing the
  whole pass strands every record in that root where `NON_VERSIONED` will never read
  it, which is the upgrade path the backfill exists for. The marker separates them:
  a record with none was never published here, so writing its mirror can lose nothing
  and also recreates the tree, while a record that *was* published keeps its refs and
  is left for a later construction. The suppression is decided **before** the record
  lock is taken, because `record_lock` creates the record's parent directory — locking
  first would recreate the very tree whose absence it is reacting to, and the project
  pass that runs next reads the same signal.

  When both sides have moved — a publish failed, then someone edited the mirror
  directly — the mirror's edit is the newer human action and wins, which falls out of
  the ordering rather than needing a rule: the forward scan runs first, imports that
  edit as a new version, and refreshes the marker to it, so this pass then finds a
  marker naming current and does nothing.

  It lives in the adapters rather than in `create_repository_if_absent` because publishing a mirror
  needs the adapter's own `max_inline_length` and `DuckdbLimits`; built from `root`
  alone, a backfilled record would be split differently from every later write to it.
  The project pass therefore runs after the network one, which the constructor
  signature already forces — `GitJsonProjectWarehouse` takes the network warehouse as
  an argument, so the network count it reads is current. A project whose networks git
  still holds is kept with a warning instead of deleted: `ProjectHasNetworksError` is
  the rule both adapters' `delete()` enforce, so a `NON_VERSIONED` delete cannot have
  produced that state, and honouring it would leave networks under a project
  `NetworkWarehouse.add` itself refuses to create.

  A live `update()` writing a mirror record it finds missing is the other half of this,
  and the two do not disagree: an update self-heals a mirror write that failed
  mid-flight, while reconciliation at construction is what reads a *deliberate*
  out-of-band delete. Only one backend is configured at a time, so the sequence that
  reaches the second is switch away, delete, switch back, restart.

  `_migrate_network_file`/`_migrate_project_file` hold the record's own lock for the
  whole of this, the same lock a live write holds across its own ref move and mirror
  publish — not just the cheap check. Without it, the scan could read a tip or an mtime
  a concurrent write has already moved past: racing that write's own ref-guard into a
  spurious failure, or, worse, succeeding and committing that write's own content again
  as a phantom version. `delete()` on both git adapters holds the same lock across its
  existence check, ref deletion and mirror removal for the same reason: unguarded, a
  concurrent write could move current in the gap between delete reading which refs to
  remove and delete removing them, so the delete would remove whatever current now
  points to — the write's own new version — rather than only what delete actually meant
  to remove.

  **`update` called with `authored_by` takes that same lock — there is no separate
  no-current branch; `_write_version` takes it for every save.** A run-authored save
  additionally rechecks existence under it, gated on `authoring_run_id is not None`,
  because it writes a version ref and an attempt ref that have to be settled against a
  delete like anything else: unguarded, its existence check passes, a delete removes
  every ref it found, and those two land afterwards, leaving a version and an attempt ref
  for a record with no current ref. Nothing reads them until a network of the same name
  is created again, which then reports a version authored by the incarnation that was
  deleted, and answers a replayed publish with it. Whether the save also moves current —
  and so whether it publishes a mirror record — follows the race for the tip, not whether
  `authored_by` was given: a run-authored save that wins moves current and publishes a
  mirror record exactly as a person's save does, and one that loses does neither.

  The lock wraps the ref transaction and, when the write advances current, the mirror
  publish that follows it. The commit itself stays outside it, since a solve's publish
  can be writing a year of hourly results and must not hold the record against an
  interactive edit while it does — but that reasoning covers the commit, not everything
  the lock now holds. An advancing write reads the version straight back from git before
  publishing the mirror, rather than mirroring `save.network`: a solve's per-timestep
  series reach the stored document through `build_split_with_handover` and never touch the
  caller's model, so mirroring what was passed in would publish a solved network with
  none of its series. `_version_sha_of` stays outside as well, so a parent version a
  concurrent delete removed still reports `VersionNotFoundError` rather than being
  reported as the network's absence.

  Both `delete()`s also remove the mirror record **before** deleting git's refs, not
  after. If the mirror removal fails, current stays exactly where it was, so the
  caller sees the exception and a retry is an ordinary delete — never a state where
  git holds no ref for a file the mirror never actually lost. That ordering matters
  because the migration scan cannot tell "deleted, mirror cleanup still pending" from
  "genuinely new": a file with no ref is imported as a fresh record either way. Doing
  the mirror removal first means that ambiguous state can never arise from `delete()`
  itself. It can still arise from a root touched outside this warehouse, and
  `delete()` does **not** sweep such a file up on its way to raising
  `NetworkNotFoundError` / `ProjectNotFoundError`: a call that reports a record as
  absent must not delete anything, and the import that follows is the documented
  answer for a file git holds no ref for.

  `GitJsonProjectWarehouse.update` holds that same lock across its own existence check
  and its call into `_commit_project`, for a reason specific to projects:
  `ProjectWarehouse.update` writes unguarded (last-writer-wins, matching the JSON
  adapter), so unlike a network update — whose write is always guarded by the tip it
  read — the existence check is the *only* thing standing between it and recreating a
  project a concurrent delete just removed. Checked outside the lock, a delete landing
  in the gap would let the unguarded write silently resurrect what it deleted instead
  of raising `ProjectNotFoundError`; checked inside it, `_commit_project`'s own lock
  acquisition (which `update`'s hold simply reenters) makes the two atomic without
  guarding the write itself, so concurrent updates still last-writer-win.

  Both migration functions recheck the record still exists immediately after taking
  that lock: the file list they iterate is built before any lock is held, so a
  concurrent delete can remove a record between listing and this one reaching it — a
  bare `FileNotFoundError` would otherwise crash the whole construction over a record
  the caller was never asking about. And `record_mirror_publish` is its own ref
  transaction, separate from the ref move and mirror write that precede it — if it
  alone fails, the write still landed but the marker is left stale, so the next scan
  finds a mismatch. Rather than trusting a mismatch to mean a real edit, the scan
  compares the loaded document against what git's tip already holds
  (`_network_matches_git_tip`/`_project_matches_git_tip`): identical means only the
  marker missed a previous write, so it is refreshed with no new version; only a
  genuine difference is reconciled as one.
- **Refs that mean something only together** — a version ref and the `current` ref
  naming it — are written or deleted in one `git update-ref --stdin` transaction
  (`_git.update_refs`/`delete_refs`), never a call each, so they are never
  observable apart.
- **Durability is the only execution path:** `tz_ps_durable_runner` holds a DBOS
  `Executor` behind the existing ports, is the only package that declares `dbos`, and
  owns both its `durable` config section and the location of the DBOS system database
  (`build_workflows_url`). See [Durable jobs](README.md#durable-jobs). Where the databases
  live is a separate decision, owned by `tz_ps_datawarehouse.StorageConfig` (`storage`
  section, a single `root_path` for both the job store and DBOS's checkpoints; a caller
  needing its own database asks `url_for()` for the URL rather than composing the
  scheme). The start-up sweep runs while the runner is built, which is why the HTTP app
  resolves it in its lifespan instead of leaving it to the first request.
- **Bump `APPLICATION_VERSION` when the workflow's steps or its parameters change.** DBOS recovers a
  workflow only when its application version matches, and `runtime.py` pins that version
  rather than letting DBOS derive it from the workflow source — derived, any unrelated
  edit would strand every in-flight job. Recovery replays by step position, so adding,
  removing or reordering a step in `solve_durably` without bumping the constant would let a
  recovered workflow read another step's recorded result. Bumping it strands whatever is
  in flight at that moment; `mark_stranded_jobs_failed` fails those rather than leaving them in
  RUNNING for good. A parameter added to or removed from `solve_durably` is the same class of
  change: recovery deserializes the recorded arguments, so a stored three-argument input
  replayed into a four-argument function is a `TypeError`.
- **The retry loop lives in the workflow body, not in the step.** Each attempt is a
  separate `@DBOS.step`, so DBOS checkpoints the failure and replays it, which is what
  makes the attempt count survive a restart without anything on the job record. Do not
  turn on `retries_allowed`: that count is an in-process loop, so it neither survives a
  restart nor composes with the loop — the two multiply. The policy itself is an
  argument, not a config read: `DbosExecutor` resolves `DurableConfig.retry_policy()`
  once at submission and enqueues it with the workflow, so a replay keeps the policy the
  job started with. Reading `max_attempts` inside the workflow body would make the
  recorded step count depend on config, and a config change between a crash and the
  restart then lands the replay on the wrong step.
- **Idempotent submission:** a caller passes an optional `idempotency_key` to
  `Network.solve` / `Runner.solve`. The key claims the *run*, not the job, because the
  run is the solve being deduplicated: the claim happens inside `RunStore.submit`, in
  the same transaction as the run and its first job, so concurrent retries cannot both
  create, and `RunSubmission.is_new` is what stops `Runner.solve` dispatching twice.
  Claiming it on the job instead cannot work now that a run is created first — a
  replayed submission would make a second run, then meet the key already claimed, and
  raise a conflict for what is the same request. A key reused for a different `RunRequest`
  raises `IdempotencyConflictError` rather than silently answering for something other
  than what was asked for; an empty string raises `EmptyIdempotencyKeyError` instead,
  since a caller wanting no deduplication passes `None`, not `""`. How far
  deduplication reaches is the store's property, not the caller's: the SQLite backend
  keeps the key in a unique column, so a claim survives a restart and is shared by
  whatever shares the database, and that uniqueness — not a lock — is what settles two
  concurrent claims.
- **Looking a component up by its class:** `network.find_component(Bus, "b1")` and
  `network.list_components_of_type(Bus)` sit alongside the string forms as overloads, and return the
  concrete class. They match on `isinstance`, so a component stored as a plain
  `ComponentModel` is invisible to them; the string form still returns it. The write
  path follows the same rule: `remove_component` and `remove_component_if_present`
  treat such a component as absent, so the first raises `ComponentNotFoundError` and the
  second returns `None`. The class is validated against the network's framework, so an
  undeclared component type raises `ValueError` instead of answering `None` / `[]`.
  Every variant names its first
  parameter `component_type`, so a keyword call dispatches; where the variants differ in
  arity they are separate methods rather than one overload, which is why `NetworkModel`
  has `find_component(key)` and `find_component_of_class(component_class, name)`. The class is
  not constrained
  to the network's framework at type-check time: a bound naming one framework's classes
  would have to be declared in a class that imports both `Network` and that framework,
  and no package may do that.
- **Versions are listed through one method with filters.** `list_versions` on
  `NetworkWarehouse`, on `Project` and on `Network`, narrowed by `solved`, `status`,
  `run_id` and `parent_version_id`. There is no `list_solves`: that is
  `list_versions(solved=True)`, and a method per filter is what **One shape across all
  of them** rules out.
- **`solved` is provenance, `status` is content.** Who wrote the version, against whether
  it holds results. They come apart both ways: an unedited copy of a solved version keeps
  `SUCCEEDED` with no authoring run, because `clear_results` only fires on an edit, and a
  failed attempt authors a version with no outputs. A read that wants results narrows on
  `status` — which is also the only one of the two a `NON_VERSIONED` backend can answer.
- **`get_results` takes no status and no version to address.** Results are what a
  successful solve produced, so `SUCCEEDED` is the question rather than a knob on it, and
  the only arguments are the ones that narrow the search — `run_id` and
  `parent_version_id` on `Project`, nothing at all on `Network`. A version that went
  another way is found with `list_versions(name, status=...)` and one version in
  particular is read with `get_network_version(name, version_id=...)`; those are what they are
  for, and having a second spelling on `get_results` put an output version and an input
  version on one signature, where nothing tells a reader which is which.
- **`Project` owns the by-name method; `Network` offers the self-named call over it.**
  `Network.save` delegates to `Project.save_network`, `_store_before_solving` to
  `save_network_version`, and `get_results`/`has_results`/`list_versions`/
  `get_current_network` follow.
- **A `Network` answers for the version it holds.** `solve` solves it and `save` writes
  it, so `get_results` answers for it too: the solve that ran against it, or the version
  itself when a solve wrote it. `list_versions` is the exception, because a history has
  no version to scope to. Unscoped is `Project`'s job.

  **That scope cannot be answered on a `NON_VERSIONED` backend**, which keeps one
  version and no genealogy: the version it reports names no parent and carries no
  authoring run, so neither half of the question can match. `network.get_results()`
  there always raises `NetworkNotSolvedError` and `network.has_results()` is always
  False, even straight after a successful solve. Results are read by name on that
  backend — `project.get_results(name)`, which asks nothing of genealogy — which is why
  `GET /results` answers where the `Network` call cannot. A fallback for a held version
  carrying no genealogy was considered and rejected: on the git backend it would answer
  with a solve of a *different* input, and telling the two apart needs the storage
  contract to say whether a backend keeps genealogy.
- **`NetworkNotSolvedError` is a composer error**, mapped by the HTTP layer to a 409
  `network-not-solved`, because the composer is where "this network has no results" is
  now decided. It carries the project, the network and the status that stands in place
  of results; its `remedy` is Python-only, so the problem detail reads `summary`.
- **A stale `Network` is refreshed by rebinding, not by mutating.**
  `get_current_network` answers a
  new object, so a read never silently drops unsaved edits.
- **A `Network` carries the `VersionInfo` it was read at**, so a caller needing both the
  model and its version metadata does not read twice.
- **An object store key is a value type, `ObjectKey`.** It lives in `tz_ps_models`, and
  `tz_ps_models` itself never uses it — the position `SERIES_COLUMNS` already holds, where
  a package below records what two packages above it agree on. It subclasses `str`, so it
  writes to JSON as a plain string and survives a DBOS checkpoint; a frozen dataclass with
  one field would write `{"value": "a/b"}`. Its constructor refuses an empty key, a leading
  or trailing `/`, a backslash, a colon, a `.` or `..` segment, and an empty segment, so one
  place refuses a bad key before any adapter sees it, with `InvalidObjectKeyError`. It
  refuses a colon because a colon names a Windows drive: `C:/x` is absolute there and
  `C:x` is relative to that drive, and a join discards the store root either way. A str
  subclass needs
  `__get_pydantic_core_schema__` or pydantic builds no schema for it at all. Never use a
  `Path` and never use a plain `str` where a key belongs.
- **Dropping a solve's outputs from a stored document is `tz_ps_models`' job.**
  `document_without_results` sits beside `NetworkModel.clear_results` in `network.py` and
  applies the same rule to a JSON document. The warehouse authors a run's version from the
  parent document without ever building a `NetworkModel`, so the rule has to exist in both
  forms; keeping them in one file is what stops them drifting. `clear_results` returns
  early when the status reads `not_run` and the metadata is empty, which keeps the cost of
  an edit constant, so every route that brings an output in drops it itself:
  `add_or_replace`, `set_components`, the model validator, and `clear_results_including`
  for a caller that edits a held component in place. The first and the last share one
  call, because `add_or_replace` goes through `clear_results_including`. Never add a
  fifth route without the same drop. A series on an output is already refused, because
  `series_fields` holds only inputs, but a constant on an output is not, so a shape check
  is not enough. `ComponentModel.drop_outputs` does the drop, and it covers both places a
  component keeps a value: a parameter, which `remove_series` takes out, and a pydantic
  extra, which only `delattr` takes out. The network only resolves the `ComponentType`
  and hands it over, because a component cannot reach the framework.
- **One `ObjectStore` reads and writes any object, addressed by key.** Every method
  takes an `ObjectKey`, and there is no factory: a factory existed only to turn a key
  into a single-object store, which a store that takes a key does not need. The
  warehouse and the solver each receive a store and never an adapter; `tz_ps_composer`
  is the only package that names one.
- **A read answers `SeekableBinaryStream`, a write answers `WritableBinaryStream`, and
  neither is a `BinaryIO`.** `BinaryIO` lists both `seek` and `write` among its members,
  so a checker accepts a stream that declares a method and raises when a caller uses it.
  They are two Protocols and not one, because a stream opened for reading declares
  `write` and raises when it is called, so one Protocol covering both would promise at
  the call site what it cannot deliver. A parquet reader jumps to the footer before it
  reads a row group, so that failure reaches a solve rather than a test. The Protocol
  narrows it; the conformance suite is what proves it per adapter.
- **A write to an object store is a context manager; a read is not.**
  `open_for_write()` changes the object only when the block exits without an exception,
  so a crashed solve never leaves a half-written parquet object that reads as a whole
  one. A plain stream cannot hold that rule, because `with` closes a file object on the
  way out of an exception too. A read needs no such thing.
- **A write through the fsspec bridge commits on close, and does not carry the
  atomic-write rule.** fsspec gives `close` no exception state, and DuckDB closes the
  handle from its own runtime with no Python exception in flight, so the bridge cannot
  tell a finished write from an abandoned one: a `COPY` that raises part-way leaves an
  object that `exists` reports as present. A caller that writes through DuckDB must
  `discard` the key when its own write raises. The direct `open_for_write` path is
  unaffected and still leaves the object untouched.
- **The bridge serves only the modes an object store write can hold.** `HandoverFileSystem`
  accepts `rb` and `wb` and refuses every other mode. `open_for_write` replaces, so `ab`
  would truncate rather than append and `xb` would replace rather than refuse an object
  already there; answering either with a replacement is the wrong operation, not a
  near-enough one.
- **`_WriteThroughStream` reports the capability its wrapped stream has.**
  `WritableBinaryStream` promises `write` and `close` and nothing else, so `seekable()`
  answers from the stream rather than asserting `True`, and `seek` and `tell` raise
  `io.UnsupportedOperation` when it cannot. A local file answers `True` and both pass
  through; a streaming upload to a remote store answers `False` and both refuse, which is
  the failure the port intends rather than an `AttributeError` from a cast.
- **A dependency that a main path always reaches is a runtime dependency, not an extra.**
  An extra is for an adapter a contract never imports, which is what `sqlite` is on
  `tz-ps-datawarehouse`: nothing reaches the SQLite job store unless a deployment asks for
  it. The series codec runs on every warehouse write, so `duckdb` sits in `dependencies`.
  Behind an extra it made two Protocol methods raise `ModuleNotFoundError` on the bare
  distribution, which reads to a caller as a broken contract rather than a missing option.
- **The fsspec bridge is its own distribution, `tz_ps_duckdb_filesystem`, and not part
  of the port.** It implements no Protocol: it subclasses fsspec's `AbstractFileSystem`
  so DuckDB can resolve a `handover://` URL, which makes it a consumer-side adapter
  and not a contract. Keeping it in `tz_ps_ports` would make `fsspec` a runtime
  dependency of every library that wants a Protocol alone. It takes a layers row of its
  own, directly above `tz_ps_ports`, because the warehouse and the solver both reach it
  and the layers contract forbids a sibling import. Do not fold it into an object store
  distribution: it names no adapter, so an S3 adapter would then have to depend on the
  local one.
- **`ObjectStore.discard` removes and never raises.** The vocabulary reserves `delete_`
  for a removal that raises when the object is absent. An object store repeats a delete
  after a crash, so absence is not a fault here.
- **A `NetworkHandover` holds one `ObjectStore` and two private keys, and gives out
  neither.** Its format is fixed: the topology is JSON and the series are parquet,
  whatever the size of the network. That fixes the wire between the warehouse and the
  solver and not what git stores, where `DEFAULT_MAX_INLINE_SERIES_LENGTH` still governs
  a short series.
- **A handover crosses a checkpoint as a `NetworkHandoverRecord`.** `as_record` and
  `build_from_record(record, object_store)` are the only code that reads a key or builds one,
  so `SolveAttempt` carries a `NetworkHandoverRecord` and no id, never a live store. Do
  not pickle the handover instead: the stored value would carry the storage root, so a
  replay would inherit the dead process's storage rather than reading through its own,
  and a pickle records the store class's import path, so renaming it breaks every
  workflow in flight across that deploy.
- **The composition root creates a solver through `SolverFactory`. No caller of `solve`
  ever creates one.** `SolverRegistry` loads each solver from the `tz_ps_runner.solvers`
  entry-point group and calls its factory once, giving it the one `SolverDependencies`
  that `tz_ps_composer` built. That value holds an `ObjectStore` and an optional
  `SolveLimits`, and the runner passes neither: a runner hands a solver the work and
  never the machine it runs on. Split by what a value is a fact about: `SolveLimits` is
  a fact about the machine and goes in at creation, and `SolveRequest` is a fact about
  this piece of work and goes in with the call. A caller of `tz_ps_runner` must never need
  to know a solver's memory limit. `SolveLimits` names no DuckDB: it names a memory
  budget and a spill directory, and the solver maps them onto DuckDB settings itself;
  `spill_directory` is local scratch space and never a storage address. `limits` is
  optional because a limit binds only a solve that runs in this process: a solver that
  submits its work to a service takes `None`, since the service decides its own memory and
  this process cannot enforce a number against it, and a local solver takes `None` to mean
  no limit and uses what the machine has. A one-argument factory means a later dependency
  changes no plugin's signature. This mirrors `FileLoader`, which states this package's
  other creation contract the same way.
- **The runner makes both of a solve's handovers, and a solver makes no key.**
  `SolveRequest` carries `input_handover` and `output_handover`, so a solver never calls
  `NetworkHandover.as_record()` and never joins a prefix. #208 §4 puts key-making first
  among the runner's four jobs. The alternative — each plugin deriving the layout from
  `solve_id` — is a rule nothing enforces: a plugin that derives a different layout does
  not fail, it writes somewhere else, and the failure arrives later as an absent object.
  The retry guarantee rides on `HandoverSpace`, which already derives a handover from the
  job id and the attempt number and from nothing else, so a retried attempt is given the
  handover its predecessor was given.

  `solve_id` stays, and names this piece of work for a log and for a solver that submits
  that work to a service. It no longer decides a key.

  A consequence: `PyPSASolver` reads only `limits` off its `SolverDependencies`. A
  handover holds its own store, so this solver needs no `ObjectStore` at all.
  `SolverDependencies.object_store` stays on the port for a solver that stages an object
  outside a handover.
- **The objective and the solve time are network metadata, not an outcome.** A solver
  writes them into the output document's `metadata` under the `tz_ps_models` names
  `OBJECTIVE` and `SOLVE_TIME`. `build_authored_document` copies that mapping onto the
  version the run authors and `tz_ps_runner.fold.build_run_result` reads it back as
  `RunAttribute` values, so the read path finds them where it always did. The runner never
  reads either number off the solve.
- **A solver writes the status `succeeded` and no other.** A failed solve raises and
  writes no handover, which is what `SolveAttempt.handover = None` means. A failed
  attempt's version therefore cannot come from a handover, and the runner owns it.
- **A failed attempt's version is `update` with a content of None and a status.** The
  warehouse takes the status and reads the rest off the parent version, dropping that
  version's outputs. A handover cannot serve, because there is none to read; a
  `NetworkModel` cannot serve either, because the runner no longer holds one. The runner
  must not write the failure handover itself instead: that teaches it the warehouse's
  document format, which the forbidden-import contract exists to prevent, and it needs a
  parquet writer, which is the DuckDB dependency this work takes out of `tz_ps_runner`.

  **The runner names a status only there.** Where it has a handover, the solver already
  wrote a status into the topology document and the warehouse copies it, so the publish
  passes none and the document decides. `status` exists for the content that carries no
  status of its own.
- **One `_Write` value carries what a call to `update` was asked for.** The git adapter's
  commit path, its one-version-per-attempt guard and its carry of the parent's parquet are
  the same for all three content forms, so the content is a field on one value rather than
  a strategy per form. `_document_for` is the single place the three forms differ.
- **`HandoverSpace` answers one handover for each direction, through two methods.**
  `build_input_handover(job_id, attempt)` and `build_output_handover(job_id, attempt)`. The
  worker names each direction where it uses it, and the runner grows no type whose only
  job is to hold two values that one call site takes apart again.
  `build_handover_from_record(record)` is the way back from a checkpointed
  `NetworkHandoverRecord`, so `HandoverSpace` stays the one holder of the object store in
  this package. It holds no `DuckdbLimits`: a memory budget is a fact about the machine,
  and it reaches a solver at creation, inside `SolverDependencies`.
- **A direction is a key segment.** One attempt holds four objects, under
  `handover/<job_id>/<attempt>/input/` and `handover/<job_id>/<attempt>/output/`, each as
  `topology.json` and `series.parquet`. `handover` is a constant in `tz_ps_runner` and
  nobody configures it. A direction is a segment rather than part of a filename, so a later
  change that deletes the input once the solve has read it names one prefix and not two
  keys. `discard` and `job_ids` scan a prefix, because an object store lists keys and never
  directories, and `iterate_keys_under` matches a whole segment, so `handover/job-21` is
  not under `handover/job-2`.
- **`Runner` builds its default `SolverRegistry` from the store its `HandoverSpace`
  holds.** `SolverDependencies.limits` then takes its default of `None`, which already
  means "no budget, use what the machine has", so the default states the truth rather than
  hiding a gap, and no existing `Runner(...)` call has to change. A deployment that wants a
  budget passes a registry, and `tz_ps_composer` is the one caller that does.
- **`SolveRequest.solve_id` is the run id, and the worker reads it.** A job is one attempt
  at a run, so `task.job_id` would break the rule that the id stays the same across every
  retry. The worker reads it through `JobLifecycle.run_for`, which costs one store read for
  a piece of work that takes minutes to hours.
- **The worker picks its solver from `get_summary`, never from `get_version`.**
  `get_summary` reads the framework name off the stored document, and its contract forbids
  an implementer from building a `NetworkModel`, extracting a series or decoding a
  partition, so no input number becomes a Python object in this process. It raises the same
  two errors the old `get_version` call caught, so the "this network is gone" outcome and
  its detail do not change.
- **A solver reads a handover's series from the parquet object, never from the document.**
  The warehouse writes the handover with the length limit at 0, so every series is in the
  parquet and a document entry holding no `values` is residue. When a solver rebuilds a
  `NetworkModel` from that document it keeps the fields `Parameter` declares
  (`_input_handover._PARAMETER_FIELDS`) and drops the rest — an allow list, not a list of
  the warehouse's tags to strip. A deny list would put the solver's correctness in the
  warehouse's hands, which the forbidden-import contract exists to prevent, and it would
  break on the day a tag is added.
- **Sort before you reshape, and sort the column list the same way.** DuckDB turns a
  handover's long table into pypsa's wide frames by reshaping one `fetchnumpy` array, per
  #208 §9 decision 6: a `PIVOT` cannot spill to disk, so it fails under a memory limit
  that a reshape holds inside, and polars was measured slower and larger. A reshape over
  the parquet's physical — insertion — order puts one component's numbers in another's
  column **and reports no error**, because `DISTINCT … ORDER BY` answers the lexical
  order, where `gen_10` precedes `gen_2`. So `_wide_frames._values_of` carries
  `ORDER BY timestep_index, component_name` and `_names_of` carries the matching
  `ORDER BY component_name`; delete either and the other is wrong. A row count that is not
  `components × timesteps` raises `RaggedSeriesError` rather than reshaping a ragged table.
- **One distribution holds one object store backend, and names it.**
  `tz_ps_local_objectstore` holds `LocalObjectStore`, which keeps each object as a file
  under one root directory; an S3 or GCS adapter arrives as `tz_ps_s3_objectstore` or
  `tz_ps_gcs_objectstore`. This is not the extras pattern `tz_ps_datawarehouse` uses for
  `sqlite` and `parquet`: an extra ships every adapter to every host and then chooses an
  SDK at install time, so a host wanting S3 still installs the local adapter. The local
  one needs the standard library alone, so the distribution carries no driver and the
  package root re-exports the adapter. The layers contract puts it beside `tz_ps_pypsa`
  and `tz_ps_datawarehouse`, so it may import the port and the models and nothing else.
  Each new backend therefore costs a layers row, a `root_packages` entry, a coverage
  source and a `mypy_path` entry.
- **Only the composition root names an object store adapter.** Every package above the
  adapter's layers row may import it, so the `only the composition root names an object
  store adapter` import contract is what holds the rule. `tz_ps_composer` is the one
  source module absent from it. `tz_ps_testing` is in it, which is why the shared fixtures
  build an `InMemoryObjectStore` and a suite that needs a real one builds it itself.
- **A real file object satisfies both stream Protocols, so the adapter opens one and
  hands it over.** `path.open("rb")` answers `SeekableBinaryStream` and `path.open("wb")`
  answers `WritableBinaryStream`, under mypy strict, and the conformance suite drives both
  through DuckDB. The write stream does have `seek` and `tell`, which is what
  `_WriteThroughStream` passes through when it finds them; the Protocol promises neither,
  and widening it would close off a streaming upload for every later adapter.
- **`LocalObjectStore` validates that a key resolves under its root, and a listing skips
  a key it would refuse.** `ObjectKey` already refuses `.`, `..`, a backslash and an empty
  segment, so a check on the text alone finds nothing new. A symbolic link inside the root
  is the one escape left, and only `Path.resolve` sees it. The root resolves once, in the
  constructor; the joined path resolves for each key. `iterate_keys_below` therefore skips
  a symbolic link as well, because a listing that answered a key the next read raises on
  would strand the sweep that lists and then discards.
- **A local write goes to a part file beside the object, and then `os.replace`.** The part
  file is named `<object>.<32 hex>.part`, and a listing skips a name of that form. A rename
  inside one directory is atomic and a copy is not. The listing filter is not tidiness: a
  caller lists the store while a solve writes to it, so a key that reports as an object but
  is not one is a key that the caller then deletes. The rename does not repeat after a
  refusal; `_paths.write_atomically` waits one out because Windows refuses a rename while a
  scanner holds the file, and the layers contract puts the two packages in one layer, so
  this adapter cannot reach that helper.
- **Every "no object here" reaches a caller as `ObjectNotFoundError`.** A local read maps
  `FileNotFoundError`, `NotADirectoryError` and `IsADirectoryError` onto it and keeps the
  cause, and `exists` asks `is_file`, so a directory at a key reads as absent. A caller
  holds the Protocol and can only catch what the port declares. A write is not covered: a
  key whose parent is a file raises `FileExistsError` from `mkdir`, and a key a directory
  sits at raises `IsADirectoryError` from `os.replace`. No handover key is a prefix of
  another, so nothing in this system reaches either.
- **A local `discard` removes each directory it emptied, and never the root.** The number
  of directories to try is the number of separators in the key, so the set holds each
  directory between the root and the object and holds the root in no case. An `OSError`
  stops the walk, which covers a directory that is not empty, one another process already
  removed, and one this process may not write to. A `discard` of a key no object sits at
  removes no directory, so a repeated discard after a crash cannot remove a directory
  another write is about to use.
- **An object store root is not created until the first write.** A store built for a root
  that does not exist reports every object absent and answers an empty listing.
- **`update` takes the new version's content in whichever form the caller has it.**
  `content` is `NetworkModel | NetworkHandover | None`. A model is stored as it stands. A
  handover names two objects in an object store, and the version is the parent carrying
  that handover's outputs with the parent's own outputs dropped. None is the parent with
  its outputs dropped and nothing added, which is how a solve that produced no results
  reaches the network. The warehouse reads the parent itself for the second and third
  forms, because only it already holds the parent. This keeps the one write API that #237
  argued for: every arm appends a version, and how the content arrives is data.

  **One method and not three.** A method per content form writes the current-version rule,
  the one-version-per-attempt guard and the parent lookup once each per method, and a
  caller then chooses by shape rather than by what it is doing. The union says the same
  thing in the signature, where a type checker reads it.

  **`status` is a parameter because a content of None carries no status of its own.** Given
  with a model it wins over the model's own field, so a run publishing a model reports the
  outcome it names rather than whatever the model was built with. Given with a handover it
  wins over the handover's topology document, for the same reason. Left None the status
  comes from the content.

  **A call carrying neither content nor status asks for nothing**, and
  `validate_run_facts` raises `ValueError`. That is what keeps the return `VersionInfo`
  rather than `VersionInfo | None`: an impossible call must not weaken the type every real
  caller reads.

  **`key` is the caller's and never the content's.** A model handed to a solve carries
  whatever names its caller held it under, so `build_network_as_written` stamps the key the
  write names into the document that gets stored. Before this the runner renamed the model
  in place before calling the warehouse, which put a storage rule in a caller.

  **A handover may only arrive with `authored_by`**, which `validate_run_facts` also holds.
  Only numbers handed over through the store can be a run's today. A person who uploads
  bulk input series through a handover is a real future call with no caller, so the rule
  stays until one arrives.

- **The warehouse names no solve.** A handover is how bulk numbers arrive, and who produced
  them is a `RunAttempt`. `HandoverReader` reads a handover's parquet and
  `build_split_with_handover` appends it, which are the names the `The series nouns` table
  below already gave. The warehouse does still name a *run*, through `RunAttempt` and
  `VersionInfo.authoring_run_id`, and that is deliberate: the run-to-version edge is held
  on both sides on purpose.
- **The warehouse writes an input handover with `write_handover(key, handover, version_id)`,
  and never builds a key.** The caller owns where a handover sits, because the location
  comes from the job id and the attempt number and from nothing else. The warehouse reads
  one stored version and writes that version's two objects; it answers nothing.
- **DuckDB reaches a handover by two fixed names, so no key leaves it.**
  `tz_ps_duckdb_filesystem.HandoverFileSystem` is bound to one `NetworkHandover` and serves
  `handover://topology` and `handover://series` and nothing else. Register one on the
  connection and name the object by its fixed path. It is the only filesystem this
  distribution ships: a key-addressed one would need a URL carrying the key, and a
  handover gives out neither its keys nor its store, so it served no caller and went.
- **`NetworkHandover.discard` removes both objects and raises nothing.** A write through
  the bridge commits when its stream closes, whether or not the caller's work succeeded,
  so a caller whose write raises has to take the half-written objects back out. It cannot
  name a key to do that, which is why the call sits on the handover.
  Both `write_handover` implementations hold the rule, in the adapter and not in the
  codec: the adapter is what knows the whole operation failed, and a test that replaces
  the codec still has to see the objects taken back out.
- **How a run's version is authored from a parent and a handover is the warehouse's rule.**
  `adapters/outbound/_authored_document.build_authored_document` builds it: the parent's
  parameters with its outputs dropped, plus the solved document's output parameters, the
  solved metadata and status, and the parent's timesteps or the solved ones when the
  parent declares none. `tz_ps_models` keeps the two halves it owns —
  `document_without_results` and `list_output_parameters`, which are complements of each
  other — because what counts as an output is a fact about a network document. No package
  above the warehouse needs the merge.
- **The status of a run's version comes from the handover, never from an outcome.** #208 §6
  puts the network metadata, the status, the timesteps and the statics in the output
  handover's topology document, so the solver writes the status and the warehouse copies
  it. The warehouse never sees an `Outcome` and cannot compute one.
- **A `NON_VERSIONED` run version is authored onto the stored document, so an edit made
  during the solve keeps its components.** The warehouse reads the parent from storage, and
  this adapter keeps one version, so "the parent" is whatever is stored when the publish
  runs. Before #208 the runner carried the whole solved `NetworkModel`, and the publish
  overwrote the record with it, which silently destroyed that edit. Reproducing the old
  answer needs that carry, which is the transfer #208 exists to delete. The cost is the
  other way round: results can now be written onto inputs they do not answer for. Only the
  git adapter reads the version the run actually named, so only it pairs the two correctly.
- **A version's own parquet stays on local disk.** `StoredSeries` keeps its `location:
  Path`. The object store is the wire between the warehouse and the solver, and it is not
  where a stored version lives: the git adapter stores its parquet as blobs in a commit,
  and the JSON adapter stores partitions under the warehouse root.
- **The split reads the `form` tag before it counts anything.** A stored document holds no
  values for a series it sent to parquet: it holds `"form": "parquet"` and a `length`. Both
  handover methods run `build_split_document` over such a document, so a split that counted
  first would find nothing, retag the parameter `inline`, and leave a document claiming a
  length it has no numbers for. A parameter that already says `parquet` keeps its tag and
  its length, produces no row, and is named in `SplitDocument.carried`. The tag is the rule
  and not a `length` with no `values` beside it: it is the field whose one job is to say
  where a series lives, and `build_restored_document` already treats it as authoritative.

- **A version authored from a stored document copies the parent's parquet, by name.**
  `SplitDocument.carried` names series with no numbers anywhere in the new write.
  `_write_record` writes a fresh partition directory and then discards the parent's, so the
  write is the only moment they can cross. `StoredSeries.write` takes a third source,
  `CarriedSelection`, which joins the statement that already copies the handover's numbers
  as one more `UNION ALL BY NAME` with a `SEMI JOIN`. Parquet to parquet, so no carried
  number becomes a Python object.

  **The caller supplies the parent's `StoredSeries`; the codec never derives one.** Git
  keeps its partitions as blobs in a commit rather than as a directory, so only the adapter
  knows how to reach them.

  **Never take the parent's directory whole.** It also holds the parent's own results,
  which the merge deliberately dropped, and taking everything would restore numbers the
  document no longer mentions. `build_split_with_handover` also drops a name the handover
  supplies from both the carried list and the document: kept from both sides, the document
  would hold one identity twice, which saves and then fails to load.

  Partitions are keyed by component type and attribute alone, so one file holds every
  component's values for one attribute. There is no per-component file to leave in place,
  which is why this copies rather than shares. Sharing a whole untouched partition is
  possible and is not done here.

- **The git adapter unpacks a commit before either handover operation reads it, and
  `_git.py` stays git plumbing.** A version's parquet is a set of blobs in a commit, while
  DuckDB reads ordinary files and a handover holds one parquet object. So the adapter opens
  a temporary directory, calls `_git.series_extracted_to`, and then calls the codec.
  `run_git_into` writes each blob straight to a file, so no partition becomes a Python
  object. The same unpacking serves a handover write, which copies the parent version's
  input series into the new commit, and it stays open across the whole write because the
  commit tree and the mirror each copy from it.

  **Do not materialise a version with `git checkout`.** `HEAD` is an unborn branch, every
  ref sits under `refs/tz-ps-warehouse/` with one `current` per network, and each commit
  holds one network's files at the top of its tree, so two checkouts would overwrite each
  other. A checkout also writes git's index, which no write touches today. Materialising
  the whole warehouse in one commit is a different storage design: it would rebuild a tree
  holding every network on each write, make every writer contend on one ref, and leave a
  run's version and a person's edit both wanting to be the next commit.

- **`NetworkMirror.put` takes a document, so no write builds a `NetworkModel` for it.** A
  handover write that names no run becomes the current version and therefore publishes the
  mirror, and it holds a document and no model. The document form costs the path that did
  hold a model nothing, because `StoredNetwork.dump` made the same document one call later.
  `handover` and `carried_from` travel with it, because the mirror writes the same three
  sources the version's own parquet is written from.

  **No caller builds a `NetworkModel` for the mirror, the repair path included.**
  `_publish_the_current_version` read the whole version, which put every stored number into
  Python as a float and then dumped it straight back to a document the commit already held:
  31 MB for ten generators over a year of hours, and it runs once per record needing repair
  at construction. It now copies the commit's own document and unpacks the commit's own
  parquet, in the shape a handover write already uses.
  `test_the_backfill_decodes_no_partition` refuses `StoredSeries.read`, which is the only
  route a stored number takes into Python.

- **The git adapter's `_Save` carries a document and never a `NetworkModel`.** Both readers
  wanted a document: `_tree_for` dumped the model to JSON, and `_commit_network` read
  `status.value` off it. The status now comes from `document["status"]`, which every
  network document holds. `_Save.carried_from` is the parent version's unpacked parquet.
  `TestAVersionIsStoredDeterministically` is what proves the stored bytes did not move.

- **`CarriedSelection.of(dataset, identities)` builds the selection, beside
  `HandoverReader.of`.** Two writers pair a `SplitDocument` with the parent's parquet, the
  JSON adapter through `build_split_record` and the git adapter through `write_network_tree`,
  and the rule answers `None` for two separate reasons. It sits on the type rather than in
  either writer.

- **A handover's format is fixed and a stored version's is not.**
  `_handover_codec.HANDOVER_INLINE_LIMIT` is 0, so every series leaves the handover's
  document whatever its length, while `DEFAULT_MAX_INLINE_SERIES_LENGTH` still governs what
  a stored version keeps inline. `build_split_document(document, 0)` does all of that split:
  `_is_a_series` answers `False` for a constant and for a curve, so both stay in the
  document. **Write no new code that splits a series** (#208 §6).
- **`tz_ps_ports` is a layer of its own, below `tz_ps_datawarehouse`** (#208 §9 decision
  2). It depends on `tz_ps_models` alone. Before #208 it sat in the warehouse's layer, so
  the warehouse could not import a port from it, and the object store port has to reach
  both the warehouse and the solver. Keep its one dependency: no DuckDB and no cloud SDK
  in this package, whatever a port needs to describe.
- **A handover is a copy, and never a reference to where the numbers already sit**
  (#208 §9 decision 5). The warehouse copies a version's parquet into the handover object
  and copies the solved parquet back out, parquet to parquet. Referencing in place cannot
  serve: the git adapter keeps a version's series as blobs in a commit, so there is no
  file to point at, and a solve that ran on another machine cannot reach the warehouse's
  disk at all.
- **No `.nc` file passes between packages** (#208 §9 decision 7). `tz_ps_reader_pypsa`
  opens one at the edge with xarray, projects it and discards it. Nothing writes one and
  nothing stores one. To pass one would need a netcdf writer that does not exist, and it
  would put the pypsa runtime on a host that avoids that runtime by design. The parquet
  handover gives the same result.
- **Git storage does not change with the object store** (#208 §9 decision 8). The object
  store port could fit the git object database later, and nothing depends on that.
- **The composition root creates the object store, and it is the only package that may.**
  `tz_ps_composer.dependencies.build_object_store(storage)` answers a `LocalObjectStore`
  rooted at `StorageConfig.object_store_path`. Every other package holds the port. One
  store serves the whole process: `build_runner` builds it once and gives it to
  `build_solvers` and to `DurableRunnerDependencies`, and `start_durable_runner` builds one
  `HandoverSpace` over it for the `Runner` and for `discard_orphan_handovers`.
- **The object store root is `<root_path>/objects`, and `StorageConfig` owns it.**
  `handover_path()` is gone. `handover` is a key prefix that `tz_ps_runner` owns and that
  nobody configures, so a configured directory of the same name would give one word two
  owners and put the segment in the path twice. The root is not `<root_path>` either: a
  key would then address `state/jobs.sqlite` and a bad one would write over the database
  of the jobs. A deployment that ran before this holds a `<root_path>/handover` directory
  that nothing reads; a handover is the wire of one solve and not stored data, so an
  operator deletes it and no migration runs.
- **The compute limits of the solve side are a `compute` config section, and
  `tz_ps_composer` owns it.** `ComputeConfig` sits beside `LoggingConfig` and holds
  `memory_limit_bytes` alone; `build_limits(root)` puts the spill directory under the
  storage root. There are two settings and not one: `StorageConfig.duckdb_memory_limit_bytes`
  stays the warehouse's, because a solve on another machine is a second process with a
  second limit. `DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES` repeats the warehouse's figure rather
  than importing its constant, so that a deployment can move one and not the other.
  `tz_ps_runner` was the other candidate and reads no config at all; the composition root
  is what reads config and what builds the value.
- **The composition root always gives a solver a `SolveLimits`, never `None`.** DuckDB
  left alone takes about 80% of the machine, so a large query grows until the operating
  system stops the process. `None` stays on the port for the two cases that mean it:
  `Runner`'s default registry, and a solver that submits its work to a service.
- **A handover series naming a component the network does not hold is left out.**
  `build_split_with_handover` keeps the series of the components the document holds and no
  others. Kept, the version names a component it has not got, and every later read of that
  network answers a refusal that no edit takes back out. Nothing above the warehouse
  filters a solver's series, so this is what stops a solver that breaks the reporting
  contract from writing a version nobody can read. Not "only an output": the same method
  serves a bulk series upload, where an input is what arrives.
- **Every `COPY ... TO` through `tz_ps_duckdb_filesystem` carries `PARQUET_COPY_OPTIONS`.**
  It is `FORMAT PARQUET, USE_TMP_FILE FALSE`. Left out, DuckDB writes `tmp_<name>` beside a
  target that already exists and renames it after, and neither filesystem here serves that
  name — so a retried attempt writing the key its predecessor wrote fails with an IO error
  instead of replacing the object, which is the opposite of what `open_for_write` promises.
  The constant sits beside `SERIES` because the reason is a fact about these two
  filesystems and not about any one writer.
- **The memory bound measures the publish path, not a PyPSA solve.**
  `tests/test_solve_memory.py` solves 8,760 snapshots over twenty generators and reads the
  peak of `tracemalloc`, which counts Python's own allocator and not a NumPy buffer — so it
  measures the one thing #208 removes. Its solver writes the solved series inside DuckDB,
  so the stub contributes nothing to the figure. The bound is a fixed number with its
  measurement beside it, not a fraction of the values: the peak is the document and the
  run's bookkeeping, and it does not grow with the network. **Add no memory bound for the
  read path** (#208 §10): a read still makes a Python object for each number by design.
- **Neither direction of a handover copy makes a Python object of a number.** The series a
  version already keeps as parquet go from its partitions to the handover object in one
  `COPY`, and the solved series come back the same way. Only a series the document held
  inline passes through Python, and each of those is at most
  `DEFAULT_MAX_INLINE_SERIES_LENGTH` long.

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
| `set_` | Replace the value of a named slot, in memory | writes it anyway | storage |
| `clear_` | Empty a named slot, in memory | returns, never raises | storage |
| `update_` | Change something that already exists | raises when absent | creating |
| `delete_` | Remove from storage, permanently | raises when absent | an in-memory container |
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
  gives. `get_framework_or_fallback` is one of these. It holds `get_` today, and
  **The exceptions to every rule above** records it as an exception.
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
  `NetworkWarehouse.add_network` adds to a project. A call that overwrites instead of
  raising must say so, as `NetworkModel.add_or_replace` does.

### A read that can answer nothing

`get_` is absolute. Every `get_` raises when the thing is absent, which the storage
contracts already hold to (see **One shape across all of them** above). `find_` is the word
for a read that answers `None`.

A caller who wants to know whether a thing is there asks the predicate: `exists` on a
storage contract, or `has_...` elsewhere. Do not widen a `get_` to `X | None` to save that
second call.

Results follow the same rule, and this is what settles them. `Project.get_results(...)`
answers a `Network` and raises when the network holds none, and `Project.has_results(...)`
is the question form. `Network` carries the same pair, scoped to the version it holds.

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
- `backoff_for(attempt)` becomes `build_backoff_seconds(attempt)`.
- `network_record_at(root, project, name)` becomes
  `build_network_record_path(root, project, name)`.

`_at` is the word that fails hardest. One module used it for a path built from encoded
segments and, fourteen lines later, for the segments pulled back out of a path. The two
calls read the same and do the opposite. A leading verb separates them: the first is
`build_`, and the second is `parse_`.

### An error type ends in `Error`

Every exception class takes the suffix `Error`. Do not spell it `Failure`, `Fault` or
`Problem`. A reader who catches one type must not have to learn a second suffix to find
the other. `SolveError` and `TransientSolveError` are the pair a solver author reads
together, so they end in the same word.

### The series nouns

Four types carry a set of numbers from the solver to the client, and each one belongs to a
different step of that path. The qualifier says which step.

| Step | Noun | Package |
| --- | --- | --- |
| What a solve reads its input from and writes its output to | `NetworkHandover` | `tz_ps_ports` |
| The directory a solve wrote and hands over | `SeriesHandover` | `tz_ps_models` |
| The parquet that one stored version owns | `StoredSeries` | `tz_ps_datawarehouse` |
| A handover's parquet, as the warehouse reads it | `HandoverReader` | `tz_ps_datawarehouse` |
| One series on the HTTP wire, one number per snapshot | `OutputSeries` | `tz_ps_http` |

Each noun reuses a word this backend already uses. `SeriesHandover` is the handover that
`HandoverSpace` and `HandoverSelection` name. `StoredSeries` matches `StoredNetwork`.
`OutputSeries` matches the wire alias `OutputsByType`. `HandoverReader` reads the parquet
that a `NetworkHandover` holds.

`SeriesRemovalMode` (tz_ps_models) is not one of them. It carries no numbers and it sits at
no step. It is the policy a caller picks when a field loses its series, so its name ends in
the choice it offers and not in a stage. Any later policy enum takes that same shape.

Do not name a type `...Set` unless it holds a set.

### Properties and lookups

- **A property takes a noun name.** `Project.name` and `NetworkModel.components` are the
  shape. A property that answers `bool` takes `is_` or `has_`.
- **A call with parentheses takes a verb.** The test is what the caller writes, and not how
  many arguments the signature holds. `run.status` is right and `run.status()` is wrong. A
  bare noun in front of a bracket reads as a property that it is not, whether the brackets
  are empty or full. `Project.get_network_record(name)` says the read that
  `Project.network_record(name)` hides.
- **A noun-named method therefore has two ways out, and the first is usually right.**
  - **Make it a property.** Take this way when the call answers a question, takes no
    argument, costs almost nothing and changes nothing. `StorageConfig.state_path()` joins
    two paths, so it is the property `StorageConfig.state_path`.
  - **Give it a verb.** Take this way when the call does more than a property may promise,
    which is a cheap read of what the object already holds. `SolveRun.status()` reaches the
    run store and `HandoverReader.lengths()` opens a DuckDB connection to run a query, so
    both keep their brackets and take `get_` or `read_`.

  Applying this adds a `@property` where a noun-named method has none today, and that is
  intended. On a pydantic model use a plain `@property`, never `@computed_field`, unless
  the value belongs in the response body: a `computed_field` is part of the wire contract
  and changes `contracts/openapi`.

- **A pytest fixture takes a noun name.** A test addresses a fixture by its parameter
  name and never calls it, so it reads as a value: `isolated_home`, `object_store`,
  `run_store`, `networks`, `projects`. A fixture that answers a callable takes a verb,
  because the test does call that: `build_durable_runner`.

### A name must not abbreviate

Write the whole word. Two short forms grew in this backend and neither is allowed: `pt`
for a `ParameterType`, and `ct` for a `ComponentType`. A single letter is for a small loop
and for nothing else.

One exception: a name that mirrors an external vocabulary is not ours to rename. PyPSA
declares the attribute `idx`, so the generated model carries `idx`.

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
- **A call must not do more than its verb says.** `get_` promises a read, so a `get_x()`
  that builds `x` the first time it is called breaks that promise. It is allowed in the
  composition root and nowhere else, which **Reaching a dependency** above describes.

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

A rule with no written exception gets broken quietly. These five cases disagree with the
rules above and are correct as they stand.

- **A storage contract keeps `exists`** as its question form, rather than `has_...`.
- **An HTTP route function is named by its `operation_id`.**
  `contracts/openapi/core-api.yaml` publishes that name, so the table does not reach it. A
  `list_...` route answering a page envelope rather than a `list` is correct.
- **The composition root keeps `build_x()` and `get_x()`.** `build_x` reads the config and
  `get_x` memoises. This `get_x` does not raise when the dependency is absent: it builds
  it, and only a bad config or an unopenable storage root makes it fail.
- **`get_framework_or_fallback` keeps `get_`.** It answers a generic framework rather than
  raising, so the table makes it neither `get_` nor `find_`. The name says the fallback, so
  no caller is surprised. Do not read it as licence for a second `get_` that answers
  `None`.
- **`RunResult.attribute(name)` keeps a noun name.** It reads one solved scalar and raises
  `UnknownAttributeError` when the run produced none, so it behaves as a `get_`. Do not
  read it as licence for a second noun-named call.

## Coding practices

- Before writing tests or new logic against an existing property, method, or
  external library behavior, read its actual implementation first rather than
  assuming how it behaves. Show/confirm the behavior you're relying on if it's
  non-obvious.
- A task is only done once `make coverage`, `make lint`, and `make lint-imports`
  all pass clean — run them before reporting completion, not just once at the end.
