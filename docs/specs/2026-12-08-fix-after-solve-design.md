# Fix ticks on a solve

The design of epic #3235. Each numbered decision this spec cites is one recorded under
Decisions on [epic #3235](https://github.com/transition-zero/tz-ps-conductor/issues/3235).

## Goal and scope

The product owner asked for "fix optimal capacities" and "fix optimal dispatch" to be tick
boxes, not runs of their own. Today they take a second run and a second version: Optimise
→ v2 (results), Fix → v3 (inputs), then the next solve on v3
(`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/methods.py:15-58`).

With this epic:

- PyPSA's **Optimise** has two tick boxes, *Fix optimal capacities* and *Fix
  optimal dispatch*. Either or both may be ticked. Once the optimise succeeds, the same
  solver process runs PyPSA's `n.optimize.fix_optimal_capacities()` and
  `fix_optimal_dispatch()`.
- Calliope's **Plan** has *Fix optimal capacities*, which leaves a version ready to
  Operate.
- **One run writes one version** holding the results and the changed inputs, as PyPSA's
  network looks after the calls.
- **Power flow has no tick.** Optimise with *Fix optimal dispatch* leaves a version
  ready for Power flow.
- **The standalone fix methods leave the Method list.** They stay in the API for the
  Python API, MCP and the labels of old runs.
- **Optimise warns on a version that holds dispatch set points,** and still runs. PyPSA 1.4
  keeps a non-NaN `p_set` of an active asset in an optimise
  (`pypsa/optimization/optimize.py:860-866`, `pypsa/optimization/constraints.py:2038-2063`).
  After a dispatch fix every set point is held, so the run pins the whole dispatch. A single
  must-run set point pins only that asset. This trap exists today after a standalone
  dispatch fix.

This reverses "Each method is its own run" in
`docs/specs/2026-11-09-run-methods-design.md:32-33`. Rung 1 amends that spec.

**Out of scope:**

- A tick on Power flow, including PyPSA's `optimize_and_run_non_linear_powerflow`.
- Removing the standalone fix methods from the API.
- Fixing before a solve, from results a version already holds.

## Why this is not trivial

`pypsa/` means `backend/.venv/lib/python3.13/site-packages/pypsa/` (PyPSA 1.4.0).

- **A results version keeps only the solve's output constants.**
  - `build_solved_document` takes `_list_outputs_the_parent_can_hold` alone, "an input
    written here would become the network's own"
    (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/_solved_document.py:52-71`).
  - Series are not filtered between inputs and outputs. Every incoming series for a
    component the parent holds replaces the parent's, input or output
    (`_series_codec.py:1092-1100`; PostgreSQL `postgresql/_changes.py:619-644,687`).
  - So today a fixed `p_set` series would land as an input while a fixed `p_nom` was
    dropped.
- **The solvers write outputs only.**
  - PyPSA: `build_solved_network` reads back output attributes
    (`backend/libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/statics.py:38-46,80-115`).
  - Calliope: `placement.py:76-79`.
  - The standalone fix diffs the inputs it changed. Those helpers are pure and can be
    reused after `optimize` (`tz_ps_solver_pypsa/_fix_methods.py:52-57,72-138`).
- **Calliope's fix reads the results stored in the input document,** not those of the
  solve that just ran (`tz_ps_solver_calliope/_fix_capacities.py:41,62-77`). A plan on a
  version that already holds results would fix the previous run's optima.
- **Calliope passes every unclaimed parameter to `Model.solve`.**
  - The filter is `tz_ps_solver_calliope/parameters.py:50-61`.
  - Operate's options spread Plan's, so a new Plan option reaches Operate too
    (`tz_ps_calliope/solve_options.py:95-97`).
  - PyPSA reads only the names it declares, so its new options stay back with no change
    (`tz_ps_solver_pypsa/_optimize_call.py:41-60,95-121`).
- **The frontend's repeated-run check walks back through every results run**
  (`frontend/src/features/runs/utils.ts:492-526`). It stops only at a method whose
  `writes === "inputs"`. A ticked Optimise changed its inputs, so a plain Optimise on its
  version would be flagged "already solved".
- **Hiding a method cannot drop it from `/methods`.**
  - `useRunMethod` finds any run's method in that list for its label, `has_objective` and
    next step (`frontend/src/features/runs/use-run-method.ts:6-16`,
    `frontend/src/features/solve/run-outcome.tsx:85-141`).
  - The form opens on the last run's method, falling back to `methods[0]`
    (`solve-form.tsx:462-468`).
  - The server's default method is `methods[0]` (`tz_ps_models/framework.py:174-189`).
- **The per-network methods read has no room for a warning.** `reason` is "null when the
  method can run" (`contracts/openapi/core-api.yaml:3718-3726`;
  `backend/libs/tz_ps_http/src/tz_ps_http/routes.py:4769-4805`). Its checks read a model
  loaded without series values (`tz_ps_models/framework.py:203-208`).
- **A boolean option with a default is drawn as a switch,** not a tick box
  (`frontend/src/features/runs/utils.ts:168-171`). Anything not in `TOP_OPTIONS` falls under
  Advanced (`utils.ts:186-200`), unless the method has at most six options and none of them
  is in `TOP_OPTIONS`; then every option is shown and there is no Advanced.
- **The order of measures matters.** `installed_capacity` and `optimal_capacity`
  (`tz_ps_solver_pypsa/_measures.py:63-71`) read differently before and after a capacity
  fix. The backfill computes measures from the stored version, which holds the fixed
  inputs (`backend/src/tz_ps_conductor/measures_backfill.py:208-226`).
- **The same publish serves workflows.** A solve step into a handover target uses
  `write_solved_network` (`tz_ps_runner/worker.py:552-569`). A workflow run's per-framework
  `solve_params` merge into every solve step
  (`tz_ps_workflow/_run_solve_params.py:15-31`).

## Changes by package

- `docs/specs/`: this design, and an amendment to
  `2026-11-09-run-methods-design.md:32-33`.
- `tz_ps_models`:
  - `SolveOption.writes_inputs` (decision 8);
  - `RunMethod.is_offered` (decision 9);
  - the method-warning model (decision 13);
  - the framework hook for warnings.
- `tz_ps_datawarehouse`: the `SolveResult` flag and the combined document builder, on the
  JSON, git and PostgreSQL warehouses and `SolvedNetworkWriter` (decision 7).
- `tz_ps_runner`: `worker.py` sets the flag and the title from the solver's applied-fixes
  record (decision 18), for a stored version and for a handover target. The title names
  the fixes (decision 15); a handover target has none.
- `tz_ps_pypsa`: the two options on Optimise in an *After the solve* group, slug
  `after-solve`, as booleans defaulting to false, and `is_offered=False` on the fix
  methods.
- `tz_ps_solver_pypsa`: the applied-fixes record (decision 18); a Process's `p_set` from its
  solved `p` (decision 17); the diff helpers from `_fix_methods.py` shared, and the fix run
  after `optimize`, with measures after it (decision 12).
- `tz_ps_calliope`:
  - the option on Plan only, in the `after-solve` group as a boolean defaulting to false,
    `is_offered=False` on its fix method, and Operate's options kept free of it;
  - the `capacities-not-fixed` run warning, read from the metadata key
    `capacities_not_fixed` (decision 14);
  - the export leaves out an output series as it leaves out an output constant, so Operate
    runs on a version that holds a plan's results;
  - a capacity's bound held on its Node or the Global counts, so Operate's check sees a
    fix written there, and an infinite area input counts as absent, as Calliope reads it;
  - a capacity counts as fixed only when every spelling of its bounds that applies agrees,
    since Calliope applies one of several by the order it reads them.
- `tz_ps_solver_calliope`:
  - the fix taking this plan's optima as solved, before Calliope's zero threshold;
  - one value for each capacity, its minimum and maximum alike: the larger of the optimum
    and any bound the version holds within rounding of it, and the largest of those one
    bound must hold, so no capacity falls below what the plan solved; a bound already
    taking that value, its default included, is left out, so a plan on fixed capacities
    records no fix, in the tick and the fix method alike;
  - each bound written at the level the network holds it: on the Global or a Node when
    one value there holds every optimum beneath it, each Node spelt as it holds the bound,
    or by its own optima where it holds none;
  - rounding is 1e-6 relative or 1e-6 absolute, and a group one bound holds is judged
    once on its least and greatest values;
  - a capacity it cannot bound becomes the warning, with no bound written: a bound held on
    the Global or a Node that one value cannot hold, a transmission tech whose optima
    differ by node (a Tech input may not name `nodes`), a tech bought in integer units,
    whose bounds Calliope scales by the units bought, under the milp maths a capacity
    whose own family holds a finite capacity per unit, beside which that maths refuses a
    bound, a finite area bound on a Node or the Global over a tech with no area, or on a
    line's Tech over an end with no area, which the bound would give one, and a bound held
    on the Global or a Node under more than one spelling;
  - the two ends of a line's flow capacity, whose optima are equal within rounding, settled
    at one value even where each end's Node holds its own bound, as Calliope's symmetric
    transmission needs;
  - the new option kept out of `Model.solve` (`parameters.py:50-61`).
- `tz_ps_http` and `contracts/`:
  - `writes_inputs` and `is_offered` in the schemas;
  - `warnings` on `NetworkMethod`;
  - MCP's `writes` description;
  - the generated SDK refreshed.
- `tz_ps_conductor`: `Network.list_method_availability` adds warnings.
- `tz_ps_workflow`: run-wide defaults refuse a `writes_inputs` option (decision 16).
- `frontend/`:
  - the picker and the default filtered by `is_offered`;
  - the *After the solve* tick boxes: the boolean options of the group whose slug is
    `after-solve`, matched by slug as `TOP_OPTIONS` matches names;
  - the repeat chain stopped at a ticked run;
  - the warning under Method;
  - the run card, outcome and catalogue wording.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A ticked capacities fix writes one version whose `p_nom` is the run's `p_nom_opt`, `p_nom_extendable` false, with results and `results_run_id` set | Python API `Network.solve(params=…)`, every warehouse kind, beside `backend/tests/test_pypsa_fix_methods.py` |
| A ticked dispatch fix writes `p_set` from `p` (`p0` for Link) beside the results; Power flow on it runs | Python API, then `solve(method="pf")` |
| A dispatch fix sets a Process's `p_set` to its solved activity `p`, and Power flow on it reproduces the optimise's port flows with `rate0 = -2` | Python API, `solve(method="pf")` |
| A tick that fixes nothing, or a skipped Calliope fix, writes no inputs and reads as not fixed | Python API, both frameworks |
| The next Optimise after a ticked run opens with the ticks clear | frontend screen test |
| A dispatch fix keeps the write's memory bound | child-process test, as for the standalone fix |
| An unticked Optimise writes exactly what it writes today | the existing warehouse output tests stay green |
| A Calliope Plan with the tick writes `*_min = *_max` from this run's optima, even on a version holding an earlier run's results; Operate then runs | Python API (Calliope), beside `backend/tests/test_calliope_fix_and_operate.py` |
| The option never reaches HiGHS or `Model.solve`, and Operate does not offer it | solver tests; `GET /frameworks/Calliope/methods` |
| A workflow solve step with the tick writes the fixed inputs into its target; run-wide defaults refuse it | workflow step test; run submission 422 |
| `GET /frameworks/{f}/methods` marks the fix methods not offered; options carry `writes_inputs` | BDD HTTP, `backend/tests/features/frameworks_methods.feature` |
| `GET …/networks/{name}/methods` warns `dispatch_fixed` on Optimise for a version holding a Generator `p_set`, and not for Load alone | BDD HTTP |
| The Method list leaves out the fix methods, and the form never opens on one | frontend screen test, `solve-form.test.tsx` |
| The ticks show under *After the solve*; a repeat check does not walk through a ticked run | frontend screen test |
| A run card and outcome name the fixed inputs | frontend screen test |
