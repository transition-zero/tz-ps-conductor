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

### 7. How far this read checks what storage holds (new; a review round raised it)

**Decided: it matches the reader it replaces.** The owner chose this on 1 December 2026.
This read answers what the reader a value query uses answers, for the files the shipped
writers produce, and refuses only a shape it cannot answer the same way. The repository
holds two answers already: `read_series_arrays` and `_series_aggregates` refuse a
misindexed or a short series, and the value query's own reader checks no index. Checking
stored data further belongs to those readers, and is its own ticket.

### 8. What bounds the memory of several compiled reads at once (new; a review round raised it)

**Open: the owner's call.** The compiled read takes no evaluation lock, so several scalar
tiles on one page read at once, and the peak above and the spill above each multiply by the
count of requests. The table in this part measures one read at a time, so the numbers here
do not meet issue #2800's acceptance word for word, which asks that the peak stay within
the DuckDB cap. What this part shows instead is that the peak is a small multiple of the
cap and nearly flat in the network, where the engine's grows with the network to 3.8 GiB.

Two ways to close the gap:

- **Bound the compiled reads.** A semaphore built at the composition root beside the
  evaluation lock, sized from the DuckDB cap and the process budget, and held across the
  compiled read. About 40 lines over four files, plus a config key for the budget. It costs
  the page its concurrency, which is what the compiled path was built to give.
- **Amend the acceptance on #2800** to the claim this part makes, and leave the count of
  reads at once to operator sizing, as **What an operator must size for** below states.

Nothing is built for either until the owner chooses.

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
| `expression_series` | value of a series the version holds | `component_type`, `component_name`, `attribute`, `timestep_index`, `value` |
| `expression_measures` | component, measure and timestep a run wrote | `component_type`, `component_name`, `name`, `timestep_index`, `value` |

An implementer must cover every series the version holds, whether it keeps it inline in its
document or apart in parquet. A series carries a row for each value it holds, with `value`
as NULL where it holds no number there: that row is what tells a series of nothing but gaps
from a component that stores no series at all, which takes its one number instead.

A stored series that holds one timestep of the horizon twice is refused, not read. That is
the one shape a statement cannot answer the way a read of the values answers it: the read
puts each value at the place its index names, so one of the two wins, where the statement
reads both as cells and adds them, so `read_series_arrays` refuses such a series rather
than reading it. The check costs one group for each series the
formula reads.

Nothing else about a series' rows is refused, because the engine's own read of a value
query answers it. That read copies the rows into a handover (`write_input_series`) and
places each value at its index in an array of the horizon's length
(`read_staged_series`); it checks no index. So a timestep no row names is a gap, a row
past the horizon reaches no cell, and a series holding fewer rows than the document
declares reads the rest as gaps. A sibling read refuses two of those
(`_series_aggregates._validate_rows`). The owner settled which reader this one matches
(decision 7): the reader it replaces, for the files the shipped writers produce. Making
the value query's read refuse the rest is its own ticket, and needs a public home for the
error and a problem document, about 40 lines over four files.

A measure row holding no number is a gap, exactly as a series value holding none is. The
owner settled this by one line in the measure reader, `is_held[row] = ~np.isnan(...)`,
which makes it match the series reader beside it. A total then leaves a gap out, a mean
divides by the hours it has, a maximum ignores it and answers nothing where every cell is a
gap, and a stored zero is unaffected, because zero is a number. `tests/test_measure_gaps.py`
holds that reader, and the conformance suite holds the two paths against each other over a
measure with a gap in the middle of it.

Two narrower cases are left, and a read refuses both rather than answering a different
number. The engine repeats a measure's total over every timestep for a component that holds
a total and no rows over time, and it adds up two rows of one component, bus and timestep,
where one aggregate reads no cell for the first and reads the two apart for the second. Two
totals of one component and bus are the second case for a measure that is one number over
the horizon, where the total is the cell. For a measure that varies over time neither path
reads the total, so two of them are not refused.

