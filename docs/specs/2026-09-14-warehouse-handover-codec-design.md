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
| `ObjectStoreFileSystem` | `tz_ps_duckdb_filesystem` | The pattern that `HandoverFileSystem` follows, and which this part deletes: it served no caller once a handover hid its keys. |
| `InMemoryObjectStore` | `tz_ps_testing` | The store that every test here uses. |

## 4. Decisions

Each decision below is a choice of convention. The repository records such a choice, so
that nobody decides it again. Each one goes into the `Conventions` section of
`backend/CLAUDE.md` with this work.

Decisions 1 and 6 are the author's, taken after review. The rest were taken without them,
because the prompt for this work said to continue without questions. Each decision states
the option it rejected, so a reviewer can reverse any of them.

### Decision 1: one `update`, which takes the content in whichever form the caller has it

```python
def update(
    self,
    key: NetworkKey,
    content: NetworkModel | NetworkHandover | None,
    title: str,
    *,
    status: NetworkStatus | None = None,
    description: str = "",
    parent_version_id: VersionId = VersionId.LATEST,
    authored_by: RunAttempt | None = None,
) -> VersionInfo: ...
```

`content` says where the new version's content comes from, in one of three forms.

| `content` | the new version holds |
|---|---|
| `NetworkModel` | this model, which replaces the parent's document |
| `NetworkHandover` | the parent, carrying the handover's outputs, with the parent's own outputs dropped |
| `None` | the parent with its outputs dropped, and nothing added |

A caller that holds a whole network gives the model. A caller whose numbers are too many
to hold gives the handover, and the warehouse reads the rest off the parent version,
because only the warehouse already holds the parent. A caller whose solve produced nothing
gives None and a status, which is how a failed attempt reaches the network.

**`key` is a parameter, and it is always the caller's.** The model a solve was handed
carries whatever names its caller held it under, so the identity has to come from the
write and not from the content. Before this the runner assigned `project_name` and `name`
onto the model just before calling the warehouse, which put a storage rule in a caller
that could silently stop being applied. `build_network_as_written` now stamps the key
inside the warehouse, and those two lines go. A handover needs the key for the same reason
and has no field to carry it.

**`status` is a parameter because a content of None carries no status of its own.** Given
with a model or a handover it wins over what that content says about itself, so a run
publishing either reports the outcome it names. Left None the status comes from the
content: the model's own field, or the handover's topology document.

**A call carrying neither content nor status asks for nothing, and raises `ValueError`.**
That is what keeps the return `VersionInfo` rather than `VersionInfo | None`. Answering
None would make every caller that can never receive it handle it, which is a worse trade
than a runtime guard on a call nobody writes.

**The preconditions live in one function, `validate_run_facts`, which both adapters call.**
Three rules: a call with neither content nor status is refused; a `NetworkHandover` may
only arrive with `authored_by`; and `authored_by` requires a named `parent_version_id`
rather than `VersionId.LATEST`, because a solve always knows the version it read and the
tip would be an edit made while it ran.

**Rejected: a method per content form** (`update`, `update_from_handover`,
`update_with_status`). It was the first shape this part took. Each method then repeats the
parent lookup, the current-version rule and the one-version-per-attempt guard, so a change
to any of those is a change in three places. A caller also picks by shape rather than by
what it is doing. The union says the same thing in the signature, where a type checker
reads it. Pull request #237 had already merged two write methods into one on the grounds
that their differences were "data, not separate verbs"; that reasoning still holds, and
only the form the content takes changed.

**Rejected: a `HandoverSave` wrapper carrying `authored_by` inside it.** It makes the
combination "a model authored by a run" unwritable, which is a real guard. It costs a type
whose only job is to bundle three values that the adapter takes apart again, and it splits
`authored_by` across two places once a model may also be authored. The guard it bought is
narrower than it looks: a run's version is safe here because the current-version rule is a
compare-and-swap on the parent the writer built on, not because of which method was
called.

**A person uploading bulk input series through a handover has no caller today.** Such a
call would pass a handover with no `authored_by`, and `validate_run_facts` refuses it. The
rule stays until that caller arrives, rather than being relaxed for a user that does not
exist. The facade for it belongs on `tz_ps_composer.Network`, which already holds the key,
the parent version and a warehouse binding.

### Decision 2: the warehouse writes an input handover through `write_handover`

```python
def write_handover(
    self, key: NetworkKey, handover: NetworkHandover, version_id: VersionId
) -> None: ...
```

It reads one stored version and writes that version's two handover objects. It answers
nothing, because a command answers nothing and the caller already holds the version.

The caller gives the handover. The warehouse never builds a key, so the warehouse and the
solver cannot disagree about where the objects sit. `key` and `version_id` name the
version the same way `get_version` already names one.

Every parameter is required and no string sits ahead of `version_id`, so this takes no
keyword-only marker either. Decision 1 says when one is earned.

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

### Decision 6: the warehouse names no solve

Nothing in `tz_ps_datawarehouse` says "solve" after this part. A handover is how bulk
numbers arrive, and who produced them is a `RunAttempt`. `HandoverReader` becomes
`HandoverReader`, which is the name the `The series nouns` table in `backend/CLAUDE.md`
already gives that type and which no code had applied; `add_handover_series` becomes
`add_handover_series`.

The warehouse still names a *run*, through `RunAttempt` and `VersionInfo.authoring_run_id`.
That is deliberate and already written down: "The run-to-version edge is held on both
sides, on purpose."

`StoredSeries`, the other name that table gives and that no code applies, stays
`SeriesDataset`. It is unrelated to this change.

