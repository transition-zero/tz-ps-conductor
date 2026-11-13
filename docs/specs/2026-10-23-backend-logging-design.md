## Goal and scope

An operator reads one log file and one console, in one format, and can follow a request
or a run through them. A record is made only when something will write it. Each fault is
logged once, at the level that says who must act. Libraries emit records; only the
composer configures logging.

Out of scope: the per-run solver log (`run_log_lines`, `GET /api/runs/{id}/log`) keeps
its design. It stays the record of a solve's detail. Import jobs get no context id here.

### The conventions

These rules stand. #360 writes the operator half into `backend/README.md`, tests enforce
the rest, and `backend/CLAUDE.md` gets only the traps nothing else states (D6/D7).

**Levels, by who acts on them.**

| Level | Means | Examples |
| --- | --- | --- |
| DEBUG | Per-operation detail, never on by default | each git subprocess, each lock, each read, a domain error raised by a library |
| INFO | One line per state change a person wants in the file | a save, a version written, an import, a run submitted, an attempt started, a solve finished with its objective and seconds, an outcome recorded, a `SolveError`, the startup summary |
| WARNING | Something handled that an operator should still see | a fallback taken, a skipped row, a stranded job failed, a retry |
| ERROR | A fault that lost work or needs a person | a storage failure, a publish failure, a conflicting outcome, an unmapped 500 |
| CRITICAL | Unused. Startup failures raise; the process exit is the record | |

An ERROR with an exception in hand goes through `logger.exception`.

**A domain error is logged once, at the boundary that answers it.** `raise_logged` logs at
DEBUG. `tz_ps_http` logs one record per failure: INFO for a 4xx, ERROR for a 5xx. A
`SolveError` is an answer, not a fault: the worker logs it at INFO with its reason.

**Context travels on the record.** `request`, `run` and `job` ids are contextvars in
`tz_ps_ports`. A filter that `configure_logging` installs puts them on every record, and
the format prints them. A record from the solve child carries them in its forwarded
fields. The subject's own id stays in the message (`"job %r ..."`); the context adds the
others.

**Composer configures, libraries do not.** Only `tz_ps_composer` adds handlers or sets
levels: `configure_logging`, `configure_forwarded_logging` and the telemetry bridge. A
shipped `tz_ps_*` package installs one `NullHandler` on its top logger in `__init__` and
nothing else. A caller who builds the objects themselves configures logging themselves.

**Third-party loggers go through the same handlers.** `uvicorn`, `uvicorn.error`,
`uvicorn.access`, `dbos`, `alembic`, `sqlalchemy`, `httpx` take our format. A solve
library's logger reaches the process file and console at WARNING only; the run log holds
its detail. The composer names no such library: the plug-in package that brings one
declares its logger under the `tz_ps_composer.library_loggers` entry point
(`LIBRARY_LOGGER_ENTRY_POINT_GROUP` in `tz_ps_ports`), as `tz_ps_solver_pypsa` declares
`pypsa` and `linopy`, and `tz_ps_solver_calliope` and `tz_ps_reader_calliope` declare
`calliope` (D13). Both uvicorn launchers pass `log_config=None`.

**A failure is logged once.** When a library logs again a failure that our code has
already logged, the package that logged it puts a filter on that library's logger to drop
the copy (owner, 2026-10-26). `tz_ps_http` drops uvicorn's `Exception in ASGI application`,
which repeats `internal-error` without the request id. `tz_ps_durable_runner` raises a
workflow's failure through `_raise_logged`, which logs it with the job id and marks the
exception, and drops DBOS's `Exception encountered in background workflow` for a marked
exception, so a new failure the runner logs needs no change to the filter. A filter is not
a handler or a level, so it holds under a caller's own logging configuration too.

**Messages name the subject first and stay bounded.** `%`-style, `%r` for names and ids,
no f-strings. A collection is logged as a count and its first id. A stored document is
never logged; its key is.

**Logging costs nothing when off.** Done by #364: each logger's level is the lowest handler
level, and files keep 14 days.

**A promised line is a tested line.** Every INFO lifecycle line and every ERROR fault a
sub-issue names is pinned with `caplog` on its logger and level. DEBUG lines are never
pinned.

