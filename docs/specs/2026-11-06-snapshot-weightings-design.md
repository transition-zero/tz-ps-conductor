# Keep snapshot weightings, show them and solve with them

Owner: @jed72

This epic holds the design. It is the source of the design until the first sub-issue's PR commits it to `docs/specs/`; after that the spec is, and this body links to it.

## Goal and scope

A network keeps the snapshot weightings of its time axis. An import keeps them, the network page shows them, and the PyPSA solve uses them. A network with 3-hour steps then solves as PyPSA solves it, with no hand scaling.

This is gap 1 of the PyPSA capability coverage report (`docs/examples/pypsa/COVERAGE.md`): a silent loss and a wrong answer in 13 of the 40 ported examples. Two examples:

| Example | Composer | PyPSA |
|---|---|---|
| capacity-expansion-planning-single-node | 4.152e9 EUR | 10.218e9 EUR |
| generation-investment-screening-curve | 1,016,000, coal only | 14,706, coal, gas and load shedding |

It is also the full fix of #1025. #1106 added the first step of #1025, an import warning, and the owner decided on 2026-10-23 that keeping, showing and solving with the weightings is a separate epic. This is that epic.

In scope:

- A network-level store of the weightings, versioned with the network, compared, restored and copied with it.
- Networks saved before this epic read as if every weighting were 1, in every network warehouse.
- An API write that replaces the weightings without replacing the time axis.
- The PyPSA file import (current and legacy weighting variables) and the in-process `import_network` keep them.
- The PyPSA solve passes them to PyPSA, so these follow without further code:
  - each operating cost, energy total and emission total counts the weighted hours;
  - `overnight_cost` is annualised over `n.nyears`, the summed objective weightings divided by 8760;
  - `maintenance_duration` and Link `delay`, `delay0` and `delay1` count weighted hours, not snapshots;
  - a CO2 `GlobalConstraint` binds against the weighted emissions.
- Per-snapshot result measures use the weighting PyPSA's statistics use for that measure, so they add up to their totals (decision 6).
- Custom constraints with weightings other than 1: #937.
- The time axis in the UI shows the weightings, sets one value for every snapshot, and sets them from the snapshot spacing.
- The coverage notebooks lose their hand-scaling workaround.

Left out:

- Investment period weightings (`investment_periods_objective`, `investment_periods_years`). Multi-period files are refused today (coverage gap 4).
- `.nc` export, which does not exist yet. The solve's `build_pypsa_network` sets the weightings, so a later export gets them.
- Time-series aggregation that computes weightings (the `time-series-aggregation` example is a workflow).
- Calliope (decision 4). Its reader already keeps `timestep_weights` on `Global`.
- Sienna and GenX mappings. The store is framework-neutral (decision 1), so each can map to it later.
- A cheaper `GET …/snapshot-weightings`. It builds a whole `NetworkWithoutSeriesValues`; a `Project` read from the stored document, as `version_comparison._build_full_weightings` does, would keep it cheap on a large network.

## Why this is not trivial

Line references are on `main` at `cb654fd`, and on PyPSA at `v1.4.0`.

