# A headline figure is stored by the write that produces it

The epic is #2801, and it holds the problem, the measurements and decisions 1 to 11. This
document holds the design those decisions imply, and settles the decisions the epic left
to the build. Read the epic first: this document does not repeat its measurements.

## Goal and scope

A **figure** is one named expression the app shows as a headline number. A framework
provides a figure; this document uses that one word throughout. The write that
produces the data the expression reads also works the figure out and stores it beside the
version. A page then reads one small value in a body it already asks for, instead of
starting a calculation.

- **In:**
  - the figure type and one registry of figures, declared in code;
  - an **input figure**, which reads no result, worked out when a version is written;
  - a **result figure**, worked out when a run's version is written;
  - one hook on the warehouse's write methods that both kinds reach;
  - where a figure is stored, and how a version written before the figure existed gains it;
  - **the stored series aggregates,** one small parquet beside the version holding each
    series' length and its aggregates, which decision 32 settles;
  - the reader: the installed capacity on the Network overview. #2982 removed the
    Visualisation tiles, and this work does not bring them back; "The readers" says what
    that leaves.
- **Out:**
  - **a per-component figure, and the Map's read.** Decision 11 of the epic is open, and
    the epic records that its one reader may be removed. The section "What this leaves to
    later" sizes it. The stored aggregates file above is the write side of it; filling one
    for a version written before this work is still out;
  - **figures a user defines.** Every figure here is declared in code;
  - **a change to the expression language's syntax or meaning;**
  - **the `values:query` route,** which the charts keep using as they do today;
  - **the 25,000,000 cell limit for the charts.** This work takes the figures off that
    path; it does not move the limit.

## Words used here

| Word | Means |
| --- | --- |
| figure | one named expression the app shows as a headline number |
| input figure | a figure that reads no result, so any version's write can work it out |
| result figure | a figure that reads what only a successful solve gives |
| scalar figure | a figure whose answer is one number |
| grouped figure | a figure whose answer is one number for each value of one key |
| held cell | a cell the expression had a value for, as against a gap |
| not worked out | a stored marker saying the write refused the figure for its size |

## The decisions the epic settled

Decisions 1 to 10 are the epic's, and this document applies them without reopening them.
In short:

1. The write that produces the data works the figure out.
2. Every write path works the figure out again.
3. The expression engine works it out. #2800 is the named optimisation, not taken now.
4. A figure lives in the version's metadata.
5. A version stored before the figure shows a dash, until a durable pass fills it.
6. A hash of the expression ties a figure to its definition.
7. The answer and the stored figure carry the count of held cells.
8. A figure answers one number, or a small grouped answer.
9. The hook sits in the warehouse's write methods.
10. A write above the cell limit stores "not worked out".

Decision 11, where a per-component figure lives, stays open, and this work leaves that
part out.

**One exception to "without reopening them".** Decision 20 below replaces the last
sentence of decision 9, which said the warehouse would build a value source of its own.
It names what it replaces and why.

## The decisions this document settles

### 12. A stored figure is one metadata key, holding a JSON object as a string

`NetworkModel.metadata` is `dict[str, MetadataValue]`, and `MetadataValue` is
`bool | int | float | str`. One figure carries four things: its number, the count of held
cells, the hash of its expression, and whether the write worked it out at all. A grouped
figure carries one number for each key value as well. So one figure needs more than one
scalar.

- **Option A: one metadata key for each part,** such as `figure:co2_emissions:value` and
  `figure:co2_emissions:held_cells`. Every value stays a scalar, and a reader needs no
  parse. A grouped figure then needs a key for each row, with the key value inside the
  key name, so a carrier named `a:b` collides with the key shape.
- **Option B: one metadata key for each figure,** `figure:<name>`, holding a JSON object
  as a string. One key for each figure, whatever the figure's shape, and a key value never
  reaches a key name.
- **Option C: a field of its own on the version,** with a type of its own. This shape is
  the cleanest and the most expensive. It is a contract change on every route that answers
  a network, plus a revision on SQLite and on PostgreSQL. Decision 4 chose the metadata
  because every warehouse keeps that document already.

**Settled: B.** The repository already spells a non-scalar metadata value as JSON text, for
exactly this reason: `PF_NOT_CONVERGED` holds a JSON array because "Metadata holds only
scalars, and a label may hold a comma". A figure has the same problem and takes the same
answer. The HTTP contract already types a metadata value as a string, a number or a
boolean, so no contract change is needed for the values.

The key is `figure:<name>`, which follows the prefixed metadata keys a solver already
writes (`constraint_dual:<name>`). `build_figure_key(name)` builds it, and nothing else
spells it.

The stored object is:

```json
{"value": 1234.5, "held_cells": 8760, "hash": "9f86d0...", "rows": null}
```

A grouped figure holds its rows, and `other_rows` when the cap of decision 18 dropped any:

```json
{"value": 4120.0, "held_cells": 2643, "hash": "9f86d0...",
 "rows": {"wind": 2500.0, "gas": 1620.0},
 "other_rows": {"count": 12, "value": 0.0}}
```

- `value` is the number, or `null` for a figure the write did not work out.
- `held_cells` counts the cells the expression had a value for. `0` with a `value` of `0`
  is an empty sum, which decision 7 exists to tell from a true zero.
- `hash` is the digest of decision 13.
- `rows` is `null` for a scalar figure, and an object of key value to number for a grouped
  figure.

A figure the write refused for its size stores `value: null` and `held_cells: 0`, with its
hash. That is the "not worked out" marker of decision 10: the hash says which definition
was refused, so the filling job knows the figure is still wanted.

### 13. The hash is the SHA-256 of the figure's definition, in hex

No prefix, and not truncated. The repository has one hash convention already, the
workflow code hash, which is "the SHA-256 of the generated text, in hex, with no `sha256:`
prefix". A figure takes the same. `Figure.hash_definition()` is the one implementation.

It digests the expression, and for a grouped figure the key and the reduction too, because
the stored value depends on all three. `unit` is left out: it never changes a value, so a
reworded unit must not make every stored figure unreadable.

A stored figure whose hash does not match the registry's reads as absent. A release that
reworded nothing therefore works no figure out again.

### 14. The frontend learns a figure from a framework read

`GET /api/frameworks/{framework}/figures` answers each figure that framework provides. Each
one carries its name, its expression, its unit, whether it reads a result, the key it is
grouped by, and how it reduces each group. The read sends no value, and no words.

**Each of those is a value the server already holds, so the read sends it rather than the
contract describing it.** An earlier draft told a client to send `aggregate: sum` for a
grouped figure. That put a second copy of the figure's aggregate in the contract text, and
nothing held the two together.

It sits beside `GET /api/frameworks/{framework}/measures`, which already publishes the
vocabulary of the expression language for one framework. It answers an `ETag` as that read
does, a digest of the framework's `revision` and of the body. The revision alone is not
enough: a release can change a figure's expression while the framework stays as it was.

Rejected: adding the figures to the measures read, which would make one response hold two
unrelated kinds of thing; and leaving the list in the frontend, which would keep a figure's
identity in two places and is the problem this work removes.

### 15. A figure's label stays in the frontend

The server sends no words for a figure. The frontend maps the figure's name to a Lingui
message, so the text a user reads stays translatable. The frontend rule is that every
user-facing string goes through Lingui, and text the backend writes is shown as received. A
figure's label is a word the app chose, not a sentence the server composed.