**No `print` in shipped code,** except in `tz_ps_app/__main__.py`: `serve`'s two lines, the
supervisor protocol (D8), and the seed command's answer (D10).

## Why this is not trivial

**Two launchers.** `tz-ps-http` (`tz_ps_http/__main__.py:12-14`) and `tz-ps-composer serve`
(`tz_ps_app/__main__.py:121-128`) each start uvicorn with its default log config, so
uvicorn installs its own handlers and format. The desktop supervisor recognises a taken
port by uvicorn's bind-error text (`desktop/src/supervisor.ts:12`, used at `:198`), so
routing uvicorn must keep that text on stderr.

**Each solve runs in a child process.** The child's root logger gets a `_RecordSender`
(`tz_ps_runner/local_process_solver.py:206`), which sends a fixed set of fields with the
message already formatted and no `extra` (`:298-340`). The parent replays it with
`Logger.handle` (`:137-139`), which does not check the logger's level: only the handlers'
levels apply. So a logger level set in the parent cannot filter a forwarded record.

**The child configures logging from a different config than the parent.**
`solve_process.py:30` calls `configure_forwarded_logging(get_config(LoggingConfig))`, not
`build_logging_config()` (`dependencies.py:305-312`). With no `file` key the child's levels
are WARNING, so an INFO line a solver logs is never made, though the parent's default file
is at INFO.

**pypsa and linopy go to the run log, not the process log.** `_solve_log.py:95-154`
attaches a router to the `pypsa` and `linopy` loggers for the span of a solve and lowers
them to INFO (`:135-140`). The parent has no handler on those loggers, so a forwarded
WARNING falls to Python's last-resort handler. Calliope's solver writes nothing to the run
log and logs nothing.

**The gaps, against today's code.**

1. *The solve is mostly silent.* No solver logs that it finished
   (`tz_ps_solver_pypsa/solve.py:56-60`, `tz_ps_solver_calliope/solve.py:63-112`). A
   `SolveError` becomes an outcome with no record (`tz_ps_runner/worker.py:231-234`).
   `PublishFailedError` is raised unlogged (`tz_ps_durable_runner/runtime.py:177-178`),
   and neither retry loop logs its backoff (`runtime.py:200`, `:237`).
2. *Coverage.* `_OWN_LOGGER_NAMES` (`logging_config.py:24-30`) plus the entry-point walk
   (`:35-51`) covers every package that logs today, and
   `test_every_package_that_logs_is_configured` (`tests/test_dependencies.py:656`) guards it.
   Only `tz_ps_datawarehouse/__init__.py:74` installs a `NullHandler`.
3. *Formats.* Our handler, uvicorn's and DBOS's (installed by `DBOS.launch()`,
   `runtime.py:91-92`) each write their own format. `alembic`, `sqlalchemy`, `httpx`,
   `pypsa`, `linopy` and `calliope` are not routed.
4. *Levels.* `raise_logged` logs every domain error at WARNING
   (`tz_ps_datawarehouse/_logging.py:15`), and `tz_ps_http` logs the same failure again
   (`tz_ps_http/app.py:344-346`). A storage failure that becomes `STORAGE_ERROR` is a
   WARNING with no traceback (`worker.py:225-227`). The git adapters log "mirror root
   unavailable" at ERROR for a root that was never mirrored
   (`git_json_network_warehouse.py:351-356`, `git_json_project_warehouse.py:96-101`).
5. *Context.* No contextvar holds a request, run or job id. The correlation id is
   formatted into two messages (`app.py:346`, `:586`).
6. *Bounds.* `sqlite/_records.py:29` logs a whole stored document at ERROR. The sweep logs
   whole id lists (`tz_ps_durable_runner/sweep.py:56`, `:103`).
