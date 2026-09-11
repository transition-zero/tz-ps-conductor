# A solve hands its results over as a file, not as values

Date: 2026-08-25
Issue: 138

> **2026-09-10:** `NetworkSave`, `SolveOutput` and `add_run_version`, the warehouse
> write API this document designs against, have since been superseded and deleted.
> See `docs/specs/2026-09-10-warehouse-write-api-design.md` for what replaced them.

## 0. What shipped, where it differs from this design

This document was written before the work and kept as written. The code took a
different shape in places. Read the table before you go looking for a name here that
the repository does not have. Every file and line reference below section 1 points at
the code as it stood while this was drafted, not at the code that shipped.

| Named here | What shipped |
|---|---|
| `SeriesPlacement`, `LengthThreshold`, `HeldSeries`, `belongs_in_parquet` | No seam. `split_long_series` takes the length limit itself, from `StorageConfig.max_inline_series_length`. |
| `encode_partitions`, `decode_partitions`, `_read_dataset`, `_partitions_at`, `read_series` | `SeriesDataset` (`_series_codec.py`), which writes, reads and lists one record's parquet. |
| `_row_order` | Gone, with the `ORDER BY` it named. |
| `_reject_time_varying`, `_single_snapshot`, `_solved_generator` | Gone. `tz_ps_solver_pypsa/statics.py` reports a time-resolved solve. |
| `_outputs_among` | `outputs_among`, public within `tz_ps_solver_pypsa`. |
| `_publish` | The step is `LocalSolveWorker._author` (`tz_ps_runner/worker.py`). |

The error renames in section 8 did ship as written.

## 1. The problem

A solve today is single-snapshot. `statics.py::_reject_time_varying` refuses a network
that holds per-timestep series, or more than one timestep. We want to lift that
restriction. The current path cannot carry the result of a time-resolved solve.

Take one year of hourly results: 8,760 snapshots, 2,500 components and 5 output
attributes. That is about 110 million numbers.

Every one of those numbers becomes a Python object, more than once:

```mermaid
flowchart TD
    A["pypsa.Network solved: wide float64 frames, 8 bytes per number"]
    B["COPY 1: RunResult.result_parameters, every number a Python float"]
    C["COPY 2: NetworkModel with the values folded onto components"]
    D["COPY 3: nested dict document"]
    E["COPY 4: list of Row, one 6-tuple per number, 140 bytes each"]
    F["parquet bytes held as dict of str to bytes"]
    G[("disk")]

    A -->|"statics.py:130 frame.at[] per cell"| B
    B -->|"fold.py:35 model_copy deep"| C
    C -->|"add_authored_version"| D
    D -->|"_records.py:56 model_dump json"| E
    E -->|"_series_codec.py:65 deepcopy then split"| F
    F -->|"write_bytes, or hash-object through stdin"| G
```

### Measurements

All numbers below come from probes run in this repository's virtual environment.

| Step | Measured | For 110 million numbers |
|---|---|---|
| `statics.py:130` reads one cell with `frame.at[]` | 25.75 us per cell | 47 minutes |
| `encode_partitions` builds a tuple per number, then `executemany` | 94.6 s per 1.05M numbers | hours, and about 15 GB of tuples |
| `sorted(rows, key=_row_order)` at `_series_codec.py:69` | one more list, plus a key tuple per number | about 10 GB more, live at the same time |
| `decode_partitions` calls `.fetchall()` at `_series_codec.py:227` | +0.6 GB per 21.9M rows | the same 15 GB again, on the read |

The target, measured end to end on 110 million numbers:

- the solver writes plain parquet in 20 s;
- the warehouse rewrites it into its own layout in 40 s;
- peak memory is 1.69 GB, under a 1 GB DuckDB limit that made DuckDB spill to disk;
- the parquet on disk is 1,064 MB.

### A second problem this work found

DuckDB's parquet writer is not deterministic when it writes in parallel. Three
identical calls to `encode_partitions` on 1.05 million numbers gave three different
byte digests: `33f67f7d...`, `28bc6856...`, `048761de...`. `SET threads=1` makes it
stable.

So the guarantee at `_series_codec.py:169-171` does not hold at any size that DuckDB
writes in parallel. It only looked correct at 25,000 rows, which is too small to
parallelise.

## 2. The decision

**A solve writes its bulk series to a location. The location crosses the interfaces,
not the values.**

The solver writes a plain long table into a directory that the caller hands to it. The
warehouse then rewrites that table into the warehouse's own layout. The output of a
solver is an interchange format. It is not a storage format.

### Why not pass a stream

We considered two shapes:

- **A**, the run passes an iterator of row chunks to the warehouse port;
- **B**, the run passes a location to the warehouse port.

A works while the solver, the worker and the warehouse share one process. A Python
iterator cannot cross a process boundary. When a solve moves to another machine, A
forces every number back through the API process. That is the cost we want to remove.