So a figure carries no `description`. The expression is the server's and the words are the
frontend's. A figure whose name the frontend holds no message for draws no tile.

### 16. The held cell count is stored from the first write, and reaches a tile later

Decision 7 puts the count in the answer and in the stored figure. The engine already holds
it: `Cells.is_held` is a boolean grid beside the values. Counting it at the write costs
nothing, and storing it from the start means the stored form never changes mid-stack.

So part 2 stores `held_cells`, and part 5 carries it through the `values:query` answer and
draws it in the tiles. A figure stored by part 2 and read by part 4 therefore needs no
rewrite when part 5 merges.

### 17. Installed capacity by carrier is two grouped figures, one for each component type

The Network overview sums `p_nom` over generators and over storage units, grouped by
carrier. One expression cannot do that. The engine aligns the two sides of an operation by
component name, so `sum(Generator.p_nom + StorageUnit.p_nom)` is refused: "The two sides
share no component." A sum of two sums, `sum(Generator.p_nom) + sum(StorageUnit.p_nom)`,
is accepted, but it answers one number and cannot be grouped by carrier, because the
grouping is outside the formula.

So the registry declares two grouped figures,
`installed_generator_capacity_by_carrier` and `installed_storage_capacity_by_carrier`. The
overview adds the two by carrier, which is what its `sumByCarrier` does in the browser
today, over one row for each carrier instead of one row for each component.

**A grouped figure's expression must not reduce its own cells.** `sum(Generator.p_nom)`
answers a 1 by 1 grid whose `components` is None. The query needs that component axis to
group the values, so the route answers 422: "the formula has no components to group".

The two figures therefore declare the expression `Generator.p_nom` and
`StorageUnit.p_nom`. Each declares `aggregate` as `sum`, which reduces each group. That is the same pair the chart preset of the same name already sends to
`values:query`: the value `Generator.p_nom`, the key `carrier` and the aggregate `sum`.

A scalar figure is the other way round. Its own expression reduces its cells, and it
declares no aggregate. Two tests hold the two halves of that rule.

### 22. Which capacity "installed capacity" means on a solved version

**Settled: A, by the owner, on 2026-12-01.** `Generator.p_nom` does not read the same
number on every version. `_build_quantity` in `evaluation.py` sends every plain reference
through `_find_solved_attribute`, which answers `p_nom_opt` where the type declares it and
the version holds a result. So:

- on a version with no successful solve, the figure reads the capacity a user entered;
- on a solved version, it reads the capacity the solve chose.

The Network overview shows the first today. `sumByCarrier` in `installed-capacity.tsx`
reads each component's own `p_nom` field, which is the input whatever the solve did. So the
figure as declared would change the number that screen shows, on a solved network only.

The registry also declares both figures `is_result_figure=False`, which says the figure
reads no result. That is true of the expression on an unsolved version and false on a
solved one.

- **Option A: keep the input reading.** The hook hides the results for an input figure, as
  the request path hides them for an unsolved version, so the figure always answers the
  entered capacity. The Network overview keeps the number it shows today, and
  `is_result_figure=False` becomes true in every case. A client that sends the same
  expression to `values:query` on a solved version still gets `p_nom_opt`, so the figure
  and the live query disagree there.
- **Option B: let it read the solved capacity,** and declare the two figures
  `is_result_figure=True`. The figure then matches `values:query` on every version, and the
  Network overview starts showing the optimised capacity on a solved network. That is
  arguably the more useful number, and it is a change to what a user sees.
- **Option C: declare two figures for each type,** the entered capacity and the optimised
  one, and let the page choose. The most surface for the least settled need.

**A is settled.** This epic moves where a number is worked out, not what it means, and the
Network overview's number must not move under a user as a side effect. So the write hides
the version's results for an input figure, which the hook's rules above now carry, and both
figures keep `is_result_figure=False`.

Two things follow for the parts that are not built yet. The stored figure and
`values:query` answer different numbers for this one expression on a solved version, and
the Visualisation tab's "Installed capacity by carrier" chart keeps reading the solved
capacity through that query, so the chart and the Network overview still disagree there.
Part 4 therefore switches the Network overview to the stored figure and leaves that chart
as it is.

Option B stays a reasonable thing to want. It is a change to what the overview shows, so it
is its own ticket for whoever owns that screen, not part of this epic.

Rejected: extending the language so a formula can read two component types, which is a
change to the language's meaning and is out of scope; and storing the total alone, which
would leave the overview reading every component to draw its bar, so part 4 would do
nothing.

### 18. A grouped figure holds at most 64 rows, and the rest are summed into one

A grouped figure's rows go in the version's metadata, which every network read answers, so
the row count must be bounded. 64 is the cap. A network with more key values than that
stores the 64 largest rows by absolute value.

**What the cap drops goes in a field of its own, never in a row.** The stored figure carries
`other_rows`, which holds how many rows the cap dropped and their total, and which is absent
when it dropped none. A key inside `rows` is a JSON object key, so it is always text, and a
remainder row keyed `null` would clash with a carrier actually named `null`. That is the
same clash decision 12 rejected option A for.

The reader draws the largest rows and a remainder, which is what the overview already
draws: it shows five carriers and "N more". So the cap matches what the screen shows, and
the figure's total stays exact whatever the cap drops.

`MAX_FIGURE_ROWS` names the number, beside the figure type.

### 19. A framework declares its own figures, as it declares its own measures

The hook sits in the warehouse's write methods, so the registry must sit at or below
`tz_ps_datawarehouse`. #2920 moved the measures out of `tz_ps_expressions` and onto the
framework: `Framework.measures` and `Framework.find_measure`, with each framework package
declaring its own. A figure takes that same shape, so the two vocabularies are read one
way: `Framework.figures` and `Framework.find_figure`, with `tz_ps_pypsa.figures.FIGURES`
holding what PyPSA declares.

The `Figure` type therefore lives in `tz_ps_models`, not in `tz_ps_expressions`: an
import-linter contract forbids a framework package from importing `tz_ps_expressions`, so
the type a framework declares must sit below it. What needs the parser stays in
`tz_ps_expressions.figures`: `list_framework_figures(framework)`, which reads
`Framework.figures` by name, and `list_figure_component_types(figure)`, which parses the
expression for the component types it names.

### 20. `VersionValues` moves below the warehouse, rather than a second copy in it

Decision 9 puts the hook in the warehouse's write methods. `VersionValues`, the
`ValueSource` the engine reads a stored version through, lived in the conductor, above the
warehouse, so the warehouse could not reach it.

- **Option A: the warehouse builds a `ValueSource` of its own** over the document it is
  about to store. It changes nothing in the conductor. It writes about 150 lines of the
  engine's reading rules a second time. Those rules are the attribute fallback, the series
  lookup by lowercased type, the measure read, the weightings and the objective. Decision 3
  keeps one implementation of a figure, so a second one here would give one question two
  answers.
- **Option B: move `VersionValues` down to `tz_ps_expressions`,** and let both the request
  path and the write read the one implementation.
