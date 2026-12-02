Owner: @jdunkerley

The design was settled on epic #619.

## Goal and scope

A modeller can **run a solve from the network page, see how it is going, and get the results back**. This is the most basic version; the owner will iterate on it later.

**In:**
- **Run** (or **Save and run…** with a draft) on the network page.
- The latest run's status on the network page, linking to the run.
- A run page at `/runs/$id` with two tabs:
  - **Log:** a status timeline and the failure message verbatim. A placeholder marks where solver output will go.
  - **Results:** the objective, the solve time and the output version, a JSON download of the full results, and the solved network in the existing grid, read-only at the output version, with output columns shown.
- The four API amendments those screens need.

**Out, as later epics:**
- the `/runs` list and the Runs section in the shell switcher (the run page already lives at its long-term URL);
- capturing solver output;
- cancel;
- solver options and time limits;
- charts and a results view (§4.6 of the product spec of 17 Aug 2026, which is not in this repository);
- comparing runs (§4.7);
- re-running from the run page.

### Mockups

| | |
| --- | --- |
| ![](2026-10-07-run-a-network-mockups/01-network-save-and-run.png) **1.** A network with a draft offers **Save and run…**, and shows "Not run yet". | ![](2026-10-07-run-a-network-mockups/02-save-and-run-dialog.png) **2.** The existing save dialog with **Save only** and **Save and run**. |
| ![](2026-10-07-run-a-network-mockups/03-network-running.png) **3.** While running: a quiet pill with the elapsed time, linking to the run; Run disabled. | ![](2026-10-07-run-a-network-mockups/04-network-succeeded.png) **4.** After success: objective in the pill, the run's version current, a toast. |
| ![](2026-10-07-run-a-network-mockups/05-run-log-running.png) **5.** Run page, Log tab, running: the timeline and where solver output will go. | ![](2026-10-07-run-a-network-mockups/06-run-log-failed.png) **6.** Run page, Log tab, failed: the reason and the error verbatim, copyable. |
| ![](2026-10-07-run-a-network-mockups/07-run-results.png) **7.** Run page, Results tab: objective, solve time, output version, download, and the solved grid with outputs highlighted. | |

## Why this is not trivial

- **The runs API is thin.**
  - `POST …/networks/{name}/runs` takes no body (`contracts/openapi/core-api.yaml:3166-3220`).
  - `GET /runs` returns every run in the deployment as a plain array, with no paging or filters (`core-api.yaml:3222-3234`; `backend/libs/tz_ps_http/src/tz_ps_http/routes.py:1887-1889`). The backend can already filter by network: `Runner.list_runs(network)` (`backend/libs/tz_ps_runner/src/tz_ps_runner/runner.py:124-125`) on an indexed column (`_sqlite_schema.py:38`).
- **A `Run` has no times, objective or failure category.** It carries only `id`, `status`, `error`, `network`, `output_version_id` (`core-api.yaml:1182-1203`).
  - `runs.created_at` and `runs.finished_at` exist but are not exposed (`_sqlite_schema.py:28-31`). `finished_at` is stamped on success only (`sqlite_run_store.py:157-171`), and nothing records when a run started.
  - The failure category is stored (`backend/libs/tz_ps_models/src/tz_ps_models/job.py:11-23`), but the API flattens it into the free text `error` (`routes.py:1944-1954`).
  - The objective and solve time sit only on the output version's metadata (`backend/libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/statics.py:101-107`).
