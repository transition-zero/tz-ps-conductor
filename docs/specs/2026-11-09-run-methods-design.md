# Run methods

The design of epic #1694.

## Goal and scope

A run picks a **method** that the network's framework declares, each with its own options
and help, and each run writes a new version of the network.

| Framework | Method | Needs | The new version holds | Objective |
| --- | --- | --- | --- | --- |
| PyPSA | `optimize` (today's run) | nothing | results | yes |
| PyPSA | `pf` (non-linear power flow, `n.pf`) | set-points | power-flow results | none |
| PyPSA | `fix_optimal_capacities` | a version with results | changed inputs, no results | none |
| PyPSA | `fix_optimal_dispatch` | a version with results | changed inputs, no results | none |
| Calliope | `plan` (today's run) | nothing | results | yes (total cost) |
| Calliope | `fix_optimal_capacities` (ours: `X_min = X_max = result`) | a version with results | changed inputs, no results | none |
| Calliope | `operate` (rolling horizon) | fixed capacities, no cyclic storage | dispatch results | yes (operating cost) |

The Run dialog is modelled on the composer-designs prototype's Solve dialog: one column,
440 px, **Method** on top with a help button, then that method's options. Mockups covered:
optimize with the Method help open, pf, fix capacities, a fix method refused on an unsolved
version, Calliope operate refused, and the run page of a method with no objective.

### Settled with the owner on 2026-11-09

- **Methods are their own list in the framework,** each with its description,
  preconditions, options and what it writes; not one more flat solve option.
- **HiGHS's `method` solve option is labelled "Algorithm"** in the UI.
- **Each help button shows our own short description** of the method or option, not the
  framework's documentation.
- **Each method is its own run.** No combined "fix, then optimise": the user fixes the
  capacities, then runs `optimize` or `pf` on the new version as they need.
  **Amended on 2026-12-08 by epic #3235** (`2026-12-08-fix-after-solve-design.md`): a solve
  may fix its own optima once it succeeds, in the same run, and writes one version holding
  its results and the inputs it changed. The standalone fix methods stay in the API and
  leave the Method list.
- **A `pf` run in which some timesteps do not converge finishes with a warning,** and its
  page says which timesteps did not converge.
- **Calliope offers `plan`, `fix_optimal_capacities` and `operate`.** Calliope 0.7.0 has
  no power flow and nothing to fix a dispatch from, so no `pf` or `fix_optimal_dispatch`.

### Out of scope

- Calliope SPORES: one run returns several solutions, each a version, and every one after
  the baseline has a non-cost objective. A follow-up epic.
- PyPSA's other methods parked in #1413 (rolling horizon, security-constrained, MGA,
  iterative transmission expansion).
- Chaining methods in one run, and the workflow `solve` step taking a method (decision 9).

## Why this is not trivial

Line references are to `origin/main` at 3a56d8e27. `libs/` means
`backend/libs/<pkg>/src/<pkg>/`.

- **The publish path keeps only outputs.** `build_solved_document` takes only the solved
  document's output parameters (`tz_ps_datawarehouse/adapters/outbound/_solved_document.py:37-43`),
  and `update`'s `SolveResult` is "the parent carrying that handover's outputs"
  (`warehouse.py:485-491`). A fix method's changed inputs would be dropped silently.
- **Every succeeded run is a results run today:** the version title is `results of run …`
  (`tz_ps_runner/worker.py:185`), `RESULTS_RUN_ID` is written on every successful handover
  (`worker.py:541`), `Run.finished_at` "means the results are readable"
  (`tz_ps_models/run.py:94-97`), and the frontend's `solvedFrom` and "View results" take any
  succeeded run (`frontend/src/features/runs/solved.ts:6-16`, `networks/latest-run.tsx:90-104`).
- **The measures backfill takes every succeeded run** (`src/tz_ps_composer/measures_backfill.py:118-121,172-176`).
- **The repeated-run check (#1661) assumes a run's output has its input's inputs,** and
  matches on `solve_params` only (`frontend/src/features/runs/repeated-run.ts:33-56,74-106`).
- **HiGHS's option is already `method` on the wire** (`tz_ps_pypsa/solve_options.py:8,94-99`),
  stored in `runs.solve_params_json` (`sqlite/_schema.py:48`, `postgresql/_schema.py:304`).
- **A run only succeeds or fails:** `Outcome` has no warning (`tz_ps_models/job.py:60-90`),
  `RunStatus` is queued/running/succeeded/failed/cancelled (`tz_ps_http/schemas.py:113-118`),
  and 23 non-test frontend checks read `"succeeded"`.
- **The PyPSA solver needs an objective and calls `optimize` only:** `_get_objective` raises
  without one (`tz_ps_solver_pypsa/solve.py:131-138`), `SolveMeasurements.objective` is
  required (`statics.py:76-77`), `_optimize` calls `optimize` (`solve.py:151-172`).
- **Calliope runs base mode only:** the registry pins `mode` to `["base"]`
  (`ci_scripts/generate_calliope_registry.py:77-78`), import forces it
  (`tz_ps_calliope/import_network.py:276-277`), the reader refuses others
  (`tz_ps_reader_calliope/_representable.py:46-48`), export reads it from the stored
  setting (`export.py:69,103-104`), and operate's comma-joined termination (`"optimal,optimal"`)
  maps to `SOLVER_ERROR` today (`tz_ps_solver_calliope/termination.py:21-27`).
- **The registry already declares pf's outputs** (Bus `p, q, v_mag_pu, v_ang`; Line and
  Transformer `p0, q0, p1, q1`; Generator, Load, StorageUnit and Store `p, q`;
  `tz_ps_pypsa/registry/pypsa.gen.json`), and `build_solved_network` reads back any declared
  output (`tz_ps_solver_pypsa/statics.py:86-166`).

## Decisions

### 1. Where methods sit in the contract, and how a run names its method — **Decided**

The list itself is decided (methods are their own list). Where it is read:

- **Option A: add `methods` to `GET …/frameworks/{f}/solve-options`.** No new route, but that
  body is "the options … in `solve_params`" (`routes.py:2619-2645`) and the generated
  client's type changes shape.
- **Option B: a new `GET …/frameworks/{f}/methods`.** Each item: `name`, `label`,
  `description` (opt-in, `?descriptions=true`), `preconditions`, `writes`, `has_objective`,
  `options[]`. ETag `Framework.revision` plus the options builder's revision through
  `_respond_unless_unchanged` (`routes.py:2641-2643`, `framework.py:178-189`). `solve-options`
  stays as the default method's options.
- **Option C: a field on the framework read.** That read is cached on `Framework.revision`
  alone; machine-narrowed options would break its ETag rule.

How a run names it: **(i)** a new `method` field on `RunCreate` beside `solve_params`
(`schemas.py:767-770`), or **(ii)** a key inside `solve_params`, which clashes with HiGHS's
`method`.

**Recommendation:** B with (i). An absent `method` is the framework's `default_method`
(`optimize`, `plan`). `method` is carried on `RunRequest`, `Run` and the HTTP `Run`
(`run_store.py:34-42`, `run.py:86-103`, `schemas.py:773-785`), with a non-null column and a
default (SQLite revision 0017, PostgreSQL 0007), joins the idempotency comparison, and rides
`SolveRequest` (`ports/solver.py:88-151`). The worker reads it from the run it already reads
(`worker.py:360`), so `SolveTask` and `solve_durably` keep their signature and
`APPLICATION_VERSION` (`"13"`, `runtime.py:77`) needs no bump.


**Decided:** B with (i): a new `GET …/frameworks/{f}/methods`, and `method` as its own field on the run, by the owner (https://github.com/transition-zero/tz-ps-composer/issues/1694#issuecomment-6750490455).

### 2. How preconditions are declared and checked — **Decided**

- **Option A: data only,** a `MethodPrecondition` StrEnum (`has_results`, `fixed_capacities`,
  `no_cyclic_storage`). The UI can mirror it; the server still needs code per kind.
- **Option B: code only,** `Framework.list_method_problems(method, model)`, like
  `list_network_problems` (`framework.py:209`). The UI cannot know the reasons before it submits.
- **Option C: both, plus a per-network read.** Data declares the kinds; framework code checks
  them on a model loaded without series, as `create_run` already loads (`routes.py:3118`). A new
  `GET …/networks/{name}/methods` answers `{is_available, reason, detail}` per method, in the
  Capabilities shape.

**Recommendation:** C. `Network.solve` raises a typed `MethodNotApplicableError`, mapped to
409 `method-not-applicable` with a reason slug; the solver checks again and fails the run
with `FailureReason.INVALID` (`job.py:27`), because on `NON_VERSIONED` the stored version can
change after submit. `has_results` reads `Network.has_results()` (`network.py:361-372`).
Time clustering is already refused at import (`_representable.py:30,38-44`).


**Decided:** C: data, a server check (409 `method-not-applicable`) and the solver's re-check, with a per-network read, by the owner (https://github.com/transition-zero/tz-ps-composer/issues/1694#issuecomment-6750490455).

### 3. A run with no objective — **Decided**

- **Option A: the method declares `has_objective`.** pf and the fix methods write no
  `OBJECTIVE` or `SOLVE_TIME`; `RunMeasurements` already allows `None` (`run.py:106-117`);
  the UI says "Objective: none for this method".
- **Option B: write `OBJECTIVE: NaN`.** Reads as a failed number (`run.py:120-126`).

The measures backfill runs **(i)** only for methods that write results, or **(ii)** for all.
A comparison **(a)** answers a fix run's measures as gaps, or **(b)** refuses it
(`tz_ps_http/comparisons.py:46-82`).

**Recommendation:** A, backfill (i) (pf gets measures, since statistics read the `p` it
writes; fix runs none), comparison (a) with the UI leaving fix runs out of its picker. The
runs listing gains a Method column (`runs-page.tsx:115-118`), and status, card and toast text
become method-aware (`run-status.tsx:44-47`, `run-cards.tsx:73-86`, `latest-run.tsx:174-179`).


**Decided:** A, with backfill (i) and comparison (a), by the owner (https://github.com/transition-zero/tz-ps-composer/issues/1694#issuecomment-6750490455).

### 4. How a fix method writes changed inputs — **Decided**

- **Option A: a new `VersionContent` form, `InputsChange(authored_by, handover)`,** written in
  the publish step: the handover's inputs with no outputs, copied parquet to parquet, so no
  value becomes a Python object (backend/CLAUDE.md, Handover). That matters for
  `fix_optimal_dispatch`, which writes a `p_set` series for every component.
- **Option B: a `NetworkModel` save in the API process.** Not durable, and breaks the memory rule.
- **Option C: reuse `StepSave`** (`warehouse.py:106-112`). Its author is a workflow step, not a run.

**Recommendation:** A. `authoring_run_id` is set (so `?solved=true` lists it: "solved is
authorship", `warehouse.py:239-262`); no `RESULTS_RUN_ID`, so `results_run_id` is null
(`routes.py:1559-1561`); status `NOT_RUN` (`types.py:104-109`); a title per method ("capacities
fixed by run …") in place of `worker.py:185`; a results read of a fix run raises a new
`RunWroteNoResultsError` under `RunHasNoResultsError` (`tz_ps_runner/errors.py:13-27`). The
PyPSA input handover already carries the stored outputs (`solve.py:121-128`), so `p_nom_opt`
and `p` reach `fix_optimal_*`.


**Decided:** A: a new `InputsChange` write in the publish step, by the owner (https://github.com/transition-zero/tz-ps-composer/issues/1694#issuecomment-6750490455).

### 5. Where pf's non-convergence is recorded, and how the warning reaches a run — **Decided**

The warning itself is decided. Where its detail lives:

- **Option A: metadata keys** `pf_not_converged` (timestep labels) and `pf_max_error`, read
  by the existing `_find_measurements` path (`worker.py:572-596`).
- **Option B: a new `RunValueKind.CONVERGENCE`** with a row per sub-network and timestep
  (`run_values.py:55-64`). Exact, but a run-values contract change, kept only where run values
  are (not PostgreSQL yet).

How the warning reaches the run: **(i)** status stays `succeeded` and `Run`, `Outcome` and
the run record gain `warnings: [{type, detail}]`, as imports already do
(`network_import.py:96`); or **(ii)** a new `RunStatus`, which changes 23 frontend checks.

**Recommendation:** A with (i). The solver writes the keys; `record_outcome` stores a
`pf-not-converged` warning; every timestep failing is `SolveError(SOLVER_ERROR)`.


**Decided:** A with (i): metadata keys, and `warnings` on a succeeded run, by the owner (https://github.com/transition-zero/tz-ps-composer/issues/1694#issuecomment-6750490455).

### 6. Calliope's mode as the run's method — **Decided**

- **Option A: the method overrides at export.** The run's mode goes to `build_math_export`
  and `init.mode` (`export.py:69,103-104`); the stored `mode` stays base-only, and the import
  and reader refusals stay.
- **Option B: widen the stored `mode` setting.** Contradicts "the method is a run's choice",
  and needs a registry regeneration.

**Recommendation:** A. Operate's `window` and `horizon` pass `ACCEPTED_PARAMETERS`
(`tz_ps_calliope/solve_options.py:16`). `fixed_capacities` checks
`flow_cap/storage_cap/source_cap/area_use(/purchased_units)` `_min == _max` on every tech-node;
`no_cyclic_storage` reads the `cyclic_storage` lookup; `termination.py` splits on `,` (all
optimal is success). Also open inside A: is one non-optimal window a failure or a warning?
The builder confirms where Calliope 0.7.0 reads operate's settings and what
`results[objective]` holds in operate.


**Decided:** A, and one non-optimal operate window fails the run, by the owner (https://github.com/transition-zero/tz-ps-composer/issues/1694#issuecomment-6750490455).

### 7. The repeated-run check with methods — **Decided**

- **Option A: compare `(method, that method's effective params)`,** stop the chain of runs at
  a run whose method writes inputs (`repeated-run.ts:33-56`), and guard the fix methods the
  same way, since a repeat writes the same version.
- **Option B: guard only methods with an objective.**

**Recommendation:** A, with `effectiveParams` taking the method's options
(`repeated-run.ts:74-87`, `run-network.tsx:133-136,267-286`).


**Decided:** A: compare the method and its options; fix methods guarded too, by the owner (https://github.com/transition-zero/tz-ps-composer/issues/1694#issuecomment-6750490455).

### 8. HiGHS's `method` on the wire, now labelled "Algorithm" — **Decided**

The label is decided. The wire key:

- **Option A: keep the key `method`, label it in the UI** (`solve-options.ts:53-56` builds labels
  from names today). Stored runs, idempotency and workflow modules are untouched; the two
  `method`s never meet, as the run-level one sits outside `solve_params`.
- **Option B: rename the key to `algorithm`.** A migration of every stored `solve_params_json`,
  and old runs stop matching in the repeated-run check.
- **Option C: A plus an optional server `label` on `SolveOption`** (`schemas.py:702-703`).

**Recommendation:** A. The description becomes "The HiGHS algorithm…"
(`tz_ps_pypsa/solve_options.py:52-55`), and the run page and `ResultsOfRun` show the label too
(`run-page.tsx:277,318`, `results-of-run.tsx:9`).


**Decided:** **B: rename the key to `algorithm`**, migrating every stored run's `solve_params` (SQLite and PostgreSQL), with the repeated-run check, contract and SDK following. Needs decision for the builder: whether the API accepts the old key for a time, by the owner (https://github.com/transition-zero/tz-ps-composer/issues/1694#issuecomment-6750490455).

### 9. The Python API and the workflow step — **Decided**

- **Option A: `Network.solve(*, method=None, params=…)`** (`network.py:1147-1175`). `solve` is
  a domain verb.
- **Option B: a call per method, e.g. `fix_optimal_capacities()`.** `fix` is not in the verb
  table, so it needs a row (backend/CLAUDE.md, Adding a verb).

The workflow `solve` step (`tz_ps_workflow/steps.py:147-181`): **(i)** takes a `method` (step
version 2; its `SolveResult.objective` is already optional, `steps.py:79-85`), or **(ii)** stays
on the default method, with a follow-up issue.

**Recommendation:** A with (ii).


**Decided:** A with (ii): `Network.solve(method=…)`; the workflow step later, by the owner (https://github.com/transition-zero/tz-ps-composer/issues/1694#issuecomment-6750490455).
## Changes by package

- `tz_ps_models`: `RunMethod` (name, label, description, preconditions, writes,
  has_objective, options); `Framework.methods` and `default_method`, joining `revision`;
  `Run.method`, `Run.warnings`, `Outcome.warnings`; `MethodNotApplicableError`.
- `tz_ps_ports`: `SolveRequest.method` and its record; the options builder narrows each
  method's options.
- `tz_ps_datawarehouse`: `RunRequest.method`; run-store columns and both migrations; the
  `InputsChange` content form on every adapter and the async forms.
- `tz_ps_runner`: publish by the method's `writes`; titles per method;
  `RunWroteNoResultsError`; warnings from metadata.
- `tz_ps_pypsa`, `tz_ps_solver_pypsa`: declare 4 methods; dispatch to `optimize`, `pf`,
  `fix_optimal_*`; pf metadata keys.
- `tz_ps_calliope`, `tz_ps_solver_calliope`: 3 methods; mode at export; operate's options;
  precondition checks; per-window termination; `fix_optimal_capacities`.
- `src/tz_ps_composer`: `Network.solve(method=)`; the precondition check; the backfill filter.
- `tz_ps_http`: `GET …/frameworks/{f}/methods`, `GET …/networks/{name}/methods`;
  `RunCreate.method`; `Run.method` and `warnings`; problem `method-not-applicable`; 409 for a
  fix run's results.
- `contracts/openapi/core-api.yaml`, then `make -C frontend-sdk api`.
- `frontend`: Method select and method options in `run-network.tsx`; "Algorithm"; method-aware
  `repeatedRun`, `solvedFrom`, `RunLink`, status and toast text; a Method column; pf's
  convergence on the run page.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Methods are listed with options and opt-in descriptions; the ETag moves with them | BDD HTTP `frameworks_methods.feature` |
| `POST …/runs` without `method` runs the default method; `method` is echoed on the run | BDD HTTP `runs.feature` |
| A fix method on an unsolved version answers 409 `method-not-applicable`, reason `has_results` | BDD HTTP |
| `fix_optimal_capacities` writes a version whose `p_nom` is the parent's `p_nom_opt`, with no results, `results_run_id` null and status `not_run` | Python API, `Network.solve(method=…)`, on every warehouse kind |
| `fix_optimal_dispatch` keeps the write's memory bound | a `test_warehouse_memory.py`-style child process |
| pf writes `v_mag_pu` and `v_ang`; a partial non-convergence succeeds with a `pf-not-converged` warning listing its timesteps | Python API, and BDD HTTP run read |
| Operate is refused with cyclic storage or free capacities; operate after a fix succeeds with an operating-cost objective | Python API (Calliope) |
| The backfill skips fix runs | Python API, `write_missing_measures` |
| A results read of a fix run answers 409 | BDD HTTP |
| The dialog shows Method on top with that method's options; a fix method is refused with a reason; HiGHS reads "Algorithm" | frontend screen test, `run-network.test.tsx` |
| A repeat of (method, options) is flagged, and the chain stops at a fix version | frontend screen test |
| The run page says "Objective: none for this method" and shows pf's convergence | frontend screen test, `run-page.test.tsx` |

## Sub-issues

1. #1702 Spec and contract for run methods
2. #1703 Preconditions and refusal
3. #1704 Runs that change inputs
4. #1705 PyPSA `fix_optimal_capacities` and `fix_optimal_dispatch`
5. #1706 PyPSA `pf`, with warnings on a run
6. #1707 Calliope `fix_optimal_capacities` and `operate`
7. #1708 Run dialog: Method, its options, and "Algorithm"
8. #1709 Run page and listings for every method
