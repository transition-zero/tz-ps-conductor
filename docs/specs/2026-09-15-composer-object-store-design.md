# The composition root creates the object store

Date: 2026-09-15
Issue: [#218](https://github.com/transition-zero/tz-ps-composer/issues/218)
Parent: [#208](https://github.com/transition-zero/tz-ps-composer/issues/208), stack position 8 of 8

## 1. The problem

Stack positions 1 to 7 changed every contract below `tz_ps_composer`. The composition root
still holds the old shapes, and one test file still imports a deleted class.

- `dependencies.build_solvers` calls `SolverRegistry()` with no argument. The registry now
  takes one `SolverDependencies`.
- `durability.handover_space` creates a `HandoverSpace` from a `Path` and a `DuckdbLimits`.
  A `HandoverSpace` now takes one `ObjectStore`.
- `tests/steps/framework_vocabulary.py` imports `SeriesDestination`, which stack position 2
  deleted. The import stops `tests/test_features.py` at collection.

No package builds a `ComputeLimits`. The type is in `tz_ps_ports` and the PyPSA solver
reads it, and nothing gives one to a solver.

The full test run on this branch is the proof for all eight stack positions. Each position
below this one leaves some test failing on purpose.

## 2. Scope

This work changes `tz_ps_composer`, one field of `StorageConfig` in `tz_ps_datawarehouse`,
one fixture in `tz_ps_testing`, and five test files in `backend/tests/`.

It adds no `.feature` file and no scenario. Neither the HTTP interface nor app-level
behaviour changes.

It does not change the read path. #208 §10 puts the read path out of scope.

## 3. Decisions taken

The repository records a chosen convention, so that nobody decides it again. Each decision
below goes into the `Conventions` section of `backend/CLAUDE.md` with this work.

1. **`tz_ps_composer` owns the config section for the compute limits of the solve side.**
   Section 4 gives the reason.
2. **The object store root is `<root_path>/objects`, and `StorageConfig` owns it.**
   Section 5 gives the reason.
3. **The composition root always builds a `ComputeLimits`.** `None` stays as the default
   of the library, and no deployment takes it. Section 4.3 gives the reason.
4. **The memory bound measures the publish path, not a PyPSA solve.** Section 7 gives the
   shape.

This work also records four decisions that #208 §9 took and that no stack position wrote
down: `tz_ps_ports` is its own layer, a handover is a copy and never a reference, no `.nc`
file passes between packages, and git storage does not change.

## 4. The config section for the solve side

### 4.1 Which package owns it

`ComputeConfig` is a new section in `tz_ps_composer`, under the key `compute`. It sits
beside `LoggingConfig`, which is the other section this package owns.

A config section lives with the package that owns the concept. There are four candidates
and three of them fail:

- `tz_ps_datawarehouse` owns `StorageConfig`. A memory limit for a solve is not a fact
  about the warehouse. #208 Part 2 says that there are two settings and not one: when a
  solve runs on another machine, the warehouse and the solver are two processes with two
  memory limits.
- `tz_ps_runner` owns the solve, but it reads no config and has no config module. It would
  hold a section that it never reads, because the composition root builds the value and
  gives it to the registry.
- `tz_ps_ports` holds the type `ComputeLimits`. It is the interface layer. A deployment
  setting is not an interface, and no other port package holds a config section.

`tz_ps_composer` builds the value, reads the config and gives the value to the registry. It
is the only package that does any of the three.

### 4.2 What the section holds

```python
class ComputeConfig(Config):
    key: ClassVar[str] = "compute"

    memory_limit_bytes: int = DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES

    def build_limits(self, root: Path) -> ComputeLimits:
        return ComputeLimits(self.memory_limit_bytes, root / SPILL_DIRECTORY)
```

The section holds the memory budget alone. The spill directory comes from the storage
root, in the same way that `StorageConfig.duckdb_limits` derives the temp directory of the
warehouse. The two directories are different, so the two processes never write to one
directory.

`DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES` is 1 GiB. It is the same number as
`DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES`, and it is a different constant. To import the
constant of the warehouse would make the two settings move together, which is the fault
that decision 1 removes.

### 4.3 The solver always gets a budget

`SolverDependencies.limits` is optional, and `None` means that the solver uses what the
machine has. The composition root never gives `None`.

DuckDB with no `memory_limit` takes approximately 80% of the memory of the machine, so a
large query grows until the operating system stops the process. The warehouse already
takes a limit of 1 GiB, and the solver's default matches it. The two are separate
settings: `ComputeConfig.memory_limit_bytes` and `StorageConfig.duckdb_memory_limit_bytes`
load from separate sections and reach separate limit objects, so a deployment that raises
one must raise the other.

`None` stays on the port for two reasons. `Runner` builds a default `SolverRegistry` with
`limits=None`, and a solver that sends its work to a service cannot hold a limit of this
process.

## 5. Where the object store root sits

`StorageConfig` loses `handover_path()` and gains the property `object_store_path`:

The directory changes with it. A handover used to sit at `<root>/handover/<job>/...`,
written by a `HandoverSpace` that held a path. It sits at
`<root>/objects/handover/<job>/...` now, because the space holds an object store rooted at
`<root>/objects` and `handover` is the first segment of the key. An upgrade therefore
abandons whatever `<root>/handover` holds, and nothing sweeps it: `job_ids()` reads the
object store and never that directory.

Nothing is lost by that. A handover holds one attempt's input and output, the runner
writes the input for every attempt, and a recovered attempt re-solves rather than reading
an output it did not write. So the old directory holds regenerable scratch data, and an
operator may remove it after the upgrade. A migration that moved those objects into the
new layout would carry the risk of a partly moved in-flight solve for no gain.

```python
OBJECT_STORE_DIRECTORY = "objects"

@property
def object_store_path(self) -> Path:
    return self.resolved_root_path() / OBJECT_STORE_DIRECTORY
```

An object of a handover then sits at
`<root_path>/objects/handover/<job_id>/<attempt>/input/topology.json`.

`handover` is a key prefix that `tz_ps_runner` owns, and `backend/CLAUDE.md` already says
that nobody configures it. To keep `handover_path()` as the root of the store would give
that one word two owners, and it would put the segment in the path two times.

The two other candidates fail:

- The root `<root_path>/handover` puts `handover` in the path two times, as above.
- The root `<root_path>` lets a key address `state/jobs.sqlite`. A bad key would then
  write over the database of the jobs instead of being refused.

The cost of this decision: a deployment that ran before this change holds a directory at
`<root_path>/handover`. Nothing reads that directory after this change, and
`discard_orphan_handovers` does not sweep it. A handover is the wire of one solve and not
stored data, so no migration is necessary. An operator deletes the directory.

`object_store_path` is a property and not a method, because `backend/CLAUDE.md` says that
a noun-named call that joins two paths is a property.

## 6. How the composition root wires it

```python
def build_object_store(storage: StorageConfig) -> ObjectStore:
    return LocalObjectStore(storage.object_store_path)


def build_solvers(storage: StorageConfig, object_store: ObjectStore) -> SolverRegistry:
    solvers = SolverRegistry(build_solver_dependencies(storage, object_store))
    solvers.discover()
    return solvers


def build_solver_dependencies(
    storage: StorageConfig, object_store: ObjectStore
) -> SolverDependencies:
    limits = get_config(ComputeConfig).build_limits(storage.resolved_root_path())
    return SolverDependencies(object_store, limits)
```

`build_solver_dependencies` is its own function, because `SolverRegistry` gives no reader
for the value it holds. A test of `build_solvers` alone can only read a private attribute
of the registry, or a private attribute of an installed plugin. This function answers the
value, so a test reads it.

`build_runner` builds one `LocalObjectStore` and gives it to two places: to
`build_solvers`, and to `DurableRunnerRequest`.

`durability.start_durable_runner` builds one `HandoverSpace` from that store and uses it
two times, for the `Runner` and for `discard_orphan_handovers`. The function
`handover_space` goes away. Today it runs two times for one start, and it makes two
`HandoverSpace` values where one is correct.

`tz_ps_composer` declares `tz-ps-local-objectstore` as a runtime dependency. It is the only
package that may import the adapter (#208 §5), and the layers contract already puts the
adapter below it.

## 7. The memory bound

`tests/test_solve_memory.py` holds one test. It solves a network of 8,760 snapshots and it
reads the peak allocation of Python with `tracemalloc`.

`tracemalloc` counts what goes through the allocator of Python. It does not count the
buffer of a NumPy array. It therefore measures the one thing that #208 removes: a Python
object for each number.

The solver of the test writes its output series inside DuckDB, with `range(8760)`. No
number of the solve becomes a Python object in the solver, so the measurement reports the
path and not the solver.

The test does not run a PyPSA solve. A solve of 8,760 snapshots takes minutes, and the
bound would then move each time HiGHS changes.

The test measures these steps:

1. The warehouse writes the input handover from the stored version. Each series goes from
   the parquet of the version to the object of the handover in one `COPY`.
2. The runner passes two keys to the solver.
3. The solver writes the output handover.
4. The warehouse authors the version of the run from the parent and from the output
   handover.

The setup of the test stores the network, and the storage path still makes a Python object
for each input number. The measurement starts after the setup.

#208 §11 forbids a memory bound for the read path. A read still makes a Python object for
each number by design, so such a test fails by design.

## 8. Two defects that the tests found

Each one is a rule that a stack position below this one states and does not hold. Each
one reaches a deployment, so each one is corrected here with its own test.

### 8.1 A handover series for a component the network does not hold

`add_handover_series` wrote one document entry for every series in the handover's parquet.
A solver that reports a component the network has not got therefore wrote a version that
names a component it does not hold, and every later read of that network answered a
refusal. The version is corrupt, and no later edit takes it out.

Before #208 the runner filtered the results, in `apply_results`. #208 §8 Part 3 dropped
that filter on purpose, because `tz_ps_solver_pypsa` already limits its results to the
declared outputs. The scenario
`A component of a type the framework does not declare is left out of the outputs` drives a
stub solver that breaks that contract, and it is what found this.

`add_handover_series` now keeps the series of the components the document holds and no
others. The rule is the warehouse's, because the warehouse is what writes the version.
It is not "only an output": the same method serves a bulk series upload, where an input
is what arrives.

### 8.2 A second write to one handover key

`ObjectStore.open_for_write` promises that "a write to a key that already holds an object
replaces it", because "a retried attempt writes the keys its predecessor wrote". A
`COPY ... TO` through either filesystem in `tz_ps_duckdb_filesystem` broke that promise.
DuckDB writes `tmp_<name>` beside a target that already exists and renames it after.
Neither filesystem serves that name, so the write failed with an IO error.

The recovery test found it: the recovered attempt writes the key the killed one wrote.

`tz_ps_duckdb_filesystem` now exports `PARQUET_COPY_OPTIONS`, which is
`FORMAT PARQUET, USE_TMP_FILE FALSE`. Every writer takes it: the solver, the warehouse's
handover codec, and the shared test writer. The constant sits beside `SERIES` because the
reason is a fact about these two filesystems and not about any one writer.

## 9. The test files that change

Each file below changes its setup code only. No assertion in any of them changes.

| File | What changes |
|---|---|
| `libs/tz_ps_testing/.../fixtures.py` | the root of the store is `object_store_path` |
| `tests/steps/framework_vocabulary.py` | the `SeriesDestination` helper goes away |
| `tests/steps/api_lifecycle.py` | the stub solver writes a handover |
| `tests/test_result_durability.py` | the stub solver writes a handover |
| `tests/test_durable_recovery.py` | the registry takes its dependencies |
| `tests/support/durable_child.py` | the registry takes its dependencies |

Two stub solvers return a `RunResult` today and read `request.model`. `SolveRequest` holds
no model, and `Solver.solve` answers a `NetworkHandover`. Each stub therefore writes its
result into the output handover, through `tz_ps_testing.solved_handover`.

`libs/tz_ps_http/tests/test_runs.py` is already correct. Stack position 7 changed it.

`tests/test_solve.py` and `tests/test_durable_solve.py` also change their setup code.
`tests/test_durable_solve.py` needs two changes beyond a constructor call, and neither is
an assertion about behaviour:

- Its fake warehouse refused `update`. The publish calls `update` with a handover after
  stack position 4, so the fake refused a method the publish no longer calls.
- `test_the_handover_is_deleted` names the directory a handover sits in. Section 5 moves
  it, so the test names the new one through `StorageConfig.object_store_path`.

### One assertion changes, and here is why

#208 §11 says to write down the reason before an assertion is edited.

`tests/steps/framework_vocabulary.py` asserted `solved.timesteps == (snapshot,)`. Stack
position 6 changed what `extract_results` answers, from `SolvedValues`, which carried a
`timesteps` field, to `SolvedNetwork`, which carries the output document. The axis is in
that document, under `timesteps`. The step now reads
`solved.document["timesteps"] == [snapshot]`.

The behaviour does not change. The scenario wording does not change. The test reads one
value from the place the library now keeps it.

`tests/features/framework_vocabulary.feature` is not in the list #218 protects, and the
scenario passes with the same wording.

### One test is repaired, and it is not this work

`test_json_git_interop.py::TestAMirrorRecordThatWentMissing::test_the_backfill_decodes_no_partition`
failed on this branch before any change here, under `pytest -n auto` and not under a run
of its own file. It calls `monkeypatch.undo()` in the middle of the test. That undoes the
whole `MonkeyPatch` instance, and the autouse `clear_registry` fixture shares it, so the
registry of the frameworks came back. The read that follows then built a typed PyPSA
component, which needs a `bus` the test's network has not got. Whether the registry held
PyPSA at all depends on which other tests ran in that worker.

The refusal now takes its own `pytest.MonkeyPatch.context()`, so it restores one attribute.

## 10. What stays the same

- `StorageConfig.duckdb_memory_limit_bytes` stays as the setting of the warehouse.
- The HTTP interface does not change. `contracts/openapi` does not change.
- The library API does not change.
- `deploy/config.json` does not change. An absent section takes its defaults.
