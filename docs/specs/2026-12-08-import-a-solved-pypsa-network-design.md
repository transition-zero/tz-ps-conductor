# Import a solved PyPSA network with its results

Issue: [#3203](https://github.com/transition-zero/tz-ps-conductor/issues/3203)

## Goal and scope

A PyPSA file can hold a solved network: the inputs a modeller wrote, and the numbers a
solver produced from them. Today an import keeps the inputs and drops every result, and
says nothing about the drop. The network opens as "Not run", and the user must solve it
again to see any number.

After this work, a solved file imports as a solved network. The results in the file are
the network's results, with no new solve.

In scope:

- The PyPSA reader keeps the results that the file holds.
- The imported version reports that it succeeded, and carries the objective.
- A result the reader cannot place is left out and reported.
- The reads that show a version's numbers stop asking for a run, because an imported
  version has none. Decision 10 states them.

Out of scope:

- Calliope. Its reader keeps answering inputs alone.
- Any change to how a stored version keeps its results.
- Any new screen. The pages that show results keep their layout; what moves is the version
  and the run they read, which decision 10 states.

## Words used here

- **An input** is a value a modeller writes, such as the capacity a generator may build
  up to. The PyPSA registry gives each of these the status `Input (required)` or
  `Input (optional)`.
- **A result** is a value a solver produces, such as the capacity the solver chose, the
  power a generator made in each hour, or a dual. The registry gives each of these the
  status `Output`.
- **A dual** needs no separate treatment. PyPSA models a dual as an ordinary result
  column: a generator carries `mu_upper` and `mu_lower`, and a global constraint carries
  `mu`. A rule that keeps every result column keeps every dual with it.
- **A version** is one saved state of a network. A version holds its components, its
  values and its status.
- **The author of a version** is what wrote it: a person, a run, a workflow step or a
  file import.

## Why this is not trivial

Three things make this more than the removal of two filters.

**A result is held as a parameter, never as a component field.** A value that holds one
number for each timestep is held as a parameter, an input as much as a result. A single
number is held in the component's own field when it is an input, and as a parameter when
it is a result, because the generated component types declare a field for each input and
none for a result. The reader attaches each result to its component as a parameter, and
sets no field.

**The model drops every result when the status says the network never ran.**
`NetworkModel.clear_results` and the validator that calls it guard every write path, so a
network that claims no run cannot carry a result. A reader that attaches results and
leaves the status alone loses them again at once.

**The write checks every result against the registry.** `NetworkModel.validate_values`
walks every entry, result entries included, and refuses a per-hour value whose length is
not the timestep count, or a value whose kind the registry contradicts. That check raises
one error for the whole network, which would fail the whole file. The reader must leave
out a result it cannot place before the model reaches that check.

## What the storage already does

No storage change is needed. The following already hold, and this design depends on each
of them.

- `VersionInfo.authoring_import_id` records that a file import wrote a version. All three
  backends store it. On PostgreSQL it is a plain nullable column with no foreign key
  (`adapters/outbound/postgresql/_schema.py`).
- `Project.add_imported_network` passes the import's id to `NetworkWarehouse.add`, and
  `add` keeps the status the model carries.
- `Project._find_results_info` finds the version that holds the results by its status, and
  not by an authoring run. So a version an import wrote answers `get_results`.
- `list_selected_versions` documents `solved` as a question about authorship and `status`
  as a question about content. An imported solved version answers "no run wrote this" and
  "this holds a successful result", and both are correct as they stand.

## Decisions

### 1. Who owns the results of an imported file: **Decided**

The version an import writes owns them. The import writes no run record, and the results
sit on a version whose author is the import.

The option rejected was a run record that the import creates for itself. It would have
let every per-run reader work unchanged, at the cost of a run in the runs list that never
ran, with an empty solver log. It is also the dearer option, because the author kind for
an import already exists and a run record would have to be invented.

### 2. One version or two: **Decided**

One version holds the file's inputs and the file's results together.

A solve in the app writes two versions, the inputs and then the results, because those
two states happened in that order. A file was never in those two states here. Two
versions would also cost a second write of the whole network, about 1.3 seconds on the
largest network the suite measures.

### 3. What happens when the results do not match the inputs: **Decided**

Trust the file.

A PyPSA file records no link between the results it holds and the inputs that produced
them. A user can open a solved file in PyPSA, change an input, and save. We cannot detect
that, now or ever. The import takes the file as it stands, as PyPSA itself would.

What the import does detect is structural, and decision 5 states the rule for it.

### 4. Which results the import keeps: **Decided**

All of them that the file holds:

- Every result column the registry declares, which covers the single numbers, the
  per-hour numbers and the duals.
- The objective and its constant part.

Three results cannot come across, because a PyPSA file holds none of them: how long the
solve took, whether a power flow converged, and the results of our own custom
constraints, which are our concept and not PyPSA's. The version holds none of these keys,
and a page that reports one shows it as absent.

### 5. A result the reader cannot place: **Decided**

The reader leaves it out and reports it as a column it could not carry, through
`NetworkFileWarning.build_log_extra`. The file still imports. This is the rule the import
already follows for a value the framework refuses, and for a per-hour column it cannot
read.

Five cases take this path:

- The attribute is not a declared result of that component type.
- A per-hour result does not hold one number for each timestep in the file.
- A value is not the kind the registry declares, such as text where a number belongs.
- The registry types the whole result as text, such as a bus's `control`. A parameter
  carries numbers, so no stored network can hold one of these. PyPSA keeps such a column
  on every network, so only a value the file would not hold unsolved is reported.
- The result names a component the file does not hold. The component pass has already
  reported such a row, so the results pass adds nothing.

A result that no reading could place is not by itself evidence of a solve. A file whose
only result is one the reader must leave out therefore imports as a network that never
ran, and reports nothing: the import lost no result it recognised.

### 6. A warning while this work is unfinished: **Decided**

None. The import keeps its silence until this work ships.

### 7. The status of an imported solved network: **Decided**

`succeeded` when the file holds any result, and `not_run` when it holds none. A PyPSA file
does not say whether a solve failed, so a file that holds results is a success.

### 8. How the reader decides that a file holds a result: **Decided**

A PyPSA network holds a column for each result whether it was solved or not. An unsolved
network's result column holds the registry default in every row, so the presence of the
column answers nothing.

The reader decides that the file holds a result when either of these is true:

- A single-number result column holds a value that differs from the registry default, and
  the registry does not put that column in the `electrical` group. PyPSA fills the
  per-unit impedances of that group from the inputs whenever it prepares a network, so a
  consistency check alone would otherwise read as a solve.
- A per-hour result frame holds a value this reader could attach: a number, on the file's
  own timesteps, for a component the file holds. A frame of text, or one naming only
  components that are not there, attaches nothing, so it says nothing about a solve.

The objective is not the test. A power flow writes results and no objective, so a test on
the objective alone would read such a file as unsolved.

A per-hour frame indexed by other timesteps does not count, because no reading could place
it. Decision 5 says the same in the other direction.

The reader makes this decision before it reads one value, and only then walks the columns
again to attach what it found. A file nobody solved holds a result column for each
component, so a reader that built an entry for each value first would hold about a million
of them for the largest network the suite measures, and release every one.

### 9. A result that equals its registry default: **Decided**

Once the reader decides that the file holds a result, it keeps every value of every
result column, a value equal to the registry default included.

This is the opposite of the rule for an input, where a value equal to the default is left
out and the default is applied on a read. The rules differ because an absent value means
something different on each side. An absent input reads as the default. An absent result
reads as "the solve produced nothing here", so leaving out a capacity of 0 that the solver
chose would say the wrong thing.

The cost is one stored entry for each result of each component. A network of 43,788
components is the largest the suite measures, and the import's memory test
(`tests/test_import_memory.py`) bounds the growth for each added value, so the cost is
measured rather than assumed.

## Changes by package

### `tz_ps_pypsa`

- `statics.py`: `_build_component_defaults` drops each result column today. The reader
  gains a second collection, which reads those columns and builds one result entry for
  each value, under the rule of decision 9.
- `dynamics.py`: `_can_still_import` refuses each result column today. The reader gains
  the per-hour results, read from the same frames it already walks for the inputs.
- A new module holds the result reader, so neither existing module grows a second
  purpose.
- The network's objective and its constant part are read from the two attributes PyPSA's
  own reader fills. `tz_ps_files_pypsa/writer.py` names them, because our export writes
  the same two.
- The import sets the status from what it read.

### `tz_ps_files_pypsa`

The reader of a `.nc` file does not hand the import a PyPSA network. It hands a projection
of the file, `ReadNetwork`, which carries only the fields the import reads. That
projection has no objective, so the objective reached the import only when a caller passed
a live PyPSA network. It gains the two numbers, read from the file's own
`network__objective` and `network__objective_constant`.

### `tz_ps_models`

Nothing. The model already keeps a result entry while the status is not `not_run`.

### `tz_ps_http`

- `POST …/results/derived-values:calculate` and `POST …/results/measures:query` answer a
  version, not a run, and refuse a version that carries no results with 409
  `network-not-solved`. Decision 10 states why.

### `tz_ps_conductor`

- `measures_backfill.py` builds a retry token once for the process, and every read of a
  measure's status takes the same one, so a restart tries each recorded failure once more.
  Without it a measure the job could not work out stayed failed until the version changed.

### `frontend`

- The Statistics tab, the Statistics card and the custom statistics read the version they
  show, rather than the newest run. Decision 10 states it.

### Every other package

Nothing. The measures job of issue 3157 walks every version whose status is `succeeded`,
and it asks the status, not the author, so it gives an imported version its measures as it
gives a solved one.

## Decision 10. Which version answers a statistic: **Decided**

A measure and a derived value belong to a version, not to a run: an imported version holds
results and no run. So every read that shows a number takes the version the page shows,
and `version_id` is part of its query key. With no version named, the server answers the
newest version that succeeded. A version that carries no results is refused with 409
`network-not-solved`, which the page reads as "no solve yet".

The retry token above belongs to the same decision: a status read and the job must answer
the same thing, so both take the process's one token.

## Test plan

- The worked example of the issue, as a scenario: a generator whose capacity the solver
  raised, an hourly dispatch series, and an objective. The imported network reports
  success, holds the chosen capacity and the series, and reports the objective.
- Two scenarios of `tests/features/pypsa_time_series.feature` invert: "Solved output
  series is not imported" and "An extra port's solved flow is left out of the import".
- One scenario for each case of decision 5. Each proves that the file
  imports, that the result is absent, and that the import reports the column.
- A file with no result imports as it does today, and reports `not_run`. The file holds a
  result column for every component, so this scenario proves decision 8.
- A solved file in which the solver chose 0 for a capacity keeps that 0 as a result, which
  proves decision 9.
- A round trip: a solved version exports to a file through our own writer, imports again,
  and holds the same results.
- The duals arrive with the other results, proved on a generator's `mu_upper` and a
  global constraint's `mu`.

## What this leaves undone

- Calliope. A solved Calliope file still imports as inputs alone.
- A solve whose every result equals the registry default imports as `not_run`. PyPSA
  writes no column for a result that is the default in every row, so such a file holds
  nothing to tell it from an unsolved one. A solve of a network with no demand is the case
  that reaches it. `test_a_solve_whose_every_result_is_the_registry_default_reads_as_unsolved`
  records the behaviour.
- A page that tells the user that the results came from a file, rather than from a solve
  here. The version records its author, so a page can say so when a design asks for it.
