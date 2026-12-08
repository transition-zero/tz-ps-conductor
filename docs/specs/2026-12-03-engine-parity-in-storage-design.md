# Engine parity in storage

Status: in progress. Owner decision of 2026-12-03.

## Why

`docs/specs/2026-12-03-formula-subset-in-storage-design.md` moved every value query into
one compiled DuckDB statement. The owner wants the numpy engine
(`tz_ps_expressions.evaluation`) deleted.

**The rule: the statement must answer every formula the engine answers.** A formula the
engine also refuses is not a gap. A refusal of the language itself, such as a sum that is
neither a power nor an energy, is not a gap either.

## 1. A mean of opex with no selection

`opex` charges a start-up and a shut-down once, whatever the hours of its timestep. So a
mean divides that part by the number of cells and the rest by the weighting. One component
type declares the charge as a pair of attributes, the event and its cost.

**Decided: read a pair for each type, and add them.** A component of another type charges
0 for that pair. A type that declares no pair adds nothing.

The read of the cost must name the component type and the name. Two types can hold one
name, and a read by name alone charges a link the start-up of the generator of that name.

## 2. A mean of opex of one named component

**Decided: read the charge as one number for each timestep,** in the shape of the measure
beside it, not as a join for each component.

## 3. A reduction of opex inside a mean

**Decided: a reduction that removes the time axis answers no once-charged part.** Its cells
already hold the charge, and nothing divides by the weighting again. The engine decides
the same way. A reduction over the components keeps the time axis, so section 5 gives it a
part.

## 4. A where that reads a shared value in one branch

One aggregate reads a cell only where every value the cell names is held. So a leaf that
one branch of a `where` alone reads must join on the left. Otherwise it removes the cell
from the other branch too.

**Decided: every kind of leaf can join on the left.** This includes a value for each
timestep, a reduction written inside the formula, and the one number such a reduction
answers for the whole version. The one number joins with `ON TRUE`, because it holds no
timestep. An optional leaf never leads a statement, because it adds no row of its own.

A condition that joins a gap with `and` or `or` is a gap. SQL answers `NULL OR true` as
true, but the engine answered a gap.

## 5. A once-charged part through a reduction over the components

A reduction over the components leaves one value for each timestep, and the cells around it
divide by the weighting. So each of those values must carry its own once-charged part.

**Decided: such a reduction answers a second column beside its value,** named
`<alias>_once`. A sum adds the parts of its cells. A mean divides that total by what it
counted. A maximum, a minimum and a count answer no part. Each rule is the engine's rule.

## 6. A value reading several component types beside two reading one each

The engine aligns one operation at a time, and reads the key from the two sides of that
operation alone. Where one side holds rows of several types, the key is the type and the
name. Otherwise the key is the name alone. In `sum(supply() + Generator.p_nom -
Link.p_nom)`, the subtraction pairs a generator with the link of that name.

**Decided: the plan reads the axis by the same walk, one operation at a time.** Each node
answers the components it covers, named as the engine names them. An operation keeps the
components that both its sides hold.

**A measure or a built-in with no selection reads the one component type in force.** The
walk carries the type that every row of the node carries. A `where` can rename rows, so in
`sum(where(Generator.p_nom > 0, supply() - Link.p_nom))`, `supply()` must still read the
links. A node of several types leaves the type in force as it is. A reduction written
inside the formula clears it, because the reduction reads its own axis.

A leaf of one type joins on the name. A leaf of several types joins on the type and the
name. A built-in whose formula differs by type, such as `curtailment()`, builds the part of
each type over the components of that type, and the statement joins the parts.

## 7. The cells a derived value answers

**Decided: one group for each component answers the grid.** The derived-values route asks
for a grouped plan with one group for each of the plan's components, and a `sum` over each
group. So the statement answers one row for each component and timestep. `Cells.once` is
not carried, and nothing reads it.

## 8. A network that holds no stored version

Two callers hold their values and do not store them:

- A workflow `calculate` step reads the network that the `solve` step handed over.
- A reference preview against a draft reads series under the names the draft gives them.

**Decided: the same statement answers both, over rows the caller gives.** The caller reads
the series and measures the plan names into arrays. It registers them as the two tables the
statement reads (`build_held_aggregate_reader`, `tz_ps_datawarehouse`). So a formula gives
one number whether its network is saved or not.