### Decision 7: the merge of a parent and a solve is the warehouse's rule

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

### Decision 8: a `NON_VERSIONED` run version is authored onto the stored document

`JsonNetworkWarehouse` keeps one version, so the parent that a handover write reads is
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

### Decision 9: the split leaves an already split parameter alone, and reports it

Both new methods run `split_long_series` over a document the warehouse had already split
once. Such a document holds no values for a series it sent to parquet; it holds a
`"form": "parquet"` tag and a `length`.

So the split reads the `form` tag first. A parameter that already says `parquet` keeps
that tag and its length, produces no row, and is named in `SplitDocument.carried`.
Counting what the document holds would find nothing, retag the parameter `inline` and
leave a document claiming a length it has no numbers for.

**The `form` tag is the rule, not a `length` with no `values` beside it.** It is the field
whose one job is to record where a series lives, and `restore_long_series` already treats
it as authoritative on the way back in. Two fields jointly deciding one thing is how they
drift apart.

**The split reports the list, and no caller computes it.** A parameter that arrives saying
`parquet` is exactly one the parent holds, so the split already knows the whole set. An
adapter working it out instead would hold this same rule a second time.

### Decision 10: a version authored from a stored document copies the parent's parquet

`SplitDocument.carried` names series with no numbers anywhere in the new write. The parent
holds them, and `_write_record` writes a fresh partition directory and then discards the
parent's, so the write is the only moment they can cross.

`SeriesDataset.write` therefore takes a third source, `CarriedSelection`: the parent's
`SeriesDataset` and the names to take from it. It joins the same statement that already
copies the handover's numbers, as one more `UNION ALL BY NAME` with a `SEMI JOIN`. Parquet
to parquet, so no carried number becomes a Python object.

**The caller supplies the parent's `SeriesDataset`, and the codec never derives one.**
`JsonNetworkWarehouse` passes the directory the stored document names.
`GitJSONNetworkWarehouse` will pass an extraction from a commit, at stack position 5,
because git keeps its partitions as blobs rather than as a directory.

**The copy selects by name, and never takes the directory whole.** The parent's parquet
also holds the parent's own results, which the merge deliberately dropped. Taking
everything would restore numbers the document no longer mentions.

**A name the handover supplies is not carried.** `add_handover_series` drops it from the
carried list, and drops the parent's parameter entry for it too. Kept from both sides the
document would hold one identity twice, which saves and then fails to load, and the
version would hold twice the numbers its document claims.

### Decision 11: the status of a run's version comes from the handover

#208 §6 says the output handover's document holds "network metadata, status, timesteps,
statics". So the solver writes the status, and the warehouse copies it. The warehouse
never sees an `Outcome`, so it cannot compute one.

## 5. The two paths

### Writing the input handover

```
write_handover(key, handover, version_id=...)
  read the stored document          payload_in(path), no NetworkModel built
  split_long_series(document, 0)    every series the document still holds leaves it;
                                    one already in parquet keeps its tag and its length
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
update(key, handover, title, parent_version_id=..., authored_by=...)
  refuse a replay                   a versioned adapter only: the attempt already
                                    authored a version. The non-versioned adapter keeps
                                    no attempt record and rewrites its one version, as
                                    decision 8 says and the contract suite exempts.
  read the parent document          payload_in(path)
  document_without_results(parent)  the parent's outputs go
  read the handover topology        json, through open_topology_for_read()
  build_authored_document(...)      the merge in decision 6
  split_long_series(merged, limit)  the adapter's own inline rule applies again, and
                                    the parent's parquet series are named as carried
  add_handover_series(split, ...)   each solved series tagged inline or parquet, and
                                    a name it supplies is dropped from both sides
  SeriesDataset.write(...)          COPY (rows UNION ALL 'handover://series'
                                          UNION ALL the parent's partitions)
  atomic_write(document)            the parent's partitions are discarded after this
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
| `tz_ps_datawarehouse/warehouse.py` | `write_handover`, `validate_run_facts`, `build_network_as_written`; `update` takes a key, a content in three forms and a status, and loses `series` |
| `adapters/outbound/_series_codec.py` | `SolvedHandover` becomes `HandoverReader` and addresses an object, not a directory; `CarriedSelection`; `_connected` registers a filesystem |
| `adapters/outbound/_handover_codec.py` | new: reads and writes a handover's two objects |
| `adapters/outbound/_authored_document.py` | new: `build_authored_document` |
| `adapters/outbound/json_network_warehouse.py` | `update` in all three content forms, and `write_handover` |
| `adapters/outbound/stored_network.py` | `dump` follows the codec |
| `adapters/outbound/_json_mirror.py` | follows `update`'s new signature |
| `adapters/outbound/git_json_network_warehouse.py` | compiles against the new port and raises `NotImplementedError` for a handover, for a status and for `write_handover`, which stack position 5 fills in |

## 7. Tests

### New

- `max_inline_length=0` puts each series in the parquet object, and it leaves the
  constants and the curves in the document.
- The version a run writes does not hold the outputs of the parent version.
- A second `update` for one attempt answers the first version and writes nothing.
- A handover given with no `authored_by` is refused.
- A call carrying neither content nor status is refused.
- A failed publish leaves the handover in the object store, and a fork publishes it with
  no second solve.
- `write_handover` writes both objects, and a solve reads back every input series.
- A version that keeps a series in parquet writes a handover document that says so, and
  gives the stored length.
- A version authored from such a parent reads back with every one of the parent's numbers.
- A name the handover supplies is held once, not twice.
- No carried number becomes a Python object: the split produces no row for one.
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
