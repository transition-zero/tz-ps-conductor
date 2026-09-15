# The runner passes keys, not a network

Date: 2026-09-15
Issue: [#217](https://github.com/transition-zero/tz-ps-composer/issues/217)
Parent: [#208](https://github.com/transition-zero/tz-ps-composer/issues/208), stack position 7 of 8

## 1. The problem

`tz_ps_runner` holds every old shape. Stack positions 1 to 6 changed the contracts below it
and left this package alone.

The package does not import at all today. `handover.py:8` imports `SeriesDestination` from
`tz_ps_ports`, and stack position 2 deleted that class.

Four more things no longer match the contracts below:

- `HandoverSpace` (`handover.py:14`) addresses a directory with a `Path`, and it holds a
  `DuckdbLimits`. A handover now sits in an object store, and a solver gets its memory
  budget at creation.
- `SolverRegistry.discover` (`registry.py:59`) creates a solver with no argument. A solver
  plugin is now a `SolverFactory`, which takes one `SolverDependencies`.
- `LocalSolveWorker._model_for` (`worker.py:178`) reads a whole `NetworkModel` and gives it
  to the solver. `SolveRequest` holds no model. It holds two handovers.
- `fold.apply_results` (`fold.py:18`) folds a `RunResult` onto a `NetworkModel`. Stack
  position 4 wrote the document form of that rule, in
  `tz_ps_datawarehouse.adapters.outbound._authored_document.build_authored_document`.

The purpose of #208 is that no number passes through the runner. This part is where that
becomes true.

## 2. Scope

This work changes `tz_ps_runner` and `tz_ps_testing.fixtures`. It adds one method to the
`NetworkWarehouse` contract in `tz_ps_datawarehouse`, and section 6 says why that method
cannot go anywhere else. It changes one docstring in `tz_ps_ports`.

It does not change `tz_ps_durable_runner`. Section 9 gives the evidence.

It does not change the read path. `Runner.result` still calls `fold.results_of`, which
makes a Python object for each number it reports. #208 §10 puts the read path out of scope.

`tz_ps_composer` still calls `build_solvers()` with no argument, and it still creates a
`HandoverSpace` over a path (`durability.py:62-63`). The app suite in `backend/tests/`
therefore fails after this part. Stack position 8 corrects it.

## 3. Decisions taken

The repository records a chosen convention, so that nobody decides it again. Each decision
below goes into the `Conventions` section of `backend/CLAUDE.md` with this work.

1. **`HandoverSpace` answers one handover for each direction, through two methods.**
   `input_handover_for(job_id, attempt)` and `output_handover_for(job_id, attempt)`.
   Section 4.1 gives the shape.
2. **A direction is a key segment.** The four keys of one attempt sit under
   `handover/<job_id>/<attempt>/input/` and `handover/<job_id>/<attempt>/output/`.
   Section 4.2 gives the layout.
3. **A failed attempt's version comes from a new warehouse method,
   `update_with_status`.** Section 6 gives the reason.
4. **`Runner` builds the default `SolverRegistry` from the object store that its
   `HandoverSpace` holds.** Section 7 gives the reason.
5. **`SolveRequest.solve_id` is the run id, and the worker reads it.** Section 5.3 gives
   the reason.

## 4. `HandoverSpace` addresses the object store

`HandoverSpace` is the one class that decides where a solve's objects sit. It is also the
one class that deletes them. Three parties use it:

- `tz_ps_composer` creates it once, at start up (`durability.py:62`).
- `Runner` takes it and gives it to `LocalSolveWorker` (`runner.py:58`).
- `discard_orphan_handovers(space, store)` reads `job_ids()` and calls `discard(job_id)`.

The rule that the class exists for does not change. The location comes from the job id and
the attempt number, and from nothing else. A solve can fail and run again. A publish can
replay in a new process, hours later, and it must read exactly what the solve wrote. A uuid
or a timestamp in the location would send that replay to a place that no solve wrote to.

### 4.1 Two methods, one for each direction

The class holds an object store in place of a root path, and it holds no `DuckdbLimits`:

```python
@dataclass(frozen=True)
class HandoverSpace:
    object_store: ObjectStore

    def input_handover_for(self, job_id: str, attempt: int) -> NetworkHandover: ...
    def output_handover_for(self, job_id: str, attempt: int) -> NetworkHandover: ...
    def live_handover_for(self, record: NetworkHandoverRecord) -> NetworkHandover: ...
    def discard(self, job_id: str) -> None: ...
    def job_ids(self) -> list[str]: ...
```

Two methods, and not one method answering a pair. The worker names each direction at the
point where it uses it, and the runner grows no type whose only job is to hold two values
that one call site takes apart again.

`DuckdbLimits` goes because a memory budget is a fact about the machine, and it reaches the
solver at creation now, inside `SolverDependencies`. `backend/CLAUDE.md` already records
that split. The classmethod `HandoverSpace.under(root)` goes with it: it existed only to
build the limits from the root, and a caller now passes the store it already holds.

### 4.2 The key layout

An object store has no directories. It has keys, which are strings with `/` between the
segments. One attempt holds four objects, and each direction is a key segment:

```
handover/job-7/1/input/topology.json
handover/job-7/1/input/series.parquet
handover/job-7/1/output/topology.json
handover/job-7/1/output/series.parquet
```

`handover` is a constant in `tz_ps_runner`, and nobody configures it. It reproduces the
directory that the class used today, `<root_path>/handover/<job_id>/<attempt>/`.

A direction is a segment rather than part of a filename, so `handover/job-7/1/input` is a
prefix. A later change that deletes the input once the solve has read it names one prefix
and not two keys.

### 4.3 `discard` and `job_ids` go through the store

Both methods scan a prefix, because an object store lists keys and never directories:

```python
def job_ids(self) -> list[str]:
    return sorted({_job_id_in(key) for key in self.object_store.iterate_keys_under(HANDOVER)})

def discard(self, job_id: str) -> None:
    for key in list(self.object_store.iterate_keys_under(_prefix_for(job_id))):
        self.object_store.discard(key)
```

`iterate_keys_under` matches a whole segment, so `handover/job-21` is not under
`handover/job-2`. The list around the iterator is deliberate: the loop deletes what the
iterator walks.

`discard_orphan_handovers` keeps its behaviour exactly, and it still has no age check. What
survives a crash is a handover whose workflow is still to be recovered, and a timer would
delete it under the replay. Only the storage below it changes.

### 4.4 The live handover at publish time

`compute` and `publish` are two DBOS steps. A `SolveAttempt` crosses a checkpoint between
them, so it carries a `NetworkHandoverRecord`, which is two keys and no store
(`tz_ps_ports/solve_steps.py:22`). `publish` must turn that record back into a live
handover.

`live_handover_for(record)` does it, and `HandoverSpace` stays the only place in the runner
that holds the object store:

```python
def live_handover_for(self, record: NetworkHandoverRecord) -> NetworkHandover:
    return NetworkHandover.from_record(record, self.object_store)
```

## 5. The worker passes keys

### 5.1 The solver is picked from a summary, not from a model

`_model_for` (`worker.py:178`) calls `get_version`, which puts each stored series back into
`Parameter.values` as Python floats. That call goes. The worker used the model for one
thing before it solved: `model.framework_name` picks the solver.

`NetworkWarehouse.get_summary` answers that name and reads no numbers. Its contract says
so: "Every fact is read off the stored document, so an implementer must not build a
`NetworkModel`, extract a series, or decode a partition to answer."

It raises the same two errors that `_model_for` caught, `NetworkNotFoundError` and
`VersionNotFoundError`. So the "this network is gone" path keeps its outcome and its
detail, and it still does not read as `STORAGE_ERROR`.

### 5.2 `_solved`

```python
def _solved(self, task: SolveTask) -> SolveAttempt:
    key = NetworkKey(project=task.network.project, name=task.network.name)
    version_id = task.network.version_id or VersionId.LATEST
    solver = self._get_solver(self._networks.get_summary(key, version_id=version_id).framework_name)
    self._lifecycle.mark_running(task.job_id)
    request = self._request_for(task, key, version_id)
    return SolveAttempt(Outcome.build_success(), solver.solve(request).as_record())


def _request_for(self, task: SolveTask, key: NetworkKey, version_id: VersionId) -> SolveRequest:
    input_handover = self._handover.input_handover_for(task.job_id, task.attempt)
    self._networks.write_handover(key, input_handover, version_id)
    return SolveRequest(
        solve_id=self._lifecycle.run_for(task.job_id).run_id,
        params=task.params,
        input_handover=input_handover,
        output_handover=self._handover.output_handover_for(task.job_id, task.attempt),
    )
```

This is the four jobs that #208 §4 gives the runner. It makes the keys. It tells the
warehouse to write the input handover. It tells the solver which keys to read and which
keys to write. `publish` then gives the output keys to the warehouse.

No number becomes a Python object here. `write_handover` copies parquet to parquet inside
the warehouse, and the solver reads the parquet object itself.

`version_id` falls back to `VersionId.LATEST` when the reference names none.
`SqliteRunStore.submit` already refuses a run whose network names no version
(`require_a_pinned_version`), so no stored run reaches this line with `None`. The fallback
is what keeps the types honest, and `write_handover` accepts `LATEST` like any other read.

`solver.solve` answers the handover that it wrote, and the worker calls `as_record()` on
it. A solver never calls `as_record()`, which is what stops a plugin from a key of its own.

### 5.3 `solve_id` is the run id

`SolveRequest.solve_id` must stay the same across every retry of one solve. A job is one
attempt at a run, so `task.job_id` breaks that rule: a retry gets a new job id.

The worker reads the run instead, through the lifecycle seam that it already holds:
`self._lifecycle.run_for(task.job_id).run_id`. That costs one store read for each solve. A
solve takes minutes to hours, so the read costs nothing in time.

A failure of that read reads as `SOLVER_ERROR`, which is what a failed store read inside
`compute` already does today: `_model_for` caught the two "not found" errors and let every
other error reach the outer guard.

### 5.4 `publish`

`publish` keeps its failure behaviour exactly. `NetworkNotFoundError` and
`VersionNotFoundError` still mean that no version is written, and the code still reports a
storage failure as `STORAGE_ERROR`.

Three things change:

- It reads `attempt.handover` in place of `attempt.solved` and `attempt.series`.
- It rebuilds the live handover with `self._handover.live_handover_for(record)`.
- It names the stored network with a `NetworkKey` built from the run, in place of the two
  assignments onto the model (`worker.py:143-144`). The rule does not change: the run says
  which stored network it answers for, and that is authoritative.

```python
title = f"results of run {run.run_id}"
authored_by = RunAttempt(run_id=run.run_id, attempt_id=job_id)
if attempt.handover is None:
    info = self._networks.update_with_status(
        key, status_of(attempt.outcome), title, run.network.version_id, authored_by=authored_by
    )
else:
    info = self._networks.update_from_handover(
        key,
        self._handover.live_handover_for(attempt.handover),
        title,
        run.network.version_id,
        authored_by=authored_by,
    )
```

A failed attempt reaches the first branch, and section 6 says what that method writes.

## 6. A failed attempt's version

### 6.1 The rule that must hold

A solver writes the status `succeeded` and no other. A failed solve raises and writes no
handover, which is what `SolveAttempt.handover = None` means. So a failed attempt's version
cannot come from a handover.

The version must still exist. `backend/tests/features/api_lifecycle.feature:241` says so:

```gherkin
Scenario: The version an infeasible run authors reports that it was infeasible
  ...
  When the version the run authored of network "baseline" of "acme" is fetched
  Then the API answers 200
  And the network reports status "infeasible" and no metadata
```

Today `_cleared` (`worker.py:47`) builds that version. It copies the `NetworkModel` that the
worker read, clears the results and sets the status. The worker no longer reads a model, so
`_cleared` has nothing to copy.

### 6.2 The other write method cannot serve

`NetworkWarehouse.update(network, title, ...)` takes a whole `NetworkModel`, which the
worker does not hold. It also takes no `authored_by`, so its version would become the
current version of the network. A version that a run authors must not become the current
one: a solve reads one version and writes another, and a person who edits the network while
the solve runs must keep the latest version.

### 6.3 `update_with_status`

The warehouse gets a third write method:

```python
def update_with_status(
    self,
    key: NetworkKey,
    status: NetworkStatus,
    title: str,
    parent_version_id: VersionId,
    description: str = "",
    authored_by: RunAttempt | None = None,
) -> VersionInfo:
    """Append a version that reports a status and holds no results."""
```

It sits beside `update_from_handover` and follows the same argument order, for the same
reason: `parent_version_id` is required and sits ahead of every other string, so no call can
bind a version id to `description`.

Each adapter is a few lines, because `tz_ps_models.document_without_results` already drops
the outputs and empties the metadata:

```python
document = {**document_without_results(parent), "status": status.value}
```

That is the same function that `build_authored_document` starts from, so the two authored
paths drop the parent's outputs in one place and not in two.

The method belongs to the warehouse and not to the runner. The alternative is that the
runner writes a handover for the failure: a topology document that carries the status, and
an empty parquet table. That gives the runner two things it must not have. It learns the
warehouse's document format, which the forbidden-import contract exists to prevent, and it
needs a parquet writer, which is the DuckDB dependency that this part takes out.

## 7. The registry creates a solver with its dependencies

`SolverRegistry.discover` calls each entry point with no argument today (`registry.py:59`).
A solver plugin is now a `SolverFactory`, which is `Callable[[SolverDependencies], Solver]`.
So the registry holds one `SolverDependencies` and passes it:

```python
class SolverRegistry:
    def __init__(self, dependencies: SolverDependencies) -> None: ...

    def discover(self) -> None:
        for entry_point in importlib.metadata.entry_points(group=ENTRY_POINT_GROUP):
            try:
                factory: SolverFactory = entry_point.load()
                self.register(factory(self._dependencies))
            except Exception:
                logger.exception("skipping solver plugin %r", entry_point.name)
```

`Runner` builds a registry itself when a caller passes none (`runner.py:63`). It builds the
dependencies from the object store that its `HandoverSpace` already holds:

```python
self.solvers = solvers or SolverRegistry(SolverDependencies(object_store=handover.object_store))
```

`SolverDependencies.limits` defaults to `None`, and `None` already means "no budget, use
what the machine has". So the default states the truth rather than hiding a gap, and no
existing `Runner(...)` call changes. A deployment that wants a budget passes a registry, and
`tz_ps_composer` is the one caller that does.

## 8. `fold.apply_results` goes

`apply_results` (`fold.py:18-49`) is deleted. `build_authored_document` is its document
form, and stack position 4 wrote it.

`results_of` and `status_of` stay:

- `results_of` is the read path, which #208 §10 puts out of scope. It already reads the
  objective and the solve time off `network.metadata`, which is where stack position 6 put
  them.
- `status_of(outcome)` is what turns a failed outcome into the status that section 6 writes.

`results_of` loses one line of its docstring, "The inverse of `apply_results`", because that
function is gone. `backend/CLAUDE.md` says to grep the comments for the old name when
something moves.

## 9. `tz_ps_durable_runner` needs no source change

The workflow only carries a `SolveAttempt` between two steps
(`tz_ps_durable_runner/runtime.py:171-185`):

```python
@DBOS.step()
def _attempt_solve(task: SolveTask) -> SolveAttempt:
    return _require_runtime().work.compute(task)

@DBOS.step()
def _publish(job_id: str, solved: SolveAttempt) -> Published:
    return _require_runtime().work.publish(job_id, solved)
```

It reads no field of that value. The type still belongs to `tz_ps_ports`, and the
checkpointed value gets smaller. So this package compiles and passes unchanged.

**One thing is left for a decision outside this part.** `APPLICATION_VERSION` is `"3"`
(`runtime.py:36`). The recorded rule covers a step and a workflow parameter, and neither
changes. The *shape* of a checkpointed step result does change: stack position 2 took the
fields `solved` and `series` off `SolveAttempt` and added `handover`. A workflow in flight
across the deploy would read a recorded value of the old shape. The whole stack merges in
one operation, so one bump covers all eight parts. `tz_ps_durable_runner` is a different
library, so that bump is a separate pull request, as #217 says.

## 10. Tests

### 10.1 New BDD scenarios: none

`backend/CLAUDE.md` says that BDD covers app-level behaviour, and that scenarios are the
only cover for the HTTP interface. This part changes neither. #208 §11 says the same.

### 10.2 The most important test

**A recorded `SolveAttempt` does not grow with the network.** Solve two networks whose
input series differ by three orders of magnitude, and assert that the two recorded values
are the same size. Today the recorded value grows with the network, so this is a new rule.

The test measures the value that crosses the checkpoint, which is what DBOS writes into its
system database. It does not measure the handover, which is the whole point: the numbers are
in the object store and the checkpoint holds four keys.

### 10.3 No `NetworkModel` crosses the Solver port or the authored write

Assert on the signatures, and not on the behaviour (#208 §11). Read the type hints of
`Solver.solve`, of `SolveRequest`, of `SolveAttempt` and of
`NetworkWarehouse.update_from_handover`, and assert that no annotation names
`NetworkModel`.

A behavioural test would pass for the wrong reason: a fake solver that ignores its argument
reports nothing about what the port permits.

### 10.4 Which existing assertions change, and why

No assertion changes. #208 §11 gives the rule: if an assertion must change, the behaviour
changed, so stop and write down why before you edit it.

Some assertions go, and the list below says which. A deletion is not a change: each one
covers a function that this part deletes.

`test_local_solve_worker.py`, `test_runner.py` and `test_solve_run.py` change their setup
code only:

- Each `HandoverSpace.under(path)` becomes `HandoverSpace(InMemoryObjectStore())`.
- Each fake solver takes a `SolveRequest` holding two handovers, and writes an output
  handover in place of a `RunResult`.
- `_handover_of(root, job_id, attempt)` answers keys in place of a path, and the test that
  uses it asserts that no object sits at those keys.

`test_fold.py` loses its `apply_results` tests, because the function is gone. It keeps
the `status_of` rules alone: the framework scaffolding it held existed for
`apply_results`, and `results_of` keeps its cover at the HTTP level, in
`libs/tz_ps_http/tests/test_runs.py`.

### 10.5 The checks that are not tests

1. Run `make test`, `make lint`, `make lint-imports`, `make coverage` and
   `make maintainability` from `backend/`.
2. `tz_ps_runner` stops importing `DuckdbLimits`. It keeps its dependency on
   `tz-ps-datawarehouse`, because it still uses `RunStore` and `NetworkWarehouse`.
3. The suites in `backend/tests/` still fail, because `tz_ps_composer` is stack position 8.
   Section 2 says which two lines are left.

## 11. What this part leaves for stack position 8

- `tz_ps_composer` creates one `LocalObjectStore` and gives it to both `HandoverSpace` and
  `SolverDependencies`.
- `build_solvers()` takes the dependencies, and `handover_space(storage)` takes the store.
- `StorageConfig.handover_path()` has no caller once the runner addresses keys. Position 8
  decides whether the object store root is the storage root, which reproduces today's paths
  exactly, or the handover path.
- A config section for the compute limits of the solve side, which #208 §8 Part 2 asks for.
