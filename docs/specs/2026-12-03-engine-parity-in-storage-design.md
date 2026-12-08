# Engine parity in storage

Status: in progress. Owner decision of 2026-12-03.

## Why

`docs/specs/2026-12-03-formula-subset-in-storage-design.md` moved every value query into
one compiled DuckDB statement and left a list of formulas the statement refuses. The owner
wants the numpy engine (`tz_ps_expressions.evaluation`) deleted. The engine answers each of
those refused formulas today, so a deletion would take answers away from a user.

**The rule this part works to: the statement must answer every formula the engine answers,
before the engine goes.**

## How a refusal was shown to be a parity gap

Each refused formula was run through the engine on the conformance fixture. Each one
answered a number. A formula the engine also refuses is not a gap, and the language's own
refusals, such as a sum that is neither a power nor an energy, are not gaps either.

| Formula | What the engine answers |
| --- | --- |
| `mean(opex(Generator['g0']))` | 340.375 |
| `mean(opex())` | 125.29166666666667 |
| `sum(max(opex(Generator), over=time))` | 1900.0 |
| `sum(where(Generator.p > 0, curtailment(Generator), Generator.p_nom))` | inf |
| `sum(where(Generator.p > 0, sum(Generator.p), Generator.p_nom))` | 3206.5 |
| `sum(supply() + Generator.p_nom - Link.p_nom)` | 346.0 |

## 1. A mean of opex with no selection

`opex` charges a start-up and a shut-down once, whatever the hours its timestep stands for,
so a mean divides that part by the number of cells and the rest by the weighting. The
charge is a pair of attributes, the event and its cost, that one component type declares.
A measure with no selection reads several types, and the plan had no one type to read the
pair from.

**Decided: read a pair for each type, and add them.** A component of another type reads no
number for that type's pair, so it charges 0. A type that declares no pair contributes
nothing.

The read of the cost must name a component of the charge's own type alone. Two types can
hold one name, so a read by name alone would charge a link the generator of that name's
start-up.

## 2. A mean of opex of one named component

A measure of one named component answers one number for each timestep and no component
dimension. Its charge has no component dimension either.

**Decided: read the charge as one number for each timestep,** in the same shape as the
measure beside it, rather than as a per-component join.

## 3. A reduction of opex inside a mean

Only a mean that removes the time axis reads the once-charged part. Every other reduction
of a once-charged value was refused.

**Decided: a reduction that removes the time axis answers no once-charged part.** Its cells
already hold the charge, and nothing divides by the weighting again, so the formula
compiles and answers what the engine answers. The engine decides the same way.

A reduction over the components keeps the time axis, so the cells around it still divide by
the weighting and the reduction must answer a part of its own. Section 5 does that.

## 4. A where that reads a shared value in one branch

One aggregate reads a cell only where every value the cell names is held. A value that one
branch of a `where` alone reads would take the cell away from the other branch too, so a
leaf read in one branch alone joins on the left. Only a leaf read for each component could
do that, and a value every component shares could not, so the formula was refused.

**Decided: every kind of leaf can join on the left.** Three more kinds now do: one value per
timestep, a reduction written inside the formula, and the one number such a reduction
answers for the whole version. The one number joins with `ON TRUE`, because it holds no
timestep to join on.

An optional leaf never leads a statement, because it adds no row of its own. That already
held for a leaf read per component, and now holds for a shared leaf too.

## 5. A once-charged part through a reduction over the components

A reduction over the components leaves one value for each timestep, and the cells around
it divide by the weighting. Each of those values must therefore carry a once-charged part
of its own.

**Decided: such a reduction answers a second column beside its value,** named
`<alias>_once`. A sum adds the once-charged parts of its cells. A mean divides that total
by what it counted, as the engine does. A maximum, a minimum and a count answer no part,
again as the engine does.

Two shapes close with it. `mean(sum(opex(Generator), over=components))` reads the column.
`mean(opex(), over=components)` reads none, because nothing outside it divides by the
weighting; it was refused only because the gate refused every mean of `opex` over the
components.

## 6. A value reading several component types beside two reading one each

`sum(supply() + Generator.p_nom - Link.p_nom)` was refused. The engine lines one operation
up at a time and reads that operation's key from its two sides alone: the component type
and the name together where one side holds rows of several types, and the name alone
otherwise. `supply()` holds two types, so the addition pairs by type and name and leaves
generators; the subtraction then has a single type on each side, so it pairs by name, and
a generator pairs with the link of that name. The plan lined the whole formula up on one
key, which cannot do both.

**Decided: the plan reads the axis by the same walk, one operation at a time.** Each node
answers the components it covers, named as the engine names them, and an operation keeps
the ones both its sides hold.

