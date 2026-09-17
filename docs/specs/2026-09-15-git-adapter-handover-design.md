# The git adapter writes and reads a handover

Date: 2026-09-15
Issue: [#215](https://github.com/transition-zero/tz-ps-composer/issues/215)
Parent: [#208](https://github.com/transition-zero/tz-ps-composer/issues/208), stack position 5 of 8

## 1. The problem

Stack position 4 moved `tz_ps_datawarehouse` onto the handover. It did that for the JSON
adapter alone. `GitJSONNetworkWarehouse` raises `NotImplementedError` in two places:

- `update` for a content that is a `NetworkHandover` or None, where the numbers arrive
  through the object store or where there are none at all;
- `write_handover`, which puts one stored version into a handover, as the input a solve
  reads.

This part fills both in. 22 tests fail from stack position 4 until it does.

This is the default backend. `StorageConfig.warehouse_kind` defaults to
`WarehouseKind.GIT` (`config.py:40`), so this part decides what production does.

## 2. Scope

This design changes `tz_ps_datawarehouse` and nothing else. Inside it, the changes are the
git adapter, the git plumbing module it calls, and the mirror it publishes through.

The runner, the solver and the composer still use the old shapes. Their tests fail, and
#215 says that this is correct. Stack positions 6 to 8 correct them.

**One thing #215 put out of scope, and the author put back.** #215 says to leave
`_publish_the_current_version` alone and make its correction a separate issue. It called the
method "the read path"; it is a write that reached for a read method. It built a whole
`NetworkModel` to produce a document the commit already held, which decision 2 makes
unnecessary. Section 4 gives the measurement and the correction.

## 3. What this part is given

Stack position 4 left three pieces that this part uses without changing them.

| Piece | Where | What this part does with it |
| --- | --- | --- |
| `build_authored_document` | `_authored_document.py` | Merges the parent version and the solved document. |
| `_handover_codec.write_both_objects` | `_handover_codec.py` | Writes a handover's two objects from a document and a `SeriesDataset`. |
| `HandoverReader`, `add_handover_series` | `_series_codec.py` | Reads a handover's parquet, and appends what it holds to a document. |

It also left two rules that this part must hold.

**The split reads the `form` tag before it counts anything.** A stored document holds no
values for a series it sent to parquet. `SplitDocument.carried` names each such series, and
the new version must copy its numbers from the version the document came from.

**The caller supplies the parent's `SeriesDataset`; the codec never derives one.** That
rule exists for this part. Git keeps a version's parquet as blobs in a commit, not as a
directory, so only the adapter knows how to reach them.

## 4. Decisions

Each decision below is a choice of convention. The user took each one. Each goes into the
`Conventions` section of `backend/CLAUDE.md` with this work.

### Decision 1: the adapter unpacks a commit, and `_git.py` stays git plumbing

DuckDB writes the handover's parquet object, and it reads only ordinary files. A version's
parquet lives in git's object database, and a handover holds one parquet object while a
commit holds many parquet blobs. So something must write the blobs out as files, then read
many and write one.

`_git.series_extracted_to` already writes them out. Git writes each blob straight to a
file, through `run_git_into`, so no blob's bytes become a Python object.

**The adapter opens the temporary directory, and calls the two steps in order.**
`series_extracted_to` does not change. `_git.py` gains no knowledge of a handover.

```python
with TemporaryDirectory() as scratch:
    stored = _git.series_extracted_to(self._root, commit_sha, Path(scratch), self._limits)
    write_both_objects(handover, document, stored, self._limits)
```

The adapter needs the same unpacking for a handover write, which copies the parent
version's input series into the new commit. One helper, called from one place, used twice.

**Rejected: `series_extracted_to` takes the handover and does both halves.** `_git.py`
would then import `_handover_codec`, and the module's own rule is that it holds git
plumbing and nothing above it.

**Rejected: materialise the version with `git checkout`.** `HEAD` is an unborn branch and
every ref sits under `refs/tz-ps-warehouse/`, one `current` per network. No commit holds
more than one network, and each commit puts its files at the top of its tree, so two
checkouts would overwrite each other. A checkout would also write git's index, which no
write touches today. This is a different storage design, not a change to this part.

### Decision 2: the mirror takes a document, so no write builds a model for it

The git adapter keeps one ordinary copy of each network's current version, in the layout
the `NON_VERSIONED` adapters read. `NetworkMirror.put` writes it, and it took a
`NetworkModel`. A handover write that names no run becomes the current version, so it must
publish the mirror, and it holds a document and no model.

**`NetworkMirror.put` takes the document, and the two sources the numbers come from:**

```python
def put(
    self,
    key: NetworkKey,
    document: dict[str, Any],
    *,
    created_at: datetime,
    handover: HandoverReader | None = None,
    carried_from: SeriesDataset | None = None,
) -> int: ...
```

This costs nothing on the path that already held a model. `_insert` dumped the model to a
document one call later, in `StoredNetwork.dump`, so the dump happens exactly as often as
before. The three trailing parameters match `dump_document`, which the mirror now calls
through `JsonNetworkWarehouse._write_document`.

**The mirror repair stops building a model too.** `_publish_the_current_version` called
`get_version`, which restores every parquet row into a Python float and validates the whole
model, only for the next line to dump it back to a document. Measured on one network of ten
generators over 8,760 hours, that peaked at 31.0 MB of Python objects. It runs from
`_reconcile_a_missing_mirror`, once per record needing repair, at construction: zero records
when the mirror is in step, and every record in a root written before the mirror existed.

It needs neither the model nor `get_version`. The commit sha comes from `_commit_for`, the
document from `_document_at`, and the numbers from `series_extracted_to` into
`carried_from`:

```python
commit_sha = self._commit_for(key, None)
with TemporaryDirectory() as scratch:
    mtime_ns = self._mirror.put(
        key,
        self._document_at(name, commit_sha),
        created_at=_git.root_commit_date(self._root, commit_sha),
        carried_from=_git.series_extracted_to(
            self._root, commit_sha, Path(scratch), self._limits
        ),
    )
```

The two inline limits cannot disagree in a way that loses a number. `GitJSONNetworkWarehouse`
gives the mirror its own `max_inline_length`, so the markers git wrote and the rule the mirror
applies are the same value. A root written under a different setting stores a short series as
parquet, or a long one inline, and reads back whole either way.

**Rejected: a second method beside `put`.** Two methods that write one thing from two
shapes is the duplication the naming rules forbid, and the person path would be the only
caller of the old one after this change.

**Rejected: build a `NetworkModel` from the merged document, for the mirror alone.** It is
three lines and it makes a Python object of every number in the network, on a write path.
That is the cost #208 exists to remove.

**Rejected: refuse a handover write that names no run.** The contract in `warehouse.py`
says every adapter accepts one.

### Decision 3: `_Save` carries a document and never a model

`_Save` is the git adapter's private bundle of what one commit needs. Two steps read its
content, and neither wants a model:

- `_tree_for` needs the content as a document, and called `model_dump(mode="json")` to get
  one;
- `_commit_network` needs the status as a string, and read `network.status.value`.

**`_Save.document` replaces `_Save.network`.** The status comes from `document["status"]`,
which every network document holds: `NetworkModel.status` has a default, and
`build_authored_document` copies the solved document's status. The person path converts at
its call site, one step earlier than before.

`_Save` also gains `carried_from: SeriesDataset | None`, the parent version's parquet.

**Rejected: `_Save` carries both forms.** Every reader would then ask which one it got, and
the two forms would have to be kept in agreement.

**The stored bytes do not change**, and `TestAVersionIsStoredDeterministically` is what
proves it. It saves one network twice, assembled in two orders, and compares the blob git
wrote.

### Decision 4: `CarriedSelection.of` builds the selection, beside `HandoverReader.of`

Two writers now pair a `SplitDocument` with the parent's parquet: `stored_network._carried`
for the JSON adapter, and `_git.write_network_tree` for the git adapter. The rule is one
line and it answers `None` twice, so it moves onto the type, in the shape
`HandoverReader.of` already uses:

```python
@classmethod
def of(
    cls, dataset: SeriesDataset | None, identities: Sequence[SeriesIdentity]
) -> CarriedSelection | None: ...
```

`stored_network._carried` goes, and both writers call this.

## 5. The two paths

### Writing the input handover

```
write_handover(key, handover, version_id)
  resolve the commit                _commit_for, so an unknown key or version raises
  read the stored document          _document_at, no NetworkModel built
  unpack the commit's parquet       series_extracted_to, into a temporary directory
  write the handover                _handover_codec.write_both_objects
  discard both objects on a raise   the write commits when its stream closes
```

`VersionId.LATEST` names the current version, which is what `_commit_for(key, None)`
resolves.

The numbers go from git's blobs to files, then from those files into the handover's
parquet object, in one `COPY`. None of them becomes a Python object. Only a series that
the stored document held inline passes through Python, and each of those is at most
`DEFAULT_MAX_INLINE_SERIES_LENGTH` long.

### Writing a version from an output handover

```
update(key, handover, title, parent_version_id=..., authored_by=...)
  validate_run_facts                a run must name the version it read
  resolve the parent and the tip    the tip guard moves from the version the run read
  refuse a replay                   the attempt already authored a version
  read the parent document          _document_at at the parent commit
  read the handover topology        read_topology
  build_authored_document           the parent without its outputs, plus the solve's
  unpack the parent's parquet       series_extracted_to, into a temporary directory
  _write_version                    the commit, the refs, and the mirror when current moves
```

The two guarantees do not change. An attempt that already wrote a version writes nothing
and returns that version, through the attempt ref. A run's version leaves the current
version where it was.

The temporary directory stays open across the whole of `_write_version`, because both the
commit tree and the mirror read the parent's parquet from it.

### Where the numbers of a new version come from

Three sources meet in `SeriesDataset.write`, and the git adapter reaches all three:

| Source | Holds | Reached by |
| --- | --- | --- |
| the rows this split took out | a series the merged document held inline and that is now too long | `SplitDocument.rows` |
| the handover's parquet | the series the solve produced | `HandoverSelection` |
| the parent version's parquet | the input series the parent kept in parquet | `CarriedSelection`, over the unpacked directory |

## 6. What changes, file by file

| File | Change |
| --- | --- |
| `adapters/outbound/git_json_network_warehouse.py` | `_Save` carries a document and the parent's parquet; the two handover methods; the mirror repair stops building a model; `_AWAITS_THE_GIT_HANDOVER` goes |
| `adapters/outbound/_git.py` | `write_network_tree` takes the parent's parquet |
| `adapters/outbound/_json_mirror.py` | `NetworkMirror.put` takes a document |
| `adapters/outbound/_series_codec.py` | `CarriedSelection.of` |
| `adapters/outbound/stored_network.py` | `_carried` goes, replaced by `CarriedSelection.of` |
| `backend/CLAUDE.md` | the four decisions above |

## 7. Tests

### New

- `write_handover` on git writes both objects, and every input number of the version
  reaches the handover's parquet, whether the version kept the series inline or in parquet.
- No partition becomes a Python object: `read_blob_at_path` is never called for a path
  under the series directory, and the write still succeeds.
- `write_handover` names a version, so an older version's numbers reach the handover and
  the current version's do not.
- `write_handover` discards both objects when the write raises.
- A version authored from a handover keeps the parent version's input series.
- The mirror repair decodes no partition, asserted by refusing `SeriesDataset.read`.
- A handover write that names no run becomes the current version and publishes the mirror.
- A handover write that names a run publishes no mirror, which
  `test_json_git_interop.py` already asserts and which this keeps.

### Existing, which must pass with no edit to an assertion

`test_git_json_warehouse.py`, `test_git_migration.py`, `test_json_git_interop.py`,
`test_concurrent_writes.py`, `test_git_helpers.py`, `test_git_logging.py`, and the `git`
half of `test_network_warehouse_contract.py`.

Several of them call `update(model, title, authored_by=...)`, whose signature moved. That
call is setup and it becomes `update(key, handover, title, parent_version_id=...,
authored_by=...)`. #208 §11 gives the rule that separates a setup change from a behaviour
change: if an assertion must change, the behaviour changed, so stop and write down why.

**One assertion does change, and this is why.** A run's version now takes the current
version when the current version is still the one the run read, whatever the outcome of
the solve. The earlier rule carried a second condition, that the status be `SUCCEEDED`.
With it gone, a failed run that nobody overtook becomes the current version, so a plain
read answers the failure. Earlier results stay reachable, because `Project.get_results`
searches for the most recent version holding a successful solve rather than reading the
current one.

### Which fails here, and is meant to

The runner, the solver and the composer suites. `test_import_isolation.py` fails with them,
because it imports `tz_ps_runner` in a subprocess.

The work is complete when these pass:

- `uv run pytest libs/tz_ps_datawarehouse/tests`, less `test_import_isolation.py`
- `uv run mypy` over `tz_ps_datawarehouse`
- `make lint` and `make lint-imports`
