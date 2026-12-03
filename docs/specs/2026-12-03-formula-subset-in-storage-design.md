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
- A `where` with its own otherwise value.
- A built-in the framework declares as a formula over other values.
- The decision part 1 left open for a formula whose two values both vary over time.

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

Five shapes keep the engine, and `_find_grouped_plan` in `value_queries.py` names each:

- A count, which reads how many components a group holds.
- A split by sign, which storage adds together before it could split.
- A formula whose every reference names one component, which answers no component axis to
  group by. See decision 3.
- A mean the groups cannot answer exactly: an `other` group, or a second key's ranking,
  folds several group figures together, and the mean of means is not the mean.
- An answer of more numbers than `MAX_ANSWER_NUMBERS`, which the engine can still narrow
  with a limit after it has built the grid.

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

**Decided: B, a new call on the values port, `list_measure_components`.** The statement's
rows carry one component type, and the plan must know the component list to build the
grouping codes and the alignment. The call answers the component type and the name of each
component the version holds the measure for, in the order a read with no selection gives
them.

A measure more than one component type holds is refused, because one statement's rows
carry one type.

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
cell survives only where every value it reads is held. Two shapes break that:

- **Two branches that read different stored values.** A cell then needs the values of the
  branch it takes and not of the other, which one inner join cannot give.
- **A `where` with no otherwise value inside either branch.** That form takes its cell away
  from the whole formula, which is wrong inside a branch the formula still answers a value
  for.

The fully general form needs an optional leaf, which is a `LEFT JOIN`, and a held
expression worked out for each cell. That is a larger change than this part, and no formula
in the suite needs it.

### 7. The built-ins

**Decided: `curtailment` answers in storage; `capacity_factor` and `market_value` keep the
engine.** This is a partial delivery of the issue's built-ins slice.

A built-in the framework declares as a formula over other values expands into that formula,
which the planner then compiles as any other formula. PyPSA declares `curtailment` that
way.

`capacity_factor` and `market_value` are not declared formulas. The core writes each with a
reduction over time inside it:

- `capacity_factor` is `sum(supply({components}), over=time) / (optimal_capacity({components})
  * total_timestep_weight())`.
- `market_value` is `sum(revenue({components}), over=time) / sum(supply({components}), over=time)`.

A statement holds one set of cells and reduces it once, at the end, so it answers neither.
Both are refused by name, and the refusal says that the built-in adds a value up over the
horizon inside the formula.

**The work they need is a reduction inside a formula,** not a change for these two names.
A `sum(..., over=time)` inside a formula answers one number for each component, which the
rest of the formula then reads as a value with no time axis. The statement needs a second
set of cells for the inside of that reduction, reduced to one row for each component and
joined as a leaf of the outer set. The gate refuses every inner reduction today, so the
same work answers `sum(Generator.p, over=time)` inside any formula.

Size: 250 to 350 lines over the planner, the statement and the gate, plus the conformance
rows. **How a statement carries a second set of cells is a decision the owner must take
before the work starts,** because it changes the shape every later part builds on.

### 8. A formula whose two values both vary over time

Such a formula joins the two on the component and the timestep. Over 46 million values it
answers at the default 1 GB cap and runs out of DuckDB memory at a 256 MB cap, where no
transport maps the error.

**Option A: the gate refuses that shape. Option B: the read falls back to the engine.**

**Decided: B.** Option A would refuse formulas that answer today at the default cap, and
the gate cannot tell which ones, because it reads the formula and not the machine. Option B
removes no working behaviour and reverses itself as soon as the cap allows the join.

How it works. The two backends that run a compiled statement read its rows through one
helper, `read_aggregate_rows`, which turns DuckDB's `OutOfMemoryException` into
`AggregateOutOfMemoryError`, a new error of `tz_ps_datawarehouse`. `read_grouped_values`
catches it and answers the formula on the engine instead, under the evaluation lock and the
cell limit every engine read takes. A formula too large for the engine then answers 422
`query-too-large`, as it does today.

### 9. A stricter reader for stored series stays its own ticket

Decision 7 of part 1 holds that `read_expression_aggregate` answers what the reader a value
query uses answers, and refuses only a shape it cannot answer the same way. That reader
checks no index, so a short series, a missing timestep and a row past the horizon are read.
This part does not change it. Making it refuse them needs a public home for the error and a
problem document, so a client sees 422 and not 500: about 40 lines over four files.

## How it works

### The leaves a plan carries

Part 1 carried two kinds of leaf. This part adds a third, and widens one.

- **`StoredLeaf`** reads rows of the declared tables. It now also carries `targets`, the
  component each one of its components steps to, which decision 5 describes. Where it
  steps, `component_type` and `name` name the target's type and attribute.
- **`GivenLeaf`** holds one number for each component, read before the statement runs.
- **`TimestepLeaf`** holds one number for each timestep, which every component shares. A
  reference naming one component gives one, as does the weighting an energy built-in
  counts its hours by. `objective()` and `total_timestep_weight()` are one number of the
  whole version, so each becomes a number in the statement and needs no leaf.

### The component axis

A formula can now read two component types, such as a Generator and a Line in one answer.
The planner works out one alignment for the whole formula, from every reference, built-in
expansion and selection-less measure it holds. Rows of two component types pair by name
alone, as the engine pairs them.

### What a request does now

`read_grouped_values` chooses in this order: a compiled plan for one number; a plain
measure; a compiled plan for a figure for each group; and otherwise the engine. The first
three read no grid, so none of them takes the evaluation lock and none counts cells against
the limit.

## Changes by package

- **`tz_ps_expression_sql`**: `TimestepLeaf`, the alignment, the stepped join, the
  three-argument `where`, the built-in expansion, and the refusals that go with each.
  `build_grouped_plan` and the grouped statement.
- **`tz_ps_datawarehouse`**: `AggregateOutOfMemoryError`, and `read_aggregate_rows` shared
  by the git and the PostgreSQL read.
- **`tz_ps_conductor`**: `_find_grouped_plan` and `_read_grouped_plan` in `value_queries`,
  the engine fallback, and `VersionValues.list_measure_components`.

## Test plan

- `libs/tz_ps_expression_sql/tests/test_conformance.py` holds one table for each shape this
  part adds: the built-ins, the three-argument `where`, the stepped reference, the
  one-name reference and the measure with no selection. Every formula in each table is
  answered both ways, and the two answers must agree.
- `test_subset.py` and `test_plan_refusals.py` hold a row for each refusal, with the text
  the user sees.
- `tests/contract/values_query.py` answers each grouped request both ways and compares the
  keys, the time axis and the numbers. It also proves that a compiled read takes no
  evaluation lock, and that a read that runs out of DuckDB memory answers from the engine.

## What this part leaves to a later one

- **A reduction inside a formula**, which `capacity_factor` and `market_value` need, and
  which the gate refuses for every formula today. See decision 7.
- **A `where` whose branches read different stored values,** which needs an optional leaf
  and a held expression for each cell. See decision 6.
- **The reduction over time inside the statement.** The grouped statement answers one
  number for each group and each timestep, and the caller reduces over time itself. So the
  answer limit counts the numbers the statement answers, not the numbers the caller gets,
  and a request that reduces over time can take the engine although its own answer is
  small. A table of one total for each of 4,000 generators over 8,760 timesteps is such a
  request. The statement must then carry the query's time window and its reduction, with
  the weighting the scalar path already applies: about 80 lines in the planner and the
  statement, plus the change that stops the caller reducing a second time.
- **A stricter reader for a misindexed or a short series.** See decision 9.
- **A figure worked out at a write,** which epic #2801 sizes.
