# An object store key in tz_ps_models

Date: 2026-09-10
Issue: [#211](https://github.com/transition-zero/tz-ps-composer/issues/211)
Parent: [#208](https://github.com/transition-zero/tz-ps-composer/issues/208), stack position 1 of 8

## 1. The problem

`SolvedSeriesSet` in `tz_ps_models` holds one field, `location: Path`. That field says
which directory holds the parquet files that a solve wrote.

A `Path` is wrong for three reasons:

- The value crosses the Solver port in `tz_ps_ports`.
- The value crosses the `NetworkWarehouse` port in `tz_ps_datawarehouse`.
- The value crosses a DBOS checkpoint in `tz_ps_durable_runner`.

A workflow that recovers on a different machine reads a path with no meaning on that
machine.

Issue #208 replaces the filesystem with an object store. An object store addresses an
object by a key. This document designs the key, and the type that says where one
handover sits.

## 2. Scope

This design changes `tz_ps_models` only. It adds no dependency to that package.
`tz_ps_models` depends on pydantic alone, and it must stay that way.

`SERIES_COLUMNS` in `solved_series.py` does not change. It is the parquet contract, and
the solver and the warehouse already agree on it.

## 3. Decisions

Each decision below is a choice of convention. The repository records such a choice, so
that nobody decides it again. Both go into the `Conventions` section of
`backend/CLAUDE.md` with this work, because both are specific to the backend stack.

1. **The key is a value type, `ObjectKey`.** It is not a plain `str` and not a
   `NewType`. One place refuses a bad key, before any adapter sees the key.
2. **A `clear_results` for a stored network document lives in `tz_ps_models`.** It does
   not live in `tz_ps_datawarehouse`. This puts the work in this issue, not in stack
   position 4.

## 4. `ObjectKey`

New module `libs/tz_ps_models/src/tz_ps_models/handover.py`.

`ObjectKey` subclasses `str`. The constructor refuses a key that:

- is empty;
- starts with `/`, which makes the key absolute;
- holds a `\` character, which is the separator of the other platform;
- holds a `.` segment or a `..` segment;
- holds an empty segment, such as `a//b`;
- ends with `/`.

The class refuses a backslash. It does not change a backslash into a forward slash. A
silent change gives a key that differs by platform, and the caller never learns of it.

### Why it subclasses `str`

`ObjectKey` writes to JSON as a plain string. A DBOS checkpoint writes a value down and
reads it back, and stack position 7 puts a key through such a checkpoint. A frozen
dataclass with one field writes `{"value": "a/b"}` instead.

A subclass of `str` needs a `__get_pydantic_core_schema__` method. Without that method
pydantic refuses to build a schema for the class. The method makes pydantic validate the
text as a string, then call the constructor. A key therefore gets its check twice: once
when a caller builds it, and again when pydantic reads it back.

## 5. `HandoverNetworkLocation`

The same module holds the second type:

```python
@dataclass(frozen=True)
class HandoverNetworkLocation:
    network_document: ObjectKey
    series_table: ObjectKey
```

A handover puts one network into the object store as exactly two objects.
`HandoverNetworkLocation` says where both of them are.

- `network_document` names the JSON object. That object holds everything except the
  long series: the network structure, the constants, the metadata, the status and the
  timesteps.
- `series_table` names the parquet object. That object holds every long series in
  long-table form, with one row for each single number. The columns are the ones that
  `SERIES_COLUMNS` names.

Section 6 of #208 says that both directions of a solve use this shape. The input of a
solve and the output of a solve are each one document and one parquet file.

The name says `Handover`, because two objects is the handover form and not the general
one. A stored network in the warehouse spans one document and many parquet partitions.
A type named for a network alone would claim that wider case.

## 6. `RunResult`

`RunResult.series: SolvedSeriesSet | None` becomes:

```python
location: HandoverNetworkLocation | None = None
```

`SolvedSeriesSet` goes. The class holds one field, and after this change that field is
a key. Two types would then mean the same thing: `HandoverNetworkLocation`, and a
wrapper around one of its two halves.

The field keeps `| None` and its `None` default. Stack position 6 owns the question of
whether a solver may report no location at all.

## 7. `document_without_results`

`NetworkModel.clear_results` drops the values that the last solve produced. It works on
a live `NetworkModel`.

Stack position 4 makes the warehouse write a new version from two things: the parent
version, and what the solve produced. The parent version holds the outputs of the
previous solve, and those outputs must not go into the new version. The warehouse never
builds a `NetworkModel`, so it needs the same rule on the stored JSON document.

A new module level function goes into `network.py`, below `NetworkModel.clear_results`:

```python
def document_without_results(document: Mapping[str, Any]) -> dict[str, Any]
```

It returns a new document. It does not change the document that the caller gives it.

The function does three things:

- It drops each entry of the top level `parameters` list whose component type names the
  attribute an output.
- It sets `metadata` to an empty mapping.
- It sets `status` to `not_run`.

Those three edits are the full difference. To find them, run `clear_results` on a solved
network, then compare the JSON before it against the JSON after it.

The function asks `Framework` which attribute is an output. It uses the same path that
`NetworkModel.clear_results` uses. If the framework is not registered, the function
keeps every parameter, and it still clears the metadata and the status.
`NetworkModel.clear_results` behaves the same way.

The copy is shallow. The function shares each kept parameter entry with the input
document. A caller must not change one of those entries in place.

A stored document tags each long series with the form `parquet`, and it holds no values
for that series. The function drops such an entry in the same way as any other. The rows
of the dropped series stay in the parquet object of the parent version. Stack position 4
owns that question, because the warehouse decides which rows the new version copies.

## 8. Tests

Unit tests go in `libs/tz_ps_models/tests/`. This work adds no `.feature` file, because
it changes neither the HTTP interface nor app level behaviour.

The tests for `document_without_results` go into `tests/test_network_model.py`, below
the `TestClearResults` class. That class already builds a framework that declares one
output attribute and one input attribute, and it already builds a solved network. A
second file would copy both:

- The two paths agree. `document_without_results(dump)` equals the dump of the same
  network after `clear_results()`. This is the strongest test.
- An output parameter goes.
- An input parameter stays.
- The status becomes `not_run`.
- The metadata becomes empty.
- An unregistered framework keeps every parameter.
- The input document does not change.

A new file, `tests/test_run_result.py`:

- A `RunResult` that holds a `HandoverNetworkLocation` survives a JSON round trip. Both
  keys come back as an `ObjectKey`.
- The JSON holds the two keys as plain strings. This test protects the choice in
  section 4.

There is no test for the `ObjectKey` rules.

## 9. What fails after this change

Three packages name `SolvedSeriesSet` today:

- `tz_ps_ports/solve_steps.py`
- `tz_ps_datawarehouse/adapters/outbound/_series_codec.py`
- `tz_ps_solver_pypsa/statics.py`

They fail to typecheck after this change. Stack positions 2, 4 and 6 correct them. The
stack merges in one operation, so `main` never holds this state.

The work is complete when both of these pass:

- `uv run --directory libs/tz_ps_models pytest`
- `uv run mypy libs/tz_ps_models`