- **Option C: inject a figure writer into the warehouse from the composition root,**
  implemented by the conductor.

  This does reach a run's publish. The runner never imports the conductor, and it does not
  need to. The root hands it the warehouse it built, as `networks=get_warehouse().networks`
  in `_build_durable_runner_dependencies`. `worker.py` then publishes through that same
  object, so a writer inside it travels to the publish.

  Its cost is a seam: a writer type the warehouse declares and the conductor implements.
  A warehouse built outside the composition root would then store no figure, which is the
  `networks` and `projects` fixtures of `tz_ps_testing`. That part is cheap to answer,
  because those fixtures all go through `build_warehouse_dependencies`. The seam is the
  cost that stays.

**Settled: B, by the author of this part, on 2026-11-30.** `VersionValues` needs only
`tz_ps_models` and `tz_ps_expressions`. Its module's imports of the warehouse and of the
conductor all belong to the builders beside it, and none to the class. So the move is a
move, not a rewrite, and one implementation answers the request path and the write.

**This replaces the last sentence of the epic's decision 9,** which reads: "The warehouse
builds its own value source over the document it is writing, because `VersionValues` lives
in the conductor, above it." That sentence named option A. It gave a reason this part
removes, because `VersionValues` no longer lives above the warehouse. The rest of
decision 9 stands, the hook included. **The epic's own text needs the same edit, which
its owner must make.**

`tz_ps_expressions.version_values` holds `VersionValues`, `build_version_values` and the
two reader types. `tz_ps_conductor.derived_value_results` keeps the builders that need a
conductor type: `build_network_values` over a `NetworkModel` and a handover's run values,
`read_staged_series` over a staged parquet, `build_derived_value_results` and
`build_reference_preview`.

### 23. The cell count and the read set move below the warehouse

The hook applies the cell limit of decision 10, and the limit's count lived in the
conductor: `_calculate_cell_count` in `value_queries.py`, over a `NetworkRecord`. The
warehouse cannot reach it.

This is decision 20 again, for a second piece of the request path, and it takes the same
answer. `calculate_cell_count` moves to `tz_ps_expressions.cell_counts`, with the limit
beside it as `MAX_EXPRESSION_CELLS`, and takes the timestep count and the component counts
rather than a record. The conductor's route reads the same function, so a query and a write
refuse the same formula. `find_attribute_facts` moves with it, to `evaluation.py` beside
the `ValueSource` it reads.

`MAX_QUERY_CELLS` goes: two names for one number is what this move removes.

A second module moves down with it, `tz_ps_expressions.reads`: whether an expression reads
a series or a measure, which decision 25 needs.

### 24. A figure the write cannot read keeps the entry the version already holds

A write reads what it holds. A figure that names a series or a measure the write cannot
read must not be stored as a number, and must not replace a good one either.

So the hook leaves a figure alone when the document it is about to store already answers it
under the same hash. Two cases need that:

- a version that takes its parent's figures whole, which is a `DerivedValuesChange`: it
  keeps the parent's results, and the hook works nothing out again;
- a write on a backend that cannot read what the figure names, which decision 25 describes.

A document that holds no figure, or one under another hash, stores "not worked out"
instead, which is the marker of decision 10 and what the filling job looks for.

### 25. PostgreSQL works a figure out from the rows it has just written

The git and the JSON warehouses hold the version's document and its series at the write, so
the hook reads both. PostgreSQL holds rows: the document of a solve or an inputs change
carries no value at all, and its own skeleton holds no number (decision 20's section names
the methods).

So the PostgreSQL hook runs after `create_version`, inside the save's transaction, over the
document the version's own rows make (`build_document_without_series`). That is one read of
the version's static values for each write, and no series number among them.

Two kinds of figure it therefore cannot fill:

- one that reads a series. Reading them back here would read every number the save has just
  written, which the memory rules of this package refuse.
- one that reads a measure. This warehouse keeps no run values at all, which #2794 covers.

Each is stored as "not worked out", and the filling job answers it in a process of its own.
A figure over the document alone, which both installed capacity figures are, is filled on
every PostgreSQL write path.

The `add` path is the exception: it holds the whole model, its series included, so it fills
every figure the model answers.

### 21. Three findings that shape the hook

**The engine reduces a scalar figure on its own.** `calculate_derived_value` over
`sum(Generator.p_nom)` answers a 1 by 1 grid holding the number. So the hook needs the
engine alone. It needs none of the code that `values:query` runs after the engine to group
and to reduce. A grouped figure does need that code, so the grouped figures come last.

**A version that holds no successful solve must hide its results first.** The request path
calls `VersionValues.build_without_results()` when the version is not solved. A variable
such as a capacity then reads its input, not the solved value the version does not hold.
Without that call the same expression answers 0, with every cell marked held. That is a
wrong number, and not a gap. The hook makes the same call.

**The held cell count comes from the operand, not from the answer.** A `sum` marks its
answer held whatever it summed. So `sum(StorageUnit.p_nom)` answers 0 with `is_held` True
on a network with no storage unit. It answers the same on a network with one storage unit
of 0 MW. Counting the reduced grid therefore always gives 1. The count is the held cells of
the grid the reduction consumed. That is what decision 7 needs, to tell an empty sum from a
true zero.

## The figure registry

`Figure` is declared in `tz_ps_models`, and each framework answers its own under
`Framework.figures`.

```python
@dataclass(frozen=True, kw_only=True)
class Figure:
    name: str
    expression: str
    unit: str
    is_result_figure: bool
    group_by: str | None = None
    aggregate: Aggregate | None = None
```

It carries no framework name: the framework that declares it is the framework it is
declared for.

`name` names the stored value and reaches a client, so it is a contract: a change to it
makes every stored figure of the old name unreadable, and the filling job writes the new
name on every version.

`unit` is the unit the expression's own answer is in. A value is never converted, as a
measure's is not; a client scales it for display, so the peak line loading figure is
`p.u.` and a tile shows a percentage.

`group_by` is the one key a grouped figure groups by, and `aggregate` is how it reduces
each group. Both are None for a scalar figure, whose own expression reduces its cells.
Decision 17 says why a grouped figure cannot reduce its own.

`aggregate` must be `Aggregate.SUM`, and `Figure` refuses any other with
`UndeclarableFigureError`. The stored rows, the total of the rows the row cap of decision
18 drops, and the answer over no rows are all written as sums, so another reduction would
store a wrong number under them. A figure that needs another reduction makes all three
read the aggregate first.

The figures PyPSA provides:

| Name | Expression | Unit | Reads a result | Grouped by | Aggregate |
| --- | --- | --- | --- | --- | --- |
| `co2_emissions` | `sum(where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions))` | `t` | yes | | |
| `curtailment` | `sum(curtailment(Generator))` | `MWh` | yes | | |
| `peak_line_loading` | `max(where(Line.s_nom_opt > 0, abs(Line.p0) / Line.s_nom_opt))` | `p.u.` | yes | | |
| `installed_generator_capacity_by_carrier` | `Generator.p_nom` | `MW` | no | `carrier` | `sum` |
| `installed_storage_capacity_by_carrier` | `StorageUnit.p_nom` | `MW` | no | `carrier` | `sum` |

The objective is not a figure. The solver writes it, it is already one field of the version
metadata, and it is the one headline number that works at every size today.

## The hook

