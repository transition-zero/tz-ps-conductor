# The PyPSA solver reads and writes a handover

Date: 2026-09-15
Issue: [#216](https://github.com/transition-zero/tz-ps-composer/issues/216)
Parent: [#208](https://github.com/transition-zero/tz-ps-composer/issues/208), stack position 6 of 8

## 1. The problem

`tz_ps_solver_pypsa` is the first package in this stack that still holds the old shapes.
Stack positions 1 to 5 changed the contracts below it and left this package alone.

`PyPSASolver.solve` (`solver.py:41`) does three things that the port no longer declares:

- It reads `request.model`, which is a `NetworkModel`. `SolveRequest` holds no such field.
- It reads `request.destination`, which is a `SeriesDestination`. That type is gone.
- It returns a `RunResult`. The port declares the return type as `NetworkHandover`.

The package therefore fails `mypy` against the port today. This document closes that gap.

`PyPSASolver` also takes no constructor argument. `SolverFactory` is
`Callable[[SolverDependencies], Solver]`, so a caller must create the solver with an
object store and a memory budget.

## 2. Scope

This work changes `tz_ps_solver_pypsa`. It adds one field to `tz_ps_ports`, and section 4
says why that field cannot go anywhere else.

The entry point does not change. `libs/tz_ps_solver_pypsa/pyproject.toml:25-26` still names
`tz_ps_solver_pypsa:PyPSASolver`. Only the arguments that the registry gives to that name
change. No package gets a pypsa import, and no host gets the pypsa runtime (#208 §1).

`outputs_among` (`statics.py:129`) does not change. The solver already limits its
results to the attributes that the framework calls outputs.

`SolverRegistry.discover` still creates the solver with no argument
(`tz_ps_runner/registry.py:59`), and `LocalSolveWorker` still calls `solve` with a
`NetworkModel` (`worker.py:117-123`). The tests of `tz_ps_runner` therefore fail after this
part. Stack position 7 corrects them.

## 3. Decisions taken

The repository records a chosen convention, so that nobody decides it again. Each decision
below goes into the `Conventions` section of `backend/CLAUDE.md` with this work.

1. **The runner makes both handovers, and the solver makes no key.** `SolveRequest` gains
   an `output_handover` field. Section 4 gives the reason.
2. **The objective and the solve time go into the output document's `metadata` object.**
   They keep the `tz_ps_models` names `OBJECTIVE` and `SOLVE_TIME`. Section 7.1 gives the
   path back to a caller.
3. **The solver writes the status `succeeded`, and no other status.** A failed solve raises
   and writes nothing. Section 7.2 gives the reason.
4. **The solver rebuilds a `NetworkModel` from the topology document.** It does not read
   the document as a bare dictionary. Section 5 gives the reason.
5. **The solver reads every series from the parquet object, and never from the document.**
   It therefore names no storage tag of the warehouse. Section 5.2 gives the reason.

## 4. The runner makes the keys

### 4.1 Two documents disagreed

The `Solver.solve` docstring (`tz_ps_ports/solver.py:69`) said this:

> Derive each output key from `request.solve_id` and the input keys, and from nothing else.

#208 §4 says the opposite. It lists the four jobs of the runner, and the first job is "it
makes the keys".

The docstring needs the solver to call `input_handover.as_record()`. That call is the one
hole in a type whose stated purpose is that a caller never sees a key.

### 4.2 The runner wins

`SolveRequest` gains one field:

```python
@dataclass(frozen=True)
class SolveRequest:
    solve_id: str
    params: Mapping[str, object]
    input_handover: NetworkHandover
    output_handover: NetworkHandover
```

The solver writes the two streams of `output_handover` and returns it. It calls
`as_record()` on neither handover, so a solver plugin sees no key at all.

Three reasons support this choice:

- A key layout that each solver plugin derives again is a rule that nothing enforces. A
  plugin that derives a different layout does not fail. It writes to a different place, and
  the failure appears later as an absent object. The repository already added a forbidden
  import contract for this solver because "nothing would find it" otherwise.
- The runner already makes the input key, because it tells the warehouse where to write.
  One decision then sits in one package instead of two.
- `as_record()` keeps one caller shape. That shape is the runner, which puts a record
  through a DBOS checkpoint.

### 4.3 The retry guarantee still holds

The old docstring protected two properties. A retried attempt must write the objects that
its predecessor wrote. A replayed publish must read what the solve wrote.

The runner holds both properties without the solver. `HandoverSpace` already derives a
handover from the job id and the attempt number, and from nothing else
(`backend/CLAUDE.md`, "The handover is durable state"). The runner gives the same
`output_handover` to every attempt with the same job id and attempt number.

### 4.4 The field goes on this branch

`SolveRequest` lives in `tz_ps_ports`, which is stack position 2. The field still goes on
the branch of stack position 6, and no branch below it changes.

`grep -rn "SolveRequest" --include=*.py backend/` finds every construction of the type.
Only `tz_ps_runner/worker.py:123` and the test doubles build one, and none of them sits
below this branch. Positions 3, 4 and 5 name the type in no source file. A rebase of them
would therefore change nothing.

### 4.5 The PyPSA solver uses no object store

Decision 1 has one further consequence. A `NetworkHandover` already holds its own store,
and the runner now gives the solver both handovers. This solver therefore needs no
`ObjectStore` of its own, and it reads only `limits` from its `SolverDependencies`.

`SolverDependencies.object_store` stays on the port. The field is part of the factory
contract that every solver shares, and a solver that stages an object outside a handover
needs it. `PyPSASolver` takes the whole `SolverDependencies`, because `SolverFactory`
declares that argument, and it keeps the limits alone.

This is evidence for decision 1 rather than a cost of it. Under the other option the
solver would hold a store, join a key and open an object itself.

### 4.6 `solve_id` stays

`solve_id` loses the job that the docstring gave it. It keeps its other job, which the
field's own docstring already states: it names this piece of work, and the caller owns it.
A solver that submits its work to a service needs such a name for that submission, and a
log line needs one to tie two messages together.

## 5. How the solver reads the input handover

### 5.1 The document is a `NetworkModel` with its series taken out

The warehouse writes the input handover with `split_long_series(document, 0)`. The document
then holds the structure, the component metadata, the constants and the curves. It holds no
per-timestep number.

A dump of a small network shows what a series entry becomes:

```json
{
  "component_type": "Load",
  "component_name": "load_1",
  "attribute": "p_set",
  "form": "parquet",
  "length": 3
}
```

The `values` key is gone, and two new keys are there.

### 5.2 The solver keeps the fields that it understands, and validates a `NetworkModel`

`NetworkModel.model_validate` refuses that document. `Parameter` forbids an extra field, so
`form` raises `extra_forbidden`.

The solver therefore prepares the `parameters` list first. It applies two rules to each
entry:

- It drops an entry that holds no `values`. The numbers of that series sit in the parquet
  object.
- It keeps the fields that `Parameter` declares, and it drops every other field. The
  fields that it keeps are `component_type`, `component_name`, `attribute`, `value_kind`,
  `x_values` and `values`.

The solver then calls `NetworkModel.model_validate`, and then calls the existing
`export_pypsa_network`. That function does not change.

**The second rule is an allow list, and that is the point.** #208 Part 1 forbids an import
of `tz_ps_datawarehouse` from a solver, and that includes the knowledge that the strings
`"form"`, `"parquet"` and `"length"` carry. An allow list names none of them. A deny list
names two of them, and it breaks on the day that the warehouse adds a third.

The solver reads every series from the parquet object, so it never asks which form an entry
took. Section 5.1 says why every series is there: the warehouse writes the handover with
the length limit at 0.

A test holds this rule. It puts an unknown field on a parameter entry and asserts that the
solve still succeeds.

### 5.3 This builds no Python object for a solved number

The document holds no series number, so the model that this builds is the structure, the
metadata, the constants and the curves. `statics.py:117` already sizes that population at
about 7,500 values for a large network. The per-timestep numbers, which are about 110
million for a year of hourly values, go through DuckDB and never become a Python object.

### 5.4 Why not read the document as a bare dictionary

A bare dictionary needs a second exporter. `export_pypsa_network` and `_exported`
(`statics.py:35` and `statics.py:56`) would move to the dictionary form, and the curve rule would move with
them. That rule is the one place in this package where a wrong answer already reports no
error: a curve sent as a list of its y values reads back as a per-timestep series, and the
solve then answers on numbers that meant breakpoints.

`Framework` is the second reason. The canonical model asks a registry which attribute of a
component type is an output. A dictionary has no such door, so a bare dictionary route must
open it again by hand.

## 6. The reshape, and the order trap

### 6.1 What the solver must produce

pypsa holds a per-timestep input as a wide frame. The frame has one row for each snapshot
and one column for each component. The parquet holds the long form, with one row for each
number, under the five column names of `tz_ps_models.SERIES_COLUMNS`.

The solver turns the long table into one wide frame for each pair of `component_type` and
`attribute`.

### 6.2 A reshape, and not a `PIVOT`

#208 §9 decision 6 chose DuckDB and a reshape. A `PIVOT` cannot write to disk, so it fails
under a memory limit that a reshape holds inside. Polars was measured, and it is slower and
it uses more memory.

The solver runs two statements for each pair:

```sql
SELECT DISTINCT component_name FROM read_parquet('handover://series')
WHERE component_type = ? AND attribute = ? ORDER BY component_name
```

```sql
SELECT value FROM read_parquet('handover://series')
WHERE component_type = ? AND attribute = ? ORDER BY timestep_index, component_name
```

The second statement answers one numpy array through `fetchnumpy()`. The solver reshapes
that array to the shape `(timestep count, component count)`, and builds the frame with the
names of the first statement as its columns.

### 6.3 Warning: an unsorted reshape reports no error

**A reshape over the physical order puts the numbers of one component into the column of
another component. It reports no error. Sort the rows before you reshape them.**

The physical order of a parquet file is its insertion order. `DISTINCT ... ORDER BY` gives
the lexical order. The two orders differ, because `gen_10` comes before `gen_2` in the
lexical order.

A measurement of this, over a parquet whose insertion order is `gen_1`, `gen_2`, `gen_10`:

| Query | Answer |
|---|---|
| `SELECT DISTINCT component_name ... ORDER BY component_name` | `gen_1`, `gen_10`, `gen_2` |
| the physical order of the rows | `gen_1`, `gen_2`, `gen_10` |
| the `gen_2` column, from an unsorted reshape | 200.0, 201.0, 202.0 |
| the `gen_2` column, from a sorted reshape | 100.0, 101.0, 102.0 |

The first answer is the numbers of `gen_10`. No error reports it.

The `ORDER BY timestep_index, component_name` clause in section 6.2 is what holds the rule.
Both statements then sort by `component_name`, so the column list and the value order agree.

### 6.4 A second guard, which is loud

A reshape needs a rectangular table. The solver counts the rows and refuses a count that
does not fit:

```
row count == component count * timestep count
```

A count that does not fit raises. Without this guard a series that is short by one number
gives a `ValueError` from numpy at best, and a wrong frame at worst.

### 6.5 The frame goes onto the network

The solver assigns each frame to the dynamic frame of its component type:

```python
network.components[component_type].dynamic[attribute] = frame
```

`export_pypsa_network` sets the snapshots before it adds a component, so the axis is
already there when the frame arrives.

## 7. How the solver writes the output handover

### 7.1 The topology document

`extract_results` (`statics.py:77`) writes the output handover. The document holds four
things, and #208 §6 names all four:

```json
{
  "framework_name": "pypsa",
  "status": "succeeded",
  "metadata": {"objective": 5000.0, "solve_time": 0.01},
  "timesteps": ["h0", "h1", "h2"],
  "parameters": [
    {
      "component_type": "Generator",
      "component_name": "gen_1",
      "attribute": "p_nom_opt",
      "value_kind": "constant",
      "values": [500.0]
    }
  ]
}
```

The document holds no `components` list. `build_authored_document`
(`_authored_document.py:26`) reads four keys of this document, which are `parameters`,
`metadata`, `status` and `timesteps`. It takes the components from the parent version.
`list_output_parameters` reads `framework_name` to find the framework, so that key is there
too.

The `parameters` list holds the statics alone. The warehouse discovers each solved series
from the parquet object itself: `add_handover_series` (`_series_codec.py:430`) groups that
parquet by identity, and `_without_the_series` then drops any document entry with the same
identity. A series written into the document would be dropped, so the solver does not write
one.

**The objective and the solve time travel in `metadata`, and the runner never reads them
off the solve.** The path back to a caller is this:

1. `build_authored_document` copies `metadata` into the version that the run authors.
2. `tz_ps_runner.fold.results_of` reads `network.metadata` back as `RunAttribute` values.
3. `Runner.result` answers those values in a `RunResult`.

That is the path that `apply_results` uses today (`fold.py:44`), so the numbers arrive
where the read path already looks. `RunAttribute`, `OBJECTIVE` and `SOLVE_TIME` stay in
`tz_ps_models/run_result.py`, because `results_of` still builds them.

### 7.2 The status is always `succeeded`

A failed solve raises `SolveFailure` or `TransientSolveError`, and it writes no handover.
`SolveAttempt.handover` is `None` in that case, and its docstring says so. The solver
therefore writes `NetworkStatus.SUCCEEDED` and no other status.

A failed attempt still authors a version that carries its status (`backend/CLAUDE.md`,
"What a run-authored version guarantees"). Nothing in this part writes that version. Stack
position 7 owns it, because only the runner holds the outcome.

### 7.3 The parquet object

`_write_solved_series` (`statics.py:148`) writes to `handover://series` instead of to a
directory. The `COPY` statement and the `UNPIVOT` inside it do not change, because both
already produce the five columns of `SERIES_COLUMNS` in that order.

One statement writes every frame. The old code wrote one file for each frame, and a
handover holds one object, so each frame becomes one `SELECT` of a `UNION ALL BY NAME`.

`extract_results` no longer answers a `SolvedSeriesSet` that names a directory
(`statics.py:160`). `SolvedValues.series` goes, and `SeriesHandover` loses its last
name in this package.

### 7.4 A write that commits after a failure

**Warning: a write through `HandoverFileSystem` commits when the stream closes, whether or
not the work of the caller succeeded.** The class docstring states this rule.

`solve` therefore takes the half-written objects back out itself. It wraps the write of the
output handover, and calls `output_handover.discard()` when that write raises. `discard()`
removes both objects and raises nothing when either one is already absent.

## 8. The compute limits

`_connected` (`statics.py:220`) takes its limits from the solver, and not from
`request.destination`.

`PyPSASolver.__init__` takes a `SolverDependencies`. That holds an `ObjectStore` and an
optional `ComputeLimits`. `ComputeLimits` names a memory budget in bytes and a spill
directory, and it names no DuckDB. The solver maps the two onto the DuckDB settings
`memory_limit` and `temp_directory`.

`None` means no limit for a solver that runs in this process. `_connected` then sets
neither setting, and DuckDB uses what the machine has.

`_connected` registers a `HandoverFileSystem` on the connection, in the way that
`_series_codec._connected` (`_series_codec.py:313`) already does. The filesystem serves the
two fixed paths `handover://topology` and `handover://series`, so a statement names an
object without a key. One connection binds to one handover, so a read of the input and a
write of the output take two connections.

## 9. The new dependency

`tz_ps_solver_pypsa` adds `tz-ps-duckdb-filesystem` to `[project.dependencies]`. The
package holds `HandoverFileSystem`, and the layers contract already puts it below the
solver.

The package declares `fsspec` and no duckdb, because the caller owns the connection that it
registers the filesystem on. `tz_ps_solver_pypsa` already declares `duckdb>=1.1`.

## 10. Tests

### 10.1 New BDD scenarios: none

This part changes neither the HTTP interface nor app-level behaviour, so it adds no
`.feature` file. #208 §11 says so.

### 10.2 The most important test

**The reshape puts each component in the correct column when the lexical order and the
physical order differ.** The test writes a parquet whose insertion order is `gen_1`,
`gen_2`, `gen_10`, and it gives each generator a different number. It then asserts that the
frame reports the numbers of `gen_2` in the `gen_2` column.

This test is the most important one in the part. The code is new, and a wrong answer here
reports no error.

A second test covers the guard of section 6.4. A parquet that is short by one row raises.

### 10.3 The handover round trip

One test reads an input handover, solves, and writes an output handover. It asserts three
things:

- the output document holds the objective under the name `OBJECTIVE`;
- the output document holds the status `succeeded`;
- the output parquet holds the dispatch of the generator.

The test uses `tz_ps_testing.InMemoryObjectStore`. It does not import
`tz_ps_local_objectstore`, which is the adapter distribution. That import is what keeps the
solver suite free of an adapter.

### 10.4 Which existing assertions change, and why

#208 §11 gives the rule: if an assertion must change, the behaviour changed, so write down
why before you edit it.

The behaviour changed. #208 Part 3 makes `Solver.solve` answer a `NetworkHandover` instead
of a `RunResult`. Six assertions read a field of a `RunResult` that `solve` returned, so
none of them can name that type again.

| Test | Old assertion | What it becomes |
|---|---|---|
| `test_solve_reports_the_dispatch_and_the_objective` | `result.attribute(OBJECTIVE)` | the same number, read from the `metadata` of the output document |
| `test_solve_reports_how_long_it_took` | `result.attribute(SOLVE_TIME)` | the same rule, read from the same place |
| `test_solve_names_the_framework_its_component_types_belong_to` | `result.framework_name` | the same comparison, read from `framework_name` of the output document |
| `test_solve_indexes_its_values_by_the_snapshot_pypsa_invented` | `len(result.timesteps)` | the same count, read from `timesteps` of the output document |
| `test_solve_names_where_it_wrote_its_series` | `result.series.location` | deleted; section 10.3 replaces it |
| every call of `extract_results` | a `SeriesDestination` argument | a handover argument |

Each number that an assertion holds stays the same. Only the place that the test reads it
from changes. `test_solve_names_where_it_wrote_its_series` is the one exception, because a
handover has no location and gives no key out.

These assertions do not change at all:

- every test of `export_pypsa_network`;
- `TestExportingACurve`, in full;
- every test of which attribute `extract_results` reports, once its setup stops naming a
  destination.

### 10.5 The checks that are not tests

Run these from `backend/`:

- `make test`
- `make lint`
- `make lint-imports`
- `make coverage`
- `make maintainability`

## 11. What this part leaves for a later part

The tests of `tz_ps_runner` fail after this part, and #216 says that this is correct.
`SolverRegistry.discover` creates the solver with no argument, and `LocalSolveWorker` calls
`solve` with a `NetworkModel`. Stack position 7 corrects both.

Stack position 7 also decides how a failed attempt authors its version, which section 7.2
describes.

`SeriesHandover` and `RunResult.series` stay in `tz_ps_models`. This part removes the last
name of `SeriesHandover` in `tz_ps_solver_pypsa`, and one name of it stays in
`tests/steps/api_problem_documents.py`. The part that removes that last name deletes the
type.
