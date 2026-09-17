# The handover codec and the JSON adapter

Date: 2026-09-14
Issue: [#214](https://github.com/transition-zero/tz-ps-composer/issues/214)
Parent: [#208](https://github.com/transition-zero/tz-ps-composer/issues/208), stack position 4 of 8

## 1. The problem

`tz_ps_datawarehouse` moves a solve's numbers through the local filesystem. Three facts
show it:

- `NetworkWarehouse.update` takes a full `NetworkModel`. A year of hourly values is about
  110 million Python objects, and the runner builds every one of them.
- `update` also takes a `SeriesHandover`, which holds one `pathlib.Path`. That path has no
  meaning on a second machine.
- The warehouse writes no input handover at all. The runner reads a whole version with
  `get_version` and gives the model to the solver.

Stack positions 1 to 3 built the parts that correct this. This part moves the warehouse
onto them, for the JSON adapter. The git adapter follows at stack position 5.

## 2. Scope

This design changes `tz_ps_datawarehouse`, and it adds `tz-ps-ports` and
`tz-ps-duckdb-filesystem` to that distribution's dependencies.

It also makes two small additions below the warehouse. Section 4 gives the reason for
each one, because #214 asked for a change to the warehouse alone:

- `tz_ps_duckdb_filesystem` gets `HandoverFileSystem`, so DuckDB can read and write a
  handover's two objects.
- `tz_ps_models` gets `list_output_parameters`, beside `document_without_results`.
- `tz_ps_ports` gets `NetworkHandover.discard`. Decision 4 gives the reason: a caller whose
  write raises must take the objects back out, and it holds no key to do it with.

The git adapter, the runner, the solver and the composer do not change here. Their tests
fail after this change, and #214 says that this is correct.

## 3. What positions 1 to 3 give this part

| Piece | Where | What this part does with it |
| --- | --- | --- |
| `ObjectKey` | `tz_ps_models` | Addresses each handover object. |
| `document_without_results` | `tz_ps_models` | Drops the parent version's outputs. |
| `ObjectStore` | `tz_ps_ports` | Reads and writes each handover object. |
| `NetworkHandover` | `tz_ps_ports` | The pair of objects that one solve reads or writes. |
| `ObjectStoreFileSystem` | `tz_ps_duckdb_filesystem` | The pattern that `HandoverFileSystem` follows. |
| `InMemoryObjectStore` | `tz_ps_testing` | The store that every test here uses. |

## 4. Decisions

Each decision below is a choice of convention. The repository records such a choice, so
that nobody decides it again. Each one goes into the `Conventions` section of
`backend/CLAUDE.md` with this work.

**The user did not choose these. The prompt for this work said to continue without
questions, so each decision states the option that this design rejected. A reviewer can
reverse any of them.**

### Decision 1: a run authors a version through `add_run_version`, not through `update`

`NetworkWarehouse` gets `add_run_version(output: SolveOutput) -> VersionInfo`. The
`authored_by` and `series` arguments leave `update`, and `update` serves a person alone.

`SolveOutput` carries the network key, the parent version, the `RunAttempt` that authored
the version, and the live output `NetworkHandover`. It carries no `NetworkModel`.

**Rejected: one `update` that takes an optional model.** Pull request #237 merged
`add_run_version` into `update`, and the reason it gave was that both paths took a
`NetworkModel`. That reason stops holding here. A person's save carries a model, and a
run's publish carries two object keys. One method serving both would take a model that
is `None` for one caller and required for the other, which is the shape #237 removed.

### Decision 2: the warehouse writes an input handover through `write_handover`

```python
def write_handover(
    self, key: NetworkKey, handover: NetworkHandover, *, version_id: VersionId
) -> None: ...
```

It reads one stored version and writes that version's two handover objects. It answers
nothing, because a command answers nothing and the caller already holds the version.

The caller gives the handover. The warehouse never builds a key, so the warehouse and the
solver cannot disagree about where the objects sit. `key` and `version_id` name the
version the same way `get_version` already names one.

**Rejected: the warehouse builds the handover from a key prefix.** The runner owns where
a handover sits, because the location comes from the job id and the attempt number
(#208 §4). A warehouse that joined a prefix would hold that rule a second time.

### Decision 3: DuckDB reaches a handover by two fixed names, and no key leaves it

DuckDB names an object by URL, and an `objectstore://` URL holds a key. A handover holds
its keys privately and gives out neither, so that route is closed to it.

`tz_ps_duckdb_filesystem` gets a second filesystem, bound to one handover and serving
exactly two names:

```python
class HandoverFileSystem(AbstractFileSystem):
    protocol = "handover"

    def __init__(self, handover: NetworkHandover, **settings: Any) -> None: ...
```

`handover://topology` and `handover://series` are the only two paths it answers. Each one
resolves to the matching `open_..._for_read` or `open_..._for_write` of the handover. The
warehouse registers one on its connection and names the object by that fixed path, so it
holds no key and no store.

`tz_ps_ports` needs no new way to address an object. The one member it does gain,
`discard`, is decision 4's, and it exposes nothing. `test_a_handover_gives_out_no_key`
keeps asserting the whole public surface.

**Rejected: the handover gives out the store and the key as one address.** It works, and
it is what the first draft of this design chose. It also deletes the guarantee that
position 2 built the type for, and a guarantee nobody asserts is one that quietly stops
holding.

**Rejected: the warehouse holds its own `ObjectStore` and reads the keys from
`as_record()`.** The handover's store and the warehouse's store could then differ, and a
read would go to the wrong place with no error.

### Decision 4: the parquet copy goes through DuckDB, and nothing is staged

Both directions register a `HandoverFileSystem` on the DuckDB connection and name the
object by its fixed path:

- The input handover: `COPY (...) TO 'handover://series' (FORMAT PARQUET)`.
- The output handover: `read_parquet('handover://series')` inside the statement that
  writes the version's own partitions.

**Rejected: a stream copy to a local file, then a read from that file.** It writes every
byte twice and it needs scratch space the size of the handover. #208 §9 decision 6 already
chose DuckDB for the solver's side of the same file.

**A write through this filesystem commits when the stream closes**, whether or not the
work succeeded. So `write_handover` discards both objects when it raises.
`backend/CLAUDE.md` already records the rule, and this is the first caller that must hold
it.

That needs `NetworkHandover.discard`, which this part adds to `tz_ps_ports`. A handover
gives out no key, so its holder cannot discard one; the call has to sit on the handover.
`test_a_write_that_raises_leaves_no_object_behind` fails without it.

### Decision 5: the version's own storage stays on local disk

`SeriesDataset` keeps its `location: Path`. The object store is the wire between the
warehouse and the solver, and it is not where a stored version lives. The git adapter
stores its parquet as blobs in a commit, and a version's partitions sit under the
warehouse root.

### Decision 6: the merge of a parent and a solve is the warehouse's rule

`apply_results` (`tz_ps_runner/fold.py:18-49`) cannot move as it stands. It takes a
`NetworkModel` and a `RunResult`, and the warehouse holds neither. Its document-level
equivalent is `build_authored_document(parent, solved)`, in a new warehouse module
`adapters/outbound/_authored_document.py`.

It answers a new document, from two documents:

| Field | Comes from |
| --- | --- |
| `parameters` | the parent's parameters with the outputs dropped, plus the solved document's output parameters |
| `metadata` | the solved document |
| `status` | the solved document |
| `timesteps` | the parent, or the solved document when the parent declares none |
| everything else | the parent |

**Rejected: `tz_ps_models` holds it, beside `document_without_results`.** `tz_ps_models`
owns what a network document is, and what counts as an output. How a *version* is authored
from a parent and a handover is the warehouse's rule, and no package above the warehouse
needs it.

The one part that does belong in `tz_ps_models` is the question "which of these parameter
entries names an output". `document_without_results` already answers its complement and
keeps that rule private. This part makes the rule public as
`list_output_parameters(document) -> list[dict[str, Any]]`, beside it, rather than asking
`Framework` a second time in the warehouse. The convention already says why: keeping the
two forms of one rule in one file is what stops them drifting.

### Decision 7: a `NON_VERSIONED` run version is authored onto the stored document

`JsonNetworkWarehouse` keeps one version, so the parent that `add_run_version` reads is
whatever is stored when the publish runs. An edit that a person made while the solve ran
therefore keeps its components, and the results are written onto them.

**This is a change of behaviour, and #208 §11 says to write down why.** Before this part,
the runner carried the whole solved `NetworkModel` and the publish overwrote the record
with it, which silently destroyed that edit. Reproducing the old answer needs that carry,
and the carry is what #208 exists to delete.

The cost runs the other way. The results can now be written onto inputs they do not answer
for. Only the git adapter reads the version the run actually named, so only it pairs the
two correctly. The Protocol already says that a `NON_VERSIONED` adapter validates no
parent, so nothing here contradicts the contract.

`test_json_warehouse.py::TestAddAuthoredVersionReplacesTheOneVersion` is where the
assertion moved, from `== []` to `== ["bus_1"]`.

### Decision 8: the status of a run's version comes from the handover

#208 §6 says the output handover's document holds "network metadata, status, timesteps,
statics". So the solver writes the status, and the warehouse copies it. The warehouse
never sees an `Outcome`, so it cannot compute one.

## 5. The two paths

### Writing the input handover

```
write_handover(key, handover, version_id=...)
  read the stored document          payload_in(path), no NetworkModel built
  split_long_series(document, 0)    every series leaves the document
  write the topology                json, through open_topology_for_write()
  write the series                  COPY (inline rows UNION ALL version partitions)
                                    TO 'handover://series'
```

`split_long_series(document, 0)` does all the split this work needs.
`_is_a_series` answers `False` for a constant and for a curve, so a limit of 0 leaves the
structure, the constants and the curves in the document, and sends each series out. **No
new code splits a series** (#208 §6).

The series that the stored version already keeps as parquet never become Python objects.
They go from the version's partitions to the handover object in one statement, in the same
way `SeriesDataset.write` already copies in the other direction. Only the series that the
document held inline pass through Python, and each of those is at most
`DEFAULT_MAX_INLINE_SERIES_LENGTH` long.

### Writing the version a run authored

```
add_run_version(SolveOutput(...))
  refuse a replay                   the attempt already authored a version
  read the parent document          payload_in(path)
  document_without_results(parent)  the parent's outputs go
  read the handover topology        json, through open_topology_for_read()
  build_authored_document(...)      the merge in decision 6
  split_long_series(merged, limit)  the adapter's own inline rule applies again
  add_solved_series(split, ...)     each solved series tagged inline or parquet
  SeriesDataset.write(...)          COPY (rows UNION ALL 'handover://series')
  atomic_write(document)
```

The adapter's `max_inline_length` governs the *stored* version, exactly as it does today.
The handover's own format is fixed at JSON plus parquet, and that rule does not reach what
the warehouse commits.

## 6. What changes, file by file

| File | Change |
| --- | --- |
| `tz_ps_duckdb_filesystem/handover_filesystem.py` | new: `HandoverFileSystem` |
| `tz_ps_duckdb_filesystem/_write_through_stream.py` | new: the stream both filesystems write through |
| `tz_ps_ports/network_handover.py` | `NetworkHandover.discard` |
| `tz_ps_models/network.py` | `list_output_parameters(document)` |
| `tz_ps_datawarehouse/warehouse.py` | `SolveOutput`, `add_run_version`, `write_handover`; `authored_by` and `series` leave `update` |
| `adapters/outbound/_series_codec.py` | `SolvedHandover` and `HandoverSelection` address an object, not a directory; `_connected` registers a filesystem |
| `adapters/outbound/_handover_codec.py` | new: reads and writes a handover's two objects |
| `adapters/outbound/_authored_document.py` | new: `build_authored_document` |
| `adapters/outbound/json_network_warehouse.py` | the two new operations |
| `adapters/outbound/stored_network.py` | `dump` follows the codec |
| `adapters/outbound/_json_mirror.py` | follows `update`'s new signature |
| `adapters/outbound/git_json_network_warehouse.py` | compiles against the new port and raises `NotImplementedError` for the two new operations, which stack position 5 fills in |

## 7. Tests

### New

- `max_inline_length=0` puts each series in the parquet object, and it leaves the
  constants and the curves in the document.
- The version a run writes does not hold the outputs of the parent version.
- A second `add_run_version` for one attempt answers the first version and writes nothing.
- A failed publish leaves the handover in the object store, and a fork publishes it with
  no second solve.
- `write_handover` writes both objects, and a solve reads back every input series.
- `write_handover` discards both keys when the write raises.
- An input series that the stored version keeps as parquet reaches the handover.

Every test uses `InMemoryObjectStore` from `tz_ps_testing`, never
`tz_ps_local_objectstore`.

### Existing, which must pass with no edit to an assertion

`test_series_codec.py`, `test_json_warehouse.py`, `test_diff_after_save.py`, and the
`json` half of `test_network_warehouse_contract.py`.

The contract suite's `_handover` helper is setup, not an assertion, and it changes: it
writes a topology document and one parquet object into an in-memory store, in place of a
directory of parquet. #208 §11 gives the rule that separates the two.

### Which fails here, and is meant to

- The `git` half of `test_network_warehouse_contract.py` (`tests/conftest.py:52`,
  `ids=["json","git"]`). Stack position 5 corrects it.
- `test_json_git_interop.py`, which belongs with the git pull request.
- The runner, the solver and the composer suites, which still use the old shapes.

The work is complete when these pass:

- `uv run --directory libs/tz_ps_models pytest`
- `uv run --directory libs/tz_ps_ports pytest`
- `uv run --directory libs/tz_ps_duckdb_filesystem pytest`
- `uv run --directory libs/tz_ps_datawarehouse pytest`, less the git suites above
- `uv run mypy` over each of those four distributions
- `make lint` and `make lint-imports`