B behaves the same way in both cases. The location is a directory path today. It can be
a URI later. DuckDB reads and writes `s3://` through httpfs, so a remote solve needs no
new mechanism.

We chose B. A is a subset of B that stops working at the boundary we care about.

```mermaid
sequenceDiagram
    participant W as Worker
    participant S as Solver
    participant L as storage, a directory or a bucket
    participant H as NetworkWarehouse

    W->>W: create a handover location
    W->>S: solve(SolveRequest of model, params, destination)
    S->>L: write parquet at the destination
    S-->>W: RunResult, scalars and statics only
    W->>H: add_run_version(SolveOutput of network and location)
    H->>L: read_parquet at that location
    Note over H: COPY into the version layout, disk to disk
    H-->>W: VersionInfo
    Note over W: no solved number enters the Worker
```

### What a Postgres warehouse changes

`StorageConfig.kind` says a server DSN replaces the local directory once Postgres exists.
That change does not reach the handover.

**The handover does not change.** Decision B puts a location on the port, not the values.
A Postgres-backed warehouse reads the same directory the same way.

**DuckDB writes straight into Postgres.** The `postgres` extension attaches a database, so
the ingest in section 7 becomes two statements instead of one `COPY`:

```sql
ATTACH '<dsn>' AS pg (TYPE postgres);
INSERT INTO pg.series SELECT * FROM read_parquet('<handover>/*.parquet');
```

Disk to wire, and no solved number becomes a Python object. This was checked end to end
with duckdb 1.5.5: the `COPY` in section 7 wrote the parquet, `ATTACH` reached a local
Postgres, the `INSERT` ran, and `psql` read the rows back.

**The bulk series probably do not belong in Postgres at all, and that is not decided.**
One row per number is about 110 million rows for one version of the case in section 1, and
versions accumulate. Postgres carries a header on every row, so the same data costs several
times the 1,064 MB measured there. The expected split is Postgres for the documents and the
metadata, and object storage for the parquet. DuckDB reads and writes `s3://` through
httpfs, so that split needs no new mechanism either. Settle it when Postgres is built.

### The solver learns nothing about the warehouse

The import-linter layers force the clean placement. `tz_ps_ports` and
`tz_ps_datawarehouse` are siblings in the layers contract, so neither can import the
other. `tz_ps_models` is the only layer that both can see.

```mermaid
flowchart TD
    HT["tz_ps_http"] --> CO["tz_ps_composer"]
    CO --> SP["tz_ps_solver_pypsa"]
    CO --> RU["tz_ps_runner"]
    SP --> PO["tz_ps_ports"]
    RU --> PO
    RU --> DW["tz_ps_datawarehouse"]
    PO -.->|"siblings: this import is forbidden"| DW
    PO --> MO["tz_ps_models"]
    DW --> MO
```

Who owns which fact:

| Fact | Owner |
|---|---|
| the long-table columns | `tz_ps_models`, beside `RunResult` |
| where to write the handover | the worker, as an argument to the solve |
| the partition keys, `component_type` and `attribute` | the warehouse |
| the threshold that keeps a short series in the document | the warehouse |
| the final location, in a commit tree or beside `network.json` | the warehouse |

### Static outputs do not use the handover

`p_nom_opt` and its siblings hold one value per component. They have no snapshot axis.
For the case above they are about 7,500 values in total.

They stay in `RunResult.result_parameters` as `CONSTANT` parameters, as they are today.
This line falls on the split that `statics.py:113-132` already makes between
`whole_horizon()` and `per_snapshot()`.

## 3. The interfaces

### New vocabulary, in `tz_ps_models`

```python
# tz_ps_models/solved_series.py
SERIES_COLUMNS = ("component_type", "component_name", "attribute",
                  "coordinates", "timestep_index", "value")

@dataclass(frozen=True)
class SolvedSeriesSet:
    """A directory of parquet, one row per solved number, columns in SERIES_COLUMNS order."""
    location: Path
```

The type exists rather than a bare `Path`, because the type states the schema contract.
A `Path` states nothing.

**Parquet is the contract. A writer is not.** A solver may produce these files with any
tool, because the warehouse reads the directory with `read_parquet` and never asks who
wrote it. Section 7 says what the PyPSA solver chooses, and it binds that solver only.

### The solver port

```python
# tz_ps_ports/solver.py
# now
def solve(self, model: NetworkModel, params: Mapping[str, object]) -> RunResult: ...
# new
def solve(self, request: SolveRequest) -> RunResult: ...
#   SolveRequest(model, params, destination: SeriesDestination)
```

`SeriesDestination` names where to write and under what limits. See "DuckDB gets a memory
cap, configured in one place".

The arguments are bundled because three positional arguments is the smell the coding
rules name.