Three methods of `NetworkWarehouse` write a version: `add`, `update` and `write_series`.
On git, `rename` commits one too, which the git part of the section below records.
`update` takes its content as one union of ten forms, and that union is the switch. A
fourth, `update_run_values`, writes no version: it adds the measures of a version that
already exists, and the section on each backend says what that costs the hook.

Each write asks which figures it can fill:

- a write that carries a successful solve's results fills every figure;
- every other write fills the input figures alone, because a result figure's value would
  then read an input where a result is meant;
- a write that drops the parent's results drops every result figure, so a version never
  reports the previous solve's figure as its own;
- an input figure is worked out with the version's results hidden, on a solved version as
  on an unsolved one, by decision 22. Without that step the engine would answer a solved
  capacity where the figure means the entered one.

The contract already gives that last rule: every form but a `SolveResult` with a handover,
and a `DerivedValuesChange`, drops the parent's outputs. A `DerivedValuesChange` keeps
them, so it keeps the parent's result figures too.

The write then, for each figure it can fill:

1. applies the existing cell count check, and stores "not worked out" above the limit;
2. works the figure out through the engine, over a value source built on the document it is
   about to store;
3. puts the stored object of decision 12 into that document's metadata.

A figure the engine refuses, for a division by zero or any other refusal, stores "not
worked out" with the reason logged. A refusal must never fail the write: a save that
produced good data is not a fault because a headline number could not be worked out.

### Decision 2's optimisation, which this work does not take

A write can often prove that a figure cannot have moved, and skip it. The epic records the
reads that would decide it: `iterate_references` over the parsed expression gives a
figure's read set, a `ComponentsChange` names the components it changes, a `SeriesChange`
names the series it writes, and a `DerivedValuesChange` changes no number at all.

This work builds the simple form, which works every figure out on every write path that can
fill it. Take the optimisation when a save's time shows it. Size: about 120 lines in
`tz_ps_datawarehouse._figures`, plus its tests.

### 26. A figure a version gains later is stored beside it, and read as its own

The write stores a figure in the version's document, and a version is written once: a git
commit and a PostgreSQL version row are both immutable. So the filling job cannot write
into the document a version already holds, and decision 4 of the epic puts a figure in that
version's metadata.

**Settled: a write of its own, `NetworkWarehouse.write_figures`, which every read merges.**
A stored figure therefore reads as part of `record.metadata`, whatever holds it. Decision 4
stands, and no reader learns a second place to look.

Each backend stores it where it already stores something beside a version:

- **git:** a ref per version, `refs/.../figures/<commit sha>`, holding the JSON object of
  metadata keys. That is where a version's run values already go when the measures backfill
  adds them, and `_read_document_at_commit` and `load_network_from_commit` merge it into
  every read. A delete of the version takes the ref, as it takes the run values ref.
- **the JSON warehouse:** the record's own payload, rewritten in place, as
  `_write_run_values_successor` rewrites it for the run values.
- **PostgreSQL:** the version row's metadata column.

Rejected: a new version, which would put a row in the user's history for a number they did
not change; and a side store the readers would have to ask about, which decision 4 settled.

### 27. A figure the job cannot work out needs no failure table

The measures backfill records each measure it could not work out, so it does not try again
until `APPLICATION_VERSION` moves. A figure needs no such record: decision 6 already stores
the hash of the expression beside the value, and decision 12 stores `value: null` for a
figure that was not worked out. A null value under the current hash therefore says "tried,
and not worked out", and the job leaves it alone until the expression moves.

So this part adds no schema revision. The epic's decision 5 expected one, for "whatever
column or field holds the figure", and the metadata of decision 4 holds it on every
backend.

## The filling job

A version that holds no figure, or holds one marked "not worked out", needs one. A
migration cannot do it: the git and JSON warehouses keep no versions in a database, working
a figure out needs the engine over each version's document and its series, and a revision
runs before the service serves.

So the shape is the one the tree already has for this problem,
`write_missing_measures_durably`: a durable job that pages through versions, works each one
out in a solve-sized process, records what it could not do, and does not try again until
the marker moves. For a figure the marker is decision 6's hash, not `APPLICATION_VERSION`.

A failure is recorded against the version and the figure, so a figure that cannot be worked
out is not tried again while its expression stays as it is. `MeasureFailure` and
`record_measure_failures` are the pattern, and a figure failure takes the same shape.

### 28. A grouped figure's rows are a list of pairs, not an object

Decision 12 drew `rows` as a JSON object of key value to number. A key value can be
absent: a generator that names no carrier groups under nothing, and a JSON object's key
cannot be null. The empty string is no answer either, because a carrier may be named "".

So `rows` is a list of `{"key": …, "value": …}`. A `key` of null is the group the key reads
nothing for. The list also keeps the order the reader draws, which an object does
not promise.

### 29. The figures read sends each figure's hash and the components it names

Decision 13 says a stored figure whose hash does not match the registry's reads as absent.
A client cannot apply that rule without the registry's hash, so the framework read sends
it. It is the digest of the expression it already sends, so nothing holds a second copy.

The read also sends `component_tokens`, the url token of each component type the formula
names, keyed as a network's `component_counts` are. That answers the defect the readers'
section records: the peak line loading figure over a network with no `Line` is not a
number, and a reader that knows the counts draws no tile for it rather than showing a
refusal it cannot act on.

### 30. A reader tells three states apart, and says which

A tile reads one of four things, and the words differ:

- a number, which it draws;
- no stored figure, or one under another hash: "not worked out yet", with a background job
  filling it. That is decision 5's state;
- a stored figure whose value is null: the write and the job both refused it, so "could
  not be worked out for this version";
- a stored figure with no held cell: an empty sum, so "the network holds no values for
  this figure". Decision 7 exists for this state.

The Network overview takes the same three sentences for the pair of figures it adds. The
epic's design pages draw none of these states, so they follow the tiles' own pattern.

### 31. The held cell count reaches the tiles through the stored figure, not the query

Decision 7 of the epic puts the count in the answer and in the stored figure, so that a
reader can show a dash and a reason for an empty sum. The stored figure carries it, and the
tiles read the stored figure, so the reader the decision names is served.

The `values:query` answer needs no count for a grouped read: a group whose cells are all
gaps already answers `null` rather than a number, because the answer carries each group's
held state (`_build_combined` and `_build_numbers`). A chart therefore cannot mistake an
empty group for a zero.

One case is left. A scalar query answers the reduced cell, and a `sum` of nothing is a held
0, so `values:query` answers `0` where the stored figure says "0, of no held cell". No
reader asks that of the route now that the tiles read the stored figure, so this part does
not add the field. Size: one field on `GroupedSeries` and its schema, the count in place of
the boolean in `_build_combined`, and the contract tests: about 80 lines.

### 32. A per-component figure is a parquet file beside the version's series

**Settled by the owner on 2026-12-01: option A of the epic's decision 11, for the two
document warehouses.** The Map keeps reading one number for each load, so part 6 is wanted.

The number lives in one small parquet file beside the version's partitions, holding each
series' length and its mean, minimum and maximum. The aggregates read answers from it, and
runs its own query for a series the file does not hold. That fallback is what makes this
safe to ship: a version stored before this part answers exactly as it does today.

Why not the other two options:

- **The run values row.** PostgreSQL keeps no run values, so the Map would lose its numbers
  there until #2794. Decision 4 rejected run values for the headline figures for the same
  reason.