7. *Libraries add handlers.* `local_process_solver.py:206` (the child's root) and
   `_solve_log.py:140` (`pypsa`, `linopy`).
8. *Telemetry.* `tz_ps_composer.telemetry` sets a `LoggerProvider` and exports to
   `/v1/logs` (`telemetry.py:276`, `:288`, `:303`), but stdlib records never reach it.
   `backend/README.md` "Sending telemetry" says logs are exported.
9. *Docs and prints.* `backend/README.md` has no `logging` section. `tz_ps_app/__main__.py`
   prints at `:152-153` (serve) and `:185`, `:187` (seed); no lint rule forbids `print`
   (`backend/pyproject.toml:110`).

## Decisions

### 1. How `configure_logging` finds the packages — **Decided**

Keep the entry-point walk plus `_OWN_LOGGER_NAMES`. Every shipped `tz_ps_*` package's
`__init__` installs a `NullHandler`. `test_every_package_that_logs_is_configured` also
asserts the `NullHandler`s. Not `packages_distributions()`.

The root logger takes the same handlers, at a floor of WARNING, so a logger nothing names
reaches the console and the file in our format at WARNING and above, and its INFO is not
made. The root's handlers make the `logging.basicConfig(level=INFO)` that every
`pypsa.Network()` calls do nothing, in the parent and in the solve child, whose root holds
its forwarding handler instead.

**Decided:** as above, by @jdunkerley (2026-10-23). The root's handlers were added by
#1131; before it, only the named loggers were routed.

### 2. Where pypsa and linopy records go — **Decided**

They reach the process file and console at WARNING only. The per-run solver log is the
record of solve detail. "linopy's solve summary is in the log file" becomes "in the run
log", which is already true.

**Decided:** as above, by @jdunkerley (2026-10-23).

### 3. Context ids across the solve child — **Decided**

Contextvars are set in the parent: the request id in `CorrelationIdMiddleware`, run and
job in the worker. The ids also travel with each record forwarded from the solve child
(`_RecordSender`'s fields); the child sets them from the `SolveRequest`. A
`logging.Filter` installed by `configure_logging` and by `configure_forwarded_logging`
puts them on every record, and the format prints them.

**Decided:** as above, by @jdunkerley (2026-10-23).

### 4. Where the contextvars live — **Decided**

In `tz_ps_ports`, below both `tz_ps_http` and `tz_ps_runner` in the layers contract
(`backend/pyproject.toml:254-265`).

**Decided:** as above, by @jdunkerley (2026-10-23).

### 5. The solve child's forwarding handler — **Decided**

It moves out of `tz_ps_runner` into `configure_forwarded_logging`, so "libraries never add
a handler beyond their `NullHandler`" holds with no exception. A guard test enforces it.

**Decided:** as above, by @jdunkerley (2026-10-23). D12 asks how the guard treats
`_solve_log.py`'s router.

### 6. and 7. Where the conventions live, and what #360 becomes — **Decided**

A `logging` section in `backend/README.md` for operators: settings, defaults and the level
table. Tests enforce the rules. `backend/CLAUDE.md` gets only the three to five traps
nothing else states. #360 is re-scoped to this and built last.

**Decided:** as above, by @jdunkerley (2026-10-23).

### 8. `print` in `tz_ps_app` — **Decided**

The launcher's two stdout prints (`tz_ps_app/__main__.py:152-153`) are the supervisor
protocol and the one exception to "no `print` in shipped code". A test pins the JSON event
line.

**Decided:** as above, by @jdunkerley (2026-10-23). D10 asks about the seed command's
prints.

### 9. Bridging stdlib logging to OpenTelemetry — **Decided**

A new sub-issue, built before #360, bridges stdlib logging to the OTel log export when
the `telemetry` section turns it on, with the context ids as attributes.

**Decided:** as above, by @jdunkerley (2026-10-23). D11 asks which handler.

### 10. The seed command's prints — **Decided**

`run_seed` prints its answer at `tz_ps_app/__main__.py:185` and `:187`. D8 names only
`serve`'s two lines.

- **Option A: the exception covers `tz_ps_app/__main__.py`.** It is the command line; its
  stdout answers the person or program that ran it. One per-file ignore.
- **Option B: seed logs instead.** Its answer goes to stderr in our format, and at the
  default console level of WARNING an INFO answer is not shown.

**Recommendation:** A. A command's answer on stdout is its output, not a log line.

**Decided:** A, the exception covers `tz_ps_app/__main__.py`. by @jdunkerley (2026-10-23).

### 11. Which handler bridges stdlib logging to OpenTelemetry — **Decided**

`opentelemetry.sdk._logs.LoggingHandler` is deprecated in the pinned SDK 1.44; it warns
to use the handler from `opentelemetry-instrumentation-logging`.

- **Option A: `opentelemetry-instrumentation-logging`.** The supported handler. A new
  runtime dependency (`backend/CLAUDE.md` asks for confirmation), versioned apart from
  the 1.44 pins.
- **Option B: our own handler in `tz_ps_composer.telemetry`.** A small `logging.Handler`
  that emits through the logger provider `telemetry.py` already sets. No new dependency;
  we own the attribute mapping.
- **Option C: the deprecated SDK handler.** Works today; a later SDK bump removes it.

**Recommendation:** B. It is a few lines over an API we already pin, and it lets us name
the context attributes ourselves.

**Decided:** B, our own small handler in `tz_ps_composer.telemetry`; no new dependency. by @jdunkerley (2026-10-23).

### 12. `_solve_log.py`'s router under the D5 guard — **Decided**

`tz_ps_solver_pypsa/_solve_log.py:135-140` attaches a handler to the `pypsa` and `linopy`
loggers and lowers them to INFO for the span of a solve. It is how the run log gets their
lines (D2).

- **Option A: the rule is about our loggers.** No package adds a handler to the root
  logger or to a `tz_ps_*` logger, or sets their levels. Capturing a third-party logger
  for the span of a call is allowed. The guard checks those loggers only.
- **Option B: no exception at all.** The router moves to the composer, which hands the
  solver a capture through `SolverDependencies`. The solver no longer owns its run-log
  collection.

**Recommendation:** A. The router serves the run log, not the process log, and moving it
splits one solver's log collection across two packages.

**Decided:** A, the guard checks the root and `tz_ps_*` loggers only; capturing a third-party logger for the run log stays allowed. by @jdunkerley (2026-10-23).

### 13. Calliope's own logger — **Decided**

D2 names `pypsa` and `linopy`. The Calliope solver writes nothing to the run log, so a
`calliope` WARNING from the child today reaches only the last-resort handler.

- **Option A: route `calliope` like `pypsa` and `linopy`,** at WARNING, in #361.
- **Option B: leave it,** and handle Calliope's run log in its own epic.

**Recommendation:** A. It costs one name in the routed list.

**Decided:** A, route `calliope` at WARNING in #361. by @jdunkerley (2026-10-23).

### 14. How the job id reaches the solve child — **Decided**

D3 has the child set the ids from the `SolveRequest`. It holds `solve_id`, which
`tz_ps_runner` sets to the run id, but no job id (`tz_ps_ports/solver.py:68-119`).

- **Option A: a `job_id` field** on `SolveRequest` and `SolveRequestRecord`. Plain, but
  the solver port then names a runner concept every solver receives.
- **Option B: a `log_context: dict[str, str]`** on both, which the runner fills with
  `run` and `job` and the child puts into the contextvars. The port names no runner
  concept.
- **Option C: the parent stamps the job** on each forwarded record from its own context.
  Nothing in the port changes, but the child's records lack the job until they arrive.

**Recommendation:** B. It keeps the port neutral and lets the child set every id the
parent had.

**Decided:** B, a `log_context` mapping on `SolveRequest` and `SolveRequestRecord`. by @jdunkerley (2026-10-23).

### 15. `tz_ps_http` depends on `tz_ps_ports` directly — **Decided**

D4 puts the contextvars in `tz_ps_ports`, which `tz_ps_http` reached only through `tz_ps_runner`. `tz-ps-ports` becomes a direct dependency in `tz_ps_http/pyproject.toml`; the layers contract already allows it.

**Decided:** add it. by @jdunkerley (2026-10-23).

### 16. How "no `print` in shipped code" is enforced — **Decided**

**Decided:** ruff's `T20` rule over backend `src/` and `libs/*/src`, with a per-file ignore for `tz_ps_app/__main__.py` (D10). by @jdunkerley (2026-10-23).

## Changes by package

- `tz_ps_composer.logging_config`: route the third-party loggers; install the context
  filter; build the child's forwarding handler in `configure_forwarded_logging`, with the
  WARNING floor for every logger declared under `tz_ps_composer.library_loggers`; the
  format gains the context.
- `tz_ps_solver_pypsa`, `tz_ps_solver_calliope`, `tz_ps_reader_calliope`: declare
  `pypsa` and `linopy`, or `calliope`, under `tz_ps_composer.library_loggers`.
- `tz_ps_composer.solve_process`: configure the child from `build_logging_config()`.
- `tz_ps_composer.telemetry`: the stdlib-to-OTel bridge.
- `tz_ps_ports`: the `request`, `run` and `job` contextvars; `SolveRequestRecord` carries
  the job id to the child, in the shape D14 settles.
- Every shipped `tz_ps_*` package: a `NullHandler` in `__init__`.
- `tz_ps_datawarehouse`: `raise_logged` at DEBUG; the bounded sqlite record line; the
  mirror ERROR only for a root mirrored before; extended run-store INFO lines.
- `tz_ps_runner`: `SolveError` at INFO; `STORAGE_ERROR` at ERROR with traceback; the
  attempt line; context set for an attempt; the forwarding handler moves out; the record
  fields carry the context.
- `tz_ps_durable_runner`: bounded sweep lines; the publish failure, retries-exhausted and
  retry lines; DBOS's own console handler removed after launch; the filter that drops
  DBOS's copy of a failure the runner logged.
- `tz_ps_solver_pypsa`, `tz_ps_solver_calliope`: the solve-finished line.
- `tz_ps_http`: `log_config=None`; the request id set in `CorrelationIdMiddleware`; the
  id out of the two messages; depends on `tz-ps-ports`; the filter that drops uvicorn's
  copy of an unmapped failure.
- `tz_ps_app`: `log_config=None`; the `print` exception and its test.
- `backend/README.md`, `backend/CLAUDE.md`: the `logging` section and the traps (#360).

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| An HTTP 404 makes one record above DEBUG | API client + `caplog` on `tz_ps_http` (INFO) and `tz_ps_datawarehouse` (nothing above DEBUG) |
| `STORAGE_ERROR` has an ERROR with a traceback | `LocalSolveWorker.solve` with a failing warehouse; `caplog` on `tz_ps_runner.worker`, `exc_info` set |
| A `SolveError` is one INFO with its reason | worker with a stand-in solver raising `SolveError`; `caplog` |
| Every shipped package has a `NullHandler`; every package that logs is configured | `test_every_package_that_logs_is_configured` |
| No library adds a handler or sets a level on its own or the root logger | guard test over `src/` and `libs/*/src` |
| uvicorn, DBOS and a forwarded pypsa WARNING take our format; pypsa INFO does not reach the file | `configure_logging` with a file; records on each logger; the solve child through `LocalProcessSolver` |
| A taken port still prints uvicorn's bind-error text | `tz-ps-composer serve` on a bound port; stderr matches `supervisor.ts`'s `PORT_TAKEN` |
| `serve` prints the JSON `listening` line | `tz_ps_app/tests/test_main.py` |
| `serve` prints one `startup-failed` event (`reason`, `detail`) when start-up fails, for a refused lifespan, an unusable root and a held root | `tz_ps_app/tests/test_main.py`; `desktop/tests/supervisor.spec.ts` reads it ahead of the traceback |
| A record in a request carries its request id, including the unmapped 500 | API client + file handler |
| An unmapped 500 under uvicorn is one ERROR; uvicorn's other records still reach the file | scenario: a real `uvicorn.Server` with `log_config=None` + file handler |
| A failed publish, or retries run out, is one ERROR naming the job and none from DBOS; DBOS still logs a failure the runner did not | the workflow started through DBOS; file handler / a handler on `dbos` |
| A record from an attempt, in the parent or the child, carries run and job | `Runner` with `LocalProcessSolver`; file handler |
| `grep run=<id>` over the file shows submit, attempt, solve, version, outcome | in-process runner, PyPSA and Calliope |
| With telemetry on, a stdlib record reaches the OTLP log export with its context | in-memory exporter in a child process (`tests/support/telemetry_child.py`) |

## Left to a later part

- The PostgreSQL warehouse logs no "version written" line for a solve: `PostgresqlNetworkWarehouse.update`
  raises `NotImplementedError`. The part that builds it adds the line, as the JSON and git
  warehouses log it, and then states it in the README's `logging` section.