- **A run solves the last saved version** (`backend/src/tz_ps_composer/network.py:920-933`). The draft exists only in the browser, so an unsaved draft has to be saved first.
- **A finished run becomes the network's current version** by compare-and-set, whatever its outcome (`backend/CLAUDE.md:958-966`). So the network, versions, component lists and series index go stale when a run lands, and an open draft then needs the rebase review (#583).
- **There is no progress signal** (no SSE or logs), so the client polls `GET /runs/{id}` (`core-api.yaml:42-47`).
- **The full results are huge.** `GET /runs/{id}/results` returns every series of every component (#269). The cheap path to solved scalars is `GET …/components/{type}?version=<output_version_id>` (`core-api.yaml:2635-2643`).
- **Nothing in the frontend calls runs yet.** The generated SDK has `createRun`, `listRuns`, `getRun` and `getRunResults` (`frontend/src/sdk/generated/runs/runs.ts`). `Idempotency-Key` goes in `options.headers`.

## Decisions

All settled by the owner in the design session on 2026-10-07.

### 1. Scope — **Decided**
- **Option A: the basics.** Run from the network, the status, a run log, and the most basic results.
- **Option B: launch, monitor and a Runs section.** The basics plus a `/runs` list across projects.

**Decided:** A, by @jdunkerley (design session, 2026-10-07): "lets pare it back to most basic".

### 2. What "run log" means — **Decided**
- **Option A:** a run page from the data the API already has (status, times, the error).
- **Option B:** the solver's actual output, which needs backend capture and `GET /runs/{id}/log`.
- **Option C:** A now, with B as the next step. The page has a log panel that shows the timeline and error now, and solver output once B lands.

**Decided:** C, by @jdunkerley (design session, 2026-10-07).

### 3. The basic results pane — **Decided**
- **Option A:** the objective and solve time only.
- **Option B:** the objective, plus the solved network in the existing grid, read-only at the output version, with output columns shown.
- **Option C:** B plus a "Download results (JSON)" of `GET /runs/{id}/results`, warning before a large fetch.

**Decided:** C (B with the download), by @jdunkerley (design session, 2026-10-07).

### 4. Where the run page lives — **Decided**
- **Option A:** under the network, at `/projects/$p/networks/$n/runs/$id`.
- **Option B:** a top-level Runs section now (`/runs` and `/runs/$id`, plus the switcher entry).
- **Option C:** `/runs/$id` now, with the breadcrumb `Runs / <id>` and a link back to the network. The `/runs` list and the switcher entry wait for the next epic, and URLs don't change later.

**Decided:** C, by @jdunkerley (design session, 2026-10-07). The left rail on the run page stays on the Projects tree (owner).

### 5. Run with an unsaved draft — **Decided**
- **Option A:** Run stays available, and the confirmation says the draft is not included.
- **Option B:** Run is disabled until the draft is saved or discarded.
- **Option C:** with a draft, the button is **Save and run…**. It opens the existing save dialog (with Save only and Save and run), saves, then runs the new version. Without a draft it is a plain **Run…** with a confirmation naming the network and version.

**Decided:** C, by @jdunkerley (design session, 2026-10-07). There is no "Run again" on the run page for now (owner).

### 6. API amendments — **Decided**
1. **`GET /runs?project=&network=&limit=&offset=`,** newest first, answering the usual page shape `{items, total, limit, offset}`. This changes the response from a plain array. No frontend code calls it today; check the Python SDK and notebooks.
2. **Timestamps on `Run`:** `submitted_at`, `started_at` and `finished_at`. `finished_at` is stamped on failure too, and `started_at` is recorded when the worker marks the run running.
3. **`failure_reason` on `Run`,** beside `error`: the stored category (`infeasible`, `solver_not_provisioned`, `solver_error`, …).
4. **`objective` and `solve_seconds` on `Run`,** from the output version's metadata; both are null until success.

Not in this epic: cancel, solver options or a time limit, solver log capture, a distinct problem slug for a failed run's results (today `run-unfinished`), and the stale project name in `Run.network` after a rename (a note).

**Decided:** 1–4 as set out, by @jdunkerley (design session, 2026-10-07).

## Changes by package

- **`contracts/openapi/core-api.yaml`:** the `GET /runs` query parameters and page shape; the new `Run` fields.
- **`backend/libs/tz_ps_runner` and the run store** (`sqlite_run_store.py`, `_sqlite_schema.py`, plus a migration if the store needs one):
  - stamp `started_at` when the worker marks a run running, and `finished_at` on every terminal outcome;
  - list runs by network with paging.
- **`backend/libs/tz_ps_http`:** the routes and schemas, mapping `failure_reason`, the objective and the solve time onto `Run`.
- **`frontend/src/features/networks`:** the Run / Save and run… action, the latest-run pill, polling, the finish toast, and invalidation of the network, versions, component lists and series index when a run lands.
- **`frontend/src/features/runs` (new):** the run page (header, Log tab, Results tab) and the download.
- **`frontend/src/features/components`:** the grid reads a given `version` read-only, with output columns shown, so it can be reused on the Results tab.
- **`frontend/src/routes/_shell/runs/$id.tsx`.**

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| `GET /runs` filters by project and network, pages newest first, and counts `total` | HTTP BDD scenarios; contract conformance |
| A run carries `submitted_at`, `started_at` and `finished_at` (finished on failure too), `failure_reason`, `objective` and `solve_seconds` | HTTP scenarios driving success, an infeasible network, and a missing solver |
| With a draft, **Save and run…** saves the version, then posts the run for the new version | Route test asserting the batch, then the run, that msw received |
| The network page shows the latest run's status, polls while it is running, and stops when it finishes | Route test with a run moving from `queued` to `running` to `succeeded` |
| A finished run invalidates the network, its versions and components, and toasts | Route test |
| The run page's Log tab shows the timeline, and a failure's reason and error verbatim | Route test |
| The Results tab shows the objective, the solve time and the output version; the grid reads that version with output columns; the download fetches the results | Route test (plus the download's file contents) |
| End to end: run a solve of a small network on a real backend and see its objective | A journey in the #335 suite, once that lands |

Every UI PR embeds light and dark screenshots at 1440×860 on `pr-assets`.

## Sub-issues

1. #620
2. #621
3. #622
4. #623
