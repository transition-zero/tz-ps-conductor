# An object store key in tz_ps_models

Date: 2026-09-10
Issue: [#211](https://github.com/transition-zero/tz-ps-composer/issues/211)
Parent: [#208](https://github.com/transition-zero/tz-ps-composer/issues/208), stack position 1 of 8

## 1. The problem

`SeriesHandover` in `tz_ps_models` holds one field, `location: Path`. That field says
which directory holds the parquet files that a solve wrote.

A `Path` is wrong for three reasons:

- The value crosses the Solver port in `tz_ps_ports`.
- The value crosses the `NetworkWarehouse` port in `tz_ps_datawarehouse`.
- The value crosses a DBOS checkpoint in `tz_ps_durable_runner`.

A workflow that recovers on a different machine reads a path with no meaning on that
machine.

Issue #208 replaces the filesystem with an object store. An object store addresses an
object by a key. This document designs that key.

## 2. Scope

This design changes `tz_ps_models`, and adds no dependency to that package.
`tz_ps_models` depends on pydantic alone, and it must stay that way.

It also changes three lines of `tz_ps_composer`. `Network.set_parameter` edits a
component the network already holds, so the model cannot see the edit, and section 7
explains why that route needs a declared drop. No other package changes.

`SERIES_COLUMNS` in `series_handover.py` does not change. It is the parquet contract, and
the solver and the warehouse already agree on it.

## 3. Decisions

Each decision below is a choice of convention. The repository records such a choice, so
that nobody decides it again. All three go into the `Conventions` section of
`backend/CLAUDE.md` with this work, because all three are specific to the backend stack.

1. **The key is a value type, `ObjectKey`.** It is not a plain `str` and not a
   `NewType`. One place refuses a bad key, before any adapter sees the key.
2. **`ObjectKey` stays in `tz_ps_models`, and `tz_ps_models` never uses it.** This is
   the position that `SERIES_COLUMNS` already holds. `tz_ps_models` is where two
   packages above it record what they agree on.
3. **A `clear_results` for a stored network document lives in `tz_ps_models`.** It does
   not live in `tz_ps_datawarehouse`. This puts the work in this issue, not in stack
   position 4.

## 4. `ObjectKey`

New module `libs/tz_ps_models/src/tz_ps_models/object_key.py`.

`ObjectKey` subclasses `str`. The constructor raises `InvalidObjectKeyError`, which
`tz_ps_models.errors` declares under `ModelsError`, for a key that:

- is empty;
- starts with `/`, which makes the key absolute;
- holds a `\` character, which is the separator of the other platform;
- holds a `:` character, which names a Windows drive;
- holds a `.` segment or a `..` segment;
- holds an empty segment, such as `a//b`;
- ends with `/`.

The class refuses a backslash. It does not change a backslash into a forward slash. A
silent change gives a key that differs by platform, and the caller never learns of it.

`C:/handover/network.json` starts with no `/` and holds no `\`, and Windows still reads
it as absolute. `C:handover/network.json` is not absolute on Windows; it is relative to
whatever directory drive `C:` is currently on. A join discards the store root either way,
because `PureWindowsPath("D:/store/root").joinpath("C:", "rest")` gives `C:rest`, so one
drive segment is enough. Every key this system builds comes from a `uuid4().hex` job id,
an attempt number and a fixed file name, so none holds a colon.

### Why it subclasses `str`

`ObjectKey` writes to JSON as a plain string. A DBOS checkpoint writes a value down and
reads it back, and stack position 7 puts a key through such a checkpoint. A frozen
dataclass with one field writes `{"value": "a/b"}` instead.

A subclass of `str` needs a `__get_pydantic_core_schema__` method. Without that method
pydantic refuses to build a schema for the class. The method makes pydantic validate the
text as a string, then call the constructor. A key therefore gets its check twice: once
when a caller builds it, and again when pydantic reads it back.

## 5. Where the handover pair lives, and why it is not here

A handover puts one network into the object store as exactly two objects: a JSON
document that holds everything except the long series, and a parquet table that holds
the series. Section 6 of #208 says that both directions of a solve use this shape.

An earlier draft of this design put a `HandoverNetworkLocation` here, holding the two
keys. Stack position 2 replaced it with one `NetworkHandover`, which holds a single
`ObjectStore` and both keys privately, so no caller names a key at all. `ObjectStore` is
a Protocol in `tz_ps_ports`, and the layers contract puts `tz_ps_ports` above
`tz_ps_models`, so `tz_ps_models` can never name that type. The handover therefore lives
in `tz_ps_ports`, and section 7 of the object store port design gives its shape.

`ObjectKey` stays here, and decision 2 in section 3 says why.

## 6. `RunResult` and `SeriesHandover`

`RunResult.series: SeriesHandover | None` stays here, and `SeriesHandover` stays with
it. Both go in a later part of the stack, and section 9 says when.

`SeriesHandover` must go in the end. The class holds one field, and after #208 that
field is neither a path nor a key: the solver hands back two open object stores.

`RunResult` then has one job again. It is the read path type. `Runner.result(run_id)`
returns it, and `tz_ps_http/results.py` reads every solved number out of
`result_parameters` to build the response body. Section 10 of #208 leaves that path as
it is.

That single job is the point. `RunResult` may hold one Python object for each number,
because the read path is allowed to. The solve boundary is the boundary that #208 exists
to make small. A type that sits on both boundaries takes the weaker of the two rules, so
this type must sit on one.

This part does not do that removal, because eight files still name `SeriesHandover`.
This part therefore adds `ObjectKey` and `document_without_results` and removes nothing,
which keeps every package in the backend able to import.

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

- It drops each output-named key from a component's own body inside `components`.

Those four edits are the full difference. To find them, run `clear_results` on a solved
network, then compare the JSON before it against the JSON after it.

The function asks `Framework` which attribute is an output. It uses the same path that
`NetworkModel.clear_results` uses. If the framework is not registered, the function
keeps every parameter, and it still clears the metadata and the status.
`NetworkModel.clear_results` behaves the same way.

`NetworkModel.clear_results` returns early when the status reads `not_run` and the
metadata is empty. That early return keeps the cost of an edit constant: without it each
of N edits walks N components. An output that arrives by any other route survives the
early return, and the two paths then disagree. Every route therefore drops an arriving
output itself:

- `NetworkModel.add_or_replace` drops the outputs of the component it attaches.
- `NetworkModel.set_components` drops the outputs of the components it installs. It calls
  the drop directly rather than through `clear_results`, because the components are new
  and the walk has to happen whatever the status says.
- `NetworkModel._model_validator` drops every output when the document it reads says the
  status is `not_run` and holds no metadata.
- `NetworkModel.clear_results_including` drops the outputs of one component, for a caller
  that edits a held component in place and so changes nothing the status can report.

The third is the only place where a document loses data on a read. The document
contradicts itself, because it reports that no solve ran and carries a solve's numbers,
and `document_without_results` drops those numbers as well.

A component keeps a value in one of two places, and both paths cover both. A parameter
goes through `set_parameter`, and `remove_series` takes it out again. An extra goes
through plain attribute assignment, and only `delattr` takes it out. In a stored document
the two places are the top level `parameters` list and the component's own body inside
`components`, so `document_without_results` filters both. `ComponentModel`
sets `extra="allow"` and a generated class sets `extra="forbid"`, so a generic component
standing in for a known type is the only one that can hold an output as an extra.
`tz_ps_pypsa/statics.py` builds such a component when a row fails registry validation.

The fourth route exists because a series on an output is already refused and a constant
on an output is not. `ComponentType.series_fields` holds the input attributes only, so a
per-timestep series cannot reach an output. That check reads the value's shape, and a
single number has the wrong shape to trigger it, so an output written as a constant
reaches the component. `tz_ps_composer.Network.set_parameter` is the one caller that
writes a parameter onto a component the network already holds.

`tz_ps_models` exports `document_without_results`, and the function reads raw JSON that
no pydantic model has seen. It therefore holds the boundary itself, and raises
`MalformedParameterError` twice: for a `parameters` field that is neither absent, a list
nor a tuple, and for an entry of that field that is not a mapping. An absent field reads
as no parameters, because a network that never held one is ordinary.
`NetworkModel._restore_parameters` holds the same boundary for a document a model does
read, and the two must agree. An absent field is not an explicit `null`: the first is a
network that never held a parameter, and the second is a malformed document, so the check
reads key presence rather than the value.

Without those checks a scalar entry reaches `_names_an_output` and raises
`AttributeError`, and a scalar field raises `TypeError` from the loop. Neither names the
real problem.

The copy is shallow for a parameter and not for a component. The function shares each
kept parameter entry with the input document, so a caller must not change one of those
entries in place. It builds a new mapping for each component whose type the framework
declares, because removing a key from the caller's own mapping would change the document
it was given.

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
- The two paths agree for a document that says it never ran and carries an output.
- A parameter entry that is not a mapping is refused.
- An output the component body holds as a plain key goes.
- The two paths agree for each of the three ways a component can carry a value: a series,
  a constant and an extra. One test case per representation, rather than one per case a
  reviewer happened to raise. Five rounds of review each found one more, so the test is
  written to fail rather than to let the next one reach a reviewer.

Three tests go into `TestClearResults`, because the rule they hold is the arrival's:

- `add_or_replace` drops the outputs of the component it attaches.
- `set_components` drops the outputs of the components it installs.
- A read of a document that says it never ran drops the outputs the document carries.
- `clear_results_including` drops an output that a caller set in place as a constant.
- `clear_results_including` drops an output that a generic component holds as an extra.
- An input that a generic component holds as an extra stays.
- A `parameters` field that is not a list is refused, and an absent one reads as empty.

One test goes into `backend/tests/test_network.py`, because the route it holds is the
composer's: `Network.set_parameter` leaves no output on a network that never solved.

A new file, `tests/test_object_key.py`, covers the key itself. Nothing else in
`tz_ps_models` holds an `ObjectKey`, so these tests are the only cover for its rules:

- A key is the text that it was built from.
- Each of the seven refusal rules in section 4 raises.
- A pydantic model reads a key back as an `ObjectKey` and not as a `str`. This test
  protects `__get_pydantic_core_schema__`, which is easy to delete as dead code.
- A pydantic model refuses an unusable key.
- A key is written to JSON as a plain string.

## 9. What this part leaves for a later part

Nothing fails after this change. This part adds two things and removes none, so every
package still imports and every test still passes.

`SeriesHandover` stays until no file names it. Eight files name it today, in four
packages:

- `tz_ps_ports/solve_steps.py`, which stack position 2 changes
- `tz_ps_datawarehouse`: `warehouse.py`, `adapters/outbound/_series_codec.py`,
  `adapters/outbound/json_network_warehouse.py`,
  `adapters/outbound/git_json_network_warehouse.py` and
  `tests/test_network_warehouse_contract.py`, which stack position 4 changes
- `tz_ps_solver_pypsa/statics.py`, which stack position 6 changes
- `tests/steps/api_problem_documents.py`, which follows the part that changes
  `RunResult`

The part that removes the last of these names deletes `SeriesHandover` and
`RunResult.series` as well. `SERIES_COLUMNS` stays where it is, as section 2 says.

`InvalidObjectKeyError` has no entry in the HTTP layer's error table, `_PROBLEM_BY_ERROR`
in `tz_ps_http/app.py`. Without an entry a bad key reaches an API caller as a 500 rather
than as a 422, because the catch-all handler takes every unmapped exception. No part of
this stack puts a key in a request, in a response or in the published contract, so nothing
exposes the gap yet. The part that first accepts or returns a key over HTTP adds the entry
and its slug.

The work is complete when both of these pass:

- `uv run --directory libs/tz_ps_models pytest`
- `uv run mypy libs/tz_ps_models`