The check costs one pass over the rows the formula reads, and it is exact for both
shapes. It groups by component and bus, which is a few thousand groups, and each group
counts the timesteps it holds a row at in a bitstring of one bit per timestep: about a
kilobyte for a year of hours, so two rows of one timestep light one bit and the count of
distinct timesteps comes out exact. A group per component and timestep would be one group
for every cell of the network, which is what this path exists not to hold; the bitstring
needs no such group. Only the rows a measure's own leaf reads are read, by measure name and
by component, because a row the formula leaves out reaches no cell of the answer. A row
whose timestep the horizon does not hold is left out as well: it reaches no cell on either
path, because the engine joins the axis of the horizon and the statement joins the weights.

A repeated timestep is refused only where nothing adds the rows up anyway. Where a
component holds a row per bus, the adapter is already adding a component's rows together,
which adds a repeated row the same way the engine does, so there is nothing to refuse.

An implementer also adds up the several rows one component can hold of one measure and
timestep, which a framework writes once for each bus a branch connects. `RUN_VALUES_COLUMNS`
records a row's identity as its component type, its component name and its bus, so `bus` is
the only column that can repeat a component's measure, and this adapter decides whether to
add anything up by counting each component's own buses. The adding belongs to the
implementer, which knows how many of its rows carry a port: a statement that added them
itself would hold one group for every component and timestep of the network, which measured
at twice the memory. On a version with no run values the measures table is there and empty.

### The subset this part answers

`sum`, `mean`, `max` or `min` over the whole formula, holding:

- a number;
- a reference, with filters and one step through another component's reference;
- a measure, with a selection;
- `+`, `-`, `*`, `/`, unary minus and `abs`;
- a condition, as the whole of a `mean`, which counts 1 where it holds and 0 where it does
  not: that is how a share of hours is asked for, and the language takes a condition in a
  `mean` and nowhere else a reduction reads;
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
| A measure with no selection, such as `sum(supply())` | It reads every component that holds the measure, across types |
| A formula over two component types | Alignment across types is not compiled yet |
| A step through a reference to a value that varies over time | See below |

### How the engine's rules are reproduced

- **A gap is a missing row.** Every join is an inner join and every leaf holds rows only
  where a value is held, so a cell survives exactly where the engine holds it. A `sum` then
  answers `coalesce(sum(...), 0.0)` and is marked held whatever it summed; every other
  reduction over nothing holds nothing.
- **A zero divisor refuses the whole formula.** Each division carries its own aggregate over
  its own cells, because the engine lines the two sides of a division up with each other
  alone and decides from those cells. So a check carries three things of its own:

  - the leaves its two sides read, and the leaves of each enclosing condition;
  - the components those leaves' own references all match, which is wider than the whole
    formula's axis wherever another part of the formula carries a filter;
  - every `where` condition that leaves one of its cells out, whether that `where` encloses
    the division or sits inside either of its sides.

  A check over the whole formula's cells would miss a refusal the engine makes, and one
  without the conditions inside its own sides would refuse a formula the engine answers. A
  flagged division raises `DivisionByZeroError` at its operator's position, and
  `tz_ps_conductor` turns that into the same `422 invalid-derived-values` the engine's
  refusal answers.
- **A sum scales a power and leaves an energy.** The plan counts how many times a value
  counts its timestep's hours, by the same rule `tz_ps_expressions.calculate_hours` applies.
  0 is a power, which a sum multiplies by the weighting; 1 is an energy, which it leaves. A
  mean divides the sum by the weight of every cell it counted.
- **A bus price and money take the objective weighting**, and a value that reads one keeps
  it, as PyPSA's revenue does.
- **A mean divides by the weight of the cells it counted**, so it holds a number only where
  that weight is more than nothing. Counting the cells instead would answer a held zero for
  a formula whose cells all sit at timesteps that weigh nothing.
- **An attribute that can vary over time may be one number.** A stored leaf carries a
  fallback: the number the component holds, or the framework's default. Only a component
  that stores no series at all takes it, at every timestep. A component whose stored series
  holds nothing but gaps holds no cell, because the engine reads a stored series as it is
  and never falls back from it. That is why a gap is a row of the series table and not an
  absent one.
- **A step is resolved in Python.** `Generator.carrier.co2_emissions` becomes one number per
  generator before the statement runs, so the statement has no join to make and cannot be
  quadratic. That is why a step to a value varying over time is refused: it would need the
  join.