**A measure with no selection reads the one component type in force.** The axis walk alone
is not enough, because a leaf's rows can be renamed. In `sum(where(Generator.p_nom > 0,
supply() - Link.p_nom))` the subtraction leaves link rows, and the `where` then renames
them after the generators of the same name. `supply()` must still read the links. The walk
therefore carries the one type every row of the node it builds carries, and a measure with
no selection reads only that type. A node whose rows carry several types leaves the type
in force as it is, and a reduction written inside the formula clears it, because such a
reduction reads its own axis.

Every leaf is then keyed one way or the other: a leaf of one type joins on the name inside
that type, and a leaf of several joins on the type and the name together.

## 7. The cells a derived value answers

The derived-values route answers one value for each component and each timestep, not one
number for the whole formula, so it still read the engine. A plan that states no reduction
already carries the component axis, and `build_grouped_plan` already reduces one group at a
time.

**Decided: one group per component answers the grid.** The route asks for a grouped plan
with one group for each of the plan's components, and a `sum` over each group. A group then
holds exactly that component's own cell, and the statement answers one row for each
component and each timestep. No new port call and no new statement are needed.

The cost is that `Cells.once` is not carried. Nothing outside the engine's own tests reads
it, so nothing downstream changes.

## 8. A network that holds no stored version

Two callers hold their values rather than storing them:

- A workflow `calculate` step reads the network the `solve` step handed over. That network
  has never been saved, so no version holds its values.
- A reference preview against a draft reads series under the names the draft gives them,
  which no stored version knows.

**Decided: the same statement answers both, over rows the caller gives.** The caller reads
the series and the measures the plan names into arrays and registers them as the two tables
the statement reads (`build_held_aggregate_reader`, `tz_ps_datawarehouse`). The statement, the
weighting and the refusals are then one implementation, so a formula gives one number
whether its network is saved or not.

**This reverses the decision of 2026-12-03 on `Network.calculate_derived_value`.** That
decision changed the call's contract to read the stored version, because reading a network
held in memory looked like work DuckDB would have to learn. It is not: the values already
arrive as arrays, and registering an array is one call. The contract therefore stands as it
was, and a workflow step still reads the network it holds. The owner took the earlier
decision without this cost in front of them: the contract change would have stopped the
workflow `calculate` step working, because the step runs before the `save` step.

## 9. The engine is deleted

`evaluation.py` held 722 lines. The part of it that is not the engine moved to
`value_source.py`, of 80 lines: `ValueSource`, `find_solved_attribute`, `PRICE`,
`SOLVED_SUFFIX` and `OBJECTIVE_WEIGHTING`, which the compiler and the conductor's checks
read. The engine, its 1,022-line test module and its 166-line derived-value tests are
gone, and `tz_ps_expressions` no longer imports numpy.

**Decided: the conformance suite keeps the engine's numbers, not the engine.** Before the
delete, every formula the suite asks was put through the engine once and its answer, or its
refusal and the place of that refusal, was written to
`libs/tz_ps_expression_sql/tests/captured_answers.json`: 557 answers over five versions of
the same network. Each test now compares the statement against that file.

The file is the contract. A change to a number in it is a change to what the language
means, never a fix, and a formula added to the suite carries the answer it should give.

The capture covers the generated suite as well, because its 300 formulas come from a fixed
seed and are therefore the same every run.

## 10. The last grid, the lock and the cell limit

One read still built a grid of numbers in this process: a plain measure read by timestep,
such as `supply(Generator)` grouped by time and carrier. Because it held a component ×
timestep array in memory, it took a process-wide lock so that one such read ran at a time,
and it counted its components against a limit of 25 million cells before it read anything.

A measurement settled it rather than an argument. `_find_plain_measure` answers nothing,
so every plain measure falls through to the grouped statement. The 390 value query contract
tests then give 380 passes. Each of the 10 failures is a test whose only subject is that
second path itself: the lock, the cell count, or the grid's release. The test that compares
a measure against the same measure multiplied by one, over four groupings, passes
throughout.

**Decided: delete the measure path, the lock and the cell limit.** The grouped statement
already answers every plain measure, so the second path answers nothing of its own.

What a user sees: a measure grouped by time no longer meets a cell count. The count
multiplied the matched components by the timesteps, so `supply(Generator)` by time and
carrier over a network of 26,803 generators and 8,760 timesteps was refused at 234,794,280
cells, although the answer holds one row for each carrier and timestep. It now compiles to
one statement. A read too large for storage still fails, through the DuckDB memory cap,
which answers 422 `query-too-large` as before.

What goes with it: `_find_plain_measure`, `_read_measure_groups` and seven helpers that
only they reached; `MAX_QUERY_CELLS` and `validate_cell_count`; `get_evaluation_lock` and
the `ProjectFactory.evaluation_lock` field it fed. No other caller held the lock.

The contract tests that proved a read reached storage proved it by setting the cell limit
to one cell. With no limit, they record each plan storage answered and assert that one ran.

### The limit that replaces it

The cell count is the wrong bound, but no bound at all is worse. Storage answers one row
for each group and each timestep, and the process holds that answer as four arrays of one
number for each row. A group for each component is the shape that grows: `Generator.p_max_pu`
grouped by component and time over 26,803 generators and 8,760 timesteps is 234,794,280
numbers in each array, about 5 GB, which the process tries to allocate before the statement
runs.

**Decided: two limits, as `main` had two.** One counts what a read holds and the other
what the caller receives, because the two differ by the whole time window.

- `validate_read_size` refuses a read of more than 25,000,000 numbers, which is its groups
  times the timesteps it holds a number for: the window where the query names one, and the
  whole horizon otherwise. `main` refused a grid of more than 25,000,000 cells, the same
  figure for the same quantity, wherever it counted cells at all. The one request it
  answered without counting is the measure with no time axis, which the section below
  records.
- `validate_answer_size` refuses an answer of more than 3,500,000 numbers, counted after
  the time window narrows it. `main` refused an answer of more than 200,000, so this is 17
  times what the product allowed. It runs where the answer is built, and again before the
  grid that `_build_series` builds for two keys with no time key.

Both raise `QueryTooLargeError`, which answers 422.

**One limit would not do, because the window narrows the answer and not the read.** The
visualisation tab's `nodal-prices` preset reads `Bus.marginal_price` with one group for each
bus, and opens on a week of the horizon. On 500 buses over a year of hourly timesteps the
read holds 4,380,000 numbers and the answer holds 84,000. `main` allowed both. A single cap
of 3,500,000 counted against the read would have refused that chart, and the frontend would
have asked again at a coarser resolution and been refused again, because the refusal did not
depend on the window.

**What a read of 25,000,000 numbers cost was the open problem when this section was
written.** The process held about 317 bytes for each number at its peak: 164 for the row the
read fetched, 128 for the cell it became, and 25 for its place in the four arrays. So the
read ceiling stood for about 7.9 GB. Section 12 answers that: the read now answers columns,
a number costs about 42 bytes, and the same ceiling stands for about 1 GB.

**Three things multiply that figure, and the guards bound none of them.**

- The deleted lock let one grid read run at a time, and nothing replaces it. The
  visualisation tab runs two charts at a time, so a page holds twice what one read holds.
- A derived-values request reads one grid for each derived value a version holds, and each
  one meets the cap alone.
- A formula of many divisions adds a column to every row the read fetches, and the cap
  counts each row as one number.

A review raised all three. They are recorded rather than fixed, because a budget across
requests decides which request a busy server refuses, and that belongs to the owner.

**A read can also cross two networks on PostgreSQL.** The document read and the statement
read each resolve the project, the network name and the version number. A delete, and an
import of another network under the same name between the two reads, would answer the new
network's rows under the old network's record. A durable network id in
`read_expression_aggregate` would close it, which is a change to the warehouse port and
older than this part.

### How large a read now answers

The limit this part deletes refused every read of more than 25 million values. A measured
sweep shows what those reads do now. Each row averages `Generator.p_max_pu` by carrier over
the generators of a growing set of carriers on `Demo/elec`, whose horizon is 8,760
timesteps. A time window does not narrow the read, so the components are what varies.

| Generators | Values read | Seconds | Outcome |
| --- | --- | --- | --- |
| 17,196 | 150,636,960 | 5.2 | answered |
| 20,175 | 176,733,000 | 5.1 | answered |
| 23,151 | 202,802,760 | 6.1 | answered |
| 25,044 | 219,385,440 | 4.3 | refused, 422 |
| 26,803 | 234,794,280 | 4.6 | refused, 422 |

So a read answers up to about 200 million values and fails above about 220 million, where
the DuckDB memory cap stops it. Each answer took 5 to 6 seconds.

That holds for a read whose answer holds few groups, as every row of the sweep does: each
answers one number for each carrier. A read whose answer holds one row for each component
meets `validate_read_size` first, which refuses it above 25,000,000 numbers.

**This corrects the premise of a decision in
`docs/specs/2026-12-03-formula-subset-in-storage-design.md`,** which removed
`MAX_ANSWER_NUMBERS` because "the answer's own size bounds the read, so no cap is needed to
protect the process". The answer's own size is the groups times the timesteps, and the
groups can be the component count, so it bounds nothing.

## How much parity is left

A measurement, not a judgement. 4,000 formulas were built from the generated conformance
suite's own grammar, with the leaves widened to name a bare measure, a link, a measure of
one named component, a generic built-in, the objective and a reduction. The same 4,000
formulas went to both paths four times: before this part, after sections 1 to 4, after
section 5 and after section 6. Only the compiler changed between the runs.

| Outcome | Before | After 1 to 4 | After 5 | After 6 |
| --- | --- | --- | --- | --- |
| Both paths answer | 2,288 | 2,425 | 2,476 | 2,522 |
| The language refuses, so no gap | 1,478 | 1,478 | 1,478 | 1,478 |
| The engine answers and the statement refuses | 234 | 97 | 46 | 0 |

The last run compared the two answers as well as the two refusals. Every one of the 2,522
agreed, to one part in a thousand million.

The measurement covers the aggregate path alone. Section 7 sends a derived value's cells
to the same statement, as one group for each component, so the two paths now compile the
same formulas; the sweep did not measure that path.

## A chart that failed, which section 15 fixes

The availability chart asks for `Generator.p_max_pu` averaged by time and carrier. On
`Demo/elec`, of 26,803 generators and 8,760 timesteps, it answered 422 `query-too-large`
on `main` and at first on this branch.

`main` counts the cells first: 26,803 × 8,760 is 234,794,280, over the limit of 25,000,000,
so it refuses at once and the message names that number. This branch at first ran no
count, and 7.97 seconds later the memory cap stopped the statement with "could not allocate
block of size 256.0 KiB (1023.6 MiB/1.0 GiB used)".

Of those 235 million rows, 159.3 million belong to the 18,180 generators that store no
series and read one number at every timestep. Section 15 reads each such number once, and
the chart now answers in 1.7 seconds.

### What the deletion costs, which the cap only reports

The deleted path asked storage for a measure's stored totals wherever the request needed no
time axis. It read one row for each component, and it counted no cells at all in that case.
The statement path cannot: a plan reads the rows of a time-varying measure at every
timestep, and the query reduces them afterwards in this process.

So `supply(Generator)` grouped by component, with no time key and no window, reads one
number for each component and timestep where it used to read one for each component. On a
solved network of 3,000 generators over a year of hourly timesteps that is 26,280,000
numbers instead of 3,000, and `validate_read_size` refuses it just above 2,853 components.

**`main` answered that request at any size, and this branch refuses it above 2,853
components.** `main`'s `_find_plain_measure` took the request, and `_read_measure_groups`
counted cells only where the read was by timestep, which needs a time key, a window or a
mean over time. None of those is set here, so `main` read one stored total for each
component and counted nothing. The frontend sends no `time` for a chart that is not over
time, so a chart reaches this.

Below the refusal the request still answers, and it reads 8,760 times the rows it read on
`main`, at 317 bytes each.

**Section 12 cut the 317 bytes to 25, and section 14 fixes this.** The statement reduces
over time itself where the query asks for no time axis, so the answer holds one number for
each group and the cap counts that.

## Two wrong answers with one cause, in how a branch scopes its conditions

A review found both. They are not fixed, and the owner must settle the first one's answer.

**A `where` branch that reads a component the version does not hold.**
`mean(where(1 > 2, Generator['missing'].p_max_pu, Generator['g2'].p_max_pu))` answers
nothing, where `mean(Generator['g2'].p_max_pu)` answers 0.75 on the same version. The
condition is false, so the formula reads g2 alone.

**A `where` nested inside a `where`, whose inner condition reads a gap.**
`mean(where(1 > 0, where(Generator['g1'].p_max_pu > 0, 1, 2), 3))` answers 2.0. g1 holds a
`p_max_pu` series of gaps, so the comparison answers no cell and the inner `CASE` takes its
`ELSE`. The statement contradicts itself here: the same inner `where` written on its own,
`mean(where(Generator['g1'].p_max_pu > 0, 1, 2))`, answers nothing, which is what the
engine answered.

**The cause is one: a condition raised inside a branch does not reach the cell around it.**
Two fixes were tried and neither works.

- Taking the never-held condition off the whole formula, and leaving it on its own node,
  fails five captured answers: `max(Generator.p + objective())` and
  `sum(Generator.p / (objective() - objective()))` on a version with no objective, and
  `mean(opex(Generator['nothing']))`. A missing number must gap every cell it reaches
  through arithmetic, which the engine's `is_held &` did.
- Adding `(<condition>) IS NOT NULL` to the conditions of a three-argument `where` keeps
  all 636 captured answers and changes the nested answer not at all, because
  `_build_branch` scopes that condition away from the cell outside it.

So the fix belongs in `_build_branch`, where a condition raised inside a branch must pass
through an operation and still be scoped by the `where` that holds it. About 40 to 80
lines, with the captured answers as the net for everything else.

**The conformance generator cannot find these.** Its conditions all read an unfiltered
reference, so none of its 4,000 formulas puts a one-name reference in a condition. The
engine's own answer for these shapes is readable at
`git show 5cd7fa8dd^:backend/libs/tz_ps_expressions/src/tz_ps_expressions/evaluation.py`:
`_build_one_name` gave a name no component holds a row of gaps, and `_build_where` took
each cell's held flag from the branch its condition picked.

## 11. The time window reaches the statement

A chart of a value over time opens on a window of the horizon, and the statement read every
timestep of the horizon whatever the window asked for. The window narrowed the answer alone,
in this process, so the availability chart refused 422 for a window of 24 timesteps as
surely as for the whole year, and in the same time.

**Decided: the grouping carries the window, and the statement reads it alone.**
`AggregateGrouping.window` holds the first timestep and one past the last, and the statement
narrows three things with it: the time axis, the weighting every answered cell joins, and
the `WHERE` of each stored read. Each answered row still names its own place in the whole
horizon, so the reader and `build_grouped_values` are unchanged.

**A reduction written inside the formula reads the whole horizon, so a plan that holds one
takes no read window.** `Generator.p / sum(Generator.p, over=time)` must divide by the
year's total, not the window's, and the cells of such a reduction read the same leaves. The
answer still narrows, because the weighting narrows it, and only the read stays wide.

A division inside such a reduction checks its divisor over the reduction's whole horizon
too, because the reduction reads every timestep. A division outside the reduction checks
the window alone, even where it reads the same leaves. In `100 / Generator.p +
max(Generator.p, over=time)`, a zero `p` outside the window does not refuse.

A `where` around the reduction keeps none of the reduction's cells out, so a branch's
condition does not reach the reduction's own cells. The condition still decides which of
the reduction's divisions refuse. In `mean(where(Generator.marginal_cost == 10,
mean(100 / Generator.p, over=time), 0))`, a zero `p` of a generator whose cost is not 10
does not refuse.

A division checks only the cells where both sides hold a value, as the engine does. A gap
in the dividend at a timestep leaves a zero divisor there unchecked.

Two reads stay wide on purpose. The scan that names which components store a series reads
every timestep, because a component whose series lies outside the window still stores one
and must not fall back to its one number there. The buckets stay in this process, because
they reshape what the window already holds.

What it measures, on `Demo/elec`, which holds 26,803 generators over 8,760 timesteps. The
chart is `Generator.p_max_pu` grouped by time and carrier, with aggregate mean.

| Window | Values in the window | Before | After |
| --- | --- | --- | --- |
| 24 | 643,272 | 422 after 3.35 s | 2.66 s, 12 series |
| 168 | 4,502,904 | 422 after 3.94 s | 1.30 s, 12 series |
| 744 | 19,941,432 | not measured | 2.15 s, 12 series |
| 8,760 | 234,794,280 | 422 after 3.67 s | 422 after 6.73 s |

So every window a user views now draws, and the whole year still refuses, because nothing
narrows it.

The first measurement showed no change at all, and the statement said why: a leaf with a
framework default crossed its fallback components with the whole time axis, which is
234,794,280 rows before any filter. The axis carries the read window for that reason.

**`validate_read_size` counts the window now,** because that is what the statement reads.
Its docstring said that a window does not narrow a read, which this section makes false.

**The answered arrays hold the window too.** A review found that the limit counted the
window while the arrays still held one column for every timestep of the horizon, so the
limit bounded nothing: the 24-step window above passed at 643,272 numbers and then asked
for four arrays of 234,794,280 positions, about 7.5 GB. The statement names each answered
timestep by its place in the horizon, so the arrays now start at the window's first
timestep and each answered column moves back by that offset (`_ReadAxis` in
`value_queries`). The caller is told the horizon beside the rows (`PreCombined`), because
it reads the query's window against the version and not against the arrays, and it then
narrows nothing a second time.

## 12. The answer crosses as columns, not as rows

Every answered row arrived as a Python tuple of boxed values, and the reader built one
frozen cell from each. The two measured 306 bytes for each answered number, against 25 for
the same number in the arrays the caller scatters it into.

**Decided: the read answers one packed array for each column.** `AggregateCells` holds them,
with `group` and `timestep` as None where the answer holds no such axis, and `read_one` for
the three callers that want a single cell. The two callers that fill a grid scatter by index
rather than one row at a time.

Measured over a million answered rows:

| | Bytes a row | Seconds |
| --- | --- | --- |
| `fetchall`, then one cell for each row | 306 | 1.26 |
| `fetchnumpy`, then one scatter by index | 42 | 0.019 |

**This buys headroom and not latency, which a measurement of the slowest chart shows.** The
`marginal_cost` chart answers 105,120 rows, which cost about 0.13 s in the row form, so the
chart measured 10.08 s against 9.74 s before, which is noise. The statement itself costs
8.19 s of it, and the same statement reduced to one row costs 8.64 s, so the shape of the
answer is not what that chart waits for. Section 13 is.

What it does buy: `MAX_READ_NUMBERS` of 25,000,000 stood for about 7.9 GB and now stands for
about 1 GB. `MAX_ANSWER_NUMBERS` keeps its figure, because what a route does with an answer
has not changed: each number still becomes a Python float, a field of a response model and a
run of JSON text.

Two faults in the first draft, which the suites caught. The group and the timestep columns
were read through the helper that reads a column of flags, so every index above the first
read as one, and a sum of four generators over four snapshots answered 135 rather than 313.
An answer of no rows then read as holding no group axis, so the scatter refused a formula
that keeps no component, where the loop before it did nothing at all.

## 13. A leaf the version holds no series for is static

`Generator.marginal_cost` is declared to vary over time, and `Demo/elec` stores no series
for it: the version holds series for three pairs only, `Generator.p_max_pu`, `Load.p_set`
and `StorageUnit.inflow`, which is 12,650 series in all. The planner read the declared
capability, so the statement read `stored_0`, which is empty, `UNION ALL` the fallback
crossed with every timestep. That manufactured 234,794,280 rows out of 26,803 static
numbers and averaged them back down to twelve.

**Decided: a plan compiles against what the version holds, and every other caller asks
what the attribute may hold.** `VersionValues.build_as_read` answers the first, and
`find_attribute` the second. The source is `NetworkDocument.series`, which the warehouse
already lists, so the read costs one pass over the held series and never touches parquet.

Six limits on the rule, each with a reason.

- **An input only.** That list names input series, and a solve writes a variable or a
  result, so neither may be read as static.
- **A version with at least one timestep only.** With no timestep a generator has no series
  by definition, and the rule would have it fall back to its framework default: a read of
  `Generator.p_max_pu` on a network with no snapshots answered 1.0 where the contract says
  no value.
- **A plan only.** A key is refused for what an attribute may hold, so a version that
  happens to store no series must not turn that attribute into a key. Without the split, a
  filter on `p_max_pu` would have become legal on a version that stores none of it.
- **A value query's plan only.** The cells route, the reference preview and the constraints
  preview publish the cells themselves, so the time axis is part of the body they answer. A
  preview of an input the version holds no series for answered one row for each component
  and timestep before this part, and must go on doing so. Only `read_grouped_values` takes
  the shorter read, and no number disagrees between the two: a mean over time of one number
  repeated is that number.
- **A formula that does not count the timesteps only.** A sum over time of one number
  repeated over the horizon is that number times the horizon's weighting, and a count over
  time counts one cell for each timestep. Each answer grows with the horizon, so neither may
  read one static number. A mean, a maximum and a minimum of one number repeated are that
  number, so those three read what the version holds. `_build_plan` in `value_queries`
  decides it, and it reads a built-in through the built-in's own formula, because that is
  what the plan compiles.
- **A request that neither counts nor names the timesteps only.** A review found that the
  first draft read the formula alone and ignored what the request asks for. `over_time:
  "sum"` counts the timesteps as a `sum` inside the formula does: on the contract fixture it
  answered 65.0 where it answers 520.0, and grouped by carrier `[50, 10, 5]` where it
  answers `[400, 80, 40]`. A `time` key and a time window name the timesteps, so the short
  read took the axis they ask for away and both answered 422. Which reduction a request
  takes over time can rest on the value's own unit, because a value already in energy adds
  up where anything else averages, so `_build_plan` plans the formula against the declared
  capability first, reads that plan's unit, and plans again shorter only where the short
  read answers the same numbers.
  Section 15 narrows this limit: a short plan that still varies over time is taken by
  every request.

What it measures, on `Demo/elec`:

| Query | Before | After |
| --- | --- | --- |
| `Generator.marginal_cost` by carrier, mean | 9.74 s | 1.87 s |
| `mean(Generator.marginal_cost)` | 8.64 s | 0.47 s |
| `Generator.capital_cost` by carrier, mean | 0.55 s | 0.52 s |

So the chart lands near the static attribute's own time, as the fallback expansion is what
it waited for.

**The second plan costs near a fifth of a second.** `_build_plan` compiles the formula
again where the short read is safe. On `Demo/elec` a mean of `Generator.marginal_cost` by
carrier takes 1.91 s, and 0.402 s of that is its two plans. A mean of
`Generator[carrier='onwind'].p_max_pu` by carrier takes 1.71 s, and 0.473 s of that is its
two plans. A mean of `Generator.capital_cost` by carrier is static already, so it plans
once, and that plan is 0.165 s of its 0.48 s. The extra plan is near 0.2 s of a request of
1.7 s to 1.9 s, against the 9.74 s the long read took. A cheaper check must read the unit
of a value no plan built yet, so the second plan stays.

The fourth and the sixth limits arrived late, and the acceptance suite found both rather
than a review. Neither the contract tests nor the captured engine answers caught either,
because every formula they sum reads a version that stores the series.

Without the fourth, five preview scenarios failed: a constraints preview of an input the
version holds no series for answered the dimension `components` and a total for each
component, where it answers `components, time` and a row of values.

Without the sixth, `sum(Generator[carrier="gas"].p) / sum(Load.p_set)` answered 18.0 where
it answers 0.75. The wind network stores no series for `Load.p_set`, so the denominator read
one load's 100 MW once rather than over all 24 hours.
`test_a_request_that_counts_the_timesteps_reads_an_input_with_no_series_over_time` now pins
all six shapes: it writes a series of the same number at every snapshot and asserts that the
two versions answer alike, for a formula that sums or counts over time, for a request that
sums over time with and without a key, for a time key and for a window.

**No answer changes.** Every request the frontend sends answers the numbers it answered
before, which the six limits are for. The short read only removes an axis along which the
answer repeats one number.

**A reduction written over the components needed the same rule.** `sum(X, over=components)`
leaves one value for each timestep, so the plan recorded that axis from the formula's own
word and the statement then read a timestep column its cells do not hold, which DuckDB
refuses with a binder error that reaches the client as a 500. A review found it on
`optimal_capacity`, a measure a run writes one number of, and the failing test was
`test_a_language_function_wins_over_a_measure_of_the_same_name`. A reduction over the
components of a value with no time axis answers one number for the whole version, so
`_find_removed_axis` records that axis from the value the reduction read and not from the
word written, and `_build_reduced_once` reads the same axis, because the once-charged part a
reduction carries on only exists while the time axis stays.
`STATIC_REDUCTION_PAIRS` holds eight formulas that must answer what the same reduction with
no `over` answers, and all eight fail without the rule.

## 14. The statement reduces over time where the answer holds no time axis

Section 10 records a regression this branch carries, under **What the deletion costs, which
the cap only reports**: `supply(Generator)` grouped by component, with no time key and no
window, read one number for each component and timestep where `main` read one for each
component. On a year of hourly timesteps that is 8,760 times the rows, and
`validate_read_size` refused the request just above 2,853 components. `main` answered it at
any size.

**Decided: the statement reduces over time itself where nothing the caller does afterwards
needs a row for each timestep.** It then answers one row for each group, the caller holds
one number for each group whatever the horizon, and `validate_read_size` counts that. The
refused shape answers again at any size.

`_find_statement_reduction` decides it, and four things leave the reduction to the caller.

- A `time` key, because the answer itself holds the axis.
- A time window, because it narrows the rows before anything reduces them.
- A `count`, which answers one row for each group already and counts a component once
  however many of its timesteps hold a cell.
- A sum over time of a value that is neither a power nor an energy, which the caller
  refuses by name. The statement must not answer what the caller refuses.

The reduction follows the rule the caller's own reduction follows. It scales each timestep
by the weighting unless the value is already an energy, which is what `Cells.build_sum_scale`
does. A mean divides the scaled sum by the weighting of the timesteps that held a cell, never
by their count. A group whose weighting adds up to zero holds no value.

**A mean over the components moves into the statement with it.** Outside this shape the
statement answers a group's sum and the cells behind it, and the caller divides, because a
caller that folds several rows into one group must divide by their cells and not by their
rows. Here the mean over time of the sums is not the mean over time of the means, so the
statement takes the mean over the components at each timestep and then reduces over time.
`GROUPED_AGGREGATES` admits `mean` for that, and `build_grouped_plan` asserts that a plan
takes it only together with a reduction over time.

### The fifth thing: what the caller still folds

A fold is where the caller adds several answered rows into one. It happens in two places,
and neither is a time key, a window or a limit by itself:

- **the rank of a key's values**, which reads the rows of every other key, because a chart
  orders its carriers by size over all of its buses;
- **a limit that keeps `other`**, which folds the rows the limit left out.

Both folds add rows up, so **one pair of reductions folds the same either way: a sum over
the components and a sum over time.** Adding two such rows adds every cell behind them
once.

**No other pair folds, and a review found that the first rule admitted one that does not.**
A sum over the components that a mean reduces over time divides each row by a weighting of
its own, which is the weighting of the timesteps that row held a cell at. Three carriers at
unit weight holding `[100, 100]`, `[10, gap]` and `[gap, 20]`, with the top one kept and
`other` on, answer 15 for `other` where the sum of the two reduced rows answers 30. So
`_can_fold_reduced_rows` now admits every other pair only where no row folds at all: no
limit keeps `other`, and the request groups by one key or by none.
`test_a_limit_that_collapses_groups_reads_the_cells_behind_a_mean_over_time` drives that
shape on the contract fixture, where the answer is 9.375 and the wrong fold gives 10.83.

`test_a_mean_over_two_keys_ranks_each_carrier_by_the_cells_behind_it` shows what a wrong
rule costs. Six generators of carrier wind on one bus hold cells of zero, and a seventh on
another bus does not. The mean of wind's cells is then 4.25, and the mean of its two buses'
own means is 8.10. Gas sits at 4.375 and solar at 5.0 between those two numbers, so one
ranks wind last and the other ranks it first. The caller holds the cells, so the caller
ranks it.

**The alternative, which is not built:** the statement answers a mean's numerator and its
denominator apart, and `cell_count` carries the denominator, so that a fold divides one sum
by the other. It does not work here. The mean over the components inside each timestep is
already taken, and `other`'s mean needs the cells of both groups at each timestep, which no
one number for each group holds. So **`cell_count` carries 1 for this shape**, because one
answered row is one group and nothing folds.

### What does not move

`varies_over_time` and the `time` the answer names stay as they were. The formula still
varies over time, and the answer still names the window it covered and the reduction it
took, so a reader cannot tell which side reduced it. `_build_reduced_time` builds that from
the plan.

### What it measures

On `Demo/elec`, whose horizon is 8,760 timesteps. Each request sums `Generator.p_max_pu`
over a growing set of carriers, grouped by component, with no time key and no window, which
is the shape section 10 records as refused. Before is the same request with the statement's
reduction switched off.

| Generators | Numbers the caller read before | Before | After |
| --- | --- | --- | --- |
| 2,979 | 26,096,040 | 422 `query-too-large` | 2.98 s |
| 5,955 | 52,165,800 | 422 `query-too-large` | 5.39 s |
| 17,196 | 150,636,960 | 422 `query-too-large` | 19.78 s |
| 26,803 | 234,794,280 | 422 `query-too-large` | 422 `query-too-large` |

The read cap refused every row of that table and refuses none of them now: the caller holds
one number for each generator rather than one for each generator and timestep. The last row
still refuses, and for another reason. DuckDB's memory cap stops the reduction itself above
about 220 million values, which the sweep under **How large a read now answers** measured,
and that refusal names the memory rather than the cap.

The before times are 0.4 to 1.8 seconds, which is the plan and not a read: the cap refuses
the request before any statement runs.

### Two implementations of one rule

Only this shape moves into SQL, so the caller keeps reducing every shape that holds a time
axis. That is one rule with two implementations, which is the shape this design deleted the
numpy engine to remove. A test compares them:
`test_a_statement_that_reduces_over_time_answers_what_the_caller_answers` answers each
request twice, once as it stands and once with the statement's reduction switched off, and
asserts the two agree on every number, on the window the answer names, on the rank of each
key's values and on whether the formula varies over time.

It crosses four formulas with twenty-two shapes, on each storage backend. The formulas are a
power, a power holding cells below zero, an energy and a cost charged once. The shapes cover
the aggregates sum, mean, max, min and count, a split by sign, a sum and a mean over time,
no keys, one key, two keys, a group for each component, a limit that drops groups, a limit
that folds them into `other`, a window, a time key and buckets. The captured engine answers
do not cover any of this: they answer a formula, and this reduction is one the query asks
for.

## 15. A component that stores no series is read once, not at every timestep

`Demo/elec` holds 26,803 generators over 8,760 timesteps, and 8,623 of them store a
`Generator.p_max_pu` series. The other 18,180 read one number, the framework default. The
statement wrote that number out at each timestep, which is 159.3 million rows that hold
18,180 distinct numbers. Three requests the frontend sends then ran past the 1 GiB DuckDB
cap:

- the mean of `Generator.p_max_pu` for each carrier over the year (#3131);
- `mean(Generator.p_max_pu)`, one number for the whole version (#3132);
- the availability chart, `Generator.p_max_pu * Generator.p_nom` by time and carrier.

**Decided: where a component's cell cannot change between two timesteps, the statement
reads that cell once, and the timesteps the answer keeps stand in for the rows.** The
first form of this rule, in commit `959049540`, folded a plain sum over the components and
nothing else. This section widens it to every aggregate and reduction the cells allow.

### When a cell cannot change

A cell is the same at every timestep when it reads one stored value over time, the
component stores no series of that value, and every other value the cell reads is one
number for each component. `_find_folded_fallback` folds only where all of these hold:

- the formula reads one stored leaf over time, and that leaf has a fallback;
- every other leaf it reads is one number for each component, such as `p_nom` or a
  condition on `marginal_cost`;
- it reads no value every component shares at each timestep, no reduction inside the
  formula, no division that refuses from cells of its own and no once-charged part;
- the leaf is not a read by name and not optional, and the formula does not test the
  component type;
- the answer does not split its cells by sign, because that needs the cells apart;
- the formula is a power. A static cell's sum over time is its value times the weighting,
  which only a power takes. A formula that reads one attribute and no measure is always a
  power today, so this condition only guards a later kind of leaf.

Every other plan writes the rows out, as before.

### How each answer combines the two parts

The cells of the stored series are one part. The cells of the components that store none
are the other, one row for each component, under the same conditions. Each answer combines
the two parts as it combines cells:

- **A sum or a mean for each group and timestep.** Each part answers its sum and its count
  of cells. The static part's figures stand at every timestep of the weighting, which is
  the axis a window narrows. A mean divides the total sum by the total count, as before.
- **A maximum or a minimum.** Each part answers its own extreme. A NaN in either part makes
  a minimum a NaN, as one NaN cell does.
- **A count.** A static component holds a cell at every timestep or at none, so it counts
  once where the answer keeps any timestep, and its cells count once for each timestep.
- **A reduction over time (section 14).** The figure of each group at each timestep comes
  from the two parts, and section 14's reduction then takes the time axis away.
- **A reduction of the whole formula (#3132).** Each part answers its sum over time, its
  weight and its count of cells. A static cell's sum over time adds its value times each
  timestep's weight, and its weight is its count times the weighting. The sum takes each
  product, not the value times the total weight, because an infinity weighed by zero is a
  NaN in the rows written out, and the total would answer an infinity.

### What it keeps

- **A gap is not a missing series.** A component that stores any row, gaps included, never
  reads its fallback, because the statement tests `<alias>_names`, the list of components
  the version stores a series for. A series of nothing but gaps holds no cell.
- **A fallback that is NaN still makes a cell,** as the rows it replaces did.
- **A weighting of unequal timesteps.** A static cell weighs the sum of the weights, not
  the number of timesteps.
- **Selection, windows, units and every backend.** The fold changes only how the rows are
  read. All backends run the same statement in DuckDB.

### The sixth limit narrows

The availability chart on the contract fixture is `Generator.marginal_cost *
Generator.p_max_pu` by time and carrier. A time key refused the short read of section 13,
so `marginal_cost` stayed a stored leaf over time, the plan read two stored leaves, and it
did not fold. **A short plan that still varies over time is now taken by every request,**
because it answers each timestep from the same cells the declared plan writes out. Only a
short plan with no time axis left keeps the sixth limit. `_can_take_short_plan` decides it.

A review found two ways the cells can be the same and the numbers still differ, so the
short plan must also weigh each timestep alike (`_is_alike_over_time`):

- **The weighting must not change.** A static value no longer carries its weighting, so the
  plan takes the weighting of the value left over time. In `where(Bus['VIC'].marginal_price
  > -1000, Generator.marginal_cost)` that is the price's objective weighting, and a sum over
  time weighed each snapshot 1 where a generator's cost weighs it 1, 3 and 2. The plan's
  hours must not change either, which no PyPSA formula reaches today.
- **The formula must reduce nothing inside it.** A reduction over time of one number reads
  no weight, where a reduction of a series reads them all. Where every snapshot weighs
  nothing, `mean(Generator.marginal_cost, over=time)` holds no value as a series and holds
  the number as one number.

A request that names or counts the timesteps builds the short plan only where some stored
leaf keeps its time axis after the short read (`_can_keep_time`), so
`Generator.marginal_cost` by time plans once, not twice.

A short plan with no time axis left must also read only snapshots that weigh something
(`_has_weight_at_every_snapshot`). A snapshot of weight zero turns an infinity into a NaN,
so `mean(Generator.marginal_cost)` of a cost of infinity answers a NaN as a series and an
infinity as one number. Where every snapshot weighs nothing, the mean holds no value as a
series, and one number read with no snapshot under it would hold the number.

### What it measures

On `Demo/elec` under the default 1 GiB cap. Before is the same request with the compiler of
the parent commit, which folds only a plain sum over the components.

| Request | Before | After |
| --- | --- | --- |
| `p_max_pu`, mean for each carrier over the year | 422 after 5.9 s | 3.2 s |
| `p_max_pu`, maximum for each carrier over the year | 422 after 3.6 s | 1.7 s |
| `p_max_pu`, count for each carrier | 4.8 s | 1.7 s |
| `mean(Generator.p_max_pu)` | 422 after 3.1 s | 1.4 s |
| `max(Generator.p_max_pu)` | 422 after 3.6 s | 1.5 s |
| `p_max_pu` by time and carrier, the year | 2.0 s | 1.7 s |
| availability chart, the year | 422 after 3.7 s | 2.3 s |
| availability, mean for each carrier over the year | 422 after 3.9 s | 2.2 s |
| availability chart, one week | 1.9 s | 1.8 s |

Each 422 is `query-too-large`, where DuckDB's memory cap stopped the statement. The
availability chart is `Generator.p_max_pu * Generator.p_nom`. The first request of each run
also pays for the process's first read, so its time is the highest of the run. The
statement's own part of each answer is 0.2 s to 0.7 s.

The answers agree with the rows written out. Over a week of 168 timesteps, the availability
chart's 2,016 numbers agree with the parent compiler's to 7.2e-15, and over a month of 744
timesteps its 8,928 numbers agree to 2.7e-15. Over the year the parent compiler refuses
these requests, so the check reduces its hourly answers over the year in Python: the 12 carrier means agree to
2.1e-14, and `mean(Generator.p_max_pu)` agrees to 5.4e-14.

### What proves it

- `test_a_folded_fallback_answers_the_rows_written_out_at_every_timestep` answers six
  formulas in sixteen shapes twice, folded and with the fold switched off, and asserts the
  same numbers. The formulas include a NaN fallback, a static value times a series and a
  condition. `test_a_folded_reduction_of_the_whole_formula_answers_the_rows_written_out`
  does the same for five formulas under a sum, a mean, a maximum and a minimum.
- `test_a_formula_whose_cells_can_change_over_time_keeps_its_rows` asserts that a second
  series, a shared value, a division, a reduction and a split by sign keep the rows.
- `test_a_generator_that_stores_no_series_answers_as_a_series_of_its_one_number` answers
  fourteen requests through the HTTP route on each backend, then writes the default as a
  series at every snapshot and asserts the same answer.
- `test_a_mean_over_the_horizon_reads_a_series_of_gaps_as_no_cell` asserts that a series
  of nothing but gaps adds no cell to a carrier's mean or to the whole formula's mean.

## 16. What `main` added while this part was open

Three changes reached `main` that read formulas through the deleted engine or around it.
Each now goes through the statement.

**A saved headline figure is worked out by the statement.** A write stores each figure its
framework declares, such as total emissions, in the version's metadata (#2801). `main`
worked each one out with the engine. `tz_ps_datawarehouse.figure_metadata` now compiles the
same plan and answers it over the rows the write holds, through section 8's reader. Each
write passes its own DuckDB limits. The figure record and its parse stay in
`tz_ps_expressions.stored_figures`, because a reader needs no engine. The write-time guard,
`MAX_EXPRESSION_CELLS`, stays.

A figure stores how many cells it read, so a reader can tell a sum of nothing from a true
zero. A plan with its own reduction answered `cell_count` 0, because no caller folded it.
It now answers the cells its reduction read. A sum of emissions over a version with no
emitting generator then stores 0 with 0 cells, as the engine did.

**A window on a formula with no time axis narrows what it reduces.** `main` gave a request
such as `sum(Generator.p)` with a window of 2 timesteps the sum over those 2 timesteps. The
request windows its values first, so the plan's time axis is the window and
`AggregatePlan.first_timestep` places it in the version's axis. The statement then reduces
over time itself, and no row for each timestep crosses to this process.

**Several formulas in one request are each answered in storage.** `validate_answer_size`
bounds the numbers they answer together, as it bounds one formula's answer.

## 17. What the review of this part changed

**A built-in with no selection whose formula differs by type answers.** `curtailment()`
has one formula for generators and another for links. The plan builds each type's part
over that type's components alone, and the statement joins the parts, so each component
reads its own type's formula. On the conformance fixture with a curtailed link,
`sum(where(curtailment() < 0, curtailment()))` answers -43.5, as `main` does: -20 from the
generators and -23.5 from the link.

**A split by sign sums each sign on its own.** `main` summed the cells above zero apart
from the cells below zero. This part took the part above zero as the whole sum less the
part below, and that loses a small part in a large one: a group of 1 and -1e17 read 0
above zero. Storage now answers the part above zero in `answer` and the part below zero
in `negative`, and the caller adds each part on its own.

**A count leaves out what no component adds to.** A count by carrier of a formula that
only wind generators hold a cell for answers wind alone, as `main` does, and not a gap
for gas and solar. A count with no key of components that hold no cell answers 0.

**A calculation in memory reads only the components a selection names.** A measure every
leaf of which names its components reads those components alone from the run values. A
measure read with no selection still reads every component that holds it.

**A network no project holds reads no config to work a formula out.** It runs its
statement at the default DuckDB memory cap, spilling under the system's temporary folder.
A network a project holds runs at its project factory's limits.

**A division inside a reduction refuses only where a branch around that reduction
selects it.** The branch reads its own components and the window's timesteps, not the
division's. So the statement works out each branch over its own cells, keeps one row for
each value of the axes the reductions leave, and joins that row to the division's cells.
`sum(where(Generator[carrier = 'gas'].p > 0, sum(1 / Generator[carrier = 'wind'].p,
over=components), 0))` now refuses, as the engine did. Before, it read only the cells that
are both gas and wind, found none, and answered infinity.

**A condition that joins a gap with `and` or `or` is a gap.** SQL answers `NULL OR true` as
true, where the engine answered a gap. On a version with no objective,
`mean(where(objective() > 0 or 1 > 0, 7, 3))` now answers nothing, as the engine did.

**A built-in of several types reads only the type the formula around it keeps.** In
`sum(Link.p_nom_opt + (curtailment() + Generator.p_nom_opt))`, the inner sum keeps the
generator rows of `curtailment()`, and the outer sum pairs them by name alone with the
links, so the link g0 reads the generator g0's curtailment. The engine answered 759. The
plan now builds only the generator part where the rows around the built-in are all
generators, as it already read a measure of several types, so each leaf joins by name and
the statement answers 759 too. Before, it built both parts, joined them on type and name,
read the link's own curtailment, and answered 300.5.

**A figure over arithmetic of reductions that holds no cell stores no value.**
`sum(Generator.p_nom) + objective()` on an unsolved network stored nothing before because
the write failed. Now the write succeeds and the figure holds no value.

## 18. Value queries wait for room in the read budget

The page sends one `values:query` request for each card, at most 6 at once. Before this,
it sent the queries of a screen in one `values:batch` request, and the server answered
them in turn, so each card waited for the slowest card. The batch is removed.

**Decided (owner, 2026-12-07): a limit inside the API process, not a DBOS queue.** This is
option 1 of issue #3013.

- **The budget is `storage.read_memory_budget_bytes`, 6 GiB by default.** The config
  refuses a budget that is not larger than `storage.duckdb_memory_limit_bytes`, because
  no read could run in it.
- **Each value query reserves the DuckDB limit and 150 bytes for each number it reads.**
  The numbers are its groups times the columns it holds, as `validate_read_size` counted
  them, summed over the formulas of a query of several.
  `BYTES_PER_HELD_NUMBER` in `read_limits.py` is the 150. It was measured in one process,
  with no JSON write, on the hourly `Load.p_set` of the 3,000 buses of `Demo/elec 3`,
  split by sign as the card asks. Above the 1 GiB DuckDB limit, the process held 117, 145
  and 133 bytes for each number over 6.6, 13.1 and 26.3 million numbers.
- **A query that alone needs more than the budget is refused with `422 query-too-large`,
  before it waits.** `ReadLimits.validate_read_size` replaces `MAX_READ_NUMBERS`, and the
  limit is (budget minus the DuckDB limit) divided by 150. At the defaults that is
  35,791,394 numbers, or 4,085 groups over an hourly year. `MAX_ANSWER_NUMBERS` stays at
  60,000,000.
- **A query waits until its bytes are free, with no time limit.** The wait never refuses
  it. Queries start in the order they asked, so a small query that would fit never starts
  ahead of a large one that waits, and the large one is never starved.
- **A waiting query holds no thread.** The route is async. It plans the query in a thread
  of the default pool, with no reservation, and the plan says how many numbers the read
  holds. It then awaits `ReadBudget.run_read`, which waits on the event loop and runs the
  read in a thread once the bytes are free. A sync route that held a semaphore would hold
  a thread from FastAPI's pool for each waiting query.
- **The reservation covers the storage reads and the fold that follows,** not the
  document read and the plan, because the route needs the plan to know the size. The plan
  holds the parsed model, which `ParsedNetworks` shares between the requests of one
  version.
- **A query whose client disconnects stops waiting, and its read never starts.** The page
  aborts the queries of the cards it no longer shows, and without this each would keep its
  place in the queue. The route answers `499` to nobody. A read already running holds its
  bytes until its thread ends, whatever cancelled it.
- **The MCP chart tool takes the same path,** because it runs the same value query.
- **The JSON write runs in a thread of the default pool, outside the reservation.** It
  reads no storage, and on the event loop it would stop every other request while it
  writes.

At the defaults, five small queries read at once, because each reserves a little more than
the 1 GiB DuckDB limit. The hourly year of `Load.p_set` by bus reserves about 4.7 GiB, so
one small query reads beside it.

## What this part leaves to a later one

- The two wrong answers above, once the owner settles what the first one should answer.
- **A chart of a mean, a maximum or a minimum that folds rows still reads one row for each
  timestep.** Section 14 says why: the caller's fold needs the cells. A statement that
  answered a mean's numerator and its denominator apart would reach the fold into `other`,
  but not the rank of a key over the rows of another key, which needs the cells of each
  timestep. So a chart of a mean by two keys reads the grid, and
  `ReadLimits.validate_read_size` bounds it at 4,085 groups on an hourly year.
- **A check that both reads of a request met one network.** `ExpressionAggregate` carries
  the record the statement read, so the caller can compare it with the document's record
  before it answers. Take care: the two reads build the record by different code, so a
  comparison of `created_at` must be shown not to differ by itself on each adapter, or
  every value query would refuse. About 20 lines and a test for each adapter.
- **A read the planner makes before either guard.** A plan reads a named component's
  whole series, which grows with the horizon and not with the request.
- **A malformed run-values file answers 500 rather than a problem.** The warehouse refuses
  two shapes of stored measure rows that the deleted engine read another way, with
  `MisindexedMeasureError` and `MisindexedSeriesError`. One is a component that holds a
  measure's total over the horizon and none of its rows over time. Nothing maps either to an
  HTTP problem, so a value query that meets one answers 500. A formula over such a measure
  already reached that refusal before this part, and this part lets a bare measure reach it
  too. No solver writes that shape: each writes a component's total and then its rows over
  time. A fix needs a new problem type, which is a change to the published contract, so it
  waits for the owner.
- **A reduction over time with one group for each component still crosses each static
  group with every timestep.** Section 15's fold reads each static cell once, but section
  14's reduction needs a figure for each group at each timestep, so the statement still
  makes 18,180 × 8,760 rows for `Demo/elec`'s static generators, and section 14's last row
  still refuses. A group that holds only static cells could reduce its one figure over the
  weighting directly. About 40 lines in `_statement.py` and one shape in the fold test.
- **A figure over arithmetic of reductions records one held cell.** `main` recorded the
  cells its last reduction read. No reader uses the count, and no declared figure has this
  shape. About 30 lines in `figure_metadata.py`.
- **`build_version_values` still takes a boolean flag, `is_solved`, which the rules
  refuse.** Its answer changes shape with the flag, so two functions replace it, with each
  of its callers. About 30 lines.
- Otherwise nothing. The numpy engine is deleted, and every formula is worked out in SQL.
  No value query builds a cell for each component and timestep in this process any more,
  although it still holds one number for each group and timestep.
