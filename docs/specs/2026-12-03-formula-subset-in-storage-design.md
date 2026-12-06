# Work the rest of the formula subset out in storage

The design of issue #2940, which is part 2 of epic #2800. Part 1 is
`2026-11-30-scalar-formula-in-storage-design.md`, and this document says only what part 2
adds or changes.

## Goal and scope

Part 1 answers one formula shape in storage: `sum`, `mean`, `max` or `min` over the whole
of a formula. Every other shape builds dense grids in the numpy engine, so it carries the
cell limit of 25 million values, the process-wide evaluation lock, and a peak of about ten
times the values it reads. This part moves the rest of the subset into storage.

**In scope.**

- A grouped answer: one figure for each group and each timestep.
- The reduction the query states, where the formula states none.
- A reference that names one component, and a measure with no selection.
- A reference that steps through another reference over time.
- A `where` with its own otherwise value, one inside another, and two values that read
  apart.
- A built-in the framework declares as a formula over other values, and the two the core
  writes itself.
- A reduction written inside a formula.
- A mean of a cost that charges a start-up once.
- The decision part 1 left open for a formula whose two values both vary over time.
- Removing the numpy engine from the value query, so storage answers every one.

**Out of scope.**

- A figure worked out at a write, which epic #2801 sizes.
- Any change to the language's syntax or meaning.
- A stricter reader for a misindexed or a short series, which stays its own ticket. See
  decision 9.

## Decisions

### 1. How a grouped statement bounds its memory

**Option A: take the rows in batches sized from the memory limit. Option B: use only
aggregates that spill to disk.**

**Decided: B.** `backend/CLAUDE.md` records that an ordered aggregate over a whole object
is bounded by nothing, because `list(... ORDER BY)` and `string_agg(... ORDER BY)` hold
every value of every group. The grouped statement needs no ordered aggregate: it adds the
components of a group together with `sum`, `count`, `min`, `max` and `bool_or` over a
plain `GROUP BY`, and every one of those spills. Option A would add a batch loop to the
read of each backend for no gain.

### 2. Which requests the grouped path takes

**Decided: every request the plan can answer the same way the engine does.** The query
states the reduction, so storage adds the components of each group together and answers
one row for each group and each timestep. The answer's own size bounds the read, so
nothing grows with the network.

Every grouped request takes it, the count and the split by sign included. Each row carries
the figure of its group, how many cells that figure counts and the part of it below zero,
so a caller that folds several rows into one group still answers the mean of their cells
and the sign split of their values.

A formula whose every reference names one component answers no component axis to group by,
so the request is refused rather than grouped. See decision 3.

### 3. A reference that names one component

**Option A: read the component as a one-row component axis. Option B: read its value
before the statement runs and bind one number for each timestep.**

**Decided: B.** `Generator['g0'].p_max_pu` answers one value for each timestep that every
component of the answer shares, as the engine's `_build_one_name` does by dropping the
component dimension. Option A would make the statement join a one-row table onto every
other leaf, and would also put a component name in an answer the engine gives no name to.

The plan therefore carries a third kind of leaf, `TimestepLeaf`, which holds one number
for each timestep and travels with the statement as two arrays. A plan whose every
reference names one component carries no component axis at all: `has_components` is False,
it answers one row, and the grouped path refuses it.

### 4. A measure with no selection

**Option A: let the statement read every row of the measure. Option B: ask the version
which components hold the measure, before the statement runs.**

**Decided: B, a new call on the values port, `list_measure_components`.** The plan must
know the component list to build the grouping codes and the alignment. The call answers the
component type and the name of each component the version holds the measure for, in the
order a read with no selection gives them.

A measure several types hold reads each of them. See decision 11.

### 5. How a stepped reference over time is read

A stepped reference is `Generator.bus.marginal_price`: the value belongs to the Bus that
each Generator's `bus` names, and it varies over time. Part 1 refused it to keep the
statement from growing with the square of the network.