- **A NaN is absent and an infinity is a number.** A stored document spells both as a
  string, and the one reader of a stored series reads both; the statement then drops the
  NaN and keeps the infinity, as the engine's `~isnan` does. So the same series answers
  alike whether the version keeps it inline or in parquet.
- **A number in the formula is cast from its own text.** DuckDB reads `0.927` as a
  `DECIMAL` and casts that to `DOUBLE`, which can move the last bit, so the statement
  writes `CAST('0.927' AS DOUBLE)`, which DuckDB reads with the same parser Python used.
  Without it `sum(Generator.p / (0.9279221811391891 - 0.9279221811391892))` answers a
  number in numpy and a division by zero in SQL.
- **A NaN that arithmetic makes is read as numpy reads it.** An infinity is a held number,
  so `inf - inf` is a held NaN, and numpy and DuckDB do not agree about one. numpy answers
  false for every comparison that reads a NaN, and true for `not equal`; DuckDB orders a
  NaN above every number, so it answers true for `>` and `>=` and holds two NaNs equal.
  numpy's `min` answers the NaN, and DuckDB's own skips it. So each comparison carries an
  `isnan` guard, and a `min` answers a NaN where any cell holds one.

### What a request does now

Nothing changes until the path choice. The route still builds a `ValueQuery`, the conductor
still reads the document, the framework still supplies the lookup, and
`tz_ps_expressions` still parses and checks the formula, so a bad formula still answers
`422` before anything is read.

Then, for a request that asks for one number with a formula in the subset: no cell count, no
lock, one port call, and the one number through the same grouping code.

## Why this is not trivial

The two paths must agree exactly, and several of the engine's rules are not what SQL does by
default. A sum over nothing, a zero divisor, which cells a refusal is decided over, which
components a division lines up, a division that reads no component at all, what a `where`
inside a division leaves out, a stored series of nothing but gaps, an infinity held inline,
a NaN in a comparison or a `min`, a component's several port rows, and the weight a mean
divides by: each is a place where the obvious statement answers a wrong number with no
error. The generated suite
and the council found most of them, not the readable table.

Two more cost rules bind the statement. `backend/CLAUDE.md` records that an ordered
aggregate over a whole object is bounded by nothing, which part 2's `GROUP BY` must respect,
and that a connection over the bridge filesystem takes its settings from
`build_connection_settings`.

## Changes by package

- `backend/libs/tz_ps_models`: the four errors a formula is refused with, moved here from
  `tz_ps_expressions` because the engine and the warehouse both raise them and every
  package depends on this one. They keep one base class under `ModelsError`, which is
  itself a `ValueError`.
- `backend/libs/tz_ps_expressions`: five names published, so the plan applies the engine's
  own rules instead of a copy of them: `calculate_hours`, `find_solved_attribute`,
  `SOLVED_SUFFIX`, `OBJECTIVE_WEIGHTING` and `PRICE`. Its own `errors.py` is gone.
- `backend/libs/tz_ps_files_calliope`, `backend/libs/tz_ps_solver_pypsa` and
  `backend/libs/tz_ps_workflow`: each reads those four errors from their new home.
- `backend/libs/tz_ps_expression_sql/`: the new package, its subset test, its plan, its
  statement, its two conformance suites and its plan refusals.
- `backend/libs/tz_ps_datawarehouse`: `read_expression_aggregate` and `ExpressionAggregate`
  on the contract and in all three backends, the shared answer reading
  (`_expression_answer.py`), the git and JSON path (`_expression_aggregates.py`), the
  PostgreSQL path in `_crossings.py`, both wrappers, `MisindexedMeasureError`, the spill
  directory each connection takes in `_series_codec.py`, the absent total a measure's
  grouped reader now answers as a gap (`_run_values.py`), and the suites
  `test_warehouse_expression_aggregates.py`, `test_expression_measure_ports.py`,
  `test_expression_series_shape.py`, `test_expression_inline_series.py` and
  `test_duckdb_limits.py`.