A solver that cannot write bulk series returns a `RunResult` with no series. Everything
below still works, so this change does not touch OSeMOSYS.

### The warehouse port

```python
# tz_ps_datawarehouse/warehouse.py
# now
def update(self, network: NetworkModel, *, title, description="",
           parent_version_id=None) -> VersionInfo: ...
def add_authored_version(self, network: NetworkModel, *, title, description="",
                         run_id, parent_version_id) -> VersionInfo: ...
# new
def update(self, save: NetworkSave) -> VersionInfo: ...
def add_run_version(self, solved: SolveOutput) -> VersionInfo: ...
```

`get_version` does not change, and neither does any other read. See section 3.1.

**Decision: the arguments become one object per method.** The git adapter already
discovered this object privately. `_Save` at `git_json_network_warehouse.py:74-90`
holds the same fields. Lifting it to the port makes the port match the shape the
implementation already needed.

```python
@dataclass(frozen=True)
class NetworkSave:
    network: NetworkModel
    title: str
    description: str = ""
    parent_version_id: VersionId | None = None   # None means the current version

@dataclass(frozen=True)
class SolveOutput:
    network: NetworkModel
    title: str
    parent_version_id: VersionId                 # required, never defaulted
    run_id: RunId
    series: SolvedSeriesSet | None = None
    description: str = ""
```

Three fields repeat across the two objects. We accept that rather than nest one inside
the other, because `parent_version_id` is optional in one and required in the other, and
composition cannot state that without a validator that fails when the code runs instead
of when it type-checks.

**Decision: the two methods stay separate.** We considered one method taking one object,
with an optional `run_id` recording who produced the version and the "the current version
does not move" rule applied from the run's presence. That is a coherent design and it
costs little: the git adapter gains nothing, because both conditionals already exist
there, and the JSON adapter gains one branch. We keep two methods for one reason. In a
unified method `parent_version_id` must be typed `VersionId | None`, and the rule "it
must not be None when a run produced this version" becomes a check at run time that no
reader can see in the signature.

**Decision: the second method is named `add_run_version`.** `add_authored_version` says
there was an author. It does not say which one, and it does not say the thing that
distinguishes the method. `run` is already the word this codebase uses for the concept
(`RunStore`, `RunId`, `run_id`, `authoring_run_id`), so `solved` would be a second word
for one concept. `add_` matches `ProjectWarehouse.add_network`.

`update` does not change its behaviour: an edit by a person carries no handover.

### 3.1 `Parameter` does not change, and the read path does not either

**Decision. `tz_ps_models.Parameter` keeps holding its numbers, always.** A consumer of a
`Network` must not learn where the numbers came from. So a parameter never holds a
reference to a file, and it never asks a caller to resolve one.

The distinction between a series held in the document and a series held in parquet
already exists, and it stays where it already is: in the **storage document**, as the
`form` and `length` tag that `split_long_series` writes (`_series_codec.py:82-87`).
`restore_long_series` (`_series_codec.py:147-157`) puts every number back when a version
is read. Nothing above a storage adapter sees the tag.

**So the write path and the read path are deliberately asymmetric.**

| | Write | Read |
|---|---|---|
| Does a solved number become a Python float? | No | Yes, as today |
| What crosses the warehouse port | a `SolveOutput` naming a location | a fully materialised `NetworkModel` |
| What changes in this work | everything below | nothing that a caller can see |

**The cost of that, stated so it is recorded.** Reading one year of hourly results back
still builds about 3.5 GB of Python floats, because `get_version` still returns every
number. This work fixes the write. It does not fix the read, and it is not meant to.

Three consequences follow, and all three are good:

- `fold.results_of()` works untouched. Results are still parameters on components, so
  the rule in `backend/CLAUDE.md` still holds.
- `results.py` and `GET /runs/{id}/results` work untouched.
- `conversion.convert_to_non_versioned` works untouched, because it reads a fully
  materialised model and therefore copies every series.

One thing does change on the way in, and no caller sees it. `fold.apply_results` folds
only the statics and the metadata onto the model. The bulk series never reach it. The
warehouse therefore gets the document tags from the handover rather than from the model:
see "How the warehouse ingests it".

### The storage codec, private to `tz_ps_datawarehouse`

```python
# now
def encode_partitions(rows: Sequence[Row]) -> dict[str, bytes]: ...
def decode_partitions(partitions: dict[str, bytes]) -> list[Row]: ...
# new
def write_series(rows: Sequence[Row], destination: Path) -> None: ...
def read_series(source: Path) -> Iterator[Row]: ...
```

Neither adapter wants bytes. The JSON adapter goes from a temporary file, to
`read_bytes()`, to `write_bytes()`. The git adapter goes from a temporary file, to
`read_bytes()`, to `subprocess.run(input=...)`. Both round trips go away.