**Option A: read one row for each pair of components. Option B: read the target's own rows
once, and join a small map from the component to its target.**

**Decided: B.** The plan reads the `bus` reference of each Generator before the statement
runs, and binds that map as two arrays. The statement then reads the Bus rows once and
joins the map on the target's name, so it reads as many rows as the target holds, not as
many as the pairs.

**The measurement.** One DuckDB session over 23,590,680 stored rows, which is 2,643
generators and 50 buses over 8,760 timesteps. On an Apple Silicon Mac, 3 December 2026,
while the machine also ran a test suite, so each figure is high. The script that measured
it is not committed.

| Formula | What it reads | Time |
| --- | --- | --- |
| `sum(Generator.p)` | 23,152,680 generator rows | 1.24 s |
| `sum(Generator.p * Generator.bus.marginal_price)` | the same rows, joined to 438,000 bus rows | 3.04 s |
| `sum(Bus.marginal_price)` | 438,000 bus rows | 0.04 s |

The step costs about twice the plain sum of the same rows, and it does not grow with the
number of generators each bus serves.

### 6. A `where` with its own otherwise value

**Decided: compile it as a `CASE`, and refuse two shapes.** `where(condition, chosen,
otherwise)` emits `CASE WHEN condition THEN chosen ELSE otherwise END`.

The design invariant is that a gap is a missing row, so every join is an inner join and a
cell survives only where every value it reads is held. A `where` breaks that twice, and
each break has its own answer.

**A `where` inside the values of another `where`** takes its cell away from the whole
formula, which is wrong inside a branch the formula still answers a value for. Its
condition is scoped to the branch around it instead: the statement keeps the cell unless
the enclosing branch holds there and the inner condition does not.

**Two values that read different stored numbers.** A number one value alone reads would
take the whole cell away, including the cells the other value answers. That number joins
on the left instead, so the cell stands and the value that reads it holds nothing there,
which is what the engine answers.

A left join lets a row through with no number in it, and a mean would then divide by hours
it holds no number for. The cells the statement builds therefore drop a row whose value is
absent, which is the per-cell form of the rule every inner join already keeps.

One shape stays refused, naming the call: a value of a `where` that reads a number every
component shares, because such a number holds one row for each timestep, so a gap in it
would take that timestep from every component.

### 7. The built-ins

**Decided: all three answer in storage.**

A built-in the framework declares as a formula over other values expands into that formula,
which the planner then compiles as any other formula. PyPSA declares `curtailment` that
way.

`capacity_factor` and `market_value` are not declared formulas. The core writes each with a
reduction over time inside it:

- `capacity_factor` is `sum(supply({components}), over=time) / (optimal_capacity({components})
  * total_timestep_weight())`.
- `market_value` is `sum(revenue({components}), over=time) / sum(supply({components}), over=time)`.

The work they need is a reduction written inside a formula. A `sum(..., over=time)` inside
a formula answers one number for each component, which the rest of the formula then reads
as a value with no time axis. The statement carries a second set of cells for the inside of
that reduction, reduced to one row for each component and joined as a leaf of the outer
set. `ReducedLeaf` holds it, and the same work answers `sum(Generator.p, over=time)` inside
any formula.

**Option 1: keep the core's own arithmetic for the two generic built-ins. Option 2: declare
each as an ordinary formula and let the quotient be the language's.**

**Decided: option 1.** `Formula.is_generic` records on purpose that the two differ from a
language quotient: a zero divisor is a gap rather than a refusal, and a component holding
no held cell of a measure is a gap rather than a zero. Option 2 would change settled
behaviour that the engine already gives. The planner therefore works the two out itself,
from the same measures the formula names.

### 8. A formula whose two values both vary over time

Such a formula joins the two on the component and the timestep. Over 46 million values it
answers at the default 1 GB cap and runs out of DuckDB memory at a 256 MB cap, where no
transport maps the error.

**Option A: the gate refuses that shape. Option B: the read answers it another way.**

