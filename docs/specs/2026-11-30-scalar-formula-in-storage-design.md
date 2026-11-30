# Work a scalar formula out in storage, so it answers at any network size

The design of issue #2800. Its decisions are recorded on the issue and repeated below with
what the build changed.

## Goal and scope

A formula that reduces to one number is worked out as one streaming aggregate over the
values a version already holds, instead of as dense grids in memory. The run summary's CO₂
figure then answers on a network of any size, and no cell limit or process-wide lock
applies to it.

**In scope.**

- A package that turns a parsed formula into one aggregate: `tz_ps_expression_sql`.
- A read on the `NetworkWarehouse` contract that runs it where the values sit.
- The choice of which path answers a request.
- A conformance suite that proves the two paths agree.

**Out of scope.**

- A grouped answer of many rows. A chart's data keeps the engine.
- Any change to the language's syntax or meaning.
- The cell limit for a formula outside the subset, which stays as it is.
- Replacing the engine, which stays the reference implementation.

## What the engine costs today

The expression engine works a formula out on tables of one float for each matched component
and each snapshot, with a second table of yes-or-no flags beside each one. On a network of
2,643 generators and 8,760 snapshots one table holds 23.2 million numbers, which is 185 MB,
and the issue measures the peak of a two-table formula at 3.8 GiB.

Two consequences. A formula over 25,000,000 cells is refused as `query-too-large` before
anything is read, and one evaluation runs at a time. And a measure inside a larger formula
is read one component at a time, which makes one Python float for each number; at the 2019
size that read runs out of DuckDB memory, so the CO₂ figure is unavailable.

## Decisions

### 1. How wide the subset is

**Option A: one number only. Option B: one number, or a small grouped answer. Option C:
every formula the route accepts.**

**Decided: B, built as A.** This part answers one number. A grouped answer needs the
statement to take its rows in batches sized from the memory limit, because
`backend/CLAUDE.md` records that an ordered aggregate over a whole object is bounded by
nothing. That batching is the next part, and nothing here blocks it.

### 2. Where the compiler lives

**Option A: a module of `tz_ps_datawarehouse`. Option B: a package of its own. Option C: a
module of `tz_ps_expressions`.**

**Decided: B, `tz_ps_expression_sql`.** Option A was the issue's recommendation. The build
changed it, because emitting the statement needs the language's meaning: that `supply` is
an energy already carrying its snapshot weighting, that a capacity reads `p_nom_opt` after
a solve, which weighting counts energy, and that a bus price and money take another one.
Putting that in the storage package would move most of what `tz_ps_conductor` knows about
formulas one layer down. The package takes a row of its own in the layers contract, below
`tz_ps_ports` and above `tz_ps_expressions`.

### 3. How the two paths are proven to agree

**Option A: a table of formulas. Option B: generated formulas. Option C: both.**

**Decided: C.** `libs/tz_ps_expression_sql/tests/test_conformance.py` is the table a
reviewer reads. `test_generated_conformance.py` builds 300 formulas from the subset's own
grammar and answers each both ways. The generator earned its place: it found that the
engine decides a zero divisor from that one division's own two sides, not from whether the
whole cell is held, which the table had missed.

### 4. Which path answers a read

**Option A: the compiled path whenever the formula is in the subset. Option B: a write
only. Option C: a setting.**

**Decided: A.** `Project.read_grouped_values` takes the compiled path when the request asks
for one number, nothing is grouped and no window narrows the time axis. Anything else keeps
the engine, the cell limit and the lock.

### 5. Whether the cell limit changes for a compiled formula

**Option A: no limit. Option B: a much larger one.**

**Decided: A for this part.** The statement builds no grid, so there is nothing for a cell
limit to bound. Option B guarded against a quadratic join, and no join in this subset is
quadratic: a step through a reference is resolved before the statement runs, as **A step is
resolved in Python** below says. A grouped answer brings a `GROUP BY`, and its own bound
is part 2's work.

### 6. PostgreSQL (new; the issue left it to the scope section)

**Decided: it implements the read.** The owner chose this on 30 November 2026, against the
precedent of `read_series_aggregates`, which every backend implements. A PostgreSQL version
keeps each series as one array column, so the read unnests the arrays in the attached
database through the query `_crossings._build_series_rows_query` already had. It keeps no
measure, so a plan naming one raises `RunValuesNotKeptError`, as a measure read there
already does.

## How it works

### The three parts

