Owner: @jdunkerley

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/2026-10-05-series-and-time-axis-api-design.md`. After that, the
spec is the source, and this body links to it.

## Goal and scope

This epic adds the series API over HTTP: reading, listing, setting and removing a component's
**series** (the values per timestep of a series-capable input, such as a Load's `p_set`).
It also covers setting the network's **time axis** (`timesteps`) and slicing it. This is
step 1 of the path to modelling and solving a network in the UI (time axis and series CRUD),
which comes before the component editing screens and the series and curve screens.

**Out of scope:**

- **The series and curve screens.** Only the frontend groundwork is in this epic.
- **Partial updates of one series (a time slice of its values).** Decision 8.
- **Series inside component bodies, or in `components:batch`.** Decisions 1 and 11.
- **A new store.** The routes stay storage-neutral, so a later store fits behind them
  (#92, #483).

**Base:** this builds on the generic-body stack: #541, then #542, then #543 (epic #520).
Researched on `issue-539-docs-and-deps-for-generic-bodies` at `0e23a7f4`. Paths are relative
to the repository root, and `routes.py`, `schemas.py`, `app.py` and `results.py` are in
`backend/libs/tz_ps_http/src/tz_ps_http/`. "models" is
`backend/libs/tz_ps_models/src/tz_ps_models/`, and "codec" is
`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/_series_codec.py`.

## What exists

- **The domain model.**
  - `ValueKind` is `SERIES`, `CONSTANT` or `CURVE` (models `parameter.py:47-62`), and a
    series is `tuple[ExtendedFloat, ...]` (`parameter.py:219`).
  - `SeriesSupport` is `NONE`, `OPTIONAL` or `REQUIRED`. On PyPSA, all 59 inputs that can
    hold a series are `float` and `OPTIONAL`.
  - A series is held in the component field (`component.py:180-184`).
  - `remove_parameter` leaves the attribute unset (`component.py:633-646`).
  - Series length is checked against `len(timesteps)` at save and solve, not when a value is
    set (models `network.py:581-623`).
- **The time axis.**
  - `timesteps` is a tuple of distinct strings, kept in source order and never sorted
    (models `network.py:149-246`).
  - The Python setter refuses nothing (`backend/src/tz_ps_composer/network.py:780-795`).
    Changing the labels relabels every series; changing the count fails later, at save.
  - Over HTTP the axis is set only on create (`NetworkCreate.timesteps`). `NetworkUpdate`
    forbids extra members, so a `PATCH` naming timesteps is 422 (`schemas.py:175-178`,
    `network_descriptions.feature:118-126`). That is the only refusal today.
  - **The UI's new-network dialog sends no timesteps** (`new-network-dialog.tsx:143-148`),
    so a network created there can never hold a series.
- **Storage.**
  - A series of up to 512 values is stored inline in `network.json`, and a longer one in a
    parquet directory partitioned by `(component_type, attribute)`, with a positional
    `timestep_index` (codec `:33-41`, `:93-125`).
  - **Every version rewrites every partition, and parquet is not deterministic, so git
    stores a full copy of a network's long series per version** (codec `:244-270`, backend
    `CLAUDE.md:905-907`).
  - `get_version` makes a Python float of every number (backend `CLAUDE.md:1221-1223`).
  - `write_handover` copies a version's series from parquet to parquet with no float
    (`warehouse.py:385-401`).
- **Series over HTTP today.**
  - The one write is `PATCH …/networks/{n}/series` (`update_network_series`,
    `routes.py:379-421`). Its body is `SeriesPatch`: url token, then attribute, then component
    name, then an array or `null`. That is the same shape as results `outputs`. The body is
    streamed and staged in DuckDB, it answers `NetworkVersion`, and it takes `If-Match`.
    `null` or `[]` removes a series.
  - **The served `SeriesPatch` `$ref` dangles** (`routes.py:393-399`): the served OpenAPI
    has no `SeriesPatch` schema, and the conformance request-body step does not resolve
    `$ref`s.
  - **The contract types series values as `number`, but staging also accepts `"Infinity"`,
    `"NaN"`, `true` and `"1.5"`.** That is the series twin of #530.
  - **There is no series read.**
  - Component routes refuse series (`_validate_no_series`, `routes.py:1313-1327`).
  - Component reads strip them, so a client cannot tell "holds a series" from "unset"
    (`component.py:383-403`).
  - Component CRUD Decision 1 puts the name last (`{component_name:name_path}`, regex `.+`),
    so **nothing can hang below a component's path**.
- **The framework description.** `FieldDescription.series_support` and `is_output` tell a
  client which fields can hold a series, plus input `port_families` (`efficiency2` takes its
  base's capability).
- **The frontend.** It shows no series, and uses no series hook.
  - `customFetch` parses only JSON (`client.ts:31-34`).
  - No chart or Arrow library is installed.

## Decisions

### 1. Where a series is addressed — **Decided**

- **Option A: a network-level collection plus an item route, with the component name last.**
  - The collection is `…/networks/{n}/series`: the existing `PATCH`, plus a new `GET` in the
    same shape.
  - The item is `…/networks/{n}/series/{type}/{attribute}/{component:name_path}`.
  - It fits the name-last rule, and round-trips with `outputs`.
- **Option B: a component sub-resource, `…/components/{type}/{name}/series/{field}`.**
  - The `.+` name converter blocks it, because `gas/series/p_set` would match the item route.
  - It needs a URL change, which reopens component CRUD Decision 1.
- **Option C: series inside component bodies.** It reverses component CRUD Decision 4, and
  read-modify-write would move whole series.

**Recommendation:** A.

**Decided:** A, a network-level collection `…/series` plus an item route `…/series/{type}/{attribute}/{component}`. By @jdunkerley (2026-10-05).

### 2. What a read covers — **Decided**

- **Option A: the whole network, in one body.** It is the twin of `PATCH`, but the largest
  body there is.
- **Option B: as A, narrowed by query.** `?type=&attribute=&component=`, each repeatable. A
  client fetches one grid, a type and an attribute, as a series screen needs.
- **Option C: the item route only.** One request per series.

**Recommendation:** B, with the item `GET` for a single series.

**Decided:** B, the whole network, narrowed by `?type=&attribute=&component=`; the item `GET` reads a single series. By @jdunkerley (2026-10-05).

### 3. The wire format for reads — **Decided**

- **Option A: JSON in the `SeriesPatch` shape, aligned to `timesteps`, plus `timesteps` and
  `version_id`.** Orval types it, and it round-trips with `PATCH` and `outputs`.
- **Option B: columnar JSON, `{timesteps, columns: [{type, attribute, component, values}]}`.**
  A second shape beside `outputs`.
- **Option C: content negotiation, offering CSV or Arrow beside JSON.** The client cannot read
  either today, and Arrow is a new dependency on both sides.

**Recommendation:** A now. The contract leaves room for C later. Never `{timestep: value}`: it
repeats every label in every series and invites sorting.

**Decided:** A, JSON in the `SeriesPatch` shape, with `timesteps` and `version_id`. By @jdunkerley (2026-10-05).

### 4. Non-finite values on the wire — **Decided**

- **Option A: `ExtendedFloat` sentinels both ways.** The `SeriesPatch` items become
  `ExtendedFloat`, matching what staging already accepts and the component body rule.
- **Option B: `null` for a non-finite value.** It collides with "a `null` series removes".
- **Option C: drop the series, as results do (`results.py:106-140`).** That loses data on
  input.

**Recommendation:** A. Booleans and numeric strings are also refused in staging.

**Decided:** A, `ExtendedFloat` sentinels both ways; staging also refuses booleans and numeric strings. By @jdunkerley (2026-10-05).

### 5. How a read avoids a float per number — **Decided**

- **Option A: load the version and serialise it.** Simple, but a read of one series makes
  floats of every series in the network.
- **Option B: stream from stored parquet.** A warehouse read copies the version's series to
  staging, as `write_handover` does, DuckDB builds the JSON, and the route streams the bytes.
  It is the mirror of `write_series`, and the inline series are merged from the document.
- **Option C: A now, then B behind the same contract.**

**Recommendation:** B. It keeps the write side's promise of no Python object per number
(backend `CLAUDE.md:1253`). C is the fallback if the epic must shrink, with a memory test added
when B lands.

**Decided:** B, stream the read from stored parquet through DuckDB. By @jdunkerley (2026-10-05).

### 6. A time window on reads — **Decided**

- **Option A: `?from=&to=` by timestep label, inclusive.**
- **Option B: `?offset=&limit=` by index.** Labels are opaque strings, so an index is the
  reliable handle.
- **Option C: none in this epic.**

**Recommendation:** B. C is acceptable if Decision 5 is B, since a streamed read removes most of
the need.

**Decided:** B, `?offset=&limit=` by index. By @jdunkerley (2026-10-05).

### 7. Replacing one series — **Decided**

- **Option A: `PUT` on the item, with a body of `{values: [...]}`.** It goes through
  `write_series` as a one-series patch, so there is one validation path.
- **Option B: only the network-level `PATCH`.**

**Recommendation:** A.

**Decided:** A, `PUT` on the item route. By @jdunkerley (2026-10-05).

### 8. A partial update of one series (a time slice) — **Decided**

- **Option A: `PATCH` on the item with `{offset, values}`, spliced in DuckDB.** It needs a new
  change form.
- **Option B: none.** The client sends the whole series: about 100 KB for 8,760 values.

**Recommendation:** B, recorded as later work.

**Decided:** B, none in this epic; a partial update is later work. By @jdunkerley (2026-10-05).

### 9. What a delete leaves — **Decided**

- **Option A: `DELETE` on the item leaves the attribute unset.** That is the existing rule
  (`series_patch.feature:149-156`). A scalar is set afterwards through the component `PATCH`.
- **Option B: `DELETE` with an optional replacement scalar.**
- **Option C: no item `DELETE`.** A client removes a series only with `null` through the
  collection `PATCH`.

**Recommendation:** A. A series that is not held is 404 (Decision 12).

**Decided:** A, `DELETE` on the item leaves the attribute unset; a series not held is 404. By @jdunkerley (2026-10-05).

### 10. Versions, no-op writes and response bodies — **Decided**

Every write creates a version and takes `If-Match`, answering 412 on a stale version.

- **(a) The response body.**
  - **Option A:** `NetworkVersion` from the collection `PATCH`, and a new `SeriesWrite` from
    the item routes.
  - **Option B:** `{version_id, warnings}` everywhere.
  - **Option C:** `NetworkVersion` everywhere.
- **(b) A write that changes nothing.** Writing identical numbers today makes a version and
  drops the results.
  - **Option A:** detect it in DuckDB against the parent's parquet, and write nothing.
  - **Option B:** leave it, and document it.
- **(c) Reads.** They answer `ETag: "<version_id>"` and take `?version=`, as component reads
  do.

**Recommendation:** (a) C, (b) B with A noted for later, (c) yes.

**Decided:** (a) C, `NetworkVersion` from every series write; (b) B, a write that changes nothing still makes a version for now, with detection noted as later work; (c) yes, reads answer an `ETag` and take `?version=`. By @jdunkerley (2026-10-05).

### 11. Series writes together with component writes — **Decided**

- **Option A: separate routes.** A new component with a series takes two versions.
- **Option B: a series operation in `components:batch`.** It brings floats into a body parsed
  as JSON, against the reason the series route reads bytes.
- **Option C: a later combined "edit network" route.**

**Recommendation:** A, with C noted.

**Decided:** A, separate routes; a combined edit-network route is noted for later. By @jdunkerley (2026-10-05).

### 12. Errors on the item routes — **Decided**

- **Option A: 404 `component-not-found`, and a new 404 `series-not-found`, for absences.** A
  URL that names the thing answers 404, as the component routes do. Everything else reuses the
  existing answers:
  - 422 `invalid-uploaded-series`, located at `<Type>.<name>.<attr>`, for a field that
    cannot hold a series, a wrong length or a non-number;
  - 422 `unknown-component-type` for an unknown url token;
  - 415 for the wrong media type.
- **Option B: reuse 422 `invalid-uploaded-series` for absences too**, as the collection
  `PATCH` does.

**Recommendation:** A. #359 may align these slugs with the error names.

**Decided:** A, 404 `component-not-found` and a new 404 `series-not-found` for absences; the existing 422s and 415 otherwise. By @jdunkerley (2026-10-05).

### 13. How a client learns which series a network holds — **Decided**

- **Option A: `series: {attribute: length}` beside `component` in component reads.** It sits
  outside `ComponentBody`, so the write body still round-trips.
- **Option B: an index, `GET …/series?values=false`, of identities and lengths.** It is built
  from the document's tags, so no parquet is read.
- **Option C: none.**

**Recommendation:** B now. A is a small follow-up for the component screens.

**Decided:** B, an index of identities and lengths built from the document without reading parquet; the marker in component reads is a later follow-up. By @jdunkerley (2026-10-05).

### 14. Which fields a client may write a series to — **Decided**

- **Option A: as today.** `series_support != none` and `!is_output`, plus input
  `port_families`, which the client folds onto their base.
- **Option B: a pattern on `PortFamily`.** This is the follow-up from generic-bodies Decision 4,
  so a client stops hard-coding the member pattern.
- **Option C: a capability route on the server.** It depends on #149.

**Recommendation:** A here. B is its own issue, shared with #505.

**Decided:** A, as today, from the framework routes; a `PortFamily` pattern is its own issue, shared with #505. By @jdunkerley (2026-10-05).

### 15. The time axis — **Decided**

**Decided by @jdunkerley (2026-10-05):**

- The time axis is in this epic.
- Timesteps can be set and freely edited while no series exists against them.
- Once any series exists, the axis may only be filtered or sliced, and every series is cut to
  match.
- Adding or extending timesteps while series exist is refused: the user removes the existing
  series first.

The sub-questions this ruling leaves are 15a–15g.

### 15a. The routes for the time axis — **Decided**

- **Option A: `PUT …/networks/{n}/timesteps` to replace the axis, and
  `POST …/networks/{n}/timesteps:slice` to slice it.** The verb says which rule applies, and
  `:slice` follows `components:batch`.
- **Option B: `timesteps` in `NetworkUpdate`, with the server deciding replace or slice by
  comparison.** Implicit, and a reorder could read as a slice.

**Recommendation:** A.

**Decided:** A, `PUT …/timesteps` to replace and `POST …/timesteps:slice` to slice. By @jdunkerley (2026-10-05).

### 15b. What a slice accepts — **Decided**

- **Option A: a contiguous range, `{start, stop}`.**
- **Option B: any subset, `{keep: [labels]}`, in axis order.** It also covers every Monday, or
  sampling.
- **Option C: both, as two body shapes.**

**Recommendation:** B. A range is a subset the client computes, and one shape means one
validation path. The slice refuses:

**Decided:** B, any subset `{keep: [labels]}` in axis order, refusing unknown, repeated or out-of-order labels and an empty result. By @jdunkerley (2026-10-05).

- a label that is not on the axis;
- a repeated label;
- labels out of axis order;
- an empty result.

### 15c. How a refused change is reported (extending, reordering or relabelling while series exist) — **Decided**

- **Option A: 409 `timesteps-have-series`, with `errors` naming the series in the way as
  `<Type>.<name>.<attr>`.** The list is capped, and `detail` gives the count. This follows
  `component-has-referrers`.
- **Option B: 422 `invalid-network-values`.** The wrong class: the body is valid, but the
  network's state forbids the change.

**Recommendation:** A.

**Decided:** A, 409 `timesteps-have-series`, with a capped `errors` list naming the series in the way. By @jdunkerley (2026-10-05).

### 15d. A slice in one version, without a float per number — **Decided**

- **Option A: one version titled `slice timesteps`, through a new warehouse change form,
  `TimestepsChange(keep_indices)`.** It filters and renumbers parquet with no float, cuts the
  inline values, and takes `If-Match` and 412. Today `SeriesChange` keeps the parent's axis. A
  replace with no series is simple, because there is nothing to cut.
- **Option B: load the model, cut it in Python, and save.** A float per number.

**Recommendation:** A.

**Decided:** A, one version titled `slice timesteps` through a `TimestepsChange` warehouse form that cuts parquet with no float. By @jdunkerley (2026-10-05).

### 15e. What "series exist" means — **Decided**

- **Option A: input series only.** Any edit drops outputs, so outputs never survive an axis
  change anyway.
- **Option B: input series and the current version's outputs.** The trap: a network created
  with no axis and then solved takes the solver's axis (`_solved_document.py:66-70`). Under B
  its axis could not be replaced.

**Recommendation:** A.

**Decided:** A, input series only. By @jdunkerley (2026-10-05).

### 15f. Results from before a slice — **Decided**

A slice is an edit, so it drops results on the new version. Earlier versions keep theirs, and
`GET …/results` with no `?version=` answers the last version that solved, whose `snapshots`
then differ from the current `timesteps`.

- **Option A: document it.** The results body carries its own `snapshots`.
- **Option B: refuse results whose axis differs from the current one.**

**Recommendation:** A.

**Decided:** neither option. Once a slice is applied, the network has no results: `GET …/results` with no `?version=` answers 409 `network-not-solved` until it is solved again, and does not fall back to a version from before the slice. Earlier versions keep their results in history, readable only with an explicit `?version=` (to confirm). By @jdunkerley (2026-10-05).

### 15g. Labels for a network created in the UI — **Decided**

- **Option A: free-text labels in the API, plus a generator (start, count, frequency) in the
  new-network dialog.**
- **Option B: the API also accepts a generator body.**

**Recommendation:** A. The dialog is its own sub-issue.

**Decided:** A, free-text labels in the API, and a start, count and frequency generator in the new-network dialog. By @jdunkerley (2026-10-05).

### 16. Scale — **Decided**

Facts:

- A write is bounded by `test_series_patch_memory.py`.
- Every version rewrites every partition, and git does not deduplicate them, so a series editor
  that saves on each cell stores a full copy of the network's long series per save.
- Every component write loads the whole network, series included, as floats.

- **Option A: keep the API storage-neutral, so a later store or a write that does not load the
  network fits behind the same routes.** Record "the client batches edits and saves once" as a
  frontend rule, and add a memory test for the streamed read.
- **Option B: add a draft or working copy now.**

**Recommendation:** A.

**Decided:** A, keep the API storage-neutral; the frontend batches edits and saves once, and the streamed read gets a memory test. By @jdunkerley (2026-10-05).

### 17. Framework neutrality — **Decided**

Calliope's names break PyPSA assumptions:

- its attributes hold brackets, such as `flow_cap_max[carriers=power]`;
- its component names hold `@`, such as `ccgt@region1`;
- its timesteps are ISO datetimes;
- its network-level series sit on a `Global` component
  (`docs/specs/2026-10-01-calliope-framework-design.md:364-602`).

- **Option A: no route names a framework's type; capability is read only from the framework
  routes; path segments are percent-encoded; one item test uses a bracketed attribute through
  a stub framework.**
- **Option B: PyPSA only now, Calliope checked when it lands.**

**Recommendation:** A. It follows generic-bodies Decision 1.

**Decided:** A, neutral now: no route names a framework type, path segments are percent-encoded, and one item test uses a bracketed attribute through a stub framework. By @jdunkerley (2026-10-05).

## Changes by package

- **`contracts/openapi/core-api.yaml`:**
  - the series read, item and index routes;
  - the timesteps routes;
  - `SeriesPatch` items as `ExtendedFloat`;
  - `timesteps-have-series` and `series-not-found` problems.
- **`tz_ps_http`:**
  - the routes;
  - `SeriesPatch` filed in the served OpenAPI, which mends the dangling `$ref`;
  - a conformance step that every served `$ref` resolves;
  - the problem mapping.
- **`tz_ps_composer`:**
  - a streamed series read (DuckDB JSON from staged parquet);
  - `write_series` for an item;
  - a guard on the timesteps setter that applies the Decision 15 rule;
  - a series index.
- **`tz_ps_datawarehouse`:**
  - a read that copies a version's series to staging with no float;
  - a `TimestepsChange` form on both adapters and the JSON mirror.
- **Staging (`series_patch.py`):** refuses booleans and numeric strings.
- **`frontend`:**
  - the regenerated SDK;
  - a timesteps generator in the new-network dialog, and a timesteps view;
  - a series read hook;
  - clearing cached series queries on network delete, by prefix.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A series written by `PATCH` reads back identically, non-finite values included | BDD: upload `[1, "Infinity", "NaN"]`; `GET …/series` returns it, with `ETag` = `version_id` |
| A read narrows by type, attribute and component; `?version=` reads history | BDD on git and JSON |
| A read makes no float per number | memory test: peak growth under 2 MB from 2 to 100 generators × 8,760 |
| The served OpenAPI resolves every `$ref`, and series items are `ExtendedFloat` | conformance step |
| Booleans and numeric strings in a series are refused | BDD: 422 `invalid-uploaded-series` |
| The index lists identities and lengths without reading parquet | composer test refusing a parquet read |
| An item `PUT` or `DELETE` writes one version; a stale `If-Match` is 412; an absent component or series is 404 | BDD `series_items.feature` |
| `DELETE` leaves the attribute unset | BDD |
| A bracketed attribute and a component name with a slash are reachable | BDD with a stub framework |
| The axis is replaced freely while no input series exist | BDD |
| Extending or relabelling the axis while series exist is 409 and lists the series in the way | BDD: `timesteps-have-series` with `errors` `Load.demand.p_set` |
| A slice cuts every series, inline and parquet, in one version, and drops results | BDD on both backends |
| A slice refuses unknown, reordered, repeated or empty labels | BDD: 422 `validation-failed` |
| After a slice, `GET …/results` with no `?version=` answers 409 `network-not-solved`, until the network is solved again | BDD |
| The new-network dialog sends generated timesteps | frontend test |