- **The stored document.** It is 22 MB on the measured network and every network read
  parses it. Three numbers for each of about 12,600 series would grow it by roughly 2%,
  which is less than the epic's wording implies, but it also puts the answer somewhere the
  series are not: a save that rewrites the partitions must then rewrite the document's
  numbers in step, and the figures of part 3 show how easily that is missed.

**PostgreSQL stores nothing yet.** It keeps no parquet to sit beside, and it answers the
aggregate with one statement over indexed rows, which the epic did not measure. The
fallback keeps the Map correct there, and a measurement decides whether it needs a store of
its own.

**The file is in step with the partitions by construction.** It is written where the
partitions are written, so a save that writes new partitions writes new aggregates, and a
save that keeps the parent's partitions carries the parent's file by its blob sha. A row
for a series the new document no longer names is never read, because the read asks by the
series the document holds.

**A version whose partitions are damaged now answers its stored aggregate.** The live
query refuses such a version, because it would otherwise answer a number worked out from
damaged data. The stored file was written from the bytes the save wrote, so it answers the
right number, and the damage is reported by the read that needs the values.

### What this leaves of part 6

The filling job does not write this file. A version stored before this part therefore keeps
running the aggregate, which is what it does today, and the Map's win arrives with the next
write of each network. Filling one needs the version's parquet, which on git means
extracting a commit's partitions in a process of its own, and a ref to hold the answer,
because a commit is immutable. Size: about 200 lines, and it needs decision 26's shape
again.

## The readers

**The Network overview's installed capacity** adds the two grouped figures of decision 17
by carrier, and reads no components. It keeps the carrier colours it reads from the carrier
components, which is a small read it needs for the colours whatever the numbers come from.
It reads `network.metadata`, which every route that answers a network already carries, and
the figure list from the framework read of decision 14. It starts no calculation, so it
leaves the client queue and never meets the cell limit or the evaluation lock.

The bar draws a carrier whose capacity is above zero, and the headline beside the title is
each stored figure's own value, which sums every cell the write read. The two can differ:
a storage unit of -20 MW beside a 100 MW generator draws a 100 MW bar under an 80 MW
headline.

**The three result figures have no reader.** #2982 removed the CO₂, curtailment and peak
line loading tiles from the Visualisation run summary, which now shows the objective
alone, and this work does not bring them back. Each is still worked out and stored by the
write of a solved version, so a reader costs the client nothing when it arrives. Whether
they should go on being worked out with no reader is a question for the owner, raised on
the epic.

The paragraphs below are what the tiles were to draw, kept because a reader of these
figures starts from them.

**A tile with no stored figure** shows a dash and a reason, and the reason says that the
figure is not worked out yet, never that the network holds no data.

**Peak line loading draws no tile when the network holds no Line components.** The
component counts the network body already carries say whether to draw it.

Today that network does worse than show a dash. The figure divides `abs(Line.p0)` by
`Line.s_nom_opt`, and with no Line component neither side matches anything, so the route
answers 422 with the language's own message: "The two sides share no component." The tile
shows that sentence as the reason. A user reading it learns nothing, because the network
holds no lines and the sentence talks about rows of a constraint. The PyPSA network of
`tz_ps_testing.three_node` is such a network: it models transmission as Links.

## Changes by package

### `tz_ps_models`

`figures.py`: the `Figure` type and `MAX_FIGURE_ROWS`. It sits here, not in
`tz_ps_expressions`, because a framework package declares its figures and may not import
`tz_ps_expressions`.

`framework.py`: `Framework.figures` and `Framework.find_figure`, beside `measures` and
`find_measure`.

`errors.py`: `UndeclarableFigureError`, for a figure this release cannot store.

### `tz_ps_pypsa`

`figures.py`: `FIGURES`, what PyPSA declares, read through `PyPSAFramework.figures`.

### `tz_ps_expressions`

`figures.py`: `list_framework_figures(framework)` and `list_figure_component_types(figure)`,
the two reads that need the parser.

`version_values.py`: the `ValueSource` over a stored version, moved down by decision 20.

`cell_counts.py`: `calculate_cell_count` and `MAX_EXPRESSION_CELLS`, moved down by
decision 23. `reads.py`: `has_a_series_read` and `has_a_measure_read`, which decision 25
asks before it reads.

`evaluation.py`: `calculate_figure`, which answers the figure's cells and the held cells of
the grid its reduction consumed, in one pass. Decision 21's third finding is why the count
cannot come from the answer. One pass is why the engine answers both: the CO₂ figure's
measure read is the expensive part, and a second pass would read it twice.

### `tz_ps_datawarehouse`

`_figures.py`: `build_figure_key`, `StoredFigure` with the codec of decision 12,
`build_figure_metadata` and `build_document_with_figures`, which work out each figure the
write can fill over the document it is about to store, and `WrittenSeries`, which answers
the series that document names from the places a save carries them.

`_series_codec.py`: `StoredSeries.read_values`, the narrowed read of a version's own
parquet, beside the whole-directory read it already had.

`pyproject.toml`: the dependency on `tz_ps_expressions` the owner settled on 2026-12-01.

**Each backend reaches it at a place of its own.** There is no one write path the three
share, so this part names each and the next part proves each.

- **The git warehouse:** `_write_version` in `git_json_network_warehouse.py`. A save of a
  new version passes through it.

  **The call site is `_write_version` itself, which replaces the document of the `_Save` it
  was given** (`replace(save, document=...)`) before `_commit_network`. Three methods build
  a `_Save`: `_create_the_first_version`, `_write_series_appended_by_a_person` and
  `_write_version_and_publish`. One call site below all three is one implementation rather
  than three, and `_write_version` holds everything the figure needs.

  **No one field of `_Save` names the series the version will hold.** The hook must combine
  `series_values` and `reader`, which carry what this save brings, `carried_from`, which
  carries the parent's parquet, `removed_series` and `kept_timesteps`, which take series
  away, and the parent commit's own tree, which holds the series of a save that keeps the
  parent's partitions. There are two paths through `_write_tree`, and they differ in both
  the document and the series.

  A save that keeps the parent's partitions commits `_Save.document` as it stands.
  `_write_version_and_publish` then sets `carried_from` to None, on the answer
  `_can_keep_parent_partitions` gives. The series stay in the parent commit's tree, so
  neither `_Save.reader` nor `_Save.carried_from` points at them. A `ConstraintsChange`, a
  `SnapshotWeightingsChange`, a `DerivedValuesChange` and a components change that stays in
  place all take this path. A hook that read only those two fields would find no series for
  such a save.

  Three of those four forms drop the parent's results, so they fill no result figure. The
  fourth, a `DerivedValuesChange`, keeps them, and the hook's rules above copy the parent's
  result figures for it. So no figure declared today needs the series of a save that keeps
  the partitions. A figure that read an input series would need them, so the next part must
  reach the parent commit's tree even so.

  `_publish_onto_held_partitions` writes `_Save.document` to the JSON mirror as well, so
  one document with the figures in it reaches the commit and the mirror.

  Every other save commits `version_to_write.document`, which `build_version_to_write`,
  `build_version_with_incoming_series` and `build_version_without_removed_series` make from
  `_Save.document`, the incoming series and the removals. Its series are split between the
  document and the parquet, so it is not `_Save.document`.

  **Two git methods change a version without `_write_version`.** `update_run_values` and
  `record_measure_failures` write a run values ref beside a commit that exists, through
  `_write_run_values_ref`. That commit's document does not change, so the hook cannot
  store a figure there. The measures backfill takes this path. The CO₂ figure reads the
  `supply` measure, and a solve's own publish usually carries it: PyPSA writes each
  measure into the run values of its handover, which reach the version as
  `_Save.run_values`. So the hook fills CO₂ at the publish, and the filling job of part 3
  answers for a version whose measures arrive later. The curtailment figure never waits:
  `curtailment` is a built-in, which the engine works out from `p_max_pu`, `p_nom_opt` and
  `p` on the version itself.

  **Three more git methods commit a version of their own.** `_git._migrate_network_file`
  commits a record that was written where `NON_VERSIONED` reads it,
  `_git_network_rename._commit_the_rename` commits a network rename, and
  `_git_rename._commit_the_network` commits one version of each network of a renamed
  project. Each copies the document it found, and decision 12 stores a figure in the
  document's metadata, so a figure already there carries over. The filling job covers a
  record that holds none.