- **`tz_ps_expression_sql`** answers two questions and holds no connection. It emits text.
  - `find_unsupported_part(expression)` answers the first part of a formula no aggregate can
    answer, with a reason and its position, or None. It reads the formula's shape alone.
  - `build_aggregate_plan(expression, facts)` resolves the formula against one version into
    an `AggregatePlan`: the leaves to read from storage, the numbers the components already
    hold, the arithmetic over both as SQL, the conditions each `where` keeps, each division
    to check, the snapshot weighting and how many times a value counts its hours. A plan
    names no framework, so it crosses the storage port.
  - `build_aggregate_statement(plan)` renders the plan as one statement over two declared
    tables.
- **`NetworkWarehouse.read_expression_aggregate(key, plan)`** binds those two tables to what
  the backend holds and runs the statement. It answers one `ExpressionAggregate`: the number,
  and whether the formula held any cell.
- **`tz_ps_conductor.value_queries`** chooses the path, and puts the compiled answer through
  the same grouping code the engine's cells go through, so the two paths cannot answer
  different shapes.

### The two declared tables

| Table | One row per | Columns |
| --- | --- | --- |
| `expression_series` | number of a series the version holds | `component_type`, `component_name`, `attribute`, `timestep_index`, `value` |
| `expression_measures` | number of a measure a run wrote | `component_type`, `component_name`, `name`, `timestep_index`, `value` |

An implementer must cover every series the version holds, whether it keeps it inline in its
document or apart in parquet, and must leave out a row holding no number. On a version with
no run values the measures table is there and empty.

### The subset this part answers

`sum`, `mean`, `max` or `min` over the whole formula, holding:

- a number;
- a reference, with filters and one step through another component's reference;
- a measure, with or without a selection;
- `+`, `-`, `*`, `/`, unary minus and `abs`;
- `where` with two arguments, whose condition holds comparisons joined by `and`, `or` and
  `not`.

Each refusal names itself. The ones worth knowing:

| Refused | Why |
| --- | --- |
| A formula with no reduction of its own, such as `Generator.p` | The route reduces it, which part 2 reads |
| `sum(x, over=time)` and any reduction over one axis | It answers more than one number |
| A reduction inside a formula, and `count` | It answers after its own reduction |
| `curtailment`, `capacity_factor`, `market_value` | Each is worked out from other values |
| `mean(opex(...))` | A mean of `opex` divides the start-up and shut-down part by the snapshot count, not by the weighting |
| `objective()`, `total_timestep_weight()` | Neither is compiled yet |
| A three-argument `where` | Its otherwise value needs an outer join |
| A reference naming one component | It answers without the component dimension |
| A division inside a condition | Its refusal would be decided over the wrong cells |
| A formula over two component types | Alignment across types is not compiled yet |
| A step through a reference to a value that varies over time | See below |

### How the engine's rules are reproduced

- **A gap is a missing row.** Every join is an inner join and every leaf holds rows only
  where a value is held, so a cell survives exactly where the engine holds it. A `sum` then
  answers `coalesce(sum(...), 0.0)` and is marked held whatever it summed; every other
  reduction over nothing holds nothing.
- **A zero divisor refuses the whole formula.** Each division carries its own aggregate over
  its own cells: the leaves its two sides read, and the leaves of each enclosing condition.
  The engine decides from those cells alone, so a check over the whole formula's cells would
  miss a refusal. A flagged division raises `DivisionByZeroError` at its operator's position.
- **A sum scales a power and leaves an energy.** The plan counts how many times a value
  counts its timestep's hours, by the same rule `tz_ps_expressions.calculate_hours` applies.
  0 is a power, which a sum multiplies by the weighting; 1 is an energy, which it leaves. A
  mean divides the sum by the weight of every cell it counted.
- **A bus price and money take the objective weighting**, and a value that reads one keeps
  it, as PyPSA's revenue does.
- **An attribute that can vary over time may be one number.** A stored leaf carries a
  fallback: the number the component holds, or the framework's default. A component with no
  stored row for that attribute takes that number at every timestep, and only such a
  component does, so the stored rows stream as they are.
- **A step is resolved in Python.** `Generator.carrier.co2_emissions` becomes one number per
  generator before the statement runs, so the statement has no join to make and cannot be
  quadratic. That is why a step to a value varying over time is refused: it would need the
  join.
- **A non-finite number is absent.** A stored document spells one as a string and the
  statement drops a NaN, so neither reads as a wrong zero.

### What a request does now

Nothing changes until the path choice. The route still builds a `ValueQuery`, the conductor
still reads the document, the framework still supplies the lookup, and
`tz_ps_expressions` still parses and checks the formula, so a bad formula still answers
`422` before anything is read.

Then, for a request that asks for one number with a formula in the subset: no cell count, no
lock, one port call, and the one number through the same grouping code.

## Why this is not trivial