**The contract of `Network.calculate_derived_value` stays as it was.** This reverses the
decision of 2026-12-03 to read the stored version. Do not change it to read the stored
version: the workflow `calculate` step runs before the `save` step.

A saved headline figure, such as total emissions, uses the same reader.
`tz_ps_datawarehouse.figure_metadata` answers each declared figure over the rows the write
holds. The write-time guard, `MAX_EXPRESSION_CELLS`, stays. A figure stores the cells it
read, so a reader can tell a sum of nothing from a true zero. A network that no project
holds runs at the default DuckDB memory cap.

## 9. The engine is deleted

The parts of `evaluation.py` that the compiler and the checks of the conductor read moved
to `value_source.py`. `tz_ps_expressions` does not import numpy.

**Decided: the conformance suite keeps the engine's numbers, not the engine.**
`libs/tz_ps_expression_sql/tests/captured_answers.json` holds the engine's answer, or its
refusal and the place of the refusal, for each formula the suite asks. Each test compares
the statement against that file.

**The file is the contract.** A change to a number in it changes what the language means,
and is never a fix. A formula added to the suite carries the answer it must give.

## 10. The last grid, the lock and the cell limit

**Decided: delete the measure path, the lock and the cell limit.** The grouped statement
answers every plain measure, so no read builds a grid of components and timesteps in this
process. `get_evaluation_lock`, `MAX_QUERY_CELLS` and `validate_cell_count` are gone.

A cell count is the wrong bound, but the process still needs a bound. Storage answers one
row for each group and timestep, and a group for each component grows with the components.
Two limits stand. Each raises `QueryTooLargeError`, which answers 422.

- `ReadLimits.validate_read_size` counts what a read holds: its groups times its columns.
  Section 16 gives the limit.
- `validate_answer_size` counts what the caller receives, after the time window. Its limit,
  `MAX_ANSWER_NUMBERS`, is 60,000,000. A query of several formulas counts them together.

One limit does not do. A plan with a reduction inside the formula reads the whole horizon,
but its answer holds only the window (section 11).

A read too large for DuckDB fails through the DuckDB memory cap, and answers 422
`query-too-large`.

## 11. The time window reaches the statement

**Decided: the grouping carries the window, and the statement reads it alone.**
`AggregateGrouping.window` holds the first timestep and one past the last. The statement
narrows the time axis, the weighting every cell joins, and the `WHERE` of each stored read.

Each answered row names its place in the whole horizon. The arrays the caller fills start
at the first timestep of the window (`_ReadAxis` in `value_queries`), and `PreCombined`
gives the caller the horizon. `validate_read_size` counts the window, because the arrays
hold only the window.

**A plan that holds a reduction written inside the formula takes no read window.**
`Generator.p / sum(Generator.p, over=time)` divides by the total of the year, not of the
window. The weighting still narrows the answer.

- A division inside such a reduction checks its divisor over the whole horizon.
- A division outside it checks the window alone.
- A division checks only the cells where both sides hold a value, as the engine does.
- A division inside a reduction refuses only where a branch around that reduction selects
  it. A `where` around a reduction does not remove the cells of the reduction.

Two reads stay wide on purpose:

- The scan that names which components store a series reads every timestep. A component
  whose series lies outside the window must not read its fallback.
- The buckets stay in this process, because they reshape what the window holds.

A window on a formula with no time axis, such as `sum(Generator.p)`, narrows what it
reduces. `AggregatePlan.first_timestep` places the window in the axis of the version.

## 12. The answer crosses as columns, not as rows

**Decided: the read answers one packed array for each column.** `AggregateCells` holds
them, with `group` and `timestep` as None where the answer holds no such axis. `read_one`
serves the callers that want one cell. The callers that fill a grid scatter by index. A row
read as a tuple and a cell costs about 306 bytes for each number, and a column about 42.

**A split by sign sums each sign on its own,** in `answer` and in `negative`. The whole sum
less the part below zero loses a small part in a large one.

A count answers only the groups that some component adds a cell to. A count with no key,
over components that hold no cell, answers 0.

## 13. A leaf the version holds no series for is static

An attribute can be declared to vary over time while the version stores no series of it,
as with `Generator.marginal_cost` on `Demo/elec`. A plan that reads the declared capability
crosses each fallback number with every timestep.