`read_series` returns an iterator. Its only consumer, `restore_long_series`
(`_series_codec.py:147`), already takes an `Iterable[Row]`, so this costs nothing today
and it is the seam that a later chunked read needs.

### Git plumbing, additions only

```python
# added; the JSON document still arrives as bytes, so the byte-taking calls stay
def hash_file(root: Path, path: Path) -> str: ...                     # git hash-object -w <path>
def extract_blob_to(root, commit_sha, entry_name, destination: Path) -> None: ...
```

## 4. A durable publish

Today `_attempt_solve` is one DBOS step that solves and stores (`worker.py:87-101`). A
storage failure therefore discards a solve that can take an hour, and records
`STORAGE_ERROR` as final.

The parquet file is a durable checkpoint that costs nothing to make. You cannot
checkpoint a `RunResult` in memory cheaply. You can checkpoint a path. So the work
splits into three steps.

```mermaid
sequenceDiagram
    participant F as run_solve workflow
    participant A as step _attempt_solve
    participant S as Solver
    participant L as handover storage
    participant P as step _publish
    participant H as NetworkWarehouse
    participant C as step _record
    participant R as RunStore

    F->>A: attempt n, destination for this job and attempt
    A->>S: solve(SolveRequest of model, params, destination)
    S->>L: write parquet
    S-->>A: RunResult, scalars and statics only
    A-->>F: outcome, solved model, series location
    Note over F: checkpointed. A crash after this never solves again.
    F->>P: publish
    P->>H: add_run_version(SolveOutput of model and location)
    H->>L: read_parquet, then COPY into the version
    P-->>F: version id
    Note over F: checkpointed
    F->>C: record
    C->>R: record_outcome with the version id
    C->>L: delete the handover
```

`_publish` runs before `_record`. That keeps the rule in `backend/CLAUDE.md`: the
warehouse publishes the results before the store records the outcome, which is what
makes `finished_at` mean the results are readable.

### `_publish` must be idempotent

DBOS replays a step when the checkpoint write failed. A second call to
`add_run_version` would write a second version, because a git commit holds its own
timestamp, so the sha differs.

**Decision.** The warehouse writes at most one version for one run. If a version of this
network already names this `run_id` as its author, the warehouse returns that version
and writes nothing.

Each adapter finds it differently:

- The JSON adapter keeps a single version, so it reads the `authoring_run_id` field that
  it already stores.
- The git adapter has no such field to read. A scan of every version ref is slow. It
  therefore writes a second ref per run, `refs/tz-ps-warehouse/runs/<run_id>`, in the
  same `update-ref` transaction as the version ref. A lookup is then one call. This
  keeps the existing rule: refs that mean something only together are written together.

### `_publish` retries under its own policy

**Decision.** `DurableConfig` gets a second retry policy for storage. The existing
policy describes a `TransientSolveError`, and its values, 3 attempts and a wait of 2
seconds that doubles, do not describe a full disk.

The retry loop stays in the workflow body. Do not turn on `retries_allowed` on the step.

DBOS does offer a predicate that filters retries by exception type:

```
DBOS.step(*, retries_allowed: bool = False, ..., should_retry: Callable[[BaseException], bool] | None = None)
```

We verified that it works, and that we cannot use it:

- with `retries_allowed=True`, the predicate is asked, and it does filter by type;
- with `retries_allowed=False`, the predicate is never asked at all.

`retries_allowed` starts an in-process loop. That loop does not survive a restart, and
it multiplies with the loop in the workflow body. `backend/CLAUDE.md` already forbids it
for the solve step, and the same reason holds for the publish step.

**Warning.** Exhausted step retries raise `DBOSMaxStepRetriesExceeded`, not the original
exception. A workflow body that catches `StorageError` does not catch it. This is a
further reason to keep the loop in the workflow body.

### The handover file stays when a publish fails

**Decision.** `_record` deletes the handover only after a successful publish. A publish
that fails for the last time leaves the file where the solver wrote it.

This is what lets a fixed bug re-publish the work instead of solving it again.

**Consequence.** The handover is durable state, not a temporary directory. This has
two costs:

1. `tempfile.TemporaryDirectory()` cannot be used. Recovery after a crash replays from
   `_publish` and reads the recorded location, so the directory must still exist.
2. The destination must be derived from the job id and the attempt number, and from
   nothing else. A uuid or a timestamp in the path makes a replay read the wrong
   directory.

### Where the handover directory lives

**Decision. Nobody configures it.** `StorageConfig` gains `handover_path()`, derived from
`root_path` exactly as `state_path()` already is. One directory per job attempt:

```
<root_path>/handover/<job_id>/<attempt>/
```

We considered a config field, so that a remote solver could write to shared storage or to
a bucket. No remote solver exists, and a path a person has to set is a way to get a
deployment wrong. Add the field when a remote solver needs it. The `SeriesDestination`
object below is where it would go.

