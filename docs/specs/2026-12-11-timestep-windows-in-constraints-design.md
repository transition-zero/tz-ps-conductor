# Timestep windows in custom constraints

The decisions, with their options and answers, are on epic #3445.

File and line references are to `main` at `a10b18fbc`. Paths under `backend/libs/` are
written from the package name, so `tz_ps_expressions/_checks.py` is
`backend/libs/tz_ps_expressions/src/tz_ps_expressions/_checks.py`.

## Goal and scope

A custom constraint can sum over a window of timesteps:

- a sum for each calendar period: each day or each month;
- a rolling sum over a fixed count of timesteps.

The spelling, by decision 1, is:

```
sum(Generator["gas"].p, over=day) <= 1600
sum(Generator["gas"].p, over=rolling(24)) <= 1600
```

The example in #3445 must solve to an objective of 120,000 with no extra components, for
each day and for a rolling window, through the Python API, the HTTP API and the app.

**Left out:**

- New variables in a constraint. PyPSA's line-loading-limits example needs one as well as a
  window, so this design does not make that example work.
- A constraint that holds only in part of the horizon, such as winter only.
- Windows over investment periods (#2561).
- `over=week` and `over=year` (decision 6).
- A window in a derived value (decision 8).
- Calliope, which refuses a window (decision 11).

## Why this is not trivial

- **Four places fix the two values of `over`.** The grammar takes a name only
  (`contracts/grammar/Expression.g4:19`), so `over=rolling(24)` does not parse. The Python
  checker accepts `components` and `time` (`tz_ps_expressions/_checks.py:278-279`), and so
  does the TypeScript checker (`frontend-sdk/src/expressions/check.ts:397`). The PyPSA
  compiler reads the collapsed dimensions from a table of the same two values
  (`tz_ps_solver_pypsa/_constraint_cells.py:62-66`).
- **The tree and the shape cannot hold a window.** `Call.over` is `str | None`
  (`tz_ps_expressions/_tree.py:78`). `Shape` holds `has_components` and `has_time`
  (`tz_ps_expressions/_checks.py:59-61`, `frontend-sdk/src/expressions/check.ts:46-49`), so
  a checker cannot tell a side with one row for each day from a side with one row for each
  timestep. Two sides combine by OR of their shapes
  (`tz_ps_expressions/_checks.py:248-251`), so a daily side and an hourly side would align
  today without a refusal.
- **The checker does not know the timesteps.** `_checks.py` reads no timestep label, and
  `ExpressionLookup`, the protocol through which it reads a network, has no method for the
  labels (`tz_ps_models/expressions.py:228-268`). So it cannot refuse `over=day` for labels
  that are not dates. The TypeScript checker leaves to
  the server what only the server knows (`frontend-sdk/src/expressions/check.ts:190-194`).
- **A timestep label is an opaque string.** A network stores labels in source order and
  never sorts them (`tz_ps_models/network.py:253-259`). The solver test fixture uses `t0`,
  `t1`, `t2` (`tz_ps_testing/three_node.py:8`). Two places already read dates from labels,
  with different rules: the chart windows (`tz_ps_models/snapshot_windows.py:96-123`, with
  a twin in `frontend/src/components/chart/time.ts`) and the workflow's year steps
  (`tz_ps_workflow/_year_steps.py:24-28`).
- **A rolling sum keeps partial windows in linopy.** A window of 3 over 6 timesteps gives
  rows with 1, 2, 3, 3, 3, 3 terms, and each row carries the label of its last timestep
  (run on linopy 0.9.1). A `<=` limit is not harmed. A `>=` limit is: the example with
  `>= 240` on oil over a rolling 24 timesteps is infeasible with the partial rows and
  solves to 100,800 without them (run on PyPSA 1.4.0).
- **Run values hold one row for each timestep, and a total.** A row takes its
  `timestep_index` from its own snapshot (`tz_ps_solver_pypsa/_constraint_values.py:81-85`).
  The total is the plain sum of the rows (`:101-110`). The sum is the horizon's value for
  calendar windows, and it counts each timestep several times for rolling windows.
- **Readers align values to every timestep.** The warehouse pads each group to the whole
  axis with NULL (`tz_ps_datawarehouse/adapters/outbound/_run_values.py:349-360`). The
  contract says a `CellRow`'s `values` are "Per timestep, aligned to the results'
  `snapshots`" (`contracts/openapi/core-api.yaml:1440-1448`), and `CellValues.dimensions`
  is `components` or `time` (`:1416-1420`). The app skips a NULL cell
  (`frontend/src/features/constraints/constraint-results.ts:129-136`), so a daily
  constraint over two days shows two cells, each named by one timestep.
- **Calliope's helpers do not fit the current compiler.** The compiler emits only
  `sum(..., over=[...])` (`tz_ps_files_calliope/_constraint_maths.py:121-137`).
  Calliope 0.7.0 has `group_datetime` and `sum_next_n`
  (`calliope/backend/helper_functions.py:719`, `:811`). `group_datetime` replaces the
  `timesteps` dimension with one named for the grouper (`:748-749`) and reads that
  dimension from the maths (`:795`), and Calliope's base maths declares no `date` or `month`
  dimension (`calliope/math/base.yaml:1-32`). Conductor stores rows only for a constraint
  whose dimensions are nodes or techs
  (`tz_ps_solver_calliope/_constraint_values.py:42-43`). `sum_next_n` labels a window by
  its first timestep and over-constrains the model unless a `where` limits it (`:840-845`).
  I have not run either helper.
- **Derived values share the grammar and the checker.** They are answered in SQL, which
  reads `over=time` and `over=components` (`tz_ps_expression_sql/_plan.py:233-237`). A
  window that parses for a constraint also parses for a derived value, so something must
  compile it there or refuse it.

### What the prototypes showed

Run outside the repository on PyPSA 1.4.0, linopy 0.9.1 and HiGHS, with the example of
#3445. Each sum is multiplied by the `generators` snapshot weighting.

| Window | Axis | Objective | Dual |
| --- | --- | --- | --- |
| Each day (`groupby`) | 48 hourly timesteps | 120,000 | -60 on day 1 |
| Rolling 24 timesteps | 48 hourly timesteps | 120,000 | -60 on the row whose last timestep is 23:00 on day 1 |
| Each day | 16 timesteps of 3 hours, weighting 3 | 120,000 | -60 on day 1 |
| Rolling 8 timesteps | 16 timesteps of 3 hours, weighting 3 | 120,000 | -60 on the row whose last timestep is 21:00 on day 1 |

## Changes by package

These follow the decisions.

- `contracts/grammar/`: the argument rule in `Expression.g4`, and new cases in `cases.json`.
  `messages.json` changes `over` and the expected text after `over=`, and gains the window
  refusals and warnings. `functions.json` changes the descriptions of `sum`, `mean`, `min`,
  `max` and `count`. Both parsers are regenerated with `make grammar`.
- `tz_ps_expressions`: a window type on `Call`; a window in `Shape`; the alignment and
  derived-value refusals in `_checks.py`.
- `frontend-sdk/src/expressions/`: the same changes in `syntax.ts` and `check.ts`, and the
  values offered by `completion.ts`.
- `frontend/src/features/expressions/`: the values offered after `over=` (`offers.ts`) and
  the editor's help text.
- `tz_ps_models`: a reader of periods from labels that follows the chart windows' rule and
  names the label it refuses; a method for the labels and their weightings on
  `ExpressionLookup` (`expressions.py:228`), added to each implementation.
- `backend/src/tz_ps_conductor/project.py`: `update_timesteps` and `slice_timesteps`
  re-check the constraints.
- `contracts/openapi/core-api.yaml`: the 422 on the relabel and slice endpoints, and the
  new types of warning.
- `frontend`: the slice dialog lists a refusal's `errors[].message`.
- `tz_ps_solver_pypsa`: the window in `_constraint_cells.py` (`_COLLAPSED`, `_build_call`,
  `_build_sum`); the shift and the mask for partial rolling windows; the row's timestep in
  `_constraint_values.py`, and no total row for a rolling window.
- `tz_ps_files_calliope`: the refusal in `_constraint_maths.py`.
- `tz_ps_http`: the description of `totals` in `mcp/result_tools.py`.
- `backend/CLAUDE.md`: one line on what an older app does with a grammar addition.
- Documentation, in sub-issue #3448: `backend/README.md`, and `docs/examples/pypsa/COVERAGE.md` with the
  periodic-operational-limits notebook, which records monthly limits as a gap. `README.md`
  links to a wiki page for the expression language (`README.md:86-87`). The wiki is not in
  this repository, so a person must update it.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| `over=day`, `over=month` and `over=rolling(N)` parse, `over=week` and `over=year` are refused, and each refusal has its message and position | `contracts/grammar/cases.json`, run by `tz_ps_expressions/tests/test_cases.py` and `frontend-sdk/src/expressions/check.test.ts` and `syntax.test.ts` |
| A windowed side is refused against a side for each timestep and against another window | The same cases |
| The #3445 example with a limit for each day solves to 120,000, with a dual of -60 on day 1 and gas of 1,600 and 1,200 | `tz_ps_solver_pypsa/tests/test_custom_constraints.py`, on a network with dated timesteps |
| The same with `rolling(24)`, with a dual of -60 on one row | The same file |
| Both hold on 16 timesteps of 3 hours with a weighting of 3 | The same file |
| A rolling `>=` limit solves, and has N-1 fewer rows than timesteps | The same file |
| A calendar period on labels that are not dates, or that are out of order, is refused with a message that names the label | `backend/tests/features/pypsa_constraint_forms.feature`, on the `t0` fixture |
| A period that the axis cuts gives a warning, and the save succeeds | The same feature |
| A relabel or a slice that breaks a constraint is refused with 422, and one that cuts a period succeeds with a warning | `backend/tests/features/`, through `PUT .../timesteps` and the slice endpoint |
| A calendar window warns once when the weightings in its periods do not match the periods' lengths, and does not warn on an hourly axis, a 3-hourly axis with a weighting of 3, or a day of 23 hours | `backend/tests/features/pypsa_constraint_forms.feature` |
| A rolling constraint stores no total row | `tz_ps_solver_pypsa/tests/test_custom_constraints.py` |
| A solve reports a value, slack, dual and binding for each window through HTTP | `backend/tests/features/pypsa_constraint_solve.feature` |
| A window is refused on Calliope | `tz_ps_files_calliope/tests/test_custom_constraints.py` |
| A window in a derived value is refused by the checker, before the derived-value code reads it | The derived cases in `cases.json`, and a test of `read_derived_value_cells` |
| The app accepts the expression, saves it and shows one cell for each window | A frontend test of the constraints grid, and a manual check against a local server |