The two paths must agree exactly, and three of the engine's rules are not what SQL does by
default: a sum over nothing, a zero divisor, and which cells a refusal is decided over. The
third was found by the generated suite and not by the table.

Two more cost rules bind the statement. `backend/CLAUDE.md` records that an ordered
aggregate over a whole object is bounded by nothing, which part 2's `GROUP BY` must respect,
and that a connection over the bridge filesystem takes its settings from
`build_connection_settings`.

## Changes by package

- `backend/libs/tz_ps_expression_sql/`: the new package, its subset test, its plan, its
  statement, its two conformance suites and its plan refusals.
- `backend/libs/tz_ps_datawarehouse`: `read_expression_aggregate` and `ExpressionAggregate`
  on the contract and in all three backends, the shared answer reading
  (`_expression_answer.py`), the git and JSON path (`_expression_aggregates.py`), the
  PostgreSQL path in `_crossings.py`, both wrappers, and the contract suite
  `test_warehouse_expression_aggregates.py`.
- `backend/src/tz_ps_conductor`: the path choice in `value_queries.py`, the wiring in
  `project.py`, and `VersionValues.timestep_count`.
- `backend/pyproject.toml`: the layers row and the three hand-kept lists.
- `docs/specs/2026-11-30-scalar-formula-in-storage-design.md`.

Nothing changes in `contracts/openapi`, in `tz_ps_models`, in `tz_ps_http` or in the
frontend: the route, its body and its answer are as they were.

## Test plan

| Acceptance criterion | Test |
| --- | --- |
| The statement and the engine answer the same number | `test_conformance.py`: a table of formulas, each run both ways on one version, gaps, weightings and refusals included |
| A case nobody thought of is caught | `test_generated_conformance.py`: 300 generated formulas, both ways |
| Only what the statement gets right is admitted | `test_subset.py`: each admitted shape, and each refusal by its reason |
| What only the network says is refused too | `test_plan_refusals.py`: two component types, a step to a value over time, a formula reading no component; and the weighting and divisor facts a plan carries |
| Every backend answers the same numbers | `test_warehouse_expression_aggregates.py`: one network held inline and held apart, read through git, JSON, both async wrappers and PostgreSQL |
| A scalar formula is not counted as cells | `values_query.py`: the limit lowered to 1, the scalar formula answers and the same formula without its reduction is refused |
| A scalar formula reads no series into memory | `values_query.py`: the in-memory series read raises if called |
| Both paths answer one number alike through the route | `values_query.py`: the same request with the plan refused, and the two answers compared |
| A mean of `opex` keeps the engine's start-up costs | `values_query.py`, which already held this and now proves the refusal |

## What this part leaves to a later one

- **A grouped answer of a few rows,** which is decision 1's option B, with the batching the
  memory rule needs.
- **The reduction the query states rather than the formula.** A request for one number whose
  formula is a bare grid, such as `Generator.p` with no grouping, still takes the engine. Two
  spellings of one figure therefore take two paths, as they already do for a plain measure.
- **The built-ins,** `curtailment`, `capacity_factor` and `market_value`.
- **A three-argument `where`, `objective()`, `total_timestep_weight()`, a stepped reference
  over time, and a formula over two component types.** Each is refused by name today.
- **A figure worked out at a write,** which is what epic #2801 needs and what the compiled
  path makes nearly free.

## The measurement

The CO₂ formula over a synthetic run-values parquet of the 2019 zonal network's size,
2,643 generators by 8,760 snapshots, which is 23,152,680 values in a 225 MB file. Each run
is a fresh process that reads the file already on disk, on an Apple Silicon Mac, on
30 November 2026.

| DuckDB memory limit | Time | Peak RSS | Baseline |
| --- | --- | --- | --- |
| 1 GB | 1.15 s | 852 MiB | 68 MiB |
| 256 MB | 1.92 s | 439 MiB | 68 MiB |
| 128 MB | 1.96 s | 308 MiB | 69 MiB |

Two things this shows. **The peak follows the cap, not the network.** The engine's peak on a
formula of this shape is measured at 3.8 GiB on the issue, and it grows with the network;
this one is whatever the connection is allowed. **The formula answers at all,** which it
does not through the engine: the measure read runs out of DuckDB memory there.

The answer is the same number at each cap, to about 13 significant figures, and the same
number the engine gives on the same values, to about 13 significant figures. The last digits
move because DuckDB adds in a different order at each cap, which is why the conformance
suites compare with a tolerance and not bit for bit.

The script is not committed: it is a measurement, not a test. The tests that hold the
property are the lowered cell limit and the in-memory series read in
`tests/contract/values_query.py`.