### Deleting a handover is an action, never a clock

**Decision.** A handover is deleted in exactly two ways:

- `_record` deletes it after a successful publish. That is a workflow step, so a normal
  run cleans up after itself with nothing else involved.
- A person gives up on a failed run through an explicit command, which deletes it.

Nothing is deleted because it is old. We considered a retention period and rejected it: a
handover that a fix could still publish must not disappear on a timer.

One sweep remains, and it collects garbage rather than enforcing a retention rule. It
deletes a handover whose job no longer exists at all, for example because its network was
deleted. The start-up sweep `fail_stranded_jobs` (wired at `durability.py:48`) already
knows which jobs nothing will run, so it is where this belongs.

## 5. A failure records itself and then raises

**Decision.** A failure of the machinery records its outcome through a step, and then
raises. DBOS then marks the workflow ERROR.

```python
try:
    version = _publish(job_id, solved)
except StorageError as failure:
    ...retry under the storage policy, then...
    _record(job_id, storage_outcome(failure))   # a step, so it is checkpointed once
    raise                                        # DBOS then marks the workflow ERROR
```

Your code already does this on one path. `_record_exhausted` at `runtime.py:152` records
and then re-raises.

This was verified. A workflow that records through a step and then raises gives both
results:

```
recorded in our store: [('job-1', 'RuntimeError: git is broken')]
DBOS workflow status: ERROR
list_workflows(status=ERROR) found: ['1897da5d-...']
steps recorded: [(1, '_publish'), (2, '_record_failure')]
```

### Which failures raise

Not every failure raises. An ERROR list must mean one thing: the system failed, and
another attempt can help.

| Failure | Does it raise? | Reason |
|---|---|---|
| a storage failure in `_publish`, after its retries | Yes | Another attempt can fix it. This is the case the ERROR list is for. |
| `TransientSolveError`, retries exhausted | Yes | `runtime.py:152` already does this. |
| `SolveFailure` with `INFEASIBLE` | No | The model has no solution. That is a correct answer, not a fault. |
| `SolveFailure` with `SOLVER_ERROR` | No | The model is wrong. Another attempt gives the same error. |
| `UnknownNetworkError`, `UnknownVersionError` | No | Nothing exists to publish against. `backend/CLAUDE.md` already says this is not a storage failure. |

A retry policy cannot make this decision. There are three separate questions:

1. **Is this a fault at all?** An infeasible model is an answer. It never raises, so no
   retry policy ever sees it.
2. **Do we try again?** Asked only of a failure that did raise.
3. **Does the workflow become ERROR?** Decided only by what escapes the workflow body.

A retry predicate answers question 2. The table above answers questions 1 and 3.

**Consequence for `backend/CLAUDE.md`.** `LocalSolveWorker.run` catches `Exception` and
records an outcome, because "an escape would strand the job in RUNNING"
(`worker.py:82-85`). With record-then-raise the escape no longer strands the job,
because the record step runs first. That rule relaxes, and the new rule replaces it.

## 6. Re-running failed work

A fixed bug must be re-published without a second solve. This was verified end to end on
a queue:

```
1. enqueue two jobs while the bug is present
   SOLVE ran for job-1  <-- expensive
   SOLVE ran for job-2  <-- expensive
   our store: {'job-1': 'STORAGE_ERROR: ...', 'job-2': 'STORAGE_ERROR: ...'}
   DBOS ERROR list: ['6397243e', 'c0a68c4b']

2. fix the bug, then fork every ERROR workflow from its failed step
   fork c0a68c4b from step 2 (steps were [(1, '_attempt_solve'), (2, '_publish'), (3, '_record')])
   PUBLISH ok for job-1 from /handover/job-1
   fork 6397243e from step 2
   PUBLISH ok for job-2 from /handover/job-2

3. after the re-run
   our store: {'job-1': 'SUCCESS: version-abc', 'job-2': 'SUCCESS: version-abc'}
```

`SOLVE ran for` does not print a second time. The expensive step was not repeated. The
handover location came back from its checkpoint.

The command therefore:

1. asks DBOS for the workflows whose status is ERROR;
2. asks `list_workflow_steps` for each one, and finds the failed step **by name**, not
   by a fixed number, because a job that retried the solve has more recorded steps
   before `_publish`;
3. calls `fork_workflow(workflow_id, that_step, application_version=<the fixed version>)`.

**Warning.** A fork makes a new workflow. The original keeps its ERROR status for ever.
A command that re-runs "every ERROR workflow" would repeat the same ones on every call.
Use the `RunStore` as the guard: `_record` has already overwritten the job's outcome, so
a job that no longer reports `STORAGE_ERROR` needs no further attempt.

## 7. The other changes this work carries

### `APPLICATION_VERSION` must bump

`runtime.py:26` holds `"2"`. Adding steps to `run_solve` requires a bump, and so does a
change to its parameters. A bump strands the jobs in flight, and `fail_stranded_jobs`
then fails them.