- `NetworkModel` has no place for weightings. It holds `timesteps` as opaque strings and nothing else about the time axis (`backend/libs/tz_ps_models/src/tz_ps_models/network.py:135-245`, `timesteps` at `:230`). A new field has to go through the contract, compare, restore and copy, as `constraints` did in #913.
- There are three network warehouses, and each holds networks saved before this epic:
  - `JsonNetworkWarehouse` and `GitJsonNetworkWarehouse` (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/git_document_store/`);
  - `PostgresqlNetworkWarehouse`, whose schema changes only through Alembic (`…/postgresql/_migrations/versions/`, last `0004_the_workflow_run_store.py`).
- The time-axis write cannot carry a weighting change on a real network. `PUT …/timesteps` (`contracts/openapi/core-api.yaml:2846-2890`) is refused while any input series is held, because series align to the axis by position. A separate write is needed.
- `TimestepsComparison` (`core-api.yaml:627-645`) reports only the count, first and last label. It has no place for three arrays of values.
- The PyPSA solve sets only the snapshots (`backend/libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/statics.py:32-44`). Setting `n.snapshot_weightings` there is small. Everything else in this epic is what makes that value exist.
- Two import routes drop the weightings:
  - the file reader warns and drops them (`backend/libs/tz_ps_reader_pypsa/src/tz_ps_reader_pypsa/_projection.py:19`, `:57`, `:105-116`). It already detects the legacy single `snapshots_weightings` variable, which PyPSA reads into all three columns (`pypsa/network/io.py:1605`);
  - the in-process `import_network` (`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/__init__.py:85`) drops them with no warning. #1106 left this route to the epic, because the `ReadNetwork` to importer contract has to carry the weightings.
- PyPSA has three weightings, not one: `objective`, `generators` and `stores`. They can differ.
- PyPSA accepts any value, including 0. Its setter checks only that the index matches the snapshots (`pypsa/network/index.py:617-628`). It divides each bus price by the objective weighting (`pypsa/optimization/optimize.py:1268-1276`), so a price at a snapshot weighted 0 is not a finite number.
- PyPSA's statistics weight each measure differently (`pypsa/statistics/expressions.py`):
  - `energy_balance`, `curtailment`, `capacity_factor` and `transmission` use `generators`;
  - `opex` uses `objective` for marginal, quadratic, storage, spill and stand-by costs, and 1 for start-up and shut-down costs (`:1650-1693`);
  - `revenue`, `market_value` and `prices` use `objective`.
  So a per-snapshot measure is not its value times one weighting.
- The measures of #1201 (PR #1228, branch `issue-1201-measures`) are `supply`, `withdrawal`, `opex` and `revenue` over time, and `capex`, `optimal_capacity` and `installed_capacity` as totals (`tz_ps_expressions/measures.py:32-38`). `opex` is one measure that combines every cost type, and bus price is not a measure. Its per-snapshot values come from `aggregate_time=False` (`tz_ps_solver_pypsa/_measures.py`), which PyPSA returns unweighted (`pypsa/statistics/abstract.py:107-124`).
- Custom constraints already sum dispatch with `n.snapshot_weightings["generators"]` (`backend/libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/_custom_constraints.py:33`, `:150`, `:160`). That is right once the weightings are set, but no test covers a weighting other than 1 (#937).
- Calliope keeps `timestep_weights` as a series on `Global` when it is not all 1 (`backend/libs/tz_ps_reader_calliope/src/tz_ps_reader_calliope/_read_model.py:128`), and its custom constraints weight by it (`backend/libs/tz_ps_solver_calliope/src/tz_ps_solver_calliope/_custom_constraints.py:31`).
- The time axis UI (`frontend/src/features/networks/network-time-axis.tsx`, `edit-time-axis-dialog.tsx`) shows labels and spacing only.
- The four-layer acceptance suite of #1303 does not exist yet: `backend/tests/acceptance/` is not on `main`, and #1303 has no sub-issues (decision 8).

## Decisions

### 1. Where the weightings are stored - Decided

A network-level field beside `timesteps`, holding named weightings, each with one value per snapshot. Each framework declares the names it uses: PyPSA declares `objective`, `generators` and `stores`; Calliope and Sienna declare none in this epic.

- The field stores only the weightings that are not all 1. A weighting the field does not hold is 1 at every snapshot. This is how a network saved before this epic reads, with no rewrite of its stored documents.
- A read returns every name the framework declares, each with one value per snapshot.
- Each value must be finite and 0 or more. A value of 0 is kept, because PyPSA accepts it. Decision 9 says when a solve refuses it.

Decided by @jed72 on 2026-11-05. Rejected: a PyPSA pseudo component, which adds a type PyPSA does not have; and one weight per snapshot, which cannot hold a file whose weightings differ.

### 2. The default weighting, and setting it from the spacing - Decided

A new time axis weighs each snapshot 1, as PyPSA does. Deriving the default from the spacing would change the answer of every existing network with non-hourly steps, with no edit by the modeller.

The UI has an action that sets every weighting from the snapshot spacing, by PyPSA's rule in `set_snapshots(weightings_from_timedelta=True)` (`pypsa/network/index.py:117-127`):

- each snapshot's weighting is the hours from it to the next snapshot;
- the last snapshot repeats the weighting of the one before it;
- the action is refused when a label is not a date and time, when the snapshots are not in strictly increasing time order, or when the axis has fewer than 2 snapshots. Composer keeps snapshots in the order given and never sorts them (`network.py:234`), so a later snapshot can come first, and its negative duration would be refused by the write.

The frontend computes the values and writes them with the weightings write (decision 3). Decided by @jed72 on 2026-11-05.

### 3. The API - Decided

Writing:

- `PUT …/networks/{name}/snapshot-weightings` replaces the whole set as a new version, with `If-Match`, as `PUT …/constraints` does. The body is `{"weightings": {"objective": [...], "generators": [...], "stores": [...]}}`. A name left out is 1 at every snapshot. The same weightings the network holds write nothing, and the response reports the current version, even for a stale `If-Match`.
- The response is `200` with `NetworkVersion` and its `ETag`.
- Refusals:
  - `404` for the project or network;
  - `412` `/problems/precondition-failed` for a stale `If-Match`, before the weightings are checked;
  - `409` `/problems/version-conflict` when another request changes the network while this one is written;
  - `422` `/problems/invalid-snapshot-weightings`, with `errors` located as `objective[3]`, for a wrong length, a negative or non-finite value, or a name the framework does not declare.
- The write is allowed while input series are held, because it changes no label.
- Like any other edit, it drops the network's results.

Reading: `GET …/networks/{name}/snapshot-weightings` returns `{"version_id": ..., "weightings": {...}}` with every name the framework declares.

The time axis:

- A slice keeps the weighting of each kept snapshot.
- `PUT …/timesteps` takes an optional `snapshot_weightings` in the same shape. Without it, each weighting is 1.

Comparing: the network comparison gains `snapshot_weightings`:

```yaml
SnapshotWeightingsComparison:
  required: [changed, weightings]
  properties:
    changed: {type: boolean}
    weightings:
      type: array
      items:
        required: [name, changed, from, to]
        properties:
          name: {type: string}
          changed: {type: boolean, description: Whether any value differs, which the summaries may not show.}
          from: {$ref: '#/components/schemas/WeightingSummary'}
          to: {$ref: '#/components/schemas/WeightingSummary'}
WeightingSummary:
  required: [values, other_snapshots]
  properties:
    values:
      type: array
      maxItems: 5
      description: The distinct values, most common first, each with how many snapshots hold it.
      items: {required: [value, snapshots], properties: {value: {type: number}, snapshots: {type: integer}}}
    other_snapshots: {type: integer, description: Snapshots holding a value not listed.}
```

The summary follows the one #1106's warning gives. Decided by @jed72 on 2026-11-05.

### 4. Calliope - Decided

`Global.timestep_weights` stays as it is in this epic. A follow-up maps it to the network field. Composer refuses Calliope clustering, so its weights are 1 today and nothing is lost meanwhile. Setting snapshot weightings on a Calliope network is refused, because Calliope declares no names (decision 1). Decided by @jed72 on 2026-11-05.

### 5. Editing in the UI - Decided

The time axis shows each weighting's distinct values. The modeller can set one value for every snapshot per weighting, or set every weighting from the spacing (decision 2). There is no per-snapshot editor; per-snapshot weightings come from import or the Python API. Decided by @jed72 on 2026-11-05.

### 6. Per-snapshot result measures - Decided

#### Worked example: why per-snapshot values need different weightings

Suppose a generator has these outputs:

| Snapshot | Output | Generators weighting | Contribution to supply |
|---|---:|---:|---:|
| 1 | 10 MW | 3 hours | 30 MWh |
| 2 | 5 MW | 1 hour | 5 MWh |

The per-snapshot `supply` values are therefore 30 MWh and 5 MWh, not the raw outputs of 10 MW and 5 MW. They add up to the total supply of 35 MWh:

```text
10 MW × 3 hours + 5 MW × 1 hour = 35 MWh
```

`opex` cannot be handled by multiplying its combined raw value by one weighting. Suppose snapshot 1, whose objective weighting is also 3 hours, also has:

- marginal cost: £20/MWh;
- stand-by cost: £5 per hour;
- one start-up costing £100.

Its contribution to `opex` is:

```text
Marginal cost: 10 MW × 3 hours × £20/MWh = £600
Stand-by cost: 3 hours × £5/hour             =  £15
Start-up cost: 1 start × £100                = £100
                                                   ----
Snapshot contribution to opex                = £715
```

The marginal and stand-by costs use the objective weighting because they accrue over the hours represented by the snapshot. The start-up cost uses a weighting of 1 because it is charged once per start.

The unweighted values would total £305:

```text
£200 marginal + £5 stand-by + £100 start-up
```

Multiplying that combined value by 3 would give £915, which is wrong because it would charge the £100 start-up cost three times. This is why `opex` must be calculated one cost type at a time before the contributions are added together.

PR #1228 stores both per-snapshot measure values and their totals. Once snapshot weightings are supported, the per-snapshot values must be the weighted contributions above so that:

```text
sum(per-snapshot contributions) = measure total
```

#### The rules

The measures are those of #1201 (PR #1228). A per-snapshot measure value is that snapshot's contribution to the measure's total, so the per-snapshot values add up to the total:

| Measure | Per-snapshot value |
|---|---|
| `supply`, `withdrawal` | PyPSA's unweighted value times the `generators` weighting |
| `revenue` | PyPSA's unweighted value times the `objective` weighting |
| `opex` | the sum, over its cost types, of each cost type's unweighted value times that cost type's weighting: `objective` for marginal, quadratic, storage, spill and stand-by costs, and 1 for start-up and shut-down costs |

`opex` is computed one cost type at a time, with the `cost_types` argument of `n.statistics.opex`, and then summed. One weighting applied to the combined value would be wrong whenever the network is committable.

Bus price is not a measure, and this epic adds none. The solved network's bus prices are PyPSA's, per MWh, already divided by the `objective` weighting; sub-issue 5 checks them.

This refines the owner's decision recorded on #1025 (2026-10-28), which applied one weighting to every measure. Decided by @jed72 on 2026-11-05.

A derived value reads each per-snapshot measure as already weighted, so a sum over time of a measure multiplies by nothing more. `capacity_factor` divides by capacity times the summed `generators` weighting, and `curtailment` multiplies each snapshot by the `generators` weighting, as PyPSA does. Sub-issue 10 (#1736) makes this so. Without it, `capacity_factor` on a network weighted 3 reads 3 times too high once the measures are weighted. Decided by @jed72 on 2026-11-10.

### 7. The #1106 import warning - Decided

Removed once the import keeps the weightings. The import still warns of investment period weightings, which it still drops, but only when the file's snapshots have one level: a file whose snapshots carry their period is refused (coverage gap 4), so nothing is left out of it. Decided by @jed72 on 2026-11-05; the one-level condition decided on 2026-11-12.

### 8. Where the acceptance scenarios run - Decided

Sub-issue 1 builds the part of the #1303 support code these scenarios need, to #1303's design:

- the alias helper;
- the server fixture, one `tz-ps-composer serve` per worker;
- the driver factory reading `ACCEPTANCE_PROTOCOL`;
- the `dsl` fixture and the `@python_only`, `@http_only` and `@own_server` markers;
- the empty `NetworkDriver`, `ImportDriver` and `RunDriver` protocols.

#1303 then builds on it rather than waiting. This does not block the epic on #1303, which has no sub-issues yet. Decided by @jed72 on 2026-11-05.

### 9. Snapshots whose objective weighting is 0 - Decided

PyPSA gives every new snapshot an objective weighting of 1 (`pypsa/network/index.py:51`, `:111-113`), and so does Composer (decision 2). A 0 appears only when a modeller or a file sets it, for example to leave warm-up snapshots out of the cost.

- A network stores and imports an objective weighting of 0.
- The solve preflight refuses a network whose objective weighting is 0 at any snapshot, and names up to 20 of those snapshots. PyPSA divides each bus price by the objective weighting, so the price, and the revenue that uses it, would be undefined there. Only a method with an objective (`RunMethod.has_objective`) is refused, so a power flow still runs.
- A generators or stores weighting of 0 solves, because neither the price nor the revenue depends on it.

Decided by @jed72 on 2026-11-05.

### 10. A slice shorter than a year - Decided

PyPSA charges a plant's `overnight_cost` for the part of a year the network stands for: the summed objective weightings divided by 8760. A slice that keeps one 3-hour snapshot of a year charges 3/8760 of a year's investment, so the solve can build very different plants from the full year. That is PyPSA's rule, and the solve follows it.

The slice tells the modeller when it saves. When the kept snapshots stand for less than 8760 hours and a component has an `overnight_cost`, the slice saves and returns a warning with the new version. The server works the warning out, so the UI and the Python API both get it. The slice response gains `warnings`, as component writes have (`WriteWarning`). Not taken: a warning in the time-axis dialog only, which Python would not get; a warning on the run, which has no place for warnings. Decided by @jed72 on 2026-11-06.

The slice gained two more warnings on 2026-12-08 (#3252, #3192). PyPSA charges a `capital_cost` in full whatever the hours the objective weightings sum to, so a slice that changes those hours on a network where an extendable component holds a `capital_cost` returns `unscaled-investment`. A `keep` that leaves a gap returns `timestep-gaps`. The MCP server design holds both.

### 11. The proof that a PyPSA solve uses the weightings - Decided

The epic's proof is 7 of the PyPSA examples in `docs/examples/pypsa/`. Each has an objective or generators weighting other than 1, and snapshot weightings are its only gap in `COVERAGE.md`, so nothing else can make it fail:

| Example | What it checks |
|---|---|
| capacity-expansion-planning-single-node | objective weighting 3 |
| islanded-methanol-production | objective weighting 3 |
| demand-elasticity | objective weighting 15, and a stores weighting of 3 that differs from it |
| generation-investment-screening-curve | objective weighting 1/1001 |
| modular-expansion | objective weighting 3 in a mixed-integer solve (`p_nom_mod`) |
| maintenance-scheduling | `maintenance_duration` in weighted hours |
| transport-delay | Link `delay` in weighted hours; it compares the pipeline flows, because its objective weighting is 1 |

A CI job runs these 7 notebooks on Linux on each PR that changes `backend/`, and on Windows and macOS each night, as the other backend tests run (`.github/CLAUDE.md`). Measured in [run 42166251224](https://github.com/transition-zero/tz-ps-composer/actions/runs/42166251224): about 8 minutes on Linux, 7 on macOS and 21 on Windows. On Windows, modular-expansion took 12 minutes, 81% of the 15-minute limit for one notebook. The other 6 gap 1 examples also hit gap 2, 3, 5, 10, 12 or 13, so sub-issue 9 updates them without making them part of this proof.

Not taken: a solve of `elec_s_37_ec_lcopt_Co2L-3H`, #1025's second criterion. A plain PyPSA solve of it with HiGHS had not finished after 9 hours 43 minutes, longer than a GitHub job can run. This epic does not change #1025; the PR that closes it says how it is met. Decided by @jed72 on 2026-11-06.

### 12. A file whose weightings are all 1 - Decided

An import of a file whose snapshot weightings are all 1 stores nothing different from today (decision 1). A scenario in sub-issue 4 checks what the modeller sees: every weighting reads 1, the import gives no warning, and a comparison shows no change to the weightings. Decided by @jed72 on 2026-11-06.

### 13. How the Python API gives the slice warning - Decided

Decision 10 says the server works the slice warning out, so the UI and the Python API both get it. Over HTTP, the slice response gains `warnings` (`WriteWarning`). The Python API has no way to return a warning from a write today: `Project.slice_timesteps` returns `VersionInfo`, and `WriteWarning` is an HTTP schema in `tz_ps_http`. Found while building sub-issue 2 (#1554).

- **Option A: the slice returns a result that holds the version and the warning.** `Project.slice_timesteps` returns `TimestepsSliceSummary`, which holds the `VersionInfo` and the `PartYearInvestment` it found, and still raises `PartYearInvestmentWarning` for a notebook. The route builds `WriteWarning` from the result. Every caller of `Project.slice_timesteps` changes, and the slice then differs from writes that return `VersionInfo`.
- **Option B: the slice raises a Python warning with `warnings.warn`, and the route catches it.** This is how `UndeclaredComponentWarning` reaches a notebook today. The route must catch it with `warnings.catch_warnings`, which changes process-wide state and is not safe when two requests run at the same time.
- **Option C: a domain query works the warning out; the route maps it to `WriteWarning`, and the Python API raises it with `warnings.warn`.** The route builds component write warnings this way, from `list_negative_capacities` and `list_unresolved_references`, but those routes already hold the network they check. The slice route does not: it must read the new version back after the write, or run the query before the write and read the parent twice. A read after the write that fails answers an error although the version was written.

**Recommendation:** A. The slice decides the warning before its write, so the route gets it with no further read and catches no warnings.

Decided: A. Decided by @jed72 on 2026-11-12, after the review of #1554 found the read after the write.

### 14. How a solve refuses an objective weighting of 0 - Decided

Decision 9 says the solve preflight refuses a network whose objective weighting is 0 at any snapshot. It does not say which error the Python API raises or which problem the HTTP API answers. The check cannot go in `Network.validate()`, because every save calls it and a network may store a 0 (decision 9). So only a solve makes it, beside the solve-params check in `Network._validate_solve`. Found while building sub-issue 5 (#1569).

- **Option A: raise `InvalidSnapshotWeightingsError`,** one problem for each snapshot, up to 20, located as `objective[1]`. `POST …/runs` answers `422` `/problems/invalid-snapshot-weightings`, which the weightings write already uses, so the contract gains no problem type. A client can tell a solve's refusal from a write's only by the route.
- **Option B: a new error and problem type,** such as `/problems/zero-objective-weighting`, with the snapshot labels in the body. A client can match on it, but `core-api.yaml` gains a problem type.

Each option also needs a choice of how a message names a snapshot: by its label (`2030-01-01T03:00:00`) or by its position ("the 2nd snapshot").

**Recommendation:** A, with the label in each message.

Decided: A, with the label in each message. Decided by @jed72 on 2026-11-07.

### 15. Calliope timestep weights other than 1 - Decided

Decision 4 keeps `Global.timestep_weights` as it is, and says Calliope's weights are 1 today because Composer refuses clustering. But a modeller can still write `Global.timestep_weights` as a series, and Calliope drops it without a warning. Calliope 0.7.0's `add_inferred_time_params` (`calliope/preprocess/time.py`) sets `timestep_weights` to 1 everywhere when it builds an unclustered model. Checked on Calliope's own `national_scale` example: a data table of alternating 1 and 5 reads back as all 1. So #937's Calliope scenario ("A Calliope flow sum counts hours by the timestep weights") cannot pass, and #932's weighting cannot be exercised. Found while building sub-issue 7 (#1597).

Calliope gives a weight other than 1 only to a clustered model (`time_cluster`): each representative day's timesteps get the number of days that day stands for (`calliope/preprocess/time.py`, `cluster`). Composer refuses `time_cluster` at import. So a Calliope network in Composer can hold only weights of 1.

- **Option A: set `timestep_weights` on the Calliope model after it is read and before it is built.** The scenario can pass, and the objective is weighted too, as in PyPSA. It writes to a Calliope internal, which an upgrade can break.
- **Option B: refuse a `Global.timestep_weights` other than 1 as a validation error.** Nothing is dropped without a word, and no Calliope internal is touched. The scenario becomes a refusal, and weighted Calliope sums wait for the follow-up to decision 4.
- **Option C: compile Composer's own weights into each custom constraint.** The constraint counts hours, but the objective stays unweighted, so a constraint and the objective count hours differently.

**Recommendation:** B. It matches decision 4 (Calliope weightings are a follow-up), it ends the silent drop, and it touches no Calliope internal. A is the follow-up's work once Calliope offers a public way to set the weights.

Decided: B. The refusal is a Calliope network rule (`Framework.list_network_problems`, in `tz_ps_calliope/rules.py`), so `Network.validate()` and every solve make it, and it raises `InvalidNetworkValuesError`. Decided by @jed72 on 2026-11-09.

### 16. Reductions over time in derived values - Decided

A derived value can add up, average or count an output attribute over time. Decision 10 of `docs/specs/2026-10-27-expressions-and-results-design.md` says such a reduction counts hours, as the custom constraints do, and that design waited for this epic to store the weightings. Decision 6 already stores each measure in energy, so an expression can mix a value that counts hours (a measure) with one that does not (an output attribute). Found while building sub-issue 10 (#1736).

- **How a reduction tells an energy from a power.** In the context of derived values over weighted snapshots, facing expressions that mix measures (already energy) with output attributes (power), we decided for an hours mark on each value, worked out by the check from the expression as units are, and neglected storing measures without the weighting (it reverses decision 6, and no one weighting fits `opex` or `revenue`), weighting attributes when they are read (per-snapshot `p` would show 3 times the dispatch) and refusing every mix (it refuses a correct revenue expression), to achieve sums, means and counts that match the solve and the constraints, accepting a new refusal for adding an energy to a power.
- **Where two values meet.** The hours of two values must agree wherever they meet: `+`, `-`, a comparison, and the two values of `where`. A value with no time dimension, such as a number, agrees with any other. A `where` whose values have no time dimension takes its hours and its weighting from its condition, so `sum(where(Generator.p > 0, 1))` gives hours. A derived value over time must be a power or an energy, as the argument of `sum`, `mean` and `count` must, so the check refuses `supply(Generator) * supply(Generator)`, and neglected answering it with a blank total on each row. Decided by @jed72 on 2026-11-12.
- **Which weighting.** In the context of a reduction over time of an output attribute, facing PyPSA using `generators` for powers and flows and `objective` for prices, we decided for `generators` for every attribute except a bus `marginal_price`, which uses `objective`, and neglected `generators` for every attribute, to achieve PyPSA's own answers, accepting one rule that names a bus price.
- **The mean of a measure.** In the context of `mean` over time of a measure, facing a measure already counted in hours, we decided for dividing by hours, and neglected dividing by snapshots, to achieve PyPSA's `groupby_time="mean"`, the mean power, accepting a change to a sub-issue 10 unit test.
- **Money over time.** In the context of `mean` and `count` over time of `opex` and `revenue`, facing PyPSA weighting money by `objective` and charging a start-up or a shut-down once, however many hours its snapshot stands for, we decided for the `objective` weighting for money, with the start-ups and shut-downs in a mean of `opex` divided by the number of snapshots and worked out when the value is read, from the solved `start_up` and `shut_down` and their costs, and neglected the `generators` weighting for every measure (it misses PyPSA on any network whose two weightings differ) and storing that part of `opex` as a measure of its own (it changes the stored measures of sub-issues 5 and 6), to achieve PyPSA's `groupby_time="mean"` exactly, accepting that PyPSA's rule for `opex` is written in two places, the solver and `tz_ps_expressions`.
- **`hours()`.** In the context of the `hours()` function the expressions design promises, facing that it does not exist yet, we decided for leaving it out of this epic, and neglected adding it now, to achieve a sub-issue that only fixes wrong answers, accepting that `hours()` waits for its own issue. Meanwhile `total_timestep_weight()`, and its alias `hours()`, sums the energy weighting of decision 17, `generators` for PyPSA, because PyPSA's statistics count energy by it and `capacity_factor` and `curtailment` read the same weighting. So `objective() / hours()` is not the cost of one objective hour where the objective and generators weightings differ: on `unequal weightings` (objective 2, generators 3, 8 snapshots) `hours()` is 24 where the objective counts 16, and the ratio is 2/3 of the cost per objective hour.
- **A row's total.** In the context of the total of each row of a derived value, facing that the API adds power values with no weighting, we decided for working it out in `tz_ps_expressions`, and neglected keeping it in `tz_ps_http`, to achieve the same total from the Python API and from HTTP, accepting that the Python API's result gains a total.
- **A bus's load-weighted price.** In the context of a bus price averaged over time, facing PyPSA's `prices(weighting="load")` weighting each snapshot by the `objective` weighting and by all that the bus withdraws, which no derived value can write because a sum over time of a power takes the `generators` weighting, we decided for a stored bus measure, `load_weighted_price` in currency/MWh, copied from that statistic when the solve ends, and neglected a weighting keyword in the grammar (the modeller must know the rule and add up every withdrawal at the bus) and recording a known difference (the weightings gap stays open), to achieve PyPSA's load-weighted price exactly, accepting a new measure in the contract and the frontend's list of results, and that a measures query or a sum over components that groups buses adds their prices until a follow-up weights each bus as PyPSA's `prices(groupby=...)` does.

Sub-issue 11 (#1743) builds this. Decided by @jed72 on 2026-11-10.

### 17. Which weighting counts energy in a derived value - Decided

`capacity_factor`, `curtailment` and `total_timestep_weight()` count energy by a snapshot weighting. `tz_ps_expressions` serves every framework, but it named PyPSA's `generators` weighting. A framework that names its energy weighting differently would get 1 at every snapshot, with no warning. Found in the review of sub-issue 10 (#1742).

- **Option A: each framework declares which of its weightings counts energy.** `Framework.energy_weighting_name` sits beside `snapshot_weighting_names` (decision 1): PyPSA declares `generators`, and Calliope, Sienna and a framework that declares no weightings declare none, so energy is 1 at every snapshot, as now. The composer reads the name from the network's framework and gives it to the calculation, so `tz_ps_expressions` names no weighting for energy.
- **Option B: keep `generators` in `tz_ps_expressions`,** with a comment and a follow-up issue for the next framework that declares weightings.

Decided: A. No value changes: PyPSA declares the weighting the calculation read before, and every other framework holds no weightings. Decided by @jed72 on 2026-11-12.

## Changes by package

- `backend/tests/acceptance/`: the support code of decision 8, and the features, DSL and drivers below.
- `tz_ps_models`: the `NetworkModel` field, its validation, and the sparse form of decision 1; alignment on slices and time-axis writes; versions, compare and copy; the `Framework` protocol declares its weighting names, and which one counts energy (decision 17).
- `tz_ps_datawarehouse`: the field in the JSON, git JSON and PostgreSQL network warehouses; Alembic migration `0005` adds a nullable column to PostgreSQL; an absent field reads as all 1.
- `contracts/openapi/core-api.yaml`: decision 3, and `warnings` on the slice response (decision 10).
- `.github/workflows/`: a job that runs the 7 notebooks of decision 11.
- `tz_ps_http`: the routes and the problem mapping.
- `tz_ps_reader_pypsa` and `tz_ps_pypsa`: keep the weightings on the file and in-process import, mapping the legacy `snapshots_weightings` to all three.
- `tz_ps_solver_pypsa`: set `n.snapshot_weightings` in `build_pypsa_network`; refuse a solve whose objective weighting is 0 at any snapshot with `InvalidSnapshotWeightingsError` (decisions 9 and 14).
- Result measures (#1201): per-snapshot contributions per decision 6, with `opex` summed one cost type at a time.
- `tz_ps_expressions`: derived values over weighted snapshots per decisions 6 and 16, and each row's total.
- `backend/src/tz_ps_composer`: the Python `Network` reads and sets weightings.
- `frontend/src/features/networks`: the time axis shows and sets weightings.
- `docs/examples/pypsa`: the notebooks and `COVERAGE.md`.

## Test plan

The acceptance tests below are the acceptance criteria. Each test that pins a behaviour is shown to fail by breaking the code.

| Sub-issue | Checked by |
|---|---|
| 1. Acceptance support code | `test_alias.py`, `test_factory.py`, `test_server.py`, `test_protocol_skips.py`, as #1303 sub-issue 1 lists them |
| 2. Store weightings | `snapshot_weightings.feature` under `python`; `snapshot_weightings_before_this_epic.feature` |
| 3. The API | `snapshot_weightings.feature` under `http`; `tests/contract/snapshot_weightings.py` |
| 4. Import | `pypsa_snapshot_weighting_import.feature` |
| 5. Solve | `pypsa_weighted_solve.feature` |
| 6. Measures | `weighted_run_measures.feature`; solver-level tests of each `opex` cost type |
| 7. Custom constraints (#937) | `weighted_custom_constraints.feature` |
| 8. UI | `time_axis_weightings.feature`, through the frontend tests until a web driver exists |
| 9. Coverage gap 1 | `make -C backend pypsa-coverage`; the CI job for the 7 notebooks of decision 11 |
| 10. Derived values | `weighted_derived_values.feature` |
| 11. Reductions over time | `weighted_reductions.feature` |

## Acceptance tests

These are Stage 1 of the `/atdd` skill: the scenarios, the DSL and the driver interface for each sub-issue. Each sub-issue's `.feature` file is its acceptance criteria and goes into its issue body when the sub-issue is created.

### How the scenarios are written

The scenarios follow the layout in #1303:

- The actor is the modeller (`GLOSSARY.md`, "People").
- The first `Given` creates the scenario's own project. The DSL aliases the project name, so component names inside it need no alias.
- No scenario names a route, status code, JSON body, problem slug or storage adapter. Those checks go to `tests/contract/`.
- Every scenario runs under the `http` and `python` drivers unless it is tagged `@http_only` or `@python_only`.
- `@own_server` starts the scenario's own server, on the warehouse the scenario names.
- The words come from `GLOSSARY.md`: time axis, snapshot, slice, version.

### The domain words

Add to `GLOSSARY.md` under "Time axis":

> **Snapshot weighting**: The number of hours one snapshot stands for in a solve. A PyPSA network holds three: the objective weighting (costs), the generators weighting (energy and emissions) and the stores weighting (stored energy). A new time axis weighs each snapshot 1.
> _Avoid_: Weight, duration, resolution

### Network templates the DSL gains

Each template is a small PyPSA network in `dsl/templates.py`, with its PyPSA reference values. The reference values are computed with PyPSA 1.4.0 and HiGHS 1.15.1 by `backend/ci_scripts/compute_template_references.py` and recorded beside the template, as #1303 does for `dispatch`, `expansion` and `coupled`.

| Template | What it holds | Reference values |
|---|---|---|
| `model energy` | the committed fixture `backend/tests/fixtures/pypsa_examples/model_energy.nc`: 2,920 snapshots, with the objective, generators and stores weightings all 3 | objective |
| `three-hourly expansion` | one bus, extendable gas, wind and a battery store, `overnight_cost` set, 8 snapshots weighted 3 | objective |
| `three-hourly CO2 limit` | as above, with a CO2 `GlobalConstraint` that binds | objective |
| `three-hourly maintenance` | generator `coal` with `maintenance_duration` 6, 8 snapshots weighted 3 | objective |
| `three-hourly pipeline` | Link `pipeline` with `delay` 6, 8 snapshots weighted 3 | objective |
| `varying weightings` | one bus, extendable gas and wind, and a load and wind availability that change at each of 6 snapshots; generators weighting 1, 2, 3, 1, 4, 2 and objective weighting 3, 1, 2, 4, 1, 2, so neither is a multiple of the other | objective with the `wind share` constraint |
| `unequal weightings` | 8 snapshots with objective 2, generators 3 and stores 4; a committable generator `gas` with start-up, shut-down and stand-by costs; a store; a load that makes `gas` start twice | each measure's total and per-snapshot values, and each bus price |
| `committable link` | a fuel bus and an electricity bus, a committable Link `turbine` with start-up and shut-down costs, wind, a load and a backup generator; 6 snapshots with the weightings of `varying weightings` | objective, and the mean opex of `turbine` |
| `national scale` (Calliope) | the committed fixture `backend/tests/fixtures/calliope/national_scale.nc` | none |

Fixtures the support code gains:

- a warehouse of each kind (JSON, git JSON, PostgreSQL dump) holding a network saved by the release before this epic, with 4 snapshots, a series and two versions (one for JSON, which keeps no version history);
- a PyPSA file in the legacy form, with one `snapshots_weightings` variable of 3, written with `xarray` by its builder under `backend/ci_scripts/`.

### Sub-issue 2: store snapshot weightings on the network

`backend/tests/acceptance/features/snapshot_weightings.feature`. Sub-issue 2 makes it pass under `python`; sub-issue 3 makes it pass under `http`.

```gherkin
Feature: Snapshot weightings
  A snapshot weighting is the number of hours one snapshot stands for in a solve.
  A PyPSA network holds three: objective, generators and stores.

  Scenario: A new time axis weighs each snapshot 1
    Given a project with a PyPSA network over 4 hourly snapshots
    Then every snapshot weighting of the network is 1 at each snapshot

  Scenario: The modeller sets the snapshot weightings
    Given a project with a PyPSA network over 4 three-hourly snapshots
    When the modeller sets the objective weighting to 3 at each snapshot
    Then the objective weighting of the network is 3 at each snapshot
    And the generators weighting of the network is 1 at each snapshot
    And the stores weighting of the network is 1 at each snapshot

  Scenario: Setting the snapshot weightings leaves out a weighting as 1
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set every snapshot weighting to 3
    When the modeller sets the objective weighting to 2 at each snapshot
    Then the objective weighting of the network is 2 at each snapshot
    And the generators weighting of the network is 1 at each snapshot

  Scenario: A snapshot weighting of 0 is kept
    Given a project with a PyPSA network over 4 three-hourly snapshots
    When the modeller sets the objective weighting to 3, 0, 3, 3
    Then the objective weighting of the network is 3, 0, 3, 3

  Scenario: The modeller sets the snapshot weightings of a network that holds series
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the network's load "demand" holds a series
    When the modeller sets every snapshot weighting to 3
    Then every snapshot weighting of the network is 3 at each snapshot
    And the load "demand" holds the same series

  Scenario: Setting the snapshot weightings makes a new version
    Given a project with a PyPSA network over 4 three-hourly snapshots
    When the modeller sets every snapshot weighting to 3
    Then the network has a new version
    And the version before weighs each snapshot 1

  Scenario: Setting the same snapshot weightings makes no new version
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set every snapshot weighting to 3
    When the modeller sets every snapshot weighting to 3
    Then the network has no new version

  Scenario: Comparing versions shows a changed snapshot weighting
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set the objective weighting to 3 at each snapshot
    When the modeller compares the network's last two versions
    Then the comparison shows the objective weighting changed from 1 on 4 snapshots to 3 on 4 snapshots
    And the comparison shows no change to the generators or stores weighting

  Scenario: Restoring a version brings back its snapshot weightings
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set every snapshot weighting to 3
    When the modeller restores the version before
    Then every snapshot weighting of the network is 1 at each snapshot

  Scenario: A copy of a network keeps its snapshot weightings
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set every snapshot weighting to 3
    When the modeller copies the network
    Then every snapshot weighting of the copy is 3 at each snapshot

  Scenario Outline: A snapshot weighting a solve cannot use is refused
    Given a project with a PyPSA network over 4 three-hourly snapshots
    When the modeller sets the objective weighting to <values>
    Then the change is refused because <reason>
    And the objective weighting of the network is 1 at each snapshot

    Examples:
      | values            | reason                                       |
      | 3, 3, 3           | the weighting has 3 values for 4 snapshots   |
      | 3, -1, 3, 3       | each weighting must be 0 or more             |
      | 3, NaN, 3, 3      | each weighting must be a finite number       |
      | 3, Infinity, 3, 3 | each weighting must be a finite number       |

  Scenario: A snapshot weighting the framework does not use is refused
    Given a project with a PyPSA network over 4 three-hourly snapshots
    When the modeller sets the "hours" weighting to 3 at each snapshot
    Then the change is refused because a PyPSA network's weightings are objective, generators and stores

  Scenario: A Calliope network takes no snapshot weightings
    Given a project with the Calliope "national scale" network
    When the modeller sets the "objective" weighting to 3 at each snapshot
    Then the change is refused because a Calliope network has no snapshot weightings

  Scenario: A slice keeps the weighting of each kept snapshot
    Given a project with a PyPSA network over 4 snapshots
    And the modeller has set the objective weighting to 1, 2, 3, 4
    When the modeller slices the time axis to keep the 2nd and 4th snapshots
    Then the objective weighting of the network is 2, 4

  Scenario: A slice shorter than a year warns that investment is charged for its hours only
    Given a project with the "three-hourly expansion" network
    When the modeller slices the time axis to keep the 1st snapshot
    Then the slice is saved
    And the slice warns that investment costs are charged for 3 of the year's 8760 hours

  Scenario: A new time axis without weightings weighs each snapshot 1
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set every snapshot weighting to 3
    When the modeller replaces the time axis with 8 hourly snapshots
    Then every snapshot weighting of the network is 1 at each snapshot

  Scenario: A new time axis can bring its own snapshot weightings
    Given a project with a PyPSA network over 4 hourly snapshots
    When the modeller replaces the time axis with 4 six-hourly snapshots, each weighted 6
    Then every snapshot weighting of the network is 6 at each snapshot

  @python_only
  Scenario: The modeller reads and sets snapshot weightings in Python
    Given a project with a PyPSA network over 4 three-hourly snapshots
    When the modeller sets every snapshot weighting to 3 on the network object
    And the modeller saves the network
    Then every snapshot weighting of the network is 3 at each snapshot
```

`backend/tests/acceptance/features/snapshot_weightings_before_this_epic.feature`

```gherkin
@own_server
Feature: Networks saved before snapshot weightings

  Scenario Outline: A network saved before snapshot weightings weighs each snapshot 1
    Given a <warehouse> warehouse holding a network saved before snapshot weightings
    When the modeller reads the network
    Then every snapshot weighting of the network is 1 at each snapshot
    And the network holds the same series as before

    Examples:
      | warehouse  |
      | JSON       |
      | git JSON   |
      | PostgreSQL |

  Scenario Outline: Comparing two versions saved before snapshot weightings shows no weighting change
    Given a <warehouse> warehouse holding a network saved before snapshot weightings
    When the modeller compares the network's last two versions
    Then the comparison shows no change to any snapshot weighting

    Examples:
      | warehouse  |
      | git JSON   |
      | PostgreSQL |

  Scenario Outline: Restoring a version saved before snapshot weightings weighs each snapshot 1
    Given a <warehouse> warehouse holding a network saved before snapshot weightings
    And the modeller has set every snapshot weighting to 3
    When the modeller restores the version before
    Then every snapshot weighting of the network is 1 at each snapshot

    Examples:
      | warehouse  |
      | git JSON   |
      | PostgreSQL |

  Scenario Outline: A copy of a network saved before snapshot weightings weighs each snapshot 1
    Given a <warehouse> warehouse holding a network saved before snapshot weightings
    When the modeller copies the network
    Then every snapshot weighting of the copy is 1 at each snapshot

    Examples:
      | warehouse  |
      | JSON       |
      | git JSON   |
      | PostgreSQL |
```

The JSON warehouse keeps no versions, so it has no comparison or restore scenario.

DSL (`dsl/network.py`, `dsl/project.py`):

- `has_network(framework, snapshots, spacing)`, `has_network_from_template(template)`, `has_series(component, attribute)`, `has_weighting(name, values)`, `has_all_weightings(value)`, `has_warehouse_from_before(kind)` (`@own_server`)
- `read()`, `set_weighting(name, values)`, `set_all_weightings(value)`, `slice(keep)`, `confirm_slice_warned(text)`, `replace_time_axis(snapshots, spacing, weightings=None)`, `compare_last_two_versions()`, `restore_previous_version()`, `copy()`, `save()` (`python` only)
- `confirm_weighting(name, values)`, `confirm_all_weightings(value)`, `confirm_copy_weightings(value)`, `confirm_series_unchanged(component)`, `confirm_new_version()`, `confirm_no_new_version()`, `confirm_previous_version_weightings(value)`, `confirm_comparison_changed(weighting, from_summary, to_summary)`, `confirm_comparison_unchanged(weightings)`, `confirm_refused(reason)`

Driver interface (`NetworkDriver`): the same method names. The `http` driver uses the routes of decision 3; the `python` driver uses `tz_ps_composer.Network`.

### Sub-issue 3: snapshot weightings in the API

Runs `snapshot_weightings.feature` under `http`.

Contract checks (`tests/contract/snapshot_weightings.py`):

- `PUT …/snapshot-weightings`: `200` with `NetworkVersion` and `ETag`; the same weightings write nothing and return the current version, even for a stale `If-Match`; `404`; `412` `/problems/precondition-failed` on a stale `If-Match`; `422` `/problems/invalid-snapshot-weightings` with `errors` located as `objective[3]` for each refusal in the outline above;
- `GET …/snapshot-weightings` returns every name the framework declares;
- `PUT …/timesteps` with and without `snapshot_weightings`;
- `POST …/timesteps:slice` answers `warnings` (decision 10);
- the comparison's `snapshot_weightings` against `SnapshotWeightingsComparison`;
- all of the above against `core-api.yaml` through `api_contract_conformance`.

### Sub-issue 4: PyPSA import keeps snapshot weightings

`backend/tests/acceptance/features/pypsa_snapshot_weighting_import.feature`

```gherkin
Feature: Importing a PyPSA network keeps its snapshot weightings

  Scenario: An import keeps the file's snapshot weightings
    Given a project
    When the modeller imports the PyPSA file "model energy"
    Then every snapshot weighting of the network is 3 at each snapshot
    And the import gives no warning about snapshot weightings

  Scenario: An import keeps snapshot weightings that differ from each other
    Given a project
    And a PyPSA file whose objective and generators weightings are 3 and whose stores weighting is 1
    When the modeller imports that file
    Then the objective weighting of the network is 3 at each snapshot
    And the generators weighting of the network is 3 at each snapshot
    And the stores weighting of the network is 1 at each snapshot

  Scenario: An import of a legacy file applies its one weighting to all three
    Given a project
    When the modeller imports the legacy PyPSA file whose snapshot weighting is 3
    Then every snapshot weighting of the network is 3 at each snapshot
    And the import gives no warning about snapshot weightings

  Scenario: An import keeps a snapshot weighting of 0
    Given a project
    And a PyPSA file whose objective weighting is 3, 0, 3, 3
    When the modeller imports that file
    Then the objective weighting of the network is 3, 0, 3, 3

  Scenario: An import whose snapshot weightings are all 1 changes nothing about them
    Given a project
    And a PyPSA file whose snapshot weightings are all 1
    When the modeller imports that file
    Then every snapshot weighting of the network is 1 at each snapshot
    And the import gives no warning about snapshot weightings
    And comparing the network with the same network built with no snapshot weightings shows no change to them

  @python_only
  Scenario: A PyPSA network built in Python keeps its snapshot weightings
    Given a project
    And a PyPSA network in the notebook whose snapshots each weigh 3
    When the modeller imports that network into the project
    Then every snapshot weighting of the network is 3 at each snapshot
```

DSL (`dsl/import_.py`):

- `has_pypsa_file(weightings)` writes a small `.nc` file with PyPSA outside the system under test; `has_pypsa_network(weightings)` builds an in-memory `pypsa.Network` (`python` only)
- `import_file(template_or_file)`, `import_legacy_file(weighting)`, `import_network(network)`
- `confirm_no_warning_about(topic)`, `confirm_weightings_unchanged_against_unweighted()`

Driver interface (`ImportDriver`): the same names. The `http` driver uploads the file; the `python` driver calls `Network.load_network_file` and `Network.import_network`.

Contract checks: none new.

### Sub-issue 5: PyPSA solve uses snapshot weightings

`backend/tests/acceptance/features/pypsa_weighted_solve.feature`

```gherkin
Feature: A PyPSA solve counts the hours each snapshot stands for

  Scenario Outline: A solve over weighted snapshots gives PyPSA's objective
    Given a project with the "<template>" network
    When the modeller solves the network
    Then the run succeeds
    And the objective is PyPSA's objective for the "<template>" network

    Examples:
      | template               |
      | model energy           |
      | three-hourly expansion |
      | three-hourly CO2 limit |
      | unequal weightings     |

  Scenario: Maintenance lasts the hours it is given, not that many snapshots
    Given a project with the "three-hourly maintenance" network
    When the modeller solves the network
    Then the run succeeds
    And generator "coal" generates nothing in exactly 2 snapshots

  Scenario: A delayed link delivers after the hours of its delay
    Given a project with the "three-hourly pipeline" network
    When the modeller solves the network
    Then the run succeeds
    And link "pipeline" delivers what it takes in each snapshot 2 snapshots later

  Scenario: A bus price is per MWh, not per snapshot
    Given a project with the "unequal weightings" network
    When the modeller solves the network
    Then the run succeeds
    And the price at each bus in each snapshot is PyPSA's for the "unequal weightings" network

  Scenario: A solve with an objective weighting of 0 at any snapshot is refused
    Given a project with a PyPSA network over 4 three-hourly snapshots
    And the modeller has set the objective weighting to 3, 0, 3, 3
    When the modeller solves the network
    Then the solve is refused because the objective weighting is 0 at the 2nd snapshot

  Scenario: A generators weighting of 0 solves
    Given a project with the "three-hourly expansion" network
    And the modeller has set the generators weighting to 3, 0, 3, 3, 3, 3, 3, 3
    When the modeller solves the network
    Then the run succeeds
```

DSL (`dsl/run.py`):

- `solve()`
- `confirm_succeeded()`, `confirm_objective_matches_reference(template)`, `confirm_prices_match_reference(template)`, `confirm_idle_snapshots(generator, count)`, `confirm_link_delay(link, snapshots)`, `confirm_solve_refused(reason)`

Driver interface (`RunDriver`): the same names. Both drivers solve with the real HiGHS solver, selected through the solve options, and poll the run to a terminal state.

Reference values: `backend/ci_scripts/compute_template_references.py` builds each template in PyPSA alone and solves it with HiGHS on PyPSA 1.4.0 and HiGHS 1.15.1. `make -C backend template-references` prints the values and `make -C backend template-references-check` fails when a recorded value differs by more than the relative tolerance of 1e-6, because another HiGHS build or thread count can change the last digits. CI runs the same comparison in `backend/tests/test_compute_template_references.py`, and the target prints each difference. `model energy` is the committed file, read with `pypsa.Network(path)`, and the script leaves it out. `unequal weightings` solves with `linearized_unit_commitment=True`, because PyPSA gives no prices for a mixed-integer solve; `gas` still starts twice.

Contract checks: `POST …/runs` answers `422` `/problems/invalid-snapshot-weightings` for an objective weighting of 0, with one error for each snapshot, up to 20, located as `objective[1]` and naming the snapshot's label (decision 14), in `tests/contract/solve_preflight.py`.

### Sub-issue 6: per-snapshot result measures

`backend/tests/acceptance/features/weighted_run_measures.feature`. The measures are those of #1201 (PR #1228).

```gherkin
Feature: Per-snapshot measures add up to their totals over weighted snapshots

  Scenario Outline: A per-snapshot measure is that snapshot's contribution to the total
    Given a project with the "unequal weightings" network
    When the modeller solves the network
    Then the <measure> of <component> in each snapshot is PyPSA's for the "unequal weightings" network
    And the <measure> of <component> in each snapshot adds up to its total

    Examples:
      | measure    | component       |
      | supply     | generator "gas" |
      | withdrawal | load "demand"   |
      | opex       | generator "gas" |
      | revenue    | generator "gas" |
```

The `unequal weightings` network makes `gas` start twice, so its `opex` combines costs that use the `objective` weighting with start-up and shut-down costs that use 1.

The reference per-snapshot values are PyPSA's, from the `unequal weightings` network built and solved as for sub-issue 5, and weighted per decision 6. Each statistics call passes `round=0`, as Composer's calls do, so no value is rounded before it is weighted (PyPSA rounds to 5 places by default). The reference calls also pass `drop_zero=False`:

- `supply` and `withdrawal`: `n.statistics.supply(groupby_time=False)` and `withdrawal(...)` times the generators weighting;
- `revenue`: `n.statistics.revenue(groupby_time=False)` times the objective weighting;
- `opex`: for each cost type, `n.statistics.opex(cost_types=[...], groupby_time=False)` times that cost type's weighting, summed.

Solver-level tests (`backend/libs/tz_ps_solver_pypsa/tests/`), not acceptance scenarios, because `opex` is one public measure: for each cost type (marginal, quadratic, storage, spill, stand-by, start-up and shut-down), its contribution to the per-snapshot `opex` is PyPSA's unweighted value times that cost type's weighting.

DSL (`dsl/run.py`): `confirm_measure_matches_reference(measure, component, template)`, `confirm_measure_sums_to_total(measure, component)`.

Contract checks: none new.

### Sub-issue 7: custom constraints over weighted snapshots (#937)

`backend/tests/acceptance/features/weighted_custom_constraints.feature`

```gherkin
Feature: Custom constraints count the hours each snapshot stands for

  Scenario: A PyPSA energy share counts hours by the generators weighting
    Given a project with the "varying weightings" network
    And the constraint "wind share" holds sum(Generator[carrier="wind"].p) >= 0.3 * sum(Load.p_set)
    When the modeller solves the network
    Then the run succeeds
    And the objective is PyPSA's objective for the "varying weightings" network with the "wind share" constraint
    And the constraint "wind share" is binding
    And wind supplies 0.3 of the load, counted by the generators weighting
    And wind does not supply 0.3 of the load, counted by the objective weighting
    And wind does not supply 0.3 of the load, counted with every snapshot weighted 1

  @calliope
  Scenario: A Calliope network refuses timestep weights other than 1
    Given a project with the Calliope "national scale" network
    When the modeller sets the network's timestep weights to alternate 1 and 5
    Then the change is refused because a Calliope network weighs every timestep 1
```

Every weighting changes from snapshot to snapshot, and so do the load and the wind and solar availability. So the weighting does not cancel between the two sides of the constraint. The generators and objective weightings are not multiples of each other, so the PyPSA scenario fails if the constraint is weighted by `objective`, or not weighted at all. The Calliope scenario is a refusal (decision 15).

DSL: `has_constraint(name, expression)`, `set_alternating_timestep_weights(first, second)`, `confirm_constraint_binding(name)`, `confirm_objective_matches_reference(template, constraints)`, `confirm_share(supply, demand, share, weighting)`, `confirm_not_share(supply, demand, share, weighting)`. The shares are computed from the run's per-snapshot outputs and the network's weightings, read through the drivers.

Contract checks: none new.

### Sub-issue 8: show and set snapshot weightings on the time axis

`frontend` specification, `time_axis_weightings.feature`. There is no web driver until #1303 decision 13 is settled, so this file is the specification the frontend tests (`renderWithRouter`) implement. When a web driver exists, it runs as written.

```gherkin
@web
Feature: The time axis shows and sets snapshot weightings

  Scenario: The time axis shows each snapshot weighting
    Given a project with the "model energy" network
    When the modeller opens the network's time axis
    Then the time axis shows the weightings as 3 at every snapshot

  Scenario: The modeller sets one weighting for every snapshot
    Given a project with a PyPSA network over 4 three-hourly snapshots
    When the modeller sets the objective weighting to 3 for every snapshot on the time axis
    Then the time axis shows the objective weighting as 3 at every snapshot, and the generators and stores weightings as 1 at every snapshot

  Scenario: The modeller sets every weighting from the snapshot spacing
    Given a project with a PyPSA network whose snapshots are at 00:00, 01:00, 03:00 and 06:00
    When the modeller sets the weightings from the snapshot spacing
    Then the time axis shows the weightings as 1 to 3, 3 values

  Scenario: Setting the weightings from the spacing needs dated snapshots
    Given a project with a PyPSA network whose snapshots are labelled "a", "b" and "c"
    When the modeller sets the weightings from the snapshot spacing
    Then the time axis says the snapshots must be dates and times to set weightings from their spacing

  Scenario: Setting the weightings from the spacing needs snapshots in time order
    Given a project with a PyPSA network whose snapshots are at 03:00, 01:00 and 06:00
    When the modeller sets the weightings from the snapshot spacing
    Then the time axis says the snapshots must be in increasing time order to set weightings from their spacing

  Scenario: Setting the weightings from the spacing needs 2 snapshots
    Given a project with a PyPSA network over 1 hourly snapshot
    When the modeller sets the weightings from the snapshot spacing
    Then the time axis says it needs at least 2 snapshots to set weightings from their spacing
```

### Sub-issue 9: close coverage gap 1

No feature file. The check is the coverage notebooks themselves (`make -C backend pypsa-coverage`): each gap 1 section compares with PyPSA without hand scaling. The 7 notebooks of decision 11 also run in CI:

```gherkin
Scenario Outline: A PyPSA example solves with the objective that PyPSA gives
  Given a project with the PyPSA example "<example>"
  When the modeller solves the network
  Then the run succeeds
  And the objective is PyPSA's objective for "<example>"

  Examples:
    | example                                 |
    | capacity-expansion-planning-single-node |
    | demand-elasticity                       |
    | generation-investment-screening-curve   |
    | islanded-methanol-production            |
    | maintenance-scheduling                  |
    | modular-expansion                       |

Scenario: A delayed link delivers its flow after the weighted hours of its delay
  Given a project with the PyPSA example "transport-delay"
  When the modeller solves the network
  Then the run succeeds
  And the pipeline flows are PyPSA's pipeline flows for "transport-delay"
```

### Sub-issue 10: derived values over weighted snapshots (#1736)

`backend/tests/acceptance/features/weighted_derived_values.feature`.

```gherkin
Feature: Derived values over weighted snapshots

  Scenario: A capacity factor counts the hours each snapshot stands for
    Given a project with the "three-hourly expansion" network
    When the modeller solves the network
    Then the capacity factor of generator "wind" is PyPSA's for the "three-hourly expansion" network

  Scenario: Curtailment is in energy, not power
    Given a project with the "three-hourly CO2 limit" network
    When the modeller solves the network
    Then the curtailment of generator "wind" in each snapshot is PyPSA's for the "three-hourly CO2 limit" network

  Scenario: A sum over time of a measure weights it once
    Given a project with the "three-hourly expansion" network
    When the modeller solves the network
    Then the derived value "sum(supply)" of generator "wind" is the total supply of generator "wind"
```

The reference values are PyPSA's, built and solved as for sub-issue 5, with `round=0`: `n.statistics.capacity_factor()` on the `three-hourly expansion` network, and `n.statistics.curtailment(groupby_time=False)` times the generators weighting on the `three-hourly CO2 limit` network. The curtailment scenario uses `three-hourly CO2 limit` because it curtails wind at one snapshot, 17.25 MW, which is 51.75 MWh weighted 3; `three-hourly expansion` curtails no wind, so a curtailment scenario on it cannot fail.

### Sub-issue 11: reductions over time count hours (#1743)

`backend/tests/acceptance/features/weighted_reductions.feature`. Each scenario runs under `python` and `http`.

```gherkin
Feature: Reductions over time count the hours each snapshot stands for

  A derived value can add up, average or count an output attribute over time.
  On a network whose snapshots stand for more than 1 hour, the result counts
  those hours, as the solve and the custom constraints do. Money, opex and revenue,
  counts the hours of the objective weighting and every other value the hours of the
  generators weighting, as PyPSA's statistics do. A bus's load-weighted price is
  PyPSA's: each snapshot's price weighted by the objective weighting and by all that
  the bus withdraws.

  Scenario: A sum over time of a power is an energy
    Given a project with the "three-hourly expansion" network
    When the modeller solves the network
    Then the derived value "sum(p)" of generator "wind" is the total supply of generator "wind"

  Scenario: A sum over time of an energy times a price is counted once
    Given a project with the "three-hourly expansion" network
    When the modeller solves the network
    Then the derived value "sum(supply * bus.marginal_price)" of generator "wind" is the total revenue of generator "wind"

  Scenario: A count over time gives hours
    Given a project with the "varying weightings" network
    When the modeller solves the network
    Then the derived value "count(p)" of load "demand" is 13 hours

  Scenario: A mean over time of a power counts the hours of each snapshot
    Given a project with the "varying weightings" network
    When the modeller solves the network
    Then the derived value "mean(p)" of load "demand" is PyPSA's mean withdrawal of load "demand"

  Scenario: A share worked out as a derived value agrees with the constraint that set it
    Given a project with the "varying weightings" network
    And the constraint "wind share" holds sum(Generator[carrier="wind"].p) >= 0.3 * sum(Load.p_set)
    When the modeller solves the network
    Then the derived value "sum(Generator[carrier=wind].p) / sum(Load.p)" is 0.3

  Scenario: The total of a power's row is an energy
    Given a project with the "three-hourly expansion" network
    When the modeller solves the network
    Then the total of the derived value "p" of generator "wind" is the total supply of generator "wind"

  Scenario: The mean over time of an energy is the mean power
    Given a project with the "varying weightings" network
    And the constraint "wind share" holds sum(Generator[carrier="wind"].p) >= 0.3 * sum(Load.p_set)
    When the modeller solves the network
    Then the derived value "mean(supply)" of generator "wind" is PyPSA's mean supply of generator "wind"

  Scenario: The mean bus price over time is PyPSA's time-weighted price
    Given a project with the "varying weightings" network
    When the modeller solves the network
    Then the derived value "mean(marginal_price)" of bus "electricity" is PyPSA's for the "varying weightings" network

  Scenario: A mean over time of revenue counts the objective weighting
    Given a project with the "unequal weightings" network
    When the modeller solves the network
    Then the derived value "mean(revenue)" of generator "gas" is PyPSA's mean revenue of generator "gas"

  Scenario: A mean over time of opex counts each start-up and shut-down once
    Given a project with the "unequal weightings" network
    When the modeller solves the network
    Then the derived value "mean(opex)" of generator "gas" is PyPSA's mean opex of generator "gas"

  Scenario: A mean over time of a committable link's opex counts each start-up and shut-down once
    Given a project with the "committable link" network
    When the modeller solves the network
    Then the derived value "mean(opex)" of link "turbine" is PyPSA's mean opex of link "turbine"

  Scenario Outline: A bus's load-weighted price is PyPSA's load-weighted price
    Given a project with the "<network>" network
    When the modeller solves the network
    Then the derived value "load_weighted_price" of bus "electricity" is PyPSA's for the "<network>" network

    Examples:
      | network            |
      | varying weightings |
      | unequal weightings |

  Scenario: A count over time of money gives the hours of the objective weighting
    Given a project with the "unequal weightings" network
    When the modeller solves the network
    Then the derived value "count(revenue)" of generator "gas" is 16 hours
    And the derived value "count(p)" of generator "gas" is 24 hours

  Scenario: An energy and a power cannot be added
    Given a project with the "three-hourly expansion" network
    When the modeller solves the network
    Then the derived value "supply - p" of generator "wind" is refused, because it adds an energy to a power
```

The reference values are PyPSA's own statistics on the templates built and solved as for sub-issue 5, with `round=0`: `supply()`, `revenue()` and `withdrawal()`, `supply(groupby_time="mean")`, `withdrawal(groupby_time="mean")`, `revenue(groupby_time="mean")` and `opex(groupby_time="mean")`, on `committable link` `opex(groupby_time="mean")` of the Link, and `prices(weighting="time")` and `prices(weighting="load")`. On `unequal weightings` the load-weighted price is 36.0993, where the load alone gives 37.6246, because the battery's charging counts as withdrawal. A count is the summed weighting that PyPSA's mean of the same value divides by, because PyPSA has no count: 13 hours on `varying weightings`, and on `unequal weightings` 16 for money and 24 for a power. "A sum over time of an energy times a price is counted once" passes before this sub-issue; it fails if every sum is weighted.

## Sub-issues

| # | Sub-issue | Size | Depends on |
|---|---|---|---|
| 1 | #1528 **Acceptance support code for snapshot weightings** (decision 8) | M | none |
| 2 | #1529 **Store snapshot weightings on the network**: field, validation, sparse form, three warehouses, migration `0005`, compare, restore, copy, Python API (decisions 1 and 4) | L | 1 |
| 3 | #1530 **Snapshot weightings in the API**: the write, the read, the time-axis write and slice, the comparison (decision 3) | M | 2 |
| 4 | #1531 **PyPSA import keeps snapshot weightings**, current and legacy, file and in-process (decision 7) | M | 2 |
| 5 | #1532 **PyPSA solve uses snapshot weightings**, and refuses an objective weighting of 0 (decision 9) | S | 2, 4 |
| 6 | #1533 **Per-snapshot result measures over weighted snapshots** (decision 6) | M | 5, and #1201 part ii (PR #1228) merged |
| 7 | #937 **Revisit custom-constraint weighting when snapshot weightings land** (existing; its PyPSA part needs 5) | M | 5 |
| 8 | #1534 **Show and set snapshot weightings on the time axis** (decisions 2 and 5) | M | 3 |
| 9 | #1535 **Close coverage gap 1**: remove the hand-scaling workaround from the 13 notebooks, compare with PyPSA, update `COVERAGE.md`, add the CI job for the 7 notebooks of decision 11 | M | 5 |
| 10 | #1736 **Fix derived values on a network with snapshot weightings**: `capacity_factor`, `curtailment` and sums over time of a measure (decision 6) | M | 6 |
| 11 | #1743 **Count hours in derived values' reductions over time**: `sum`, `mean` and `count` of output attributes, each row's total, and a bus's load-weighted price (decision 16) | M | 10 |

Sub-issues 4 and 5 together close #1025.

## Related

- #1025 is the bug this epic fixes. Its parent is #1016, the import test that found it.
- #937 becomes sub-issue 7.
- #1303 builds the four-layer suite. Sub-issue 1 builds the part of its support code these scenarios need (decision 8).
- #1201 (part i merged as #1227; part ii is PR #1228) sets the measures sub-issue 6 weights.
- #1440 (CFE study, decision 8) defers weightings other than 1 to #1025. #1436 (one year at a time) also links #1025.