**Decided: a plan compiles against what the version holds, and every other caller asks what
the attribute may hold.** `VersionValues.build_as_read` answers the first, and
`find_attribute` the second. The source is `NetworkDocument.series`, so the read never
touches parquet.

Six limits apply:

- **An input only.** A solve writes a variable or a result, and neither may be static.
- **A version with at least one timestep only.** With no timestep, a read of
  `Generator.p_max_pu` must answer no value, not its framework default.
- **A plan only.** A version that stores no series must not make an attribute legal as a
  key or a filter.
- **A value query's plan only.** The cells route, the reference preview and the
  constraints preview publish the cells, and the time axis is part of their body.
- **A formula that does not count the timesteps only.** A sum or a count over time grows
  with the horizon. `_build_plan` decides it, and reads a built-in through its own formula.
- **A request that neither counts nor names the timesteps only.** `over_time: "sum"`
  counts them, and a `time` key or a window names them. `_build_plan` plans against the
  declared capability first, reads the unit, then plans again shorter where the numbers
  stay the same. Section 15 narrows this limit.

**No answer changes.** The short read only removes an axis along which the answer repeats
one number.

**A reduction over the components of a value with no time axis answers one number.**
`_find_removed_axis` records the axis from the value the reduction read, not from the word
written, and `_build_reduced_once` reads the same axis. Otherwise DuckDB refuses a timestep
column that does not exist. `STATIC_REDUCTION_PAIRS` holds the formulas that prove it.

## 14. The statement reduces over time where the answer holds no time axis

**Decided: the statement reduces over time itself where nothing the caller does afterwards
needs a row for each timestep.** It then answers one row for each group, and
`validate_read_size` counts that. So `supply(Generator)` by component, with no time key and
no window, answers at any component count.

`_find_statement_reduction` decides it. Four things leave the reduction to the caller:

- A `time` key, because the answer holds the axis.
- A time window, because it narrows the rows before anything reduces them.
- A `count`, which answers one row for each group already.
- A sum over time of a value that is neither a power nor an energy, which the caller
  refuses.

The reduction scales each timestep by the weighting unless the value is already an energy,
as `Cells.build_sum_scale` does. A mean divides by the weighting of the timesteps that held
a cell, never by their count. A group whose weighting adds up to zero holds no value.

**A mean over the components moves into the statement with it,** because the mean over
time of the sums is not the mean over time of the means. `GROUPED_AGGREGATES` admits
`mean`, and `build_grouped_plan` asserts that a plan takes it only with a reduction over
time.

**The caller still folds rows** for the rank of a key's values and for a limit that keeps
`other`. Only a sum over the components with a sum over time folds the same either way.
`_can_fold_reduced_rows` admits every other pair only where no row folds: no limit keeps
`other`, and the request has one key or none. **`cell_count` carries 1 for this shape**,
because one answered row is one group.

`varies_over_time` and the `time` of the answer do not change, so a reader cannot tell
which side reduced it. `_build_reduced_time` builds them from the plan.

**This is one rule with two implementations,** because the caller still reduces every shape
with a time axis. `test_a_statement_that_reduces_over_time_answers_what_the_caller_answers`
asserts that the two agree. The captured engine answers do not cover this reduction.

## 15. A component that stores no series is read once, not at every timestep

On `Demo/elec`, 18,180 of 26,803 generators store no `Generator.p_max_pu` series and read
one fallback number. Written out at each timestep, those rows run past the 1 GiB DuckDB
cap.

**Decided: where a component's cell cannot change between two timesteps, the statement
reads that cell once, and the timesteps the answer keeps stand in for the rows.**

`_find_folded_fallback` folds only where all of these hold:

- The formula reads one stored leaf over time, and that leaf has a fallback.
- Every other leaf is one number for each component, such as `p_nom`.
- It reads no shared value over time, no reduction inside the formula, no division that
  refuses from its own cells, and no once-charged part.
- The leaf is not a read by name and not optional, and the formula does not test the type.
- The answer does not split its cells by sign.
- The formula is a power, because only a power takes a sum over time of value times weight.

The stored series are one part, and the components that store none are the other. Each
answer combines the two parts as it combines cells. A sum or a mean adds the sums and the
counts. A maximum or a minimum takes the extreme of the two, and a NaN in either part makes
a minimum a NaN. A static component counts once where the answer keeps any timestep. A
reduction of the whole formula adds each static value times each timestep's weight, not
times the total weight, because an infinity weighed by zero is a NaN.