Because that bump is paid once, this is also the moment to remove `model: NetworkModel`
from the workflow arguments and pass the `NetworkRef` instead. DBOS pickles the whole
input network into its SQLite database for every job today. To defer this costs a second
bump later.

### The byte-determinism guarantee goes

**Decision.** Drop the guarantee rather than force a single-threaded write.

- Delete `_row_order` (`_series_codec.py:129-133`) and the `ORDER BY` in the write.
- Rewrite the `encode_partitions` docstring (`_series_codec.py:169-171`), which claims it.
- Remove the bullet in `backend/CLAUDE.md` that builds the git compression story on it.
  **Keep** the two rules inside that bullet which still hold: nothing must sort
  `timesteps`, and nothing must sort a series' values.
- The JSON document keeps its deterministic serialisation. Only the parquet claim goes.

Each version now holds its own partitions. State that where the old claim was.

### A time-resolved solve

Delete `_reject_time_varying` (`statics.py:39-52`). In `export_pypsa_network`:

- call `network.set_snapshots(model.timesteps)` before it adds components;
- pass each series input to `network.add(...)` as a list, beside the metadata.

Verified against the pinned pypsa 1.2.4: `n.set_snapshots(...)` and then
`n.add("Generator", "g", bus="b", p_nom=100, p_max_pu=[0.5, 0.8, 1.0])` builds a
`p_max_pu` frame of shape `(3, 1)` and solves with HiGHS.

Replace the per-cell loop in `_OutputReader.per_snapshot` (`statics.py:123-132`) with a
whole-frame handover. `solved.components[type].dynamic` is a dict of wide float64
DataFrames. Each frame uses `snapshot` as its index and one column per component name.
It holds input frames as well as output frames, so keep the filter through
`_outputs_among` and `names_an_output` (`statics.py:134-137`). `_single_snapshot`
(`statics.py:84-88`) goes.

### How the PyPSA solver writes the parquet

This solver writes it with DuckDB. That is this solver's choice, not a requirement of the
port. See "Parquet is the contract. A writer is not." in section 3.

One DuckDB `COPY` per pair of component type and attribute, with no partition keys and
no sort:

```sql
COPY (SELECT '<type>' AS component_type, name AS component_name, '<attr>' AS attribute,
             '' AS coordinates, timestep_index, value
      FROM (UNPIVOT frame ON COLUMNS(* EXCLUDE (timestep_index)) INTO NAME name VALUE value))
TO '<handover>/<type>__<attr>.parquet' (FORMAT PARQUET)
```

DuckDB reads the numpy buffers of the frame where they are, so no solved number becomes
a Python float. `UNPIVOT` across 2,500 columns plans and runs correctly. This was
checked.

pyarrow is not needed and is not installed. Do not add it.

**Warning.** The frame must reach DuckDB as pypsa holds it. Do not call `frame.stack()`,
and do not call a `reset_index` that mixes dtypes. Both copy the frame, and both start to
build Python objects for the component names. Add the index column with
`frame.insert(0, "timestep_index", np.arange(len(frame), dtype=np.int32))`.

**Why DuckDB, and not another writer.** Two reasons:

- it adds no third parquet library, because `tz_ps_datawarehouse` already declares
  `duckdb>=1.1` as its `parquet` extra (`libs/tz_ps_datawarehouse/pyproject.toml:16`);
- it does the wide-to-long transform in the engine, so every alternative needs numpy code
  to build the four repeated string columns first.

| Writer | Cost |
|---|---|
| pyarrow | A second parquet implementation, and a large wheel. This document already refuses it. |
| fastparquet | A new dependency, and it takes a long pandas frame, which is the copy the warning above forbids. |
| polars | A new dependency, for one statement. |
| numpy plus any writer | You build the four repeated string columns by hand, and you still need a parquet writer. |

**The solver declares duckdb itself.** `tz_ps_solver_pypsa` is a sibling of
`tz_ps_datawarehouse` in the layers contract, so it cannot reach that package's extra. It
puts `duckdb` in its own `[project.dependencies]`, beside `pypsa==1.2.4`, and one version
resolves across the workspace. The OSeMOSYS solver returns no bulk series, so it declares
nothing.

### How the warehouse ingests it

One DuckDB pass, from disk to disk:

```sql
COPY (SELECT * FROM read_parquet('<handover>/*.parquet'))
TO '<version series dir>' (FORMAT PARQUET, PARTITION_BY (component_type, attribute), OVERWRITE_OR_IGNORE)
```

The tags that the document carries, `form: parquet` and `length`, come from one
aggregation over the handover, not from a manifest that the solver builds:

```sql
SELECT component_type, component_name, attribute, coordinates, count(*)
FROM read_parquet('<handover>/*.parquet') GROUP BY ALL
```