- **The JSON warehouse:** `_create_the_first_version`, `_write_the_replacement_version` and
  `_write_the_series_change` in `json_network_warehouse.py`. It shares neither
  `_write_version` nor `_Save` with the git warehouse, and it writes a document with
  `write_atomically`. So it needs its own call site, or a shared helper that both
  warehouses call.

  **The call site must sit in those three methods, above the document writers.** It splits
  the same two ways: `_write_the_replacement_version` sends a change that keeps the held
  partitions to `_write_document_onto_held_partitions`, and every other change to
  `_write_document`. Those two writers and a third, `_write_document_over_partitions`, are
  also the git warehouse's mirror. `NetworkMirror.save_network_over_partitions` calls the
  third, and `_publish_committed` takes that path on a usual git save;
  `.save_network_onto_held_partitions` and `.save_network` call the other two
  (`_json_mirror.py`). A hook in any of the three would therefore work the figures out a
  second time for the mirror, on each git save that publishes one.

  `_write_run_values_successor` writes the record again with `write_atomically`, outside
  those three. It is the JSON warehouse's measures path, and the filling job answers for it
  as it does for git's.
- **The PostgreSQL warehouse:** three entry points, not one. `add` writes through
  `_create_first_version`, `update` through `_write_version`, and a series change through
  `_write_series_version`, which reaches `create_version`.

  **What it holds of the version differs by path.** `add` holds `incoming.document`, and an
  `update` whose content is a whole `NetworkModel` or a `StepSave` holds the model. A solve
  (`_changes.build_solved_change`) and an inputs change (`_changes.build_inputs_change`)
  build their document on `_build_parent_skeleton`, which holds the components, the
  framework and the timesteps, and no value at all. A figure read over that document alone
  would take a framework default for every input, so the hook must read the version's own
  values there, as every other `update` form and every series change must. That is the most
  expensive of the three.

A grouped figure also needs the key values its rows are grouped by, which
`value_queries._build_key_values` works out in the conductor today. That moves down with
the grouped figures, after the scalar ones.

### `tz_ps_conductor`

`figures_backfill.py`: the filling job's steps, beside `measures_backfill.py`.
`derived_value_results.py` gains `build_stored_version_values` and `read_version_series`,
which `Project` and the job both read, so the job reads a stored version exactly as a
request does.

### `tz_ps_http`

The framework figures read, with the hash and the component tokens of decision 29.

### `contracts/openapi`

The framework figures read, and `held_cells` on the values answer. The metadata values
need no change: the contract already types one as a string.

### `frontend`

`features/visualisation/stored-figure.ts`: what a version's metadata holds for one figure,
and the rule of decision 13, which reads a figure under another hash as absent.

The tiles read it, beside the framework figure list, and `run-summary.tsx` posts nothing.
The Network overview's installed capacity adds the two grouped figures by carrier and
reads one component listing, for the carrier colours and words.

`FIGURE_LABELS` holds each tile's words and `INSTALLED_CAPACITY` the two figures the
overview draws, both by name: decision 15 keeps the words in the frontend. `EMISSIONS`
stays in `features/visualisation/constants.ts`, because the chart preset of the same name
reads it, and a preset is a separate feature.

## Test plan

- Each declared figure's expression parses and names only what its framework declares. A
  scalar figure's expression reduces both axes, and a grouped figure's reduces neither. A
  misspelt name in the registry fails the suite rather than reaching
  a tile as a dash.
- The warehouse contract suite asserts, on every backend, that each write path leaves every
  figure answering for the version it sits on: an edit of one generator's `p_nom` moves the
  installed capacity figure, a series write moves a figure that reads that series, and a
  `DerivedValuesChange` keeps the parent's result figures.
- A figure above the cell limit stores "not worked out", and the write still succeeds.
- A figure whose expression moves reads as absent.
- An empty sum stores `held_cells: 0`, and a true zero stores a count above zero.
- A grouped figure above the row cap keeps the largest rows and sums the rest, and its
  total is unchanged.
- The filling job fills a version written before the figure existed, and records a failure
  it cannot work out.
- A memory bound on the write, in the shape of
  `libs/tz_ps_datawarehouse/tests/test_warehouse_memory.py`, so a figure cannot make the
  write hold a grid for each value. The engine holds a grid of the cells it reads, so a
  write that fills a result figure holds one while it works it out, and the cell limit of
  decision 10 bounds it. Those bounds run nightly rather than on a pull request, and a
  figure over a network of that size may need a limit of its own, below the query's.

## One decision this work needs from the owner

**Decision 27 and the filling job's own section disagree, and the code cannot follow both.**

- The filling job's section says: "A version that holds no figure, **or holds one marked
  'not worked out'**, needs one." Decision 25 says the same of a write that cannot read a
  series or a measure: "the filling job answers it in a process of its own."
- Decision 27 says: "A null value under the current hash therefore says 'tried, and not
  worked out', and **the job leaves it alone** until the expression moves."

The write of part 2 stores `value: null` under the current hash whenever it cannot read what
a figure names. The job of part 3 stores the same bytes when it tries and refuses. So the
two cannot be told apart, and `_is_missing` follows decision 27: the job fills a version
that holds no entry, or one under another hash, and never a figure a write marked.

What that costs today: on PostgreSQL every figure that reads a series stays a dash for
ever, because decision 25 has that backend defer all of them. On git and JSON a figure over
a measure that arrives later, or over a series a save kept in place, does the same.

Three states need telling apart, and the stored object of decision 12 has room for two:

1. **Not tried.** No entry, or an entry under another hash. The job fills it.
2. **The write could not read it.** The job can, so it should fill it.
3. **Tried and refused.** Leave it alone until the expression moves.

The options, each a small change:

- **A. The job tries every null under the current hash.** One line in `_is_missing`. State 3
  then costs a retry on each start-up, which is the cost decision 27 avoided by not writing
  a failure table. Nothing stores a wrong number either way.
- **B. Give state 3 a mark of its own** in the stored object, which is a change to decision
  12's settled shape: about 70 lines, counting both readers and the frontend's parser.
- **C. Leave it, and drop the claim** that the job answers a write's deferral, from decision
  25, from the job's section and from the docstrings that repeat it. Part 6's per-component
  work would then carry the same hole.