- **A gap is not a missing series.** A component that stores any row, gaps included, never
  reads its fallback. The statement tests `<alias>_names`.
- **A fallback that is NaN still makes a cell.**
- **A static cell weighs the sum of the weights,** not the number of timesteps.

**A short plan that still varies over time is taken by every request.** Only a short plan
with no time axis left keeps the sixth limit of section 13. `_can_take_short_plan` decides
it. The short plan must also weigh each timestep alike (`_is_alike_over_time`):

- **The weighting must not change.** A static value carries no weighting, so the plan takes
  the weighting of the value left over time.
- **The formula must reduce nothing inside it.** A reduction over time of one number reads
  no weight, but a reduction of a series reads all of them.

A request that names or counts the timesteps builds the short plan only where a stored leaf
keeps its time axis (`_can_keep_time`). A short plan with no time axis left must read only
snapshots that weigh something (`_has_weight_at_every_snapshot`).

## 16. Value queries wait for room in the read budget

The page sends one `values:query` request for each card, at most 6 at once.

**Decided (owner, 2026-12-07): a limit inside the API process, not a DBOS queue.** This is
option 1 of issue #3013.

- **The budget is `storage.read_memory_budget_bytes`, 6 GiB by default.** The config
  refuses a budget that is not larger than `storage.duckdb_memory_limit_bytes`.
- **Each value query reserves the DuckDB limit and 150 bytes for each number it reads.**
  The numbers are its groups times its columns, over all its formulas.
  `BYTES_PER_HELD_NUMBER` in `read_limits.py` is the 150.
- **A query that alone needs more than the budget is refused with `422 query-too-large`,
  before it waits.** The limit is the budget less the DuckDB limit, divided by 150: at the
  defaults, 35,791,394 numbers, or 4,085 groups over an hourly year.
- **A query waits until its bytes are free, with no time limit.** Queries start in the
  order they asked (FIFO). So a small query never starts ahead of a large one that waits.
- **A waiting query holds no thread.** The async route plans in a thread, then awaits
  `ReadBudget.run_read`, which runs the read in a thread when the bytes are free.
- **The reservation covers the storage reads and the fold that follows,** not the document
  read and the plan, because the route needs the plan to know the size.
- **A query whose client disconnects stops waiting, and its read never starts.** A read
  that already runs holds its bytes until its thread ends.
- **The MCP chart tool takes the same path.**
- **The JSON write runs in a thread outside the reservation.** On the event loop it would
  stop every other request.

## Two wrong answers with one cause, in how a branch scopes its conditions

The owner must decide what the first formula answers.

- `mean(where(1 > 2, Generator['missing'].p_max_pu, Generator['g2'].p_max_pu))` answers
  nothing. `mean(Generator['g2'].p_max_pu)` answers 0.75.
- `mean(where(1 > 0, where(Generator['g1'].p_max_pu > 0, 1, 2), 3))` answers 2.0. g1
  holds only gaps. The inner `where` alone answers nothing, which is the engine's answer.

The cause: a condition raised inside a branch does not reach the cell around it. The fix
belongs in `_build_branch`. A missing number must still gap every cell it reaches through
arithmetic. The conformance generator cannot find these, because no condition it writes
reads a one-name reference.

## What this part leaves to a later one

- The two wrong answers above, once the owner decides the first. About 40 to 80 lines.
- A mean, a maximum or a minimum by two keys still reads one row for each timestep, because
  the fold of the caller needs the cells (section 14).
- A check that both reads of a request met one network, through the record
  `ExpressionAggregate` carries. About 20 lines and a test for each adapter.
- A plan reads a named component's whole series before either guard.
- A malformed run-values file answers 500 through `MisindexedMeasureError` or
  `MisindexedSeriesError`. A fix needs a new problem type, a contract change for the owner.
- A reduction over time with one group for each component still crosses each static group
  with every timestep. About 40 lines in `_statement.py` and one shape in the fold test.
- A figure over arithmetic of reductions records one held cell. About 30 lines in
  `figure_metadata.py`.
- `build_version_values` takes a boolean flag, `is_solved`. Two functions replace it. About
  30 lines.