- `backend/src/tz_ps_conductor`: the path choice in `value_queries.py`, the wiring in
  `project.py`, `VersionValues.timestep_count`, the measure reader's rule that a row
  holding no number is a gap, the staged series reader's gap, which DuckDB answers as a
  masked value and numpy was reading as the 0.0 under the mask, one opener for the six
  DuckDB connections in `series_patch.py`, and the suites `tests/test_measure_gaps.py`
  and `tests/test_staged_series_gaps.py`.
- `backend/pyproject.toml`: the layers row and the three hand-kept lists.
- `docs/specs/2026-11-30-scalar-formula-in-storage-design.md`.

Nothing changes in `contracts/openapi`, in `tz_ps_http` or in the frontend: the route, its
body and its answer are as they were. A read that refuses a corrupt measure file answers
500, because no transport maps `MisindexedMeasureError` and no caller can act on it.

## Test plan

| Acceptance criterion | Test |
| --- | --- |
| The statement and the engine answer the same number | `test_conformance.py`: a table of formulas, each run both ways on one version, gaps, weightings and refusals included |
| A case nobody thought of is caught | `test_generated_conformance.py`: 300 generated formulas through the shape gate, of which the planner answers about 240, each both ways. A test holds that share, so it cannot fall away unnoticed |
| A NaN answers alike | `test_conformance.py`: five formulas over a component whose solved capacity is an infinity, so arithmetic on it makes a NaN |
| A division between two numbers is refused | `test_conformance.py`: a filter that matches nothing beside `1 / 0` |
| A measure's port rows are added however they are written | `test_expression_measure_ports.py`: a second port at one timestep alone, and absent from the totals |
| A share of hours answers in storage | `values_query.py`: `mean(Generator.p_max_pu > 0.4)` with the cell limit lowered to 1, which answers 0.75, and the same formula refused when it must go to the engine |
| Stored measure rows of the wrong shape are refused, not answered | `test_expression_measure_ports.py`: a total standing alone, a repeated timestep, a repeated timestep beside a missing one, and the repeat it answers because the ports are added up anyway |
| A measure's gap is a gap in both readers | `tests/test_measure_gaps.py` on the reader, and `test_conformance.py` over a measure holding no number at one timestep |
| A measure reads the file a solve wrote | `values_query.py`: three formulas over `supply` on the solved version, each both ways, and none of them zero |
| A division between two numbers under a condition that holds for nothing | `test_conformance.py`: three formulas whose `where` reads no component |
| A measure's gap is a gap, at a port as well | `test_expression_measure_ports.py`: a NaN at one port of a branch makes that whole cell a gap, because the engine adds the ports up first |
| Only the series the formula reads are bound | `test_expression_inline_series.py`: by component and by attribute, and `test_postgresql_expression_series.py` for the rows PostgreSQL sends |
| A stored series holding one timestep twice is refused, and every other shape is read as the engine reads it | `test_expression_series_shape.py`: one timestep held twice, a timestep skipped, fewer rows than the document says, none at all, a row past the horizon, and a component the formula leaves out holding any of them |
| Only what the statement gets right is admitted | `test_subset.py`: each admitted shape, and each refusal by its reason |
| What only the network says is refused too | `test_plan_refusals.py`: two component types, a step to a value over time, a formula reading no component; and the weighting and divisor facts a plan carries |
| Every backend answers the same numbers | `test_warehouse_expression_aggregates.py`: one network held inline and held apart, read through git, JSON, both async wrappers and PostgreSQL |
| A scalar formula is not counted as cells | `values_query.py`: the limit lowered to 1, the scalar formula answers and the same formula without its reduction is refused |
| A scalar formula reads no series into memory | `values_query.py`: the in-memory series read raises if called |
| Both paths answer one number alike through the route | `values_query.py`: the same request with the plan refused, and the two answers compared |
| A mean of `opex` keeps the engine's start-up costs | `values_query.py`, which already held this and now proves the refusal |
| A division's refusal is decided over its own cells | `test_conformance.py`: two formulas whose filter keeps the zero divisor's component out of the answer, and two whose `where` keeps it out of the division |
| A stored series of nothing but gaps holds nothing | `test_conformance.py` on the fixture, and `test_warehouse_expression_aggregates.py` on each backend, inline and apart |
| An infinity answers alike inline and apart | `test_warehouse_expression_aggregates.py`, on a version of its own |
| A mean over cells that weigh nothing holds nothing | `test_conformance.py`, on a source whose every timestep weighs nothing |
| A component's port rows are added before the formula reads them | `test_expression_measure_ports.py`: a `max` of a measure held twice per component, and the same with one row each |
| A compiled zero divisor answers `422`, not `500` | `values_query.py`: the problem type and the operator's position |