**Decided: A, at the read rather than at the gate.** The gate cannot tell which formulas
are too large, because it reads the formula and not the machine, so the refusal has to come
from the read that met the cap. Storage is the one way a value query is answered, so the
request fails there and reaches no second path.

How it works. The two backends that run a compiled statement read its rows through one
helper, `read_aggregate_rows`, which turns DuckDB's `OutOfMemoryException` into
`AggregateOutOfMemoryError`, a new error of `tz_ps_datawarehouse`. `read_grouped_values`
answers 422 `query-too-large` from it, naming a selection or a filter as the remedy.

### 9. A stricter reader for stored series stays its own ticket

Decision 7 of part 1 holds that `read_expression_aggregate` answers what the reader a value
query uses answers, and refuses only a shape it cannot answer the same way. That reader
checks no index, so a short series, a missing timestep and a row past the horizon are read.
This part does not change it. Making it refuse them needs a public home for the error and a
problem document, so a client sees 422 and not 500: about 40 lines over four files.

## How it works

### 10. Storage is the one way a value query is answered

**Option A: keep the numpy engine as a second path for the shapes no plan compiles.
Option B: remove it from the value query and fail the request instead.**

**Decided: B.** A second path is a second set of answers to keep in step, and the whole
point of the part is that a value query reads no grid. A formula no plan compiles now
answers 422, naming the part of the text that stops it.

Two limits go with the engine. The cell count that sized its grid no longer applies to a
compiled read, and the limit on how many numbers an answer may hold is gone: the answer's
own size bounds the read, so no cap is needed to protect the process. The cell count stays
on the one read that still builds a grid, the plain measure read by timestep.

The engine itself stays in the repository. A project's saved derived values, the expression
preview and a network held in memory with no warehouse behind it all read it, and none of
those is a value query.

### The leaves a plan carries

Part 1 carried two kinds of leaf. This part adds a fourth, and widens one.

- **`StoredLeaf`** reads rows of the declared tables. It now also carries `targets`, the
  component each one of its components steps to, which decision 5 describes. Where it
  steps, `component_type` and `name` name the target's type and attribute.
- **`GivenLeaf`** holds one number for each component, read before the statement runs.
- **`TimestepLeaf`** holds one number for each timestep, which every component shares. A
  reference naming one component gives one, as does the weighting an energy built-in
  counts its hours by. `objective()` and `total_timestep_weight()` are one number of the
  whole version, so each becomes a number in the statement and needs no leaf.
- **`ReducedLeaf`** holds a reduction written inside the formula, with cells of its own.
  Over time it answers one number for each component, over the components one for each
  timestep, and over neither one number the whole answer shares.

A `StoredLeaf` or a `GivenLeaf` can also be optional, which joins it on the left. Two reads
need that: the once-charged part of `opex`, where an absent value reads 0, and a number one
value of a `where` alone reads, where an absent value is a gap.

### The component axis

A formula can now read two component types, such as a Generator and a Line in one answer.
The planner works out one alignment for the whole formula, from every reference, built-in
expansion and selection-less measure it holds. Rows of two component types pair by name
alone, as the engine pairs them.

### What a request does now

`read_grouped_values` chooses in this order: a compiled plan for one number; a plain
measure; a compiled plan for a figure for each group; and otherwise a refusal. Only the
plain measure read by timestep builds a grid, so only that one takes the evaluation lock
and counts cells against the limit. Section 10 of
`docs/specs/2026-12-03-engine-parity-in-storage-design.md` removes that last grid, and the
lock and the limit go with it.

A reduction the formula states itself but which names an axis, such as
`mean(Generator.p, over=time)`, answers a value rather than one number, so it takes the
grouped plan and the query reduces what is left.

A window on a formula with no time axis narrows the snapshots the formula reads, so
`sum(Generator.p, over=time)` under a window of two snapshots adds those two alone. The
plan reads its timestep count and its weightings from a `VersionValues` narrowed to the
window, and carries the window's first timestep. Each stored read over time keeps the
window's rows and counts their timesteps from that first one, so the axis and the weights
line up with them.