That returns one row per series, about 12,500 for the case above, which is small enough
to hold in memory.

`split_long_series` keeps its present job for a series that arrives inline, such as an
input series that a person uploaded. It stops being the path that bulk results take.

The length threshold still applies, the other way round: the warehouse reads a series
shorter than `max_inline_series_length` back out of the handover and writes it into the
document, so it stays readable in a diff. That read is bounded by the threshold, which
is 512 values.

### The read decodes in chunks, and nothing above it notices

Section 3.1 keeps the read behaviour the same: `get_version` returns a fully
materialised `NetworkModel`. This change is entirely inside `_series_codec.py`, and it
removes waste rather than values.

`decode_partitions` and `_read_dataset` (`_series_codec.py:205-233`) take a
`dict[str, bytes]` of every partition, write them all to a temporary directory, and call
`.fetchall()`. That builds about 15 GB of intermediate 6-tuples in order to produce a
3.5 GB model. Read the same rows in chunks instead:

```sql
SELECT component_type, component_name, attribute, coordinates, timestep_index, value
FROM read_parquet('<series>/**/*.parquet', hive_partitioning=true)
```

then `cursor.fetchmany(n)`, feeding `restore_long_series`, which already accepts an
`Iterable[Row]`. The model that comes out is identical.

Measured on 21.9 million rows: `.fetchall()` costs 19.5 s and +0.6 GB, and the chunked
read costs 10.6 s and +0.08 GB.

The adapters stop loading every partition's bytes before anything is decoded
(`_paths.py:125-134`, and `_partitions_at` in the git adapter). The git adapter writes
each blob to a temporary file as it goes, so one partition's bytes exist at a time
instead of all of them. `holds_a_partition` (`_series_codec.py:136-144`) still avoids
all work for a version that holds no long series.

**We do not push a selector into the read.** The dataset is partitioned by
`component_type` and `attribute`, so a caller who wanted one series could prune to one
partition. No caller wants that, because every read materialises the whole model. Add
the selector when a caller needs it.

### DuckDB gets a memory cap, configured in one place

Left alone, DuckDB's `memory_limit` defaults to about 80% of the machine's memory, so a
large query grows until the operating system kills the process. Set `memory_limit` and
`temp_directory` together and DuckDB spills to disk instead of growing. The probe
measured 110 million rows at 1.69 GB peak under a 1 GB limit.

**Decision. `StorageConfig` owns the cap, because it is a property of the local
deployment.** It sits beside `kind`, the field that already says a deployment runs
locally rather than against a server.

```python
class StorageConfig(Config):
    ...
    duckdb_memory_limit_bytes: int = <a named default>
```

Two packages open a DuckDB connection: `tz_ps_datawarehouse`, which owns this config and
reads it directly, and `tz_ps_solver_pypsa`, which is a sibling in the layers and
therefore cannot import it.

**The solver is told, not asked.** The composition root reads the config and the worker
puts the limits into each `SolveRequest`. That follows the existing rule, "Pull at a
root, push below it": a package deeper than a composition root takes what it needs as an
argument rather than reading config itself.

So the destination the solver receives carries the whole envelope for the work, not just
a path:

```python
@dataclass(frozen=True)
class SeriesDestination:
    location: Path
    memory_limit_bytes: int
    temp_directory: Path
```

The limit is bytes rather than DuckDB's `"1GB"` spelling, so no package outside the two
that open a connection has to know DuckDB's format.

We rejected two alternatives. A named constant per package needs no config, but a
deployment on a small machine then has no way to lower it. A field in each package's own
config section would be one concept written down twice, with one reason to change.

## 8. A separate change: error names that read as a transport failure

**This does not ride along with the work above. It wants its own commit.** It is recorded
here because the discussion that produced this design found it.

`UnknownNetworkError` reads two ways. It can mean an energy network nobody can find, or a
network error of an unknown kind. The second reading is a strong idiom in software, and
the confusion is not theoretical: `tz_ps_http/errors.py:4` defines `HttpError` as a base
class, so there is a transport-flavoured family for a reader to file it under by mistake.

**The wire already chose the better word.** The slug a client matches on is
`network-not-found` (`app.py:157`), not `unknown-network`. So the Python name and the
published name are two words for one concept, which the one-word-per-concept rule
forbids. This is a fix, not a preference.

**Rename the five that already publish a `*-not-found` slug:**

```
UnknownNetworkError    -> NetworkNotFoundError      (slug already network-not-found)
UnknownProjectError    -> ProjectNotFoundError      (slug already project-not-found)
UnknownVersionError    -> VersionNotFoundError      (slug already version-not-found)
UnknownComponentError  -> ComponentNotFoundError    (slug already component-not-found)
UnknownRunError        -> RunNotFoundError          (slug already run-not-found)
```