## What this part leaves to a later one

- **A grouped answer of a few rows,** which is decision 1's option B, with the batching the
  memory rule needs.
- **The reduction the query states rather than the formula.** A request for one number whose
  formula is a bare grid, such as `Generator.p` with no grouping, still takes the engine. Two
  spellings of one figure therefore take two paths, as they already do for a plain measure.
- **The built-ins,** `curtailment`, `capacity_factor` and `market_value`.
- **A three-argument `where`, `objective()`, `total_timestep_weight()`, a stepped reference
  over time, a formula over two component types, and a measure with no selection.** Each is
  refused by name today.
- **A figure worked out at a write,** which is what epic #2801 needs and what the compiled
  path makes nearly free.

## The measurement

**What was measured.** `read_expression_aggregate` of the git and JSON adapter, the call a
read of a stored version makes, over synthetic parquet of the 2019 zonal network's size:
2,643 generators by 8,760 snapshots, which is 23,152,680 values in a 191 MB run-values file
and as many again in a 191 MB series file, both of random numbers so neither compresses
away. Each run is a fresh process that reads the files already on disk, and binds the views
as a stored version's read binds them. Git's own copy of a commit's blobs to disk is not in
it, and that copy is the whole cost of the partitions a plan names. On an Apple Silicon Mac,
1 December 2026, with a baseline process at 55 MiB. `MiB on disk` is the largest the DuckDB
temporary directory grew while the read ran.

| Formula | What it reads | Cap | Time | Peak RSS | MiB on disk |
| --- | --- | --- | --- | --- | --- |
| the run summary's CO₂ figure | one measure, 23,152,680 values | 1 GB | 0.77 s | 931 MiB | 0 |
| | | 256 MB | 1.00 s | 500 MiB | 380 |
| | | 128 MB | 1.11 s | 371 MiB | 492 |
| `sum(supply(Generator) * Generator.p_max_pu)` | a measure and a series joined, 46,305,360 values | 1 GB | 1.94 s | 1,592 MiB | 949 |
| | | 256 MB | 2.24 s | 671 MiB | 1,769 |
| `sum(supply(Generator))` | the same measure, where one component of the 2,643 holds a second port | 1 GB | 1.58 s | 1,329 MiB | 1,206 |
| | | 128 MB | 1.55 s | 442 MiB | 2,183 |
| `sum(Generator.p_max_pu)` | one series held apart, 23,152,680 values | 1 GB | 0.73 s | 252 MiB | 0 |
| | | 96 MB | 0.73 s | 256 MiB | 0 |
| `sum(Generator.p_max_pu)` | 2,643 series of 168 values held inline | 1 GB | 1.19 s | 214 MiB | 0 |

A formula that reads a measure pays one pass for the measure shape check, and a formula
that reads a series pays one pass for the series shape check. Each counts a group's
timesteps in a bitstring. `count(DISTINCT timestep_index)` answers the same number and
holds one entry for every cell: on the series read above it measured three times the time,
six times the peak memory and 420 MiB of spill, where the bitstring adds 0.1 s and no
spill.

The series read answers at a 96 MB cap and runs out of DuckDB memory at 64 MB, where the
bitstrings of 2,643 series of a year of hours take 2.9 MB in each thread beside the scan.

**A component that holds a row at more than one bus has its rows added up, and only that
component's.** A sum over every row of the measure would hold one group for every cell of
the network: on the file above, where one component of the 2,643 holds a second port, it
ran out of memory at a 128 MB cap, and the row above shows that file answering.