## Changes by package

- **`tz_ps_expression_sql`**: `TimestepLeaf`, the alignment, the stepped join, the
  three-argument `where`, the built-in expansion, and the refusals that go with each.
  `build_grouped_plan` and the grouped statement.
- **`tz_ps_datawarehouse`**: `AggregateOutOfMemoryError`, and `read_aggregate_rows` shared
  by the git and the PostgreSQL read.
- **`tz_ps_conductor`**: `_find_grouped_plan` and `_read_grouped_plan` in `value_queries`,
  the refusal that replaces the engine, and `VersionValues.list_measure_components`.
  `grouped_values` loses `MAX_ANSWER_NUMBERS` and the check behind it.

## Test plan

- `libs/tz_ps_expression_sql/tests/test_conformance.py` holds one table for each shape this
  part adds: the built-ins, the three-argument `where`, the stepped reference, the
  one-name reference and the measure with no selection. Every formula in each table is
  answered both ways, and the two answers must agree.
- `test_subset.py` and `test_plan_refusals.py` hold a row for each refusal, with the text
  the user sees.
- `tests/contract/values_query.py` holds the keys, the time axis and the numbers each
  grouped request must answer. The engine answered those numbers before it went, and they
  are written into the tests as literals. It also proves that a compiled read takes no
  evaluation lock, and that a read past the DuckDB cap fails the request.

### 11. How a row is named where a formula reads several component types

A measure with no selection, such as `supply()`, reads every type that holds it. A name is
unique inside its type and not across types, so a PyPSA network can hold a generator and a
link both called `main`.

**Option A: one statement for each type, folded by the caller. Option B: one statement that
carries the component type beside the name.**

**Decided: B, owner, 2026-12-03.** Each component of a plan is a `ComponentKey`, the name
and the type together. A leaf that reads one type keeps its type in its own `WHERE` and
joins on the name alone, because a name is unique there. A leaf that reads several drops
that `WHERE` and joins on the type and the name together, and the components the statement
binds then carry a type column.

The engine decides the same way, in `_list_row_keys`: it pairs rows by name alone unless
one operand holds rows of several types, which is what makes `Generator.p_nom_opt -
Link.p_nom_opt` pair the generator and the link of one name.

## What this part leaves to a later one

- **A value reading several component types beside two values each reading one.** The plan
  lines every part of a formula up on one axis, where the engine lines up each operation on
  its own, so it cannot pair two single types by name and a third part by type and name at
  once. The call is refused by name: about 120 to 200 lines in the planner to give each
  operation its own axis.
- **A mean of `opex` with no selection.** A start-up charge is declared by one component
  type, so a measure several types hold has no one pair of attributes to read it from. The
  call is refused by name: about 60 lines to read a pair for each type and add them.
- **A mean over the components of `opex`.** Each timestep's mean would have to carry a
  start-up part of its own, which the reduced leaf does not yet hold: 60 to 120 lines over
  the planner and the statement, plus the conformance rows.
- **A `where` whose one value reads a number every component shares.** See decision 6.
- **The reduction over time inside the statement.** The grouped statement answers one
  number for each group and each timestep, and the caller reduces over time itself. A table
  of one total for each of 4,000 generators over 8,760 timesteps therefore reads 35 million
  numbers into the caller to answer 4,000. The statement must carry the query's time window
  and its reduction, with the weighting the scalar path already applies: about 80 lines in
  the planner and the statement, plus the change that stops the caller reducing a second
  time.
- **A stricter reader for a misindexed or a short series.** See decision 9.
- **A figure worked out at a write,** which epic #2801 sizes.
- **A built-in with no selection whose formula differs by type.** `curtailment()` has one
  formula for generators and another for links, and a plan reads one formula, so the call
  is refused by name. `capacity_factor()` is one formula over every type, so it answers.
  About 100 to 150 lines in the planner and the statement, to answer each type's formula
  and join their rows.