**The other seven keep `Unknown`, because they mean something else.** The split is a rule,
not a list:

- **`Unknown` means the name is not in a vocabulary.** Nothing was searched for.
  `UnknownFrameworkError`, `UnknownSolverError`, `UnknownComponentTypeError`,
  `UnknownAttributeError`, `UnknownParameterError`.
- **`NotFound` means a lookup ran and found nothing.** All five renamed types are storage
  reads.

`UnknownResultError` does not move. It publishes `results-expired`, which is a third
thing, and `backend/CLAUDE.md` already explains it.

**We do not rename the domain word.** "Network" is PyPSA's own word, it is in the
published URL contract (`/projects/{p}/networks/{n}`), and it spans `NetworkModel`,
`NetworkWarehouse`, `NetworkKey`, `NetworkRef`, `NetworkVersion`, `NetworkStatus`,
`NetworkRecord` and `NetworkDiff`. Renaming it costs the whole codebase and the API, and
it puts the code at odds with the vocabulary its users already have. The ambiguity is
sharp only in error names, so it is fixed there.

**Size.** Five class renames, their imports, the `_PROBLEM_BY_ERROR` map and the tests.
No wire change, no contract change and no migration, because the slugs already say
`not-found`. About ten to fifteen files, and mechanical.

## 9. What this work does not do

- **It does not fix the memory cost of reading a network.** `get_version` still returns
  every number, so reading one year of hourly results still builds about 3.5 GB of
  Python floats. See section 3.1. The chunked decode removes the waste on the way there,
  not the result.
- **It does not change `tz_ps_models.Parameter`.** A parameter always holds its numbers.
  We considered letting it hold either its numbers or a reference to a file. A consumer
  of a `Network` must not care where the numbers came from, and the read path is not what
  this work buys.
- **It does not change any warehouse read, or the HTTP results contract.**
  `GET /projects/{p}/networks/{n}/results` still builds every series into one nested dict
  (`results.py:134-139`) and encodes it whole. `contracts/openapi/core-api.yaml` does not
  change.
- **It does not solve the same problem for input series.** A person who uploads a year of
  hourly load data sends `Parameter` values in a JSON body, which the API process
  materialises and passes through `split_long_series` as it does today. The handover
  covers solved outputs only.
- **It does not move the time axis out of the version document.** A time-resolved network
  carries 8,760 timestamps in `model.timesteps`, so every version and every git commit
  holds about 220 KB of them.
- **It does not split the DBOS worker into its own process.** The queue still runs inside
  the API process (`runtime.py:108`, `worker_concurrency: int = 4`). Split it when the
  remote case is built.
- **It does not make the handover self-contained.** The scalars and the statics come back
  in the `RunResult`. We considered writing them into the handover as well, so that a
  re-publish needs no DBOS fork. The fork works and reuses the recorded solve, so the
  extra file earns nothing yet.

## 10. Decisions still open

None. The three that were open are now settled and written above:

- the DuckDB memory cap sits on `StorageConfig` and reaches the solver through
  `SeriesDestination`;
- the handover directory is derived from `root_path` by `handover_path()`, and nobody
  configures it;
- a handover is deleted by an action, never by a clock.

`backend/CLAUDE.md` needs each of these written into it as the work lands, together with
the two rules this design replaces: that a solved series is folded onto the model before
it is stored, and that parquet bytes are byte-stable across two writes of the same data.

## 11. How to verify the work

1. Run `make test`, `make lint`, `make lint-imports`, `make coverage` and
   `make maintainability` from `backend/`. `lint-imports` is what proves that the solver
   learned nothing about the warehouse.
2. Add a library test that solves a network of several snapshots end to end, and reads
   the results back. Assert that the values match the frames that pypsa produced. HiGHS
   solves in the same process, so this needs no extra setup.
3. Add a BDD scenario for a time-resolved solve through the HTTP surface.
   `backend/CLAUDE.md` makes scenarios the only coverage of that surface.
4. Add a test that a short series stays inline in the document, and that a long one is
   tagged `form: parquet` with its length.
5. Assert that a read is unchanged. Solve a network, read the version back, and assert
   that every solved series is present on its component as a `Parameter` holding its
   numbers. This is what proves section 3.1: the read path did not change, and
   `results_of`, `results.py` and `convert_to_non_versioned` still see what they saw.
6. Add a test that a second `add_run_version` for one run returns the first version
   and writes nothing.
7. Add a test that a failed publish leaves the handover on disk, and that a fork
   publishes it without a second solve.
8. Delete any test that asserts the byte stability of `encode_partitions`. Record in its
   place that the guarantee is gone.
9. Add a memory check on the **write** only: solve a synthetic network of 8,760 snapshots
   and assert that peak memory stays under a chosen bound while the version is written.
   Do not assert a bound on a read. Section 3.1 says a read still materialises every
   number, so such a test would fail by design.