**Two leaves that both vary over time need the largest cap of any shape here.** A formula
such as `sum(Generator.p_max_pu * Generator.p_min_pu)` joins the two on component and
timestep, and DuckDB holds or spills one side of that join. Over 46,305,360 values it
answers at a 1 GB cap, which is the default, in 3.06 s at 1,547 MiB of process memory and
1,033 MiB of spill, and it runs out of DuckDB memory at a 256 MB cap. One leaf over time
answers at 96 MB and a measure joined with a series answers at 256 MB. So above some
network size such a formula fails with an error no transport maps, where the engine's own
path answers 422 because the cell count passes its limit. Two ways to close that are a
refusal in the gate, which would send a formula the statement answers today back to the
engine, and a fallback to the engine when DuckDB runs out of memory, which would answer
whatever the engine answers: about 25 lines over four files, and the owner's call.

The shape check holds one bit for each timestep of each group it reads, which is 1,095
bytes for a year of hours and 2.9 MB over 2,643 series. A horizon of 35,040 quarter hours
over 15,000 components is 4,380 bytes for each, 66 MB in all, and each thread holds its
own, so such a read wants a cap of a few hundred MB. That is arithmetic, not a measurement.

Four things these show.

**The peak grows far more slowly than the network.** At a fixed 256 MB cap, the CO₂ figure
over four network sizes:

| Generators | Values read | Time | Peak RSS | MiB on disk |
| --- | --- | --- | --- | --- |
| 330 | 2,890,800 | 0.35 s | 253 MiB | 0 |
| 661 | 5,790,360 | 0.71 s | 334 MiB | 0 |
| 1,321 | 11,571,960 | 0.89 s | 437 MiB | 120 |
| 2,643 | 23,152,680 | 0.86 s | 468 MiB | 377 |

Eight times the network costs 1.8 times the memory, and the rest goes to the temp
directory, which does grow with the network. The engine's own peak grows with it in step,
and the issue measures that at 3.8 GiB. So the claim this part makes is that the peak is a
small multiple of the cap and nearly flat in the network, not that it is fixed.

**The CO₂ figure answers at all,** which it does not through the engine, where the measure
read runs out of DuckDB memory. Every other number here answers the same on both paths.

**A short horizon is the costly case, not a long one.** A series of at most
`DEFAULT_MAX_INLINE_SERIES_LENGTH` values stays in the document, so a network of 168
snapshots keeps every series inline, and those values travel into DuckDB one statement per
series. Inserting them one row at a time instead measured 42.40 s and 1,180 MiB for the
same read, against 1.57 s and 536 MiB. The values of an inline series are already Python
objects in the parsed document, so that read holds one per value whatever the statement
does; a series held apart holds none.

**A fallback must not read its leaf twice.** The leaf that falls back names the components
the version stores it for in a part of its own. Reading its own rows again instead made
DuckDB hold all of them: the same read then needed more than a 64 MB cap and answered
nothing at all, where it now answers in 0.46 s.

**What an operator must size for.** The compiled read takes no lock, where the engine's
path holds the one-at-a-time evaluation lock. So the API's share is the count of requests at
once times the peak above, and the temp directory's share is that count times the spill
above. Each connection spills into a directory of its own: two that share one write the
same file names, and one then answers an IO error about a corrupt temporary file while the
other runs.

**How closely the two paths agree.** The answer is the same number at each cap, to about
13 significant figures, and the same number the engine gives on the same values wherever
the engine answers at all, which the conformance suites hold formula by formula. The last digits move because DuckDB adds in a different order at each
cap, and in another order again than numpy's own pairwise sum, which is why the conformance
suites compare with a tolerance and not bit for bit. The tolerance holds for values of one
scale. A formula whose terms cancel each other out, such as a series holding 1e16 beside 1
and -1e16, can answer a different number on each path by more than that tolerance, and
neither answer is the more correct one. The port's docstring records this.

The script is not committed: it is a measurement, not a test, and no test bounds the peak
or the spill. What the tests hold is the choice of path: `tests/contract/values_query.py`
answers a scalar formula with the cell limit lowered to one, and fails if the read of the
series into memory is called at all. A number above is a measurement of one synthetic
workload on one machine, not a promise the suite keeps.
