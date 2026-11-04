# Live solver log design

## Goal and scope

**Goal.** While a run is in flight, the run page's Log tab shows the solver's own output
(HiGHS via PyPSA and linopy) as it is written. The log is kept, so a finished or failed run
still shows its output: a failed run shows the tail, next to its error.

This completes #619's Decision 2: "the run log now, solver output later". #631 left a
placeholder for exactly this (`frontend/src/features/runs/run-log.tsx:194-197`).

**In scope:**
- capturing the solver's output during a solve;
- storing it per attempt;
- an API to read it from a cursor;
- the live panel on the Log tab.

**Scope rules:**
- **Local and Docker-hosted Composer come first,** as the owner directed on 2026-10-08. The
  design stays open to a remote solver later (#458, #692).
- **Out of scope:**
  - Routing the backend's own logs (#56, #361, #363). This epic captures the *solver's*
    output; decision 4 asks how much else joins it.
  - Logging the run's lifecycle (#159).
  - Pushing log lines to the browser (Server-Sent Events or WebSocket); see decision 7.

## Why this is not trivial

Evidence is from research on `main` at f957b570.

- **The solve runs on a DBOS worker thread inside the uvicorn process.**
  - DBOS starts in the server's lifespan (`app.py:545` → `durability.py:44-62`).
  - The `tz-ps-solve` queue runs up to 4 solves at once (`durable_runner/config.py:30`).
  - The server must run as a single process (`README.md:307-309`).
- **HiGHS writes straight to file descriptor 1,** not through Python. With `sys.stdout` and
  `sys.stderr` redirected, all 30 HiGHS lines of an `example_3.nc` solve still reached the
  real stdout.
- **So the process's output cannot be captured safely.** Redirecting file descriptors 1 and
  2 affects the whole process: it would mix 4 concurrent solves with uvicorn's and DBOS's
  output. In a test it also hung, because a child process inherited the pipe.
- **linopy has a per-solve route.** `n.optimize(**kwargs)` passes keyword arguments to
  `linopy.Model.solve` (`pypsa/optimization/optimize.py:671-676`).
  - Its `log_fn` becomes HiGHS's `log_file` option (`linopy/solvers.py:1777-1781`), and
    linopy handles it for its other solvers too (`:1295,1457,2270,2410`).
  - A tailed `log_fn` file **grew during the solve**: lines arrived from 1.65 s to 2.68 s.
  - pypsa's `log_to_console` (`optimize.py:543`) silences the console copy.
- **pypsa and linopy log through Python `logging`.** A handler catches those 7 records, but
  no HiGHS lines.
- **The volume is tiny; latency matters more than throughput.**
  - `example_3.nc` (105,122 rows) produced 28–30 lines and 1.3 KB in 1.5–3.1 s.
  - A 10-bus ring of 1.2 M rows printed about 0.2 lines/s (15 B/s), with one iteration line
    every 5–6 s.
- **There is no store for output.**
  - `jobs.sqlite` holds runs and their attempts, in WAL mode (`_sqlite_engine.py:150-153`).
  - A schema change is a numbered migration (backend `CLAUDE.md`, "Schema changes are
    migrations").
  - `ObjectStore` cannot append, because a write commits when the stream closes
    (`object_store.py:25`).
- **A crash mid-solve re-runs the step with the same job and attempt** (`runtime.py:159-168`),
  so a recovered attempt must restart its log.
  - A transient retry gets a new attempt number.
  - A re-dispatch gets a new job.
- **The SDK cannot stream.**
  - Orval's fetch generator special-cases only `application/x-ndjson`, with nothing for
    `text/event-stream`.
  - Every call goes through `customFetch`, which awaits `response.text()` (`client.ts:31`).
  - Server-Sent Events or WebSocket would therefore be a hand-written request, against
    `frontend/CLAUDE.md:135-139`.
  - The run page already polls `GET /runs/{id}` every 5 s while the run is in flight
    (`run-page.tsx:56-63`, `run-status.tsx:14`).

## Decisions

### 1. How a solver reports its output through the `Solver` port — **Decided**

- **Option A: a sink on `SolveRequest`** (`tz_ps_ports/solver.py:43-57`), for example
  `log: SolverLog` with `write(lines)`. The worker builds one per job and attempt.
  - It is per call, so concurrent solves cannot mix.
  - Every solver plugin sees the new field, and may ignore it.
- **Option B: a sink on `SolverDependencies`,** given when the solver is built. It is per
  solver instance, but solves share an instance, so it would need a contextvar to keep them
  apart.
- **Option C: the worker passes a file path,** and reads the file itself. The port stays a
  path, but each solver must honour it.

**Recommendation:** A. It is per solve, it is explicit, and it still works when the solver
later runs in another process. The `pypsa` solver passes `log_fn=<scratch>/<job>/<attempt>.log`
(the console copy is kept, decision 5), and a thread tails the file into the sink about once
a second.

**Decided:** A, a sink on `SolveRequest`, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/717#issuecomment-6083754248).

### 2. Where the log is stored — **Decided**

- **Option A: append-only rows in `jobs.sqlite`,** in a new `run_log_lines` table
  (`run_id, job_id, attempt, seq, at, source, text`), added by migration 0005.
  - "One store owns a run and its attempts" already holds.
  - WAL makes it safe across processes, and the cursor is `seq`.
  - At 0.2 lines/s the writes are negligible.
  - A remote worker could append through the runner's inbound seam later.
- **Option B: the file under the storage root, read directly.** No copy is made, but it
  breaks once the solver no longer shares a disk with the API.
- **Option C: object-store chunks.** That is one object per chunk, listed, because objects
  cannot be appended. It is more complex.
- **Option D: memory only.** It is lost on restart, and gone after the run.

**Recommendation:** A. Of the options, it is the only one that serves the Log tab after the
run and also works for a remote solver.

**Decided:** A, rows in `jobs.sqlite` (migration 0005), by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/717#issuecomment-6083754248).

### 3. A new port, or methods on `RunStore` — **Decided**

- **Option A: methods on the existing `RunStore`:** `append_log(job, attempt, lines)`,
  `restart_log(job, attempt)` and `read_log(run, after, limit, attempt?)`. It is one store,
  with one transaction scope for a run and its log.
- **Option B: a new `RunLogStore` Protocol.** It is separable, and could later be backed by
  something else, but it is a second store over the same database.

**Recommendation:** A. The log belongs to the run's attempts, and the `RunStore` already owns
them.

**Decided:** A, methods on `RunStore`, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/717#issuecomment-6083754248).

### 4. What goes into the log — **Decided**

- **Option A: the solver's output only** (HiGHS, through `log_fn`).
- **Option B: A plus pypsa and linopy log records,** captured with a `logging` handler for
  the solve. This needs the run on each record, through a contextvar (#363) or a thread
  filter. Each line is tagged with a `source` (`solver`, `pypsa`, `linopy`).
- **Option C: B plus lifecycle lines** (#159: queued, started, handover written, …). That
  overlaps the existing timeline.

**Recommendation:** B. The pypsa and linopy lines ("Solve problem using Highs solver",
"Optimization successful…") frame the solver output. C waits for #159.

**Decided:** B, solver output plus pypsa/linopy records, tagged by source, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/717#issuecomment-6083754248).

### 5. Whether HiGHS stays on the server console — **Decided**

- **Option A: `log_to_console=False`.** The output goes only to the run log, so the Docker
  logs no longer show it.
- **Option B: keep the console copy.** Logs are duplicated, and four concurrent solves are
  interleaved on stdout.

**Recommendation:** A. The run log is the place to read it, and a clean server log is easier
to operate. A config switch could restore the console copy for debugging.

**Decided:** B, keep the console copy (pypsa's `log_to_console` stays at its default; `log_fn` also writes the per-solve file), by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/717#issuecomment-6083754248).

### 6. Keys, recovery, the cap and config — **Decided**

- **Keys and recovery:**
  - Key the lines by (job, attempt).
  - A DBOS-recovered step re-runs the same attempt, so the worker calls `restart_log` before
    its first write. That drops the partial lines, and a short marker line notes the restart.
- **The API's default view:** the latest attempt.
- **The cap:** keep the first 1,000 and the last 9,000 lines of each attempt, so the error at
  the end survives, with a marker for the lines dropped.
- **Config:** the cap and the tail interval live under the durable runner's config section
  (one top-level key per package, backend `CLAUDE.md`, "Config").
- **Alternatives:**
  - Append across a recovery, with a marker.
  - No cap.
  - A byte cap.

**Recommendation:** as above.

**Decided:** as proposed, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/717#issuecomment-6083754248).

### 7. How the browser gets the lines — **Decided**

- **Option A: poll `GET /runs/{id}/log?after=<seq>&limit=`,** answering
  `{lines: [{seq, at, source, text}], next_after, complete}`.
  - With no `after`, it answers the last `limit` lines, so the first paint is one request.
  - The generated hook, MSW and fake timers all work as they do now.
  - Nothing changes for Cloud Run.
  - The latency is the poll interval, which is fine against one line every 5 s.
- **Option B: Server-Sent Events.** About 1 s latency, but it is a hand-written `EventSource`
  (an exception to the SDK rule), needs its own test double, and on Cloud Run it holds an
  instance per open tab.
- **Option C: WebSocket.** It has all of B's costs, plus the Vite proxy needs `ws: true`,
  plus Cloud Run session affinity, for a stream that only goes one way.

**Recommendation:** A. The app polls every 2 s while the run is in flight and the Log tab is
open, then once more after the run ends, until `complete`. Server-Sent Events can come later
behind the same cursor.

**Decided:** A, poll with a cursor, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/717#issuecomment-6083754248).

### 8. How the app accumulates pages — **Decided**

- **Option A: Orval's infinite query.**
  `override.operations.get_run_log.query.useInfinite`, with `useInfiniteQueryParam: "after"`,
  so it is generated and needs no hand-written hook.
- **Option B: component state.** The component reads one page at a time with the generated
  query and keeps the lines in state. It is simpler to read, but the state lives outside the
  query cache.

**Recommendation:** A, if Orval's generated infinite query fits the cursor shape cleanly. The
data-loading rules prefer generated builders over hand-written accumulation.

**Decided:** A, Orval's infinite query, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/717#issuecomment-6083754248).

### 9. How the Log tab shows it — **Decided**

- **Option A: a `SolverOutput` panel under the timeline,** replacing the placeholder.
  - **Display:** monospace, styled like the error `<pre>` (`run-log.tsx:163-166`), at a fixed
    height that scrolls inside.
  - **Scrolling:** it follows new lines while pinned to the bottom, and pauses when the user
    scrolls up, with a "Jump to latest" button.
  - **Size:** it renders the last 2,000 lines, noting that earlier lines are hidden.
  - **Copy and Download:** Copy reuses the error's copy pattern, and Download saves the whole
    log as `.log`.
  - **Attempts:** a label shows which attempt it is, when there is more than one.
  - **States:** a queued run shows "Waiting for the solver to start", and a failed run shows
    the tail.
  - **Accessibility:** `role="log"` with `aria-live="off"`. Only status changes are announced,
    in a separate `polite` region, so a screen reader does not read every iteration line.
- **Option B: a separate "Solver output" tab.**

**Recommendation:** A. It sits beside the timeline that it explains.

**Decided:** A, the panel under the timeline, plus a live hover preview on a running run's pill (see the sub-issues), by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/717#issuecomment-6083754248).

## Changes by package

- **`tz_ps_ports`:** the sink type on `SolveRequest` (decision 1), and the `RunStore` methods
  (decision 3).
- **`tz_ps_runner` / `tz_ps_durable_runner`:**
  - The worker builds the sink per (job, attempt) and calls `restart_log` on recovery.
  - The scratch log file is discarded when the attempt ends, as `discard_handovers` is
    (`worker.py:304`).
  - The cap and the tail interval go in config.
  - Because the capture sits inside `_solve_once`, the workflow does not change and
    `APPLICATION_VERSION` (`runtime.py:40`) needs no bump.
- **The run store:** migration 0005 creates `run_log_lines`, with `_sqlite_schema.py`
  changed in the same commit; plus append, restart, read and the cap.
- **`tz_ps_solver_pypsa`:** passes `log_fn` (keeping the console copy, decision 5), tails the file, and
  attaches the pypsa and linopy handler (decision 4).
- **`tz_ps_http` and the contract:** `GET /runs/{id}/log` (`get_run_log`, under the `runs`
  tag) beside `/runs/{id}/results`, with the `RunLogPage` and `RunLogLine` schemas and a 404
  for an unknown run. Then the SDK is regenerated.
- **Frontend:** the `SolverOutput` panel on the Log tab, and its polling.
- **Docs:**
  - the README's operating notes: where the log lives, and the cap;
  - the backend and frontend `CLAUDE.md` conventions.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A cursor read returns only newer lines, in order; the cap keeps the head and the tail; a restart clears one attempt only | Run-store contract tests and `test_migrations` |
| A real `example_3` solve stores "Coefficient ranges" and "Model status" | `tz_ps_solver_pypsa` test |
| Lines arrive before the solve finishes, and 4 concurrent solves do not mix | Runner test with a stub solver that writes, then blocks on an `Event` (like `BlockingSolver`, `tests/support/durable_child.py:44-61`) |
| The API serves lines while the run is `running`; the cursor works; a failed run keeps its tail; a recovered attempt restarts | Gherkin scenarios with a threaded stub executor (today's `_InlineExecutor`, `tests/steps/api_lifecycle.py:111-125`, finishes before it answers) |
| The Log tab appends lines live, stops polling when the run ends, and shows a failed run's tail | `renderWithRouter` with MSW and fake timers, as `run-network.test.tsx:72-77` does |

## Sub-issues

1. #718 Store a run's solver log, and commit the spec
2. #719 Capture the solver's output during a solve
3. #720 Read a run's log over HTTP
4. #721 Show the solver's output live on the Log tab
5. #722 Preview the live log when hovering over a running run's pill
6. #723 Document the solver log

## As built

### Decided during the build

The stack was built unattended. These conventions were taken on the owner's behalf, and
the owner confirmed decisions 10 to 17 on 10 Oct 2026:

10. **The cap reaches the store as a `LogCap` (#718).** `DurableConfig.log_cap` builds it
    and the composition root passes it to `build_run_store`, as `DuckdbLimits` travels. Not
    a `log` section, and not `StorageConfig`.
11. **The line types live in `tz_ps_models.run_log` (#718),** because the solver sink in
    `tz_ps_ports` and the run store both need `LogLine`.
12. **The tail interval is `SolverDependencies.log_poll_seconds` (#719),** filled from
    `DurableConfig.log_poll_seconds`: a setting fixed at creation, like `SolveLimits`.
13. **A contextvar keeps concurrent solves' pypsa and linopy records apart (#719),** not
    a thread filter.
14. **The worker writes through `RunLogWriter` in `tz_ps_runner.worker` (#719),** which
    `RunStore` satisfies; `JobLifecycle` gains no log methods.
15. **The line on the wire is the domain `RunLogLine` (#720),** not a copy in
    `tz_ps_http.schemas`.
16. **A solver package's logger is found through the `tz_ps_runner.solvers` entry point
    (#731),** as a framework package's is through its own, so `logging_config` names no
    solver package.
17. **The PyPSA solver sweeps `solver-logs/` when it is created (#731).** The owner chose
    a start-up sweep for the file a killed process, or a solve on Windows, leaves behind.
    The solver package owns the directory's name and is handed the spill directory in
    `SolveLimits`, so it deletes every file in `<spill_directory>/solver-logs/` in its
    constructor, and a file it cannot delete logs a warning and is skipped. The composition
    root creates the solver once, in `build_runner`, before DBOS launches, so no solve has
    started. Not taken: a method on the `Solver` port that the start-up calls, or moving
    the directory's name into `SolveLimits` so the composer sweeps it.

### Where the build differs from the plan above

- **`RunStore` is `tz_ps_datawarehouse`'s,** so its log methods are there, not in
  `tz_ps_ports`.
- **A marker is a line with a fourth source, `composer`,** for the cap and for a restart.
  `restart_log` writes one only when it dropped lines, and the worker calls it before
  every attempt, not only on recovery.
- **`seq` is one sequence over the whole table,** and the latest attempt is the one that
  wrote the run's most recent line, so a retry shows the previous attempt until it writes.
- **The scratch file is `<spill_directory>/solver-logs/<random>.log`,** not
  `<scratch>/<job>/<attempt>.log`, because `SolveRequest` carries no job or attempt. The
  solver deletes it when the solve ends; the worker does not. What a killed process or a
  Windows solve leaves is deleted at the next start-up (decision 17).
- **While a solve runs, the `pypsa` and `linopy` loggers are lowered to INFO,** or the
  records that frame the output are never made.
- **`GET /runs/{id}/log` also answers `attempt` (`{job_id, attempt}`, nullable).** `limit`
  is 1 to 10,000, default 1,000. `complete` needs the run ended and, from a cursor, a short
  page. `next_after` echoes `after` when the page is empty. There is no `attempt`
  parameter, so Download reads the latest attempt from `after=0`.
- **The Log tab keeps at most 1,000 pages** (`maxPages`) with `staleTime: Infinity`. Copy
  copies the lines shown; Download saves every line's text, in pages of 10,000.
- **The hover preview is `PreviewedRunPill`,** on an in-flight run's pill on the network
  page and the run page: Base UI's preview card, opened after 600 ms by hover or focus,
  showing the last 20 lines, and reading the log only while open.