I made no change, because the shape is settled and the choice is the owner's.

## Two more points for the owner, from part 5

**The overview's new sentences.** `frontend/CLAUDE.md` says a state the design does not
draw is decided on the epic. Decision 30 named three sentences and said the design pages
draw none of them, which decides them in the build. Two now show on the Network overview:
"is not worked out yet. A background job is filling it" and "could not be worked out for
this version". The third, for a figure the network holds no values for, is **not** drawn:
the overview has always hidden its section for a network with no capacity, and a sentence
there would be a new state. These are raised on #2801 beside the loading and failed-read
states.

**Two numbers the overview can now show differently.**

- **A negative capacity.** The old overview dropped a non-positive `p_nom` for each
  component before grouping. The stored figure sums every held cell for a carrier, so two
  generators of 100 MW and -20 MW on one carrier now read 80 MW where the overview read
  100 MW. `Generator.p_nom` has no lower bound, so the data can hold it. Changing it means
  changing the figure's declared expression to `where(Generator.p_nom > 0, ...)`, which is
  the registry's, not the reader's. Size: one expression and its tests, about 25 lines.
- **An inactive component no longer counts.** The overview summed the `p_nom` of every
  generator and storage unit the network listed. The engine's lookup iterates only the
  active components, so the stored figure leaves an inactive one out: a 100 MW active
  generator and a 50 MW inactive one on a carrier now read 100 MW where the overview read
  150 MW. Which is right is the epic's call; the engine's answer is the one every other
  formula on the page already gives. Size: nothing, if the engine's answer stands.
- **A `max` or `mean` over no held cell shows the refusal sentence,** because it stores a
  null value with no held cell, which is the shape a refusal takes. This is the same
  ambiguity as the open decision above, seen from the reader's side. No figure the
  repository ships uses one of those aggregates for a grouped read, and
  `peak_line_loading` reaches it only on a network whose lines all have a zero capacity.
- **A carrier whose row the cap dropped with a value of zero still counts in "N more",**
  because the overview drops a non-positive row when it sums but the stored count includes
  it. Size: the count follows the same rule as the sum, about 10 lines, and it needs the
  item below settled first.
- **A carrier the row cap split.** The overview adds two figures, each capped at
  `MAX_FIGURE_ROWS` on its own. Above that many carriers, one carrier can be kept by one
  figure and dropped by the other, so part of its capacity shows under its name and part
  under "N more", and a carrier dropped by both is counted twice in that count. The stored
  totals stay exact. Size: the pair is capped together, which means one figure for both
  types or a cap applied after the merge: about 60 lines, and it needs the epic.

## What this leaves to later

- **The per-component figure and the Map's read,** the epic's part 6. Decision 11 of the
  epic is open, and the epic records that the Map's only reader of a stored mean is three
  tooltip rows, which may go. Size: about 350 lines, plus the contract tests on each
  backend.
- **#2800, the compiled aggregate.** Decision 3's optimisation, with a design of its own.
  This work does not wait for it. The CO₂ figure above about 2,600 generators does: the
  measure read inside a larger formula runs out of DuckDB memory, in the write and in the
  filling job alike. Until #2800 merges, that figure stores "not worked out" on a network of
  that size.
- **Decision 2's read-set comparison,** sized in the hook's section above.
- **A figure over the series its version keeps in place.** A save that keeps the parent's
  partitions carries no reader for them, so such a figure is stored as not worked out and
  the filling job answers it. The git adapter would have to extract the parent commit's
  partitions, and the JSON adapter to read the parent's directory, which neither does at a
  write. `test_a_snapshot_weightings_change_leaves_a_figure_over_a_kept_series` holds the
  behaviour on every backend. Size: about 60 lines in each document adapter.
- **A built-in that reads no measure.** `has_a_measure_read` counts every measure and every
  built-in, and `curtailment` is a built-in that works its answer out from the version's own
  series. So a write that holds the series but no run values stores "not worked out" for it,
  and the filling job answers it. Narrowing the predicate needs a fact for each built-in,
  recorded where the built-in is declared, and getting it wrong stores a number worked out
  from a measure that read nothing. The safe answer is the one in place. Size: one field on
  `Measure`, its three built-in declarations and the predicate: about 30 lines.
- **An empty answer and a refusal are stored the same way, for a reduction that marks an
  empty answer unheld.** `sum` over nothing answers a held zero, which decision 7 tells
  from a true zero by `held_cells`. `max` and `mean` over nothing answer unheld, so the
  hook stores `{value: null, held_cells: 0}`, the same shape a refusal takes. The stored
  object's `fillable` marker tells a write that held no reader from both of these, so the
  filling job comes back only to the first; it does not tell an empty answer from a
  refusal. A version with no lines therefore shows the refusal sentence for
  `peak_line_loading` where "the network holds no values" is the true answer. Telling the
  two apart needs a fourth state in the stored object, which decision 12 settles, so it is
  the owner's call. Size: one field on the stored object and its reader on each side,
  about 40 lines.
- **The cell cap bounds what a figure's grid holds, not what the read materialises.** A
  timestep slice is counted at its new width while the parent's parquet series is read at
  its full width, and the inline fallback builds an array for each series in the document
  before it filters to the identities the figure asked for. Both can hold more than
  `MAX_EXPRESSION_CELLS` values for a figure that passed the check. Size: the identity
  filter moves ahead of the array build, and the slice reads only the kept rows: about 50
  lines in `_figures.py`.
- **A figure's own scratch work can fail a JSON write.** `_build_document_with_figures`
  makes a temporary directory and copies the run values into it before anything asks
  whether a figure reads a measure, and `_write_document` then copies the same object
  again. An `OSError` from either reaches the caller outside the figure refusal. Size: a
  predicate over the framework's figures, and the copy moved behind it: about 30 lines.
- **The git compare-and-swap on a figure write has no test,** and no test writes a figure
  onto a version that is not the current one, which is the path that publishes no mirror.
  Size: two contract tests, about 40 lines.
- **Every uncached git document read now starts one more `git rev-parse`,** and a
  `cat-file` as well where a figures ref exists. Decision 26 settles that every read merges
  the figures, and nobody measured what that costs. Size: a measurement, then a cache on
  the document read if it earns one.
- **One job goes by two words,** "backfill" in the code and "filling job" in the docstrings
  and this document. Size: one word chosen and the other replaced, about 20 lines.
- **An interrupted figure write can leave the git mirror without it.** The adapter writes
  the figures ref and then publishes the mirror. A stop between the two leaves the mirror
  marker naming the same current commit, so the start-up reconciliation sees nothing to
  repair, and the job's next pass reads the figure off the ref and stores nothing. Size:
  the mirror publish takes a marker of its own for the figures, about 40 lines.
- **A figure-only write gives the git JSON mirror a fresh version token.** The publish
  rewrites the whole mirror payload, so a deployment that later reads the mirror as
  `NON_VERSIONED` sees a new token for content that did not change. The git commit sha, which
  every versioned read uses, does not move. Size: the publish writes the metadata in place
  and keeps the token, about 35 lines.
