# The object store port, and how a Solver is given one

Date: 2026-09-10
Issue: [#212](https://github.com/transition-zero/tz-ps-composer/issues/212)
Parent: [#208](https://github.com/transition-zero/tz-ps-composer/issues/208), stack position 2 of 8

## 1. The problem

`tz_ps_datawarehouse`, `tz_ps_runner` and `tz_ps_solver_pypsa` give `pathlib.Path`
values to each other. The Solver port also carries two DuckDB memory settings. A port is
an interface, and this port must know nothing about storage.

Issue #208 replaces the filesystem with an object store. This document designs the port
for that store, and the contract that a caller uses to create a solver.

## 2. Scope

This design changes `tz_ps_ports`, `tz_ps_testing` and the import contracts in
`backend/pyproject.toml`. It changes no other package.

`tz_ps_ports` keeps its single dependency on `tz-ps-models`. It gains no DuckDB and no
cloud SDK.

No adapter is written here. `LocalObjectStore` is stack position 3, in a new
distribution `tz_ps_objectstore`. The conformance suite and an in-memory fake are
written here, before that adapter exists.

## 3. Decisions

Each decision below is a choice of convention. All five go into the `Conventions`
section of `backend/CLAUDE.md` with this work.

1. **One `ObjectStore` addresses exactly one object.** No method takes a key. The store
   is built for the key it serves, and it holds that key as an attribute.
2. **An `ObjectStoreFactory` turns a key into a store.** The warehouse and the solver
   each receive a factory, and never an adapter.
3. **A read stream is seekable, and is named `open_for_read_seekable`.** The name states
   the cost at every call site.
4. **A caller creates a solver through a `SolverFactory`**, giving it an
   `ObjectStoreFactory` and a `ComputeLimits`. Nothing about the machine travels with a
   solve call.
5. **A handover has a live form and a recorded form.** `NetworkHandoverStores` holds two
   open stores and crosses the Solver port. `NetworkHandoverKeys` holds two keys and
   crosses a DBOS checkpoint.

## 4. One store, one object

```python
class ObjectStore(Protocol):
    key: ObjectKey

    def open_for_read_seekable(self) -> BinaryIO: ...
    def open_for_write(self) -> AbstractContextManager[BinaryIO]: ...
    def exists(self) -> bool: ...
    def discard(self) -> None: ...


class ObjectStoreFactory(Protocol):
    def build_store(self, key: ObjectKey) -> ObjectStore: ...
    def iterate_keys_under(self, prefix: ObjectKey) -> Iterator[ObjectKey]: ...
```

A key on its own means nothing. It means something only inside one store. A store built
for one key carries both halves of that address in one value, so a caller cannot hold
one half and guess the other.

The factory owns the namespace, so `iterate_keys_under` sits there and not on the store.
A store that serves one object cannot answer a question about a second one.

Two verbs here are new to the vocabulary in `backend/CLAUDE.md`, and this design adds
both rows. `open_` answers a stream and not the content, so `read_` would promise the
wrong thing. `iterate_` answers one key at a time, so `list_` would promise a whole
`list` and force every adapter to hold a bucket prefix in memory. `discard` takes the
row that already exists: the vocabulary reserves `delete_` for a removal that raises on
an absent thing, and rule 4 below says this one raises nothing.

### The four rules an adapter must hold

1. **A write changes the object only when the block exits without an exception.** A
   block that raises leaves the object exactly as it was. Without this rule a crashed
   solve leaves a half-written parquet object that reads as a whole one.

   This is why a write returns a context manager and a read does not. Only a write needs
   to know how the block ended. A plain stream cannot hold the rule: `with` closes a file
   object on the way out of an exception as well, so a commit on `close` would publish
   the half-written bytes.
2. **`open_for_read_seekable` raises `ObjectNotFoundError` when there is no object.**
3. **The read stream answers `seek` and `tell`.** A parquet file puts its footer at the
   end, so a reader seeks to the end first and then seeks back to each column chunk it
   wants. An adapter for a remote store may hold this rule by staging the object on
   local disk when the stream opens.
4. **`discard` on an absent object raises nothing.**

### Why the read stream is seekable

DuckDB opens a path or a URL. It does not read a Python file object. A consumer
therefore stages the object on local disk and gives DuckDB the local path, or it wraps
the store in an fsspec filesystem and gives DuckDB a URL.

I ran both routes against a 2,000,000 row parquet object. Both read every row. I then
made the read stream sequential, which is what an S3 `GetObject` body gives:

```
seekable    staging route: OK, 200,000 rows
seekable    fsspec route:  OK, 200,000 rows
sequential  staging route: OK, 200,000 rows
sequential  fsspec route:  FAILED OSError: this stream is not seekable
```

A sequential stream closes off the fsspec route for good, in the port, before any
adapter exists. A seekable stream keeps both routes open. The cost lands on a remote
adapter, which must either serve ranged requests or stage the object locally. Rule 3
says that staging is allowed, so a remote adapter is never blocked by this choice.

The name `open_for_read_seekable` puts that cost in front of every caller.

## 5. The handover, in two forms

```python
@dataclass(frozen=True)
class NetworkHandoverStores:
    network_document_store: ObjectStore
    series_table_store: ObjectStore

    @property
    def keys(self) -> NetworkHandoverKeys: ...


@dataclass(frozen=True)
class NetworkHandoverKeys:
    network_document: ObjectKey
    series_table: ObjectKey

    def build_stores(
        self, object_store_factory: ObjectStoreFactory
    ) -> NetworkHandoverStores: ...
```

A handover puts one network into the object store as two objects: a JSON document that
holds everything except the long series, and a parquet table that holds the series.
Section 6 of #208 gives that shape, and both directions of a solve use it.

Two forms are necessary, and each one is necessary for a different reason.

- `NetworkHandoverStores` crosses the Solver port. The warehouse builds one from its own
  factory and the runner passes it to the solver, so the two sides cannot address
  different stores. A live store cannot be written down.
- `NetworkHandoverKeys` crosses a DBOS checkpoint, inside `SolveAttempt`. A checkpoint
  writes its value down and reads it back, so it can only hold keys.

The property and the call above are the whole relation between the forms. A publish that runs
again after a crash reads the keys back out of the checkpoint and calls `build_stores`.

## 6. The Solver contract

```python
@dataclass(frozen=True)
class ComputeLimits:
    memory_limit_bytes: int
    spill_directory: Path


@dataclass(frozen=True)
class SolverDependencies:
    object_store_factory: ObjectStoreFactory
    limits: ComputeLimits | None = None


@dataclass(frozen=True)
class SolveRequest:
    solve_id: str
    params: Mapping[str, object]
    input_handover: NetworkHandoverStores


class Solver(Protocol):
    framework: str

    def is_provisioned(self) -> bool: ...
    def solve(self, request: SolveRequest) -> NetworkHandoverStores: ...


SolverFactory = Callable[[SolverDependencies], Solver]
```

`SeriesDestination` goes. It carried a location, a memory limit and a temporary
directory in one value, and #208 §7.1 says that a caller of `tz_ps_runner` must not need
to know the memory limit of DuckDB.

The split is by what each value is a fact about.

- `ComputeLimits` is a fact about the machine. It is the same for every solve in a
  process, so it goes in when the factory creates the solver.
- `SolveRequest` is a fact about this piece of work. It goes in with the call.

**`limits` is optional, and `None` is a working value.** A limit binds only a solve that
runs in this process, because `ComputeLimits` is a fact about this machine. A solver that
submits its work to a service does not run on this machine, so it takes `None`: the
service decides its own memory, and this process cannot enforce a number against it. A
local solver takes `None` to mean no limit and uses what the machine has.

Required would force every remote solver to receive a number it must then ignore, which
is a value that says something untrue. `backend/CLAUDE.md` already holds the rule this
follows: a collaborator is required only when no default could work.

`ComputeLimits` names no DuckDB. It names a memory budget and a spill directory, and the
solver maps them onto DuckDB settings itself. `spill_directory` is local scratch space
and not a storage address: DuckDB spills there, and a staged object lands there.
`tz_ps_datawarehouse.DuckdbLimits` is the warehouse half of the same pair, and this is
the solve half.

`SolverFactory` is a type alias and not a Protocol method, because
`FILE_LOADER_ENTRY_POINT_GROUP` and `FileLoader` already state this package's other
creation contract that way.

### What the solver returns

`solve` returns the output `NetworkHandoverStores`. The solver builds it from the
factory that the `SolverFactory` gave it, writes both objects, and hands both open
stores back.

`RunResult` is no longer the return type. Stack position 1 removed its `location` field
for the reason that applies here: `Runner.result(run_id)` also returns a `RunResult`, and
`tz_ps_http/results.py` fills `result_parameters` with one Python object for each solved
number. A type on both the read path and the solve path takes the weaker of the two
rules.

**The output keys must be a pure function of `solve_id` and the input keys.** A retried
attempt writes to the objects that the last attempt wrote, and a replayed publish reads
what the solve wrote. A uuid or a timestamp made inside the solver breaks both. This is
the rule that `HandoverSpace` holds today for a directory, moved onto the solver.

`solve_id` is in that function because the input keys alone cannot separate two solves.
`params` sits outside the input handover, so one handover can serve two requests that ask
for different things. Without `solve_id` both writes address the same two objects, the
later solve replaces the earlier result, and a replayed publish reads the wrong one. The
caller owns `solve_id`, it stays the same across every retry of one solve, and it differs
between any two solves that may write different results.

## 7. `SolveAttempt`

```python
class SolveAttempt(NamedTuple):
    outcome: Outcome
    handover: NetworkHandoverKeys | None = None
```

`solved: NetworkModel` goes, and `series: SolvedSeriesSet` goes. #208 §7.4 gives the
reason: DBOS records a step's return value, so a year of hourly input values goes into
the system database today.

#212 says this type carries "an outcome, a small number of ids, and keys". It carries no
id, and this is deliberate. `LocalSolveWorker.publish` reads the run id, the parent
version id and the network name from the run store, not from the attempt. Stack position
7 owns the publish path, and is the position that would find a missing id.

## 8. Import contracts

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
Nothing enforces that rule today. The solver sits in the layer above the warehouse, so
the layers contract permits the import, and the separation is true only because the code
does not declare the dependency. After #208 both sides read and write the same object
store, and a direct import of the warehouse's series codec becomes an easy mistake.

`tz_ps_objectstore` is not added here. It does not exist until stack position 3, and
import-linter fails on a root package it cannot find.

### The proof #208 §11 asks for, and why it needs a probe

`lint-imports` passes on the base branch with all six contracts kept. Nothing in this
pull request makes the warehouse import the port, because that is stack position 4's
work and section 2 forbids a change to the warehouse here. So `lint-imports` passes with
the old layers as well as with the new ones.

The proof therefore uses a temporary probe, which is never committed:

1. Add the import that stack position 4 will add, `from tz_ps_ports import ObjectStore`,
   to a `tz_ps_datawarehouse` module. Run `lint-imports` with the old layers. The
   contract "packages are layered" must break.
2. Apply the layers edit and run again. Every contract must be kept.
3. Delete the probe.

## 9. Tests

### `libs/tz_ps_testing`

The conformance suite and the in-memory fake go here, and neither is a test module. Both
are importable, because `--import-mode=importlib` resolves every `tests/` directory to
the bare module `tests`, so no package can import another package's tests.

- `object_store_contract.py` holds `ObjectStoreContract`. Its name does not start with
  `Test`, so pytest collects nothing where it is defined. An adapter's suite subclasses
  it and overrides one `object_store_factory` fixture. Stack position 3 does that.
- `in_memory_object_store.py` holds `InMemoryObjectStoreFactory`. Stack positions 4 to 7
  test against it, so neither the warehouse nor the solver needs `tz_ps_objectstore`,
  even in its own suite. The separation then holds by the design and not only by the
  lint rule.
- `fixtures.py` gains an `object_store_factory` fixture, so a consumer gets the fake
  without an import.

`tests/test_in_memory_object_store.py` runs the suite against the fake.

This is one deviation from #212, which says the suite fails until stack position 3. A
suite that runs against nothing is not proof that the suite works, and four later
positions depend on the fake.

### `libs/tz_ps_ports/tests`

Two new files, and both check the shape of the port rather than any behaviour.

- `test_object_store.py` covers `ObjectNotFoundError`: its message, and that it rebuilds
  from `args`, which is what the other two errors in this package already promise.
- `test_solve_boundary.py` walks the type annotations of `SolveRequest`, `SolveAttempt`,
  `SolveTask`, `Published` and `Solver.solve`, and fails if `NetworkModel` or `Parameter`
  appears in any of them. #208 §11 asks for this test in these words: "Assert on the
  signatures, not on the behaviour."

`tz_ps_ports` does not depend on `tz_ps_testing`, not even in a dev group:
`tz_ps_testing` depends on `tz_ps_runner`, which depends on `tz_ps_ports`. Its tests use
a small stub defined in the test module.

### What fails after this change, and is meant to

`tz_ps_runner/handover.py`, `tz_ps_solver_pypsa/statics.py` and
`backend/tests/steps/framework_vocabulary.py` all build the old `SeriesDestination`.
Stack positions 6, 7 and 8 correct them. The stack merges in one operation, so `main`
never holds this state.

The work is complete when all of these pass:

- `uv run --directory libs/tz_ps_ports pytest`
- `uv run --directory libs/tz_ps_testing pytest`
- `uv run mypy libs/tz_ps_ports libs/tz_ps_testing`
- `make lint-imports`
