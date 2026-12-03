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

The measurement covers the aggregate path alone. The cells a derived value answers are a
shape the compiler does not build at all, so no formula of that path reaches a statement.

## What this part leaves to a later one

- **The cells a derived value answers.** The derived-values results route answers one value
  for each component and each timestep, not one number for each group. The compiler builds
  aggregates alone, so that route still reads the engine. A cells plan, a cells statement,
  a reader that shapes the rows into the grids, and a warehouse port call beside
  `read_expression_aggregate` are about 550 to 850 lines.
- **Where a workflow step expression reads its numbers.** `Network.calculate_derived_value`
  reads the network held in memory and no warehouse, which its docstring states as a
  contract. **Decided: the contract changes, owner, 2026-12-03.** The call reads the stored
  version through the compiler, and the docstring is rewritten to say so. DuckDB does not
  learn to read a network held in memory.
- **The engine itself.** `evaluation.py` is 722 lines, of which about 80 are not the
  engine: `ValueSource`, `find_solved_attribute`, `PRICE`, `SOLVED_SUFFIX` and
  `OBJECTIVE_WEIGHTING`, which the compiler and the conductor's checks read. Those move to
  a module that stays. The conformance suite then has no second path to compare against,
  so its 290 formulas take captured numbers as literals, and the generated suite stops
  finding a disagreement no row names.