- **The filling job runs the engine in the API process.** The design says it "works each
  one out in a solve-sized process", and the measures backfill it copies does exactly that.
  The job also runs outside the evaluation lock that `get_evaluation_lock` holds for a
  formula worked out in memory, so a request's formula and the job's can run at once. Size:
  the step submits a process as `write_missing_measures_durably` does, about 90 lines.
- **A PostgreSQL figure write names the network by name and version number,** and takes the
  row lock afterwards, so a delete and a recreate in between could put an old network's
  figures on the new one. Size: carry the network id from the read into the write, about 20
  lines.
- **A git record cache entry built before a figure write can outlive it.** A reader that
  misses the cache, then pauses while the writer updates the ref and clears the cache, can
  insert the old record after the clear. Size: key the entry by the figures ref it read,
  about 25 lines.
- **A whole model saved with a status the model does not carry keeps the model's own
  figures.** The document a replacement stores is built from the caller's model, metadata
  included, so a solved model saved with a failed status keeps its figures under their own
  hash and decision 24 then leaves them alone. The same model carries a stale `OBJECTIVE`
  through that call, which predates this work, so the figure is not the first thing to
  answer there. Size: the status decides whether a result figure survives the build, about
  25 lines.
- **A renamed component's series has no figure test.** `WrittenSeries.sources` maps the new
  identity to the one the parent's parquet holds; a wrong map leaves the series unfound and
  the engine answers from the framework default. The timestep slice beside it is held by
  `test_a_timestep_slice_reads_the_kept_values_of_the_parent_s_series`. Size: one contract
  test, about 30 lines.
- **The rule for which component types a measure covers is written twice,**
  in `cell_counts._is_covered` and in `value_queries._list_component_types`. Size: one of
  them calls the other, about 15 lines.
- **`calculate_figure` reports the held cells of the last reduction to finish,** not the
  outermost one, so `sum(A) + sum(B)` counts only `B`. No figure of that shape is declared.
  Size: about 20 lines in `evaluation.py` and a test.
- **`build_version_values` answers None, and the verb table gives `build_` no absent
  case.** The name and the behaviour predate the move of decision 20, and that move
  changed neither. Four callers turn the None into a message that says the framework
  cannot work a derived value out yet. To follow the table, the call must raise and each
  caller must ask a predicate first. Size: about 40 lines across the four callers and
  their tests.
- **The measures of a version on PostgreSQL,** which #2794 covers, and which the CO₂ figure
  needs on that backend.
- **The warehouse takes a dependency on `tz_ps_expressions`** (owner, 2026-12-01).
  `libs/tz_ps_datawarehouse/pyproject.toml` declares none today, and the hook of part 3
  imports the registry and the value source. It is a runtime dependency, in
  `[project.dependencies]`, because the hook is on the write path that every save takes.
  Size: one line.
- **`RunValuesReader` is declared twice.** `tz_ps_expressions.version_values` holds one, and
  `tz_ps_runner.fold` holds the same alias. The move of decision 20 did not make the second
  one, and `tz_ps_runner` declares no dependency on `tz_ps_expressions`, so one import would
  add a runtime dependency. That needs the owner's word. Size: one dependency line and about
  three lines in `fold.py`.
- **A figure a user defines per network.** A saved derived value is already a per-network
  expression, so the route exists. It brings back the question decision 5 answers: a figure
  added today has no value on any version stored yesterday.
- **Raising or removing the cell limit for the charts,** which #2800 would make possible for
  a small answer but does not do.
- **Each part of the filling job starts its walk again.** The job now fills one network for
  each part, and each part is a workflow of its own, so an export waits for one part and
  not for a whole pass. The cost of that shape is the walk:
  `find_next_network_missing_figures` reads every network again for each part, and the
  measures job reads every complete version again for each part. A backlog of 100 networks
  therefore costs 100 walks in one firing, where the one-workflow shape walked once. The
  walk is the only cost that grows; the work each part does is the same.
  Two fixes are possible, and neither is in this work:
  - **Carry a cursor through the port.** `ScheduledJobs.run_scheduled_job` would take and
    answer where the last part stopped, and the part workflow would carry it between parts.
    It changes the port contract, which four providers implement, and it bumps
    `APPLICATION_VERSION`, because a workflow parameter changes. Size: about 60 to 90 lines
    over `scheduled_jobs.py`, `runtime.py`, `measures_backfill.py`, `figures_backfill.py`
    and the tests of each.
  - **Ask the warehouse instead of walking.** A `NetworkWarehouse` listing would answer the
    networks or versions that lack a figure or a measure. It leaves the port alone, and it
    needs the method in the git and the PostgreSQL adapters, both async wrappers and the
    warehouse contract suite. Size: about 200 to 300 lines over eight files.

  One workflow for each part does not change the number of walks. It changes only which
  process walks: with two containers a part may run on a process whose document cache is
  cold, so that part's walk reads from the disk again.
- **Every document read of the git backend starts a `git rev-parse`.**
  `read_document_with_added_figures` resolves the version's figures ref after the cached
  document read, plus a `cat-file` where the version has one, so a cache hit that started
  no process now starts one. That costs most on the Windows desktop build. `CachedReads`
  cannot hold it: its docstring forbids caching a read that resolves a ref, because
  another process moves this one when the filling job writes. The two answers are a cache
  cleared by `write_figures` that a second process's job would not reach, and one
  `for-each-ref` per read in place of the `rev-parse`. Which to take is the owner's, since
  the first trades staleness for speed. Size: about 50 lines in `_git.py` and
  `git_json_network_warehouse.py`, plus a timing test.
- **A migration writes no stored aggregates file.** `_git._migrate_network_file` commits
  through `_commit_network`, which calls `write_network_tree` with no `aggregates`
  argument, so the version it writes carries the partitions but no sidecar. The read of
  such a version opens its partitions, which is what every version did before this part,
  so nothing is wrong; it only loses the saving until the next save. Size: about 15 lines
  in `_git.py`, plus one test that reads a migrated version with the partition read
  refused.
- **The git mirror's republication works the aggregates out again** rather than carrying
  the file the previous commit held. The numbers are the same either way. Size: about 20
  lines in `_json_mirror.py` and its test.
- **The cost the stored aggregates write adds is not measured.** Every write that
  produces partitions now groups every value of the version to write the file, and every
  save now parses the typed model for the figures where only a whole-model write did. Both
  are bounded in failure, not in cost: the aggregates write is best effort, so a refusal
  logs and the save goes on, and a figure the parse refuses stores nothing. The numbers
  that would settle the cost are a one-component edit and a one-series write on the
  epic's PyPSA-Eur network, about 110 million series values, before and after. No machine
  here holds that network, so they are not measured.
- **The stored aggregates file is not reproducible, and nothing may depend on its bytes.**
  DuckDB works each aggregate out from parallel partial aggregates and merges them in a
  free order. Adding floats in another order answers another number in the last bits, so
  two writes of one network give two different numbers and two different blobs. A run of
  the writer over 1.8 million rows in 11 series gave five different digests in five
  attempts, and two values for one series' mean: 61110873457.71433 and 61110873457.714355.
  git therefore stores one blob for each version's file, which costs a few kilobytes a
  version and nothing else. An `ORDER BY` fixes the row order but not the numbers, and
  `libs/tz_ps_datawarehouse/CLAUDE.md` forbids one for byte stability. A reproducible
  file needs a reduction whose order is fixed, which is a later part's work if a reader
  ever needs one.
