# The object store port, the network handover, and how a Solver is given one

Date: 2026-09-10. Revised 2026-09-13.
Issue: [#212](https://github.com/transition-zero/tz-ps-composer/issues/212)
Parent: [#208](https://github.com/transition-zero/tz-ps-composer/issues/208), stack position 2 of 8

Section 13 lists what the revision of 2026-09-13 replaced, and why.

## 1. The problem

`tz_ps_datawarehouse`, `tz_ps_runner` and `tz_ps_solver_pypsa` give `pathlib.Path`
values to each other. The Solver port also carries two DuckDB memory settings. A port is
an interface, and this port must know nothing about storage.

A second fault sits beside it. The warehouse builds a whole `NetworkModel` and the runner
carries it to the solver. `Parameter.values` is a `tuple[ExtendedFloat, ...]`, so a year
of hourly values is about 110 million Python objects. They cross the Solver port, and
`SolveAttempt` puts them into a checkpoint.

This document designs the object store port, the handover that crosses the Solver port,
and the contract that creates a solver.

## 2. Scope

This design changes `tz_ps_ports`, `tz_ps_testing`, a new distribution
`tz_ps_duckdb_filesystem` holding the fsspec bridge of section 6, and the import
contracts in `backend/pyproject.toml`. It changes no other package.

`tz_ps_ports` keeps its dependency on `tz-ps-models` and gains no DuckDB and no cloud SDK.
Section 6 adds one dependency on `fsspec`, which is pure Python and requires nothing
itself.

No adapter is written here. `LocalObjectStore` is stack position 3, in a new distribution
`tz_ps_local_objectstore`. The conformance suite and an in-memory fake are written here, before
that adapter exists.

## 3. Decisions

Each decision below is a choice of convention. All six go into the `Conventions` section
of `backend/CLAUDE.md` with this work.

1. **One `ObjectStore` reads and writes any object, addressed by key.** Every method
   takes an `ObjectKey`. There is no `ObjectStoreFactory`.
2. **A stream is a `SeekableBinaryStream`, not a `BinaryIO`.** The port's central promise
   becomes a type a checker reads, rather than a sentence a reader reads.
3. **A handover is one `NetworkHandover` object that holds its keys privately.** It wraps
   an `ObjectStore`. No caller names a key. It crosses a checkpoint as an opaque
   `NetworkHandoverRecord`, which only the handover creates and only the handover reads.
4. **A handover is always a JSON topology document and a parquet series table.** The
   format is fixed, so the handover hides no choice.
5. **DuckDB reads and writes through the store, and nothing is staged on disk.** One
   `fsspec` filesystem over the port serves every adapter, in its own distribution.
6. **The composition root creates a solver through `SolverFactory`.** Nothing about the
   machine travels with a solve call.

## 4. One store, many objects

```python
class ObjectStore(Protocol):
    def open_for_read_seekable(self, key: ObjectKey) -> SeekableBinaryStream: ...
    def open_for_write(self, key: ObjectKey) -> AbstractContextManager[WritableBinaryStream]: ...
    def exists(self, key: ObjectKey) -> bool: ...
    def discard(self, key: ObjectKey) -> None: ...
    def iterate_keys_under(self, prefix: ObjectKey) -> Iterator[ObjectKey]: ...
```

The store is the I/O surface for a whole namespace of objects. A caller holds one store
and reads or writes any object in it.

**`ObjectStoreFactory` goes.** Its only job was to turn a key into a single-object store,
and a store that takes a key needs no such step. `iterate_keys_under` moves onto the
store, where it now sits beside the reads and writes it lists.

**What the earlier draft bought, and what it cost.** A single-object store carried its key
as an attribute, so the two halves of one address travelled as one value and a caller
could not pair the wrong two. This design gives that guarantee to `NetworkHandover`
instead, in section 7, and gives it more strongly: a caller of a handover cannot see a key
at all. The single-object store also made a store per object, so listing needed a second
type, and every consumer that touched two objects held two stores.

### The five rules an adapter must hold

1. **A write is atomic.** The object changes only when the block exits without an
   exception. A block that raises leaves the object exactly as it was. This is why a
   write is a context manager and a read is not: only a write needs to know how the block
   ended.
2. **A read of an absent object raises `ObjectNotFoundError`.** Not an empty stream, and
   not `None`.
3. **A read stream answers `seek` and `tell`.** Section 5 says what enforces this.
4. **`discard` on an absent object raises nothing.** An object store repeats a delete
   after a crash, so absence is not a fault. The vocabulary in `backend/CLAUDE.md`
   reserves `delete_` for a removal that raises when the thing is absent.
5. **A write to a key that already holds an object replaces it.** A retried attempt
   writes the keys its predecessor wrote, so an adapter that refused the second write
   would fail every retry. `test_a_second_write_replaces_the_object` enforces it.

`iterate_keys_under` matches on a whole segment and never on characters, so `run/21` is
not under `run/2`, and it answers in lexical order.

## 5. The stream type

`typing.BinaryIO` does not promise a seekable stream. It lists `seek` among its members,
so a type checker accepts anything that declares the method. Declaring it is not the same
as honouring it: a non-seekable stream declares `seek` and raises when a caller uses it.

Measured with Python 3.13:

```
isinstance(a non-seekable stream, io.IOBase): True
                        .seekable():          False
```

So the promise currently lives in the method name and in a docstring, and no checker reads
either. An adapter may return a socket-backed stream and pass every check this repository
has. The failure then appears inside DuckDB, at solve time, as
`OSError: this stream is not seekable`.

```python
class SeekableBinaryStream(Protocol):
    def read(self, size: int = -1, /) -> bytes: ...
    def seek(self, offset: int, whence: int = 0, /) -> int: ...
    def tell(self) -> int: ...
    def close(self) -> None: ...
    def __enter__(self) -> SeekableBinaryStream: ...
    def __exit__(self, kind, value, trace) -> None: ...


class WritableBinaryStream(Protocol):
    def write(self, data: bytes, /) -> int: ...
    def close(self) -> None: ...
    def __enter__(self) -> WritableBinaryStream: ...
    def __exit__(self, kind, value, trace) -> None: ...
```

`io.BytesIO` and an open file both satisfy either one without change. Both carry
`__enter__` and `__exit__`, because every caller here reads and writes inside a `with`
block.

**They are two Protocols and not one.** A file opened for reading declares `write` and
raises only when a caller calls it, so one Protocol covering both would promise at the
call site what it cannot deliver. That is the same fault `BinaryIO` has, one direction
over.

**The write type requires no `seek` and no `tell`.** Measured on DuckDB 1.5.5: a `COPY`
of 2,000,000 rows through a write stream whose `seekable()` answers `False`, and whose
`seek` and `tell` raise `OSError`, writes the whole object. So nothing calls either one
on a write. Requiring them would rule out a streaming upload to S3 or GCS, which cannot
seek backwards without holding the whole object in memory, which is what section 1 says
this change exists to avoid.

This narrows the promise; it does not complete it. A Protocol catches a return type with
no `seek`. It cannot catch a `seek` that raises, because that is a runtime fact. The
conformance suite is what proves the rule per adapter, in
`test_a_read_stream_seeks_to_the_end_and_back`.

## 6. DuckDB reads and writes through the store

DuckDB reads and writes a parquet object through a Python stream, with no file on disk,
when the stream is seekable. The route is `duckdb.register_filesystem(filesystem)`, which
takes an `fsspec.AbstractFileSystem`. A URL such as
`objectstore://job-7/1/series.parquet` then resolves to that filesystem's `_open`, which
returns exactly what `ObjectStore.open_for_read_seekable` returns.

Measured on DuckDB 1.5.5 and fsspec 2026.6.0, against an 18.7 MB parquet object holding
2,000,000 rows:

| Route | Result |
| --- | --- |
| Read through a filesystem whose `_open` answers a seekable stream | 2,000,000 rows |
| Read through fsspec's `MemoryFileSystem` | 2,000,000 rows |
| `COPY t TO 'objectstore://out/series.parquet'` straight into the store | 18.7 MB written, read back at 2,000,000 rows |
| The same read with `seekable()` answering `False` | `OSError: this stream is not seekable` |

The write direction matters more than the read. A solver writes its results with `COPY`
directly into the store, so no number becomes a Python object in either direction. That is
the whole purpose of the change described in section 1.

**One filesystem serves every adapter.** The shim is written once against the port and
names no adapter:

```python
class _WriteThroughStream(io.RawIOBase):
    def __init__(self, writing: AbstractContextManager[WritableBinaryStream]) -> None:
        self._writing = writing
        self._stream = writing.__enter__()

    def write(self, data):
        return self._stream.write(data)

    def close(self):
        if not self.closed:
            try:
                self._writing.__exit__(None, None, None)
            finally:
                super().close()


class ObjectStoreFileSystem(AbstractFileSystem):
    protocol = "objectstore"

    def _open(self, path, mode="rb", **kwargs):
        key = ObjectKey(self._strip_protocol(path))
        if mode in _WRITE_MODES:
            return _WriteThroughStream(self._store.open_for_write(key))
        return self._store.open_for_read_seekable(key)
```

`_open` cannot answer `open_for_write(key)` itself. That call answers a context manager,
and fsspec calls `write` on whatever `_open` answers, so the wrapper is what turns the one
into the other. Closing the wrapper is what commits the object.

Proven against two unrelated stores, an in-memory dict and local disk. Each wrote and read
2,000,000 rows, and neither store mentions fsspec.

**The bridge cannot hold rule 1 of section 4.** It commits when the stream closes, whether
or not the caller's work succeeded. fsspec gives `close` no exception state, and DuckDB
closes the handle from its own runtime with no Python exception in flight, so nothing here
can tell a finished write from an abandoned one: a `COPY` that raises part-way leaves an
object that `exists` reports as present. A caller that writes through DuckDB must `discard`
the key when its own write raises. The direct `open_for_write` path is unaffected and still
leaves the object untouched.

`info` must answer a size, and the port has no size method. The shim gets one by seeking
to the end, `stream.seek(0, 2)`, which every adapter answers because rule 3 of section 4
requires it. That is not one extra open. Measured on DuckDB 1.5.5: one `read_parquet` of
one object calls `info` six times, so one query opens the same key seven times, six for
the size and one for the bytes. A remote adapter pays every one of them. The fix is a
`size` method on `ObjectStore`, and this design does not add one.

**Where the shim lives.** It needs `fsspec`, and both the warehouse and the solver need
it. The layers contract makes `tz_ps_datawarehouse` and `tz_ps_solver_pypsa` siblings
that may not import each other, so a shared module has to sit below both. It goes in its
own distribution, `tz_ps_duckdb_filesystem`, with a layers row directly above
`tz_ps_ports`. It does not go in `tz_ps_ports`: it implements no Protocol, so putting it
there would make `fsspec` a runtime dependency of every library that wants a contract
alone. `fsspec` reaches the backend today only as a transitive dependency of DuckDB, so
the new distribution must declare it.

## 7. The network handover

```python
class NetworkHandover:
    def open_topology_for_read(self) -> SeekableBinaryStream: ...
    def open_series_for_read(self) -> SeekableBinaryStream: ...
    def open_topology_for_write(self) -> AbstractContextManager[WritableBinaryStream]: ...
    def open_series_for_write(self) -> AbstractContextManager[WritableBinaryStream]: ...
```

A handover puts one network into the object store as two objects. It holds an
`ObjectStore` and the two keys, and it gives out neither.

**The format is fixed.** The topology object is JSON and holds the network without its
series. The series object is parquet and holds one row per number, with the column names
of `tz_ps_models.SERIES_COLUMNS` in that order. Always both, whatever the size of the
network.

A fixed format is what removes the need for the handover to hide anything. An earlier
shape let a short series stay inside the document, so a reader had to be told where its
numbers were. Now there is no choice to report.

**This changes the wire and not the store.** `DEFAULT_MAX_INLINE_SERIES_LENGTH` is 512 and
governs what a stored version keeps inside its document. `HANDOVER_DIRECTORY` already
separates the two artifacts. The warehouse keeps its inline rule for what it commits to
git. Do not read "always parquet" as deleting that rule.

**No caller names a key.** The runner never holds one. The warehouse and the solver each
build their own handover from the `ObjectStore` the composition root injected, and each
reads or writes through it.

### Crossing a checkpoint: the handover record

A live `NetworkHandover` holds an `ObjectStore`, and a durable step's return value is
written into a database and read back in a later process. So the handover itself cannot be
the thing that is stored, and something recorded must let a replay reach the same two
objects.

**A handover hands out an opaque record, and takes one back.**

```python
@dataclass(frozen=True)
class NetworkHandoverRecord:
    topology: ObjectKey
    series: ObjectKey


class NetworkHandover:
    def as_record(self) -> NetworkHandoverRecord: ...
    @classmethod
    def from_record(cls, record: NetworkHandoverRecord, object_store: ObjectStore) -> NetworkHandover: ...
```

These two are the only code anywhere that reads a key or builds one. The runner receives a
record, carries it from the solve step to the publish step, and hands it back without
opening it. It never reads a field, never joins a prefix and never constructs a key. That
is what "opaque" means here, and it is how the rule that no caller names a key survives a
checkpoint.

**What is stored.** DBOS records the return value of each step in `operation_outputs`,
keyed by workflow and step position. `_attempt_solve` returns a `SolveAttempt`, so that is
what the column holds. With the pickle serialiser this backend uses, the stored value
decodes to:

```
SolveAttempt(outcome='SUCCEEDED',
             handover=NetworkHandoverRecord(topology='handover/run-91f3/output/topology.json',
                                            series='handover/run-91f3/output/series.parquet'))
```

Two strings and an outcome, in 296 bytes. No storage root, no bucket name, and no object
built from configuration.

**How a replay rebuilds it.** The keys and the store come from two different places, and
that is the point.

1. A new process replays the workflow. DBOS finds a recorded output for the solve step, so
   it does not solve again. It reads the row back and answers the `SolveAttempt`.
2. `LocalSolveWorker.publish` calls
   `NetworkHandover.from_record(attempt.handover, self._object_store)`.
3. `self._object_store` was given to the worker at construction, by the composition root of
   **this** process, from **this** process's configuration. It never went near the
   database.

The keys come from the checkpoint, because they are facts about what the solve wrote. The
store comes from the composition root, because it is a fact about how this process is
configured.

**Why not pickle the whole handover.** It works: an `ObjectStore` holds configuration and
opens a stream only on demand, so it pickles, and DBOS would accept it. It is rejected for
two reasons. The stored value would then contain the storage root, so a replay would
inherit the dead process's storage rather than reading through its own, and a configuration
change would never reach a workflow already in flight. A pickle also records the class's
import path and attribute names, so renaming or moving the store class breaks every
workflow still running across that deploy.

**Why not derive the keys from `solve_id`.** It keeps keys out of the database, but it
fixes the key layout for the life of the format: change how a handover lays out its
objects, and every checkpoint written beforehand names objects the new code cannot find. A
record carries the answer rather than a recipe for computing it, so an old checkpoint keeps
resolving after a layout change.

**`solve_id` still earns its place, for the other half of the problem.** It decides the
keys a solver writes to, so a retried attempt writes the objects its predecessor wrote. The
record decides what a later process reads. The first is about repeating a write inside one
solve; the second is about finding that write after a crash.

**What this does not fix.** If the object store is local disk and a replay happens on a
second machine, that machine finds nothing. The record is correct and useless. Only
storage both machines can reach fixes it, which is a deployment property and not a property
of this port. Section 12 says why that is out of scope here.

## 8. The Solver contract

```python
@dataclass(frozen=True)
class ComputeLimits:
    memory_limit_bytes: int
    spill_directory: Path


@dataclass(frozen=True)
class SolverDependencies:
    object_store: ObjectStore
    limits: ComputeLimits | None = None


@dataclass(frozen=True)
class SolveRequest:
    solve_id: str
    params: Mapping[str, object]
    input_handover: NetworkHandover


class Solver(Protocol):
    framework: str

    def is_provisioned(self) -> bool: ...
    def solve(self, request: SolveRequest) -> NetworkHandover: ...


SolverFactory = Callable[[SolverDependencies], Solver]
```

The split is by what each value is a fact about.

- `ComputeLimits` is a fact about the machine. It is the same for every solve in a
  process, so it goes in when the factory creates the solver.
- `SolveRequest` is a fact about this piece of work. It goes in with the call.

`limits` is optional and `None` is a working value. A limit binds only a solve that runs in
this process. A solver that submits its work to a service takes `None`, because the service
decides its own memory and this process cannot enforce a number against it. A local solver
takes `None` to mean no limit and uses what the machine has.

`ComputeLimits` names no DuckDB. It names a memory budget and a spill directory, and the
solver maps them onto DuckDB settings itself. `spill_directory` is local scratch space and
not a storage address: it is where DuckDB spills a query too large for memory.

**The composition root creates the solver.** `SolverRegistry` loads each solver from the
`tz_ps_runner.solvers` entry-point group and calls its factory once, with the one
`SolverDependencies` that `tz_ps_composer` built. No caller of `solve` creates one, and the
runner passes neither the store nor the limits.

`SolverFactory` is a type alias and not a Protocol method, because
`FILE_LOADER_ENTRY_POINT_GROUP` and `FileLoader` already state this package's other
creation contract that way. A one-argument factory means a later dependency changes no
plugin's signature.

### What the solver returns

`solve` returns the output `NetworkHandover`. The solver builds it from the `ObjectStore`
its factory gave it, writes both objects, and hands the handover back.

`RunResult` is no longer the return type. `Runner.result(run_id)` also answers a
`RunResult`, and `tz_ps_http/results.py` fills `result_parameters` with one Python object
for each solved number. A type on both the read path and the solve path takes the weaker
of the two rules.

## 9. `SolveAttempt`

```python
class SolveAttempt(NamedTuple):
    outcome: Outcome
    handover: NetworkHandoverRecord | None = None
```

`solved: NetworkModel` goes, and `series: SolvedSeriesSet` goes. #208 §7.4 gives the
reason: a checkpoint records a step's return value, so a year of hourly input values goes
into the system database today. What replaces them is two strings, and section 7 shows the
stored row.

**It carries no id.** #212 asks for "an outcome, a small number of ids, and keys".
`LocalSolveWorker.publish` reads the run id, the parent version id and the network name
from the run store rather than from the attempt, so no id earns a place here. Stack
position 7 owns the publish path and is the position that would find a missing one.

**The record is `None` when a solve wrote nothing.** A solve that failed before it wrote
its output has no objects to name, and a publish reads the outcome alone.

## 10. Import contracts

`tz_ps_ports` moves to a layer of its own, below `tz_ps_datawarehouse`, so that the
warehouse can import the object store port at stack position 4:

```
tz_ps_testing
tz_ps_http
tz_ps_composer
tz_ps_solver_pypsa | tz_ps_reader_pypsa | tz_ps_runner | tz_ps_durable_runner
tz_ps_pypsa | tz_ps_datawarehouse
tz_ps_ports
tz_ps_models
```

A new forbidden contract bans `tz_ps_solver_pypsa` from importing `tz_ps_datawarehouse`.
Nothing enforces that rule today. The solver sits in the layer above the warehouse, so the
layers contract permits the import, and the separation is true only because the code does
not declare the dependency. After #208 both sides read and write the same object store, and
a direct import of the warehouse's series codec becomes an easy mistake.

`tz_ps_local_objectstore` is not added here. It does not exist until stack position 3, and
import-linter fails on a root package it cannot find.

### The proof #208 §11 asks for, and why it needs a probe

`lint-imports` passes on the base branch with all six contracts kept. Nothing in this
pull request makes the warehouse import the port, because that is stack position 4's work
and section 2 forbids a change to the warehouse here. So `lint-imports` passes with the old
layers as well as with the new ones.

The proof therefore uses a temporary probe, which is never committed:

1. Add the import that stack position 4 will add, `from tz_ps_ports import ObjectStore`,
   to a `tz_ps_datawarehouse` module. Run `lint-imports` with the old layers. The contract
   "packages are layered" must break.
2. Apply the layers edit and run again. Every contract must be kept.
3. Delete the probe.

## 11. Tests

### `libs/tz_ps_testing`

`object_store_contract.py` holds `ObjectStoreContract`. Its name does not start with
`Test`, so pytest collects nothing where it is defined. An adapter's suite subclasses it
and overrides one `object_store` fixture. Stack position 3 does that.

`in_memory_object_store.py` holds `InMemoryObjectStore`. Stack positions 4 to 7 test
against it, so neither the warehouse nor the solver needs `tz_ps_local_objectstore`, even in its
own suite.

The suite gains two cases for this revision:

- **DuckDB reads a parquet object written through the store.** `COPY` into the store, then
  `read_parquet` back out, both through `ObjectStoreFileSystem`. This is the case that
  would have caught the sequential-stream fault at adapter time rather than at solve time.
- **A key is addressed on the store and not on a per-object type.** Two reads of two keys
  through one store answer two different objects.

### `libs/tz_ps_ports/tests`

`test_solve_boundary.py` walks the type annotations of every type on the solve boundary and
fails if `NetworkModel` or `Parameter` appears. `SolverDependencies` is in that set, because
it crosses at creation rather than per call. `SolverFactory` cannot stand in for it: a
`Callable` alias answers no type hints, so a walk over it finds nothing and passes for free.
The last test puts a `NetworkModel` back and checks the walk finds it, so the other tests
cannot pass by finding nothing.

`test_network_handover.py` covers that a handover gives out no key, that its four streams
reach the two objects its keys name, and that `as_record` then `from_record` answers a
handover reaching the same two objects. One case pickles a `NetworkHandoverRecord` and
reads it back, because that is what a checkpoint does to it, and a record that stops
surviving that round trip breaks recovery rather than any test near it.

### What fails after this change, and is meant to

`tz_ps_runner/handover.py`, `tz_ps_solver_pypsa/statics.py` and
`backend/tests/steps/framework_vocabulary.py` all build the old `SeriesDestination`. Stack
positions 6, 7 and 8 correct them. The stack merges in one operation, so `main` never holds
this state.

The work is complete when all of these pass:

- `uv run --directory libs/tz_ps_ports pytest`
- `uv run --directory libs/tz_ps_testing pytest`
- `uv run mypy libs/tz_ps_ports libs/tz_ps_testing`
- `make lint-imports`

## 12. What this design does not do

**It does not move git to S3.** Every git operation in `_git.py` is a subprocess against a
local directory, and git needs real files, locking and atomic rename. An object store
offers keyed bytes and none of those. The seam for choosing a storage backend is the
`NetworkWarehouse` Protocol, which already has two adapters behind it and a
`StorageConfig.warehouse_kind` that selects one. An S3 warehouse is a third adapter there,
and it would not use git at all.

**It does not make the warehouse safe for two writers through an object store.** The git
adapter settles a concurrent write with a compare-and-swap on refs and a lock file per
record, and both work because two writers share one local disk. A wrapper that stages a
repository locally and uploads it on exit turns both into decorations: two writers each
pass their own check against their own copy, and the second upload overwrites the first
without raising. This backend expects concurrent writers. The deployment this design serves
has a single writer, so nothing here depends on solving it.

## 13. What the revision of 2026-09-13 replaced

- **`ObjectStore` addressed exactly one object, and `ObjectStoreFactory` turned a key into
  one.** Section 4 replaces both with one store that takes a key.
- **A handover was a pair of types, `NetworkHandoverStores` and `NetworkHandoverKeys`,
  and a caller held keys.** Section 7 replaces them with one `NetworkHandover` that holds
  its keys privately.
- **A handover could hold a short series inside its document.** Section 7 fixes the format
  at JSON plus parquet, always.
- **The draft said DuckDB "does not read a Python file object", and offered fsspec as one
  of two routes.** That reads as a limitation with a workaround. Section 6 measures it: the
  fsspec route is the normal route, in both directions, and nothing is staged. The draft's
  wording is what produced a later argument for handing out a `Path` instead of a stream,
  and that argument was wrong.
- **The handover crossed a checkpoint as two keys a caller held.** Section 7 replaces
  that with an opaque `NetworkHandoverRecord` that only `NetworkHandover` creates and
  reads, so the runner carries a token rather than an address.
- **A stream was a `BinaryIO`.** Section 5 replaces it with `SeekableBinaryStream`,
  because `BinaryIO` promises nothing about seeking.
- **One stream Protocol became two**, which was the largest shape change the
  implementation made to this design. A read answers `SeekableBinaryStream` and a write
  answers `WritableBinaryStream`. Section 5 says why one type cannot serve both, and why
  the write type requires no seeking.
