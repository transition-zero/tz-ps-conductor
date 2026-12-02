## Base

This design builds on the owner's two open stacks as if both had landed, not on bare `main`:

- **Network CRUD remainder** (epic #326): #429 → #430 → #431 → #432, top `1e4b66f3`.
- **Framework API** (epic #424): #449 → #450 → #451 → #452 → #453 → #454, top `f97b6d6d`.

Researched on `scratch/combined-479` = #432 + #454 merged, at `09268314` (parents `1e4b66f3`
and `f97b6d6d`; `main` is `b5dc78ea`). On that base, `make -C backend test` passes:
3639 passed, 16 skipped. Paths are relative to the repository root. `routes.py` is
`backend/libs/tz_ps_http/src/tz_ps_http/routes.py`, and `app.py` and `schemas.py` are beside
it. `network.py` (composer) is `backend/src/tz_ps_composer/network.py`, and `network.py`
(models) is `backend/libs/tz_ps_models/src/tz_ps_models/network.py`. "Probe" means a script
run against the app on that base.

**Not part of the base:** `@jed72`'s stack #441 → #468 → #470 → #471 → #472 (and #469, #473
on it). It is parallel open work. Each decision and sub-issue says where it would use that
stack and how it must line up with it. Nothing here assumes it lands.

### Landing the base

Merging `origin/issue-448-component-type-reference-view` into
`origin/issue-421-offer-the-cascade-on-the-project-screens` stops on three files. Each is a
"keep both sides" resolution:

| File | Conflict | Resolution |
| --- | --- | --- |
| `routes.py` | imports: #429 adds `from contextlib import contextmanager`; #449 widens `from typing import Annotated` to `Annotated, Any, TypeVar` | keep both lines (`routes.py:6-7`) |
| `frontend/src/sdk/generated/model/index.ts` | two export hunks: `deleteProjectParams.ts` (#431) against `curveSupport.ts` (#452); `ifMatchParameter.ts` (#428/#429) against `ifNoneMatchParameter.ts` and `incomingReference.ts` (#449/#453) | keep every export, in alphabetical order |
| `frontend/src/features/networks/network-page.tsx` | imports: #430 adds `useQueryClient`, `useRef`, `toast` and `problem`; #454 adds `Link` from `@tanstack/react-router` | keep all imports; the body hunks merge cleanly (the framework badge becomes a `Link`, beside #430's description and actions) |

Then `make install` runs `make -C frontend api`, which regenerates five SDK model files that
merged cleanly but hold the old header text: `deleteProjectParams.ts`, `ifMatchParameter.ts`,
`listNetworkVersionsParams.ts`, `listNetworkVersionsStatus.ts` and `networkUpdate.ts`. The
header still says "discover them at runtime via `GET /component-types`", which #450 changed
to `GET /frameworks/{framework}/component-types`. Commit the regenerated files with the
merge. `routes.py`'s other hunks, `schemas.py`, `core-api.yaml` and `backend/CLAUDE.md`
merge without conflict, and the conformance tests pass on the result. The frontend tests
and Biome were not run on the merge.

## Goal and scope

A client can, from the HTTP API alone, create, read, update, rename and delete any component
of a network, one at a time or several in one version. Every write is refused or warned
about according to the references that #453 declares. The frontend can then build component
editing on top of it, with the framework routes from #449–#453 for its forms, and with no
new backend work.

**In scope:**
- A single-component resource: `GET`, `PATCH` and `DELETE …/components/{type}/{name}`.
- `version_id` in every component response, so a client can chain `If-Match`.
- Reference enforcement on write, read from #453's `FieldReference`: `required` refused,
  `advisory` warned.
- A delete guard, and a rename that keeps references whole.
- A cascade delete that removes a component and every component that requires it.
- A batch write that lands several edits as one version.
- Paging and a name filter on the component lists.
- A framework's standard-type catalogue, under the framework routes, for `also_catalogue`.
- The Python API each route needs, the contract, the regenerated SDK, and BDD.

**Out of scope:**
- The frontend (the owner: "we'll do the frontend separately once API all there"). #454's
  DataGrid and reference view are frontend work on the base, and this epic changes neither.
- A network-level `PUT` replace (`docs/specs/2026-09-30-networks-crud-remaining-design.md:327`).
- Allowed values and limits: no framework supplies them yet
  (`docs/specs/2026-10-01-framework-description-design.md:192`).
- Geospatial facts (framework spec, Decision 8, `:276-305`).
- Per-network framework versions (framework spec, Decision 6 B, `:235-236`).
- Any series API, a read included (Decision 4): series get their own API design.

## Why this is not trivial

1. **There is no single-component resource, and a component name cannot be a plain path segment.**
   - The contract says so: "there is no single-component resource" (`contracts/openapi/core-api.yaml:1494-1495`). `create_component`'s `Location` points at the collection (`routes.py:566-568`). Probe: `GET …/components/generators/g` and `PUT` on the same path both answer 404 `not-found`, since no route has that many segments.
   - A component name is deliberately not an `AddressableName`: "a component is addressed by its collection, never by a path segment of its own, so a "/" in one costs nothing" (`schemas.py:237-239`). An imported bus may be named `north/south` (`backend/CLAUDE.md:380-381`), and the ASGI path is decoded before routing (`backend/CLAUDE.md:379`). Probe: a bus named `north/south` is created with 201.
2. **A component write answers no `version_id`, so a client cannot chain `If-Match`.**
   - `create_component` returns the bare component (`routes.py:553, 569`). The version is only in the `ETag` header (`routes.py:565`), and the SDK cannot read headers (`frontend/orval.config.ts:28`; `docs/specs/2026-09-21-networks-crud-design.md:409-412`).
   - `ComponentPage` carries `items` only (`schemas.py:273-274`). `NetworkComponents` carries `version_id` (`schemas.py:216-218`). Neither component list sets an `ETag` (`routes.py:572-617`; probe).
   - The network routes now answer the version in the body: #429's `PATCH …/networks/{name}` answers the `Network` body with `version_id` and an `ETag` (`routes.py:298-332`). The component routes are the only writes left without one.
3. **A replace would lose every series, and a series cannot be read back.**
   - `serialize_write_body` leaves every series out of a component body (`backend/libs/tz_ps_models/src/tz_ps_models/component.py:369-389`). "A series is read back only through a solve" (`backend/CLAUDE.md:443-445`).
   - The only update the Python API has on the base is `add_or_replace_component_by_name` (composer `network.py:508-526`). Replacing "replaces its series with the replacement's own" (models `network.py:466-478`). So get, edit, replace deletes the series, which is the same trap that put network `PUT` off (`networks-crud-remaining-design.md:37-40`).
4. **The create route takes an inline series, against its own contract.**
   - The contract says a series-capable field is "a static scalar in the component body; a per-timestep series is set separately" (`contracts/openapi/components.gen.yaml:140-141`).
   - `ComponentCreate` is `extra="allow"` and passes every attribute through (`schemas.py:234, 268-270`). Probe: `POST …/components/generators` with `"p_max_pu": [0.1, 0.2]` answers 201, and the response leaves the series out.
   - Accepting it inline also turns every number into a Python float, which `PATCH …/series` exists to avoid (`backend/CLAUDE.md:432-436`).
5. **A component's name is its key, and other components name it.**
   - The key is `(name, component_type)` (`component.py:88-96, 214-218`). Nothing renames a component, and `__setattr__` exempts `name` from its checks (`component.py:263-266`). Probe: assigning `component.name = "renamed"` on an attached bus succeeds, and the network then still finds it under the old key and not under the new one.
   - What holds a name, as #453 declares it (`backend/ci_scripts/generate_pydantic_models.py:260-298`): `bus`, `bus0`, `bus1` and the `bus` port family (`bus2…`); `carrier`; Line and Transformer `type`; Shape `idx` with `type_from_field="component"`. Also the series body's keys (`backend/CLAUDE.md:411-413`) and the run outputs.
6. **References are declared on the base, but nothing enforces them, and a parallel stack declares them again.**
   - #453's `FieldReference` says of itself: "Nothing on write enforces it" (`backend/libs/tz_ps_models/src/tz_ps_models/parameter.py:121-138`). It sits on `ParameterType.references` (`parameter.py:192-194`) and `PortFamily.references` (`component.py:765-777`). `strength` is optional, and is `None` for the `attribute` kind (`generate_pydantic_models.py:293-295`).
   - Probes on the base, each answering 201: a generator on `bus="nowhere"`; a generator with `carrier="nope"`; a Line with `type="nope"`; a Link with `bus2="ghost"`. A bus that generators name is removed with `remove_component_by_name` and the network saves. The docstring says so: "No cross-reference cleanup" (composer `network.py:528-540`).
   - The contract still promises a 409 for "a referenced component does not exist" (`core-api.yaml:1509-1513`), which nothing raises.
   - The type-level `referenced_by` (`routes.py:803-811`) reads `ParameterType.references` only. Probe: Bus's `referenced_by` lists 14 fields and leaves out the `bus` port family (`bus2…` on Link and Process) and Shape `idx`, whose target comes from another field. It lives in the route, so nothing below the transport can reuse it.
   - **#472** (`@jed72`, on #441 → #468 → #470 → #471) declares a different fact. Its registry, schema version 6, gives each component a `references` list (`{attribute, type: "Bus"}`) from PyPSA's `RE_PORTS_FILTER`, and the `bus` family gets `references: "Bus"`. The generator emits `ParameterType.referenced_type` and `ComponentType.expanded_reference`. Its `validate_values` refuses any unresolved bus reference anywhere in the network, on save and solve, with 422 `invalid-network-values`. It checks nothing but buses, and skips empty values.
   - **The two declarations already disagree.** #453 makes GlobalConstraint `bus` `advisory` (`generate_pydantic_models.py:270`). #472 lists it as a bus reference, and its check refuses every listed reference, so it acts as `required`. A trial merge of #472 onto the base also conflicts in `generate_pydantic_models.py` (`_parameter_type_literal`, the port-family literal, `build`), `component.py` (`PortFamily` against `ExpandedReference`), `tz_ps_models/__init__.py`, the generated `tz_ps_pypsa/models/__init__.py`, `routes.py`'s imports, `tests/test_features.py` and `tests/test_network.py`.
7. **The Python API's leniency is a decided rule.** #280 and #434's criteria say that "a required reference must be present, but it does not need to resolve yet", so a network can be built in any order. The HTTP check has to keep that for the Python add, and it has to let a batch send forward references.
8. **The catalogue cannot be reached from the HTTP layer, and the framework's revision does not cover it.**
   - `also_catalogue` (Line and Transformer `type`) names entries of `build_standard_type_table` in `tz_ps_pypsa` (`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/registry/__init__.py:51-77`). Neither `tz_ps_http` nor the composer may import `tz_ps_pypsa` (`backend/pyproject.toml:269-298`). `Framework` has no catalogue method (`backend/libs/tz_ps_models/src/tz_ps_models/framework.py:29-220`).
   - The framework routes cache on `Framework.revision` (`routes.py:713-720`; `backend/CLAUDE.md:402-407`). The revision digests the name, the version and the component types only (`framework.py:132-144`). A catalogue served under the same tag must enter that digest, or the tag stops meaning what `backend/CLAUDE.md:404-405` says.
9. **Each write rewrites the whole network.** The route loads the current model (`routes.py:554`) and saves it whole. "A `NetworkModel` is stored as it stands, replacing the parent's document" (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/warehouse.py:291`). Every write is a version (`backend/CLAUDE.md:373-375`), and every edit makes the network unsolved (models `network.py:482-505`), so editing a form field by field makes one unsolved version per field. #429 records the same cost for a description edit (PR #429, "Needs decision" point 5).
10. **The contract already publishes merge-patch schemas that nothing uses.** `components.gen.yaml` generates `<Type>Update` ("for JSON Merge Patch bodies", `:154-158`) and `ComponentUpdate` (`:4347-4382`). `core-api.yaml` references neither.

## What exists today

### HTTP (`routes.py`, `scratch/combined-479` `09268314`)

| Route | Body → response | Errors | `If-Match` / `ETag` | Version |
| --- | --- | --- | --- | --- |
| `POST …/components/{type}` (`:536-569`) | `ComponentCreate` (open, `schemas.py:229-270`) → 201 bare component; `Location` = collection | 404, 409 `component-exists` / `version-conflict`, 412, 422 `component-type-mismatch` / `invalid-component-attributes` / `invalid-network-values` / `unknown-component-type`, 503 (`:540`) | optional `If-Match` (`:552, 559-564`); `ETag` header | yes, titled `add {url_token} {name}` (`:561`) |
| `GET …/components/{type}` (`:572-593`) | `?version=` → `ComponentPage{items}` | 404, 422, 503 | no `ETag` | — |
| `GET …/components` (`:596-617`) | `?version=` → `NetworkComponents{version_id, components}` keyed by url token; skips undeclared types (`:611-613`) | 404 | no `ETag` | — |
| `PATCH …/series` (`:353-395`) | streamed `SeriesPatch` → `NetworkVersion` | 404, 409, 412, 415, 422, 500, 503 | optional `If-Match`; `ETag` | yes, `update series` (`:435`) |
| `PATCH …/networks/{name}` (#429, `:298-332`) | `NetworkUpdate{description}` (`schemas.py:175-178`) → `Network` | 404, 409, 412, 422, 500, 503 | optional `If-Match`; `ETag` | yes, `change description` (`:326`); none if unchanged (`:319-322`) |
| `DELETE /projects/{project}` (#431, `:203-215`) | `?cascade=true` → 204 | 404, 409 `project-has-networks`, 422, 503 | none | — |
| `GET /frameworks/{f}/component-types/{type}` (#450–#453, `:751-770`) | → `ComponentTypeDescription` (`schemas.py:340-346`) | 404 `framework-not-found` / `component-type-not-found` | `ETag` = `Framework.revision`; 304 to `If-None-Match` (`:713-729`) | — |

**What #428 and #429 settle for this epic:**
- `If-Match` is one strong tag, parsed by `parse_if_match` (`routes.py:71-79`). A guarded write that loses answers 412, and an unguarded one 409. The guard is the warehouse's, never the route's (`backend/CLAUDE.md:414-424`; `routes.py:977-985`).
- A no-op write writes nothing and answers 200 with the current version, **whatever `If-Match` says** (`backend/CLAUDE.md:425-431`). Probe: an unchanged description with a stale tag answers 200 and the current `ETag`; a changed one with the same stale tag answers 412. The route compares before it saves (`routes.py:319-322`).
- The JSON warehouse mints a fresh `version_id` (`uuid4().hex`) on each write and checks `expected_version_id` under its record lock (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/adapters/outbound/json_network_warehouse.py:247, 437-444`). So `If-Match` works on both backends, but JSON keeps one version only (`backend/CLAUDE.md:718-728`). A "one version per batch" claim (Decision 9) holds on git only. On JSON it means "one write".
- `DELETE` takes no `If-Match` (`backend/CLAUDE.md:423-424`). That rule was written for a network delete, which takes no guard in storage (`docs/specs/2026-09-21-networks-crud-design.md:394-395`).

**What #431 settles:** a delete that would orphan children is refused with 409 (`ProjectHasNetworksError` → `project-has-networks`, `app.py:243`), and `?cascade=true` opts in (`routes.py:214`). This is the API's precedent for Decision 5.

**What #450 settles:** `GET /component-types` is gone. Probe: it answers 404. `ComponentTypeSpellings` resolves a url token against one framework's types (`backend/CLAUDE.md:385-401`).

The problem types that already exist for components are `component-not-found` (404), `component-exists` (409), `invalid-component-attributes` (422, with `errors`), `invalid-network-values` (422), `invalid-uploaded-series` (422), `component-type-mismatch` (422), `unknown-component-type` (422), `version-conflict` (409) and `precondition-failed` (412) (`app.py:234-303`).

### What the framework routes describe (#449–#453)

- `FieldDescription` (`schemas.py:314-325`; built at `routes.py:814-827`) carries `required`, `default`, `unit`, `series_support`, `is_output`, `curve` and `references` for each field. Probe, Generator: `bus` is `required: true` with a `required` Bus reference; `carrier` is `required: false` with an `advisory` Carrier reference.
- `required` is "whether a write must set it" (`parameter.py:183-186`). `default` is "the value the framework uses when a component sets none… Nothing resolves or stores it as a component's value" (`parameter.py:175-181`).
- `port_families` (`schemas.py:328-332`). Probe, Link: the `bus` family has a `required` Bus reference; `delay`, `cyclic_delay` and `efficiency` have none.
- `FieldReference` (`schemas.py:305-311`): `kind`, `component_types`, `type_from_field`, `component_type`, `strength`, `also_catalogue`. Line and Transformer `type` set `also_catalogue` (`generate_pydantic_models.py:276-287`). Shape `idx` has `type_from_field: "component"` and empty `component_types` (probe).
- `referenced_by` (`schemas.py:335-337`, `routes.py:803-811`): type-level, fields only.

### Python API (composer `network.py`)

- `add_component_by_name` / `add_component` (`:480-506`) raise `DuplicateComponentError`.
- `add_or_replace_component[_by_name]` (`:508-526`).
- `remove_component[_by_name][_if_present]` (`:528-590`).
- `find_component` and `list_components` (`:431-458`), and `set_parameter` for series and curves (`:460-478`).
- No update, no rename and no `ComponentHandle` on the base.
- Series writes go through `Project.write_series` (`backend/src/tz_ps_composer/project.py:242-287`).
- **Parallel, not on the base:** #441 (#434) merges the `_by_name` methods into overloads (`network.add_component(type, name, **attrs)`). #468 (#435) adds `get_component_handle` with `set`, `set_curve`, `clear`, `find_value` and `find_curve`; each is all or nothing, raises `ValueShapeError` and drops results. #468 also makes the create route write curves through `set_curve` (`_add_component_from_body` on `issue-437-network-validate`), and maps `ValueShapeError` to `invalid-component-attributes`.

### What the models validate today (probe and code)

| Check | Where | Result |
| --- | --- | --- |
| Unknown type | `_validate_component_type` (composer `network.py:415-416`) | 422 `unknown-component-type` |
| Unknown attribute, wrong scalar type, missing required field | the framework's pydantic model (composer `network.py:395-413`) | 422 `invalid-component-attributes`, one `errors` entry per field |
| Body type ≠ path type | `_validate_component_type_matches` (`routes.py:849-857`) | 422 `component-type-mismatch` |
| `unmapped` sent | `ComponentCreate._validate_unmapped` (`schemas.py:241-266`) | 422 |
| Value kind, count, curve rules | `validate_values` at save (models `network.py:538-573`) | 422 `invalid-network-values` |
| Expanded ports (`bus2`, `efficiency2`) | generated `patternProperties` (`components.gen.yaml:1898`); probe accepts | stored |
| A reference resolves | nothing on the base (probes above) | saved; fails at solve (framework spec `:79-81`) |
| Assignment of `name` on an attached component | exempt from the spelling check (`component.py:263-266`) | accepted, and the key desyncs (probe) |

## Decisions

### 1. How one component is addressed — **Decided** (owner, 2026-10-02)

- **Option A: `…/components/{type}/{name:path}`.** The name is the last segment, and a `/` in it survives because the converter takes the rest of the path.
  - It reads like every other resource, and like the framework routes' `/component-types/{type}` (`routes.py:751-770`).
  - Nothing can hang below a component (no `…/{name}/series`).
  - A name of `.` or `..` is normalised away by clients, so it cannot be reached. Those names would be refused on create from now on, and reached through the batch route if they were imported.
- **Option B: `…/components/{type}?name=…`.** It handles any name, with no new rule. `GET` with a query on a collection path means "one item", which is unusual and makes a poor OpenAPI operation.
- **Option C: no item route.** Every edit goes through the batch route (Decision 9), which addresses components by body. Simple, but `DELETE` and `GET` of one component lose their natural verbs.

**Recommendation:** A, refusing `.` and `..` (and only those) as new component names.

**Decided:** A, refusing `.` and `..` as new component names.

### 2. What an update means — **Decided** (owner, 2026-10-02)

- **Option A: `PATCH` with JSON Merge Patch (RFC 7396), `application/merge-patch+json`.**
  - The `<Type>Update` and `ComponentUpdate` schemas already exist for it (`components.gen.yaml:154-158, 4347-4382`).
  - A key that is left out is carried forward. A `null` clears the attribute, and the framework's `default` then applies. A client reads that default from `FieldDescription.default` (`parameter.py:175-181`), since a cleared field is absent from the body (`component.py:369-389`). A series is never touched (Decision 4).
  - It is applied through `Network.update_component` (Decision 15 B). #468's `ComponentHandle` later builds on that or replaces it.
  - It agrees with `PATCH …/series` and `PATCH …/networks/{name}` (`backend/CLAUDE.md:408-431`).
- **Option B: `PUT` replace.** It needs the series carried forward, which "is not a replace" (`networks-crud-remaining-design.md:99`), or a series read first.
- **Option C: both.**

**Also:**
- **A no-op follows #429's rule:** an update whose result equals the stored component writes nothing, and answers 200 with the current version whatever `If-Match` says (`backend/CLAUDE.md:425-431`). Unlike #429, there is no record to compare against, so the route compares after it loads the network, with `ComponentModel.__eq__` (`component.py:199-212`).
- `component_type` in the body must match the path when given (`ComponentTypeMismatchError`).
- Clearing a field whose `ParameterType.required` is true is refused (`parameter.py:183-186`). The rule is now a fact the framework route publishes, so a client can grey the control out before it sends. #468's `clear` refuses the same fields.

**Recommendation:** A, with the rules above.

**Decided:** A, with the rules above.

### 3. Rename, and what it does to references — **Decided** (owner, 2026-10-02)

- **Option A: no rename.** A client deletes and creates. That loses the series, and the delete guard (Decision 5) refuses it while anything refers to the component.
- **Option B: `name` in the `PATCH` body renames, and every reference to the old name is rewritten in the same version.** The referrers are found from `FieldReference` and `PortFamily.references` (Decision 5's search), so the rewrite covers `bus*`, the `bus` port family, `carrier`, `type` and Shape `idx`. The response lists what was rewritten. A collision is 409 `component-exists`.
- **Option C: rename only while nothing refers to the component** (409 otherwise).
- **Option D: rename and leave referrers dangling.** Decision 6's check refuses the save if a `required` referrer is left, so this is C in effect for buses and a warning for carriers.

**Also:**
- The rename must go through a network method that re-keys. Assigning `name` on an attached component silently desyncs the key (probe; `component.py:263-266`), so that assignment should be refused.
- The series ride on the component (models `network.py:466-478, 703-714`; `component.py:175-179`), so they follow the rename.
- The Python name: the verb table reserves `rename_` for a stored record (`backend/CLAUDE.md:1349`), and `set_` replaces the value of a named slot in memory (`:1346`). An in-memory relabel needs another verb, such as `Network.set_component_name`, or a vocabulary change.
- A `referenced_by` with strength now exists on the type, so Option B's rewrite set can be checked against the framework route in a test.

**Recommendation:** B. The Python name is to be chosen in sub-issue 5.

**Decided:** B. The Python name is chosen in sub-issue 5.

### 4. Series and curves in component bodies, and a series read — **Decided** (owner, 2026-10-02)

- **Writes:**
  - **(A)** A component body carries constants and curves only. An array for any attribute is refused with 422 `invalid-component-attributes`, which fixes today's silent inline series (point 4 above). Series stay with `PATCH …/series`. A client knows which fields take a series from `FieldDescription.series_support`.
  - **(B)** Accept inline series on component writes. It breaks the no-float rule (`backend/CLAUDE.md:432-436`), and the body is not round-trippable, because reads strip series.
- **Curves** are already carried both ways in a component body (`components.gen.yaml:342-358`; `component.py:382`). `FieldDescription.curve` now tells a client which fields hold one (`routes.py:825`). #468 routes them through `set_curve`. They stay there.
- **A series read:**
  - **(i)** In this epic: a streamed `GET …/series` in the `SeriesPatch` shape, so a client round-trips it (size L).
  - **(ii)** Defer to its own epic. The frontend then shows series only from results.

**Recommendation:** (A), with curves as today. The owner asked for "API all there" before the frontend, so (i) is the last, optional rung.

**Decided:** (A), with curves as today, and (ii): series are left out of this epic, because they get an API design of their own.

### 5. Deleting a component that is referred to — **Decided** (owner, 2026-10-02)

- **Option A: refuse with 409, as a project with networks is refused** (`app.py:243`; `routes.py:203-215`). The problem's `errors` lists each referrer as `Generator.wind.bus`. Only `required` referrers block. `advisory` ones (a `carrier`, GlobalConstraint `bus`, Shape `idx`) become warnings (Decision 7).
- **Option B: A, plus `?cascade=true` that deletes the referrers too,** recursively. #431 gives the API this shape (`DELETE /projects/{p}?cascade=true`). It is riskier here, because a deleted Bus takes every generator, load and line on it.
- **Option C: null the references.** Not possible for a required `bus`.
- **Option D: no guard of its own.** Leave it to Decision 6's save check, which answers 422 `invalid-network-values` located at the referrers. It is the wrong status for "you may not delete this".

**Also:**
- **The instance-level referrer search belongs in the composer or `tz_ps_models`, not the route.** It reads `ParameterType.references`, `PortFamily.references` (`bus2…`) and `type_from_field` (Shape `idx`). The route's type-level `referenced_by` (`routes.py:803-811`) misses the last two (probe), so it should move down beside the search and gain them. #454's reference view then shows the corrected list without frontend work.
- `DELETE` answers 200 with `{version_id, warnings}` rather than 204, so a client can chain `If-Match` (Decision 8).

**Recommendation:** A, with the referrer search in the composer; B left to a later part, behind the same flag name as #431.

**Decided:** A in sub-issue 3, with the referrer search in the composer. B, behind `?cascade=true` as #431 has it, comes later in this epic as sub-issue 9.

### 6. How strictly references are enforced, and on what declaration — **Decided** (owner, 2026-10-02)

- **Which declaration** (the base has #453's; #472's is parallel):
  - **(i)** #453's `FieldReference` is the one source. #472's check reads `ParameterType.references` and `PortFamily.references`, through one lookup such as `ComponentType.find_reference(attribute)`, which also matches port-family members. `referenced_type` and `ExpandedReference` are dropped. #472's registry rows (schema v6, derived from PyPSA's `RE_PORTS_FILTER` and tested against the installed version) can replace the hand-kept `bus*` keys in `FIELD_REFERENCES` (`generate_pydantic_models.py:264-298`), and strength, `carrier`, `type`, `idx` and `carrier_attribute` stay in the table. The GlobalConstraint `bus` disagreement is settled as `advisory`, as #453 has it.
  - **(ii)** #472's facts are the source, and #453 projects `FieldReference` from them. They carry no strength, catalogue or `type_from_field`, so the projection still needs #453's table.
  - **(iii)** Both stay, and drift. They already disagree on GlobalConstraint `bus`.
- **Who reconciles:** whichever stack lands second. Both are open, and the trial merge conflicts in the files listed in point 6 above. This needs agreeing with `@jed72` before sub-issue 4.
- **If #472 has not landed when sub-issue 4 starts:**
  - **(a)** sub-issue 4 builds the check on `FieldReference` in `validate_values`, and #472 rebases onto it;
  - **(b)** sub-issue 4 waits for #472.
- **Scope of the check:**
  - **Option A: the whole network at every save** (#472 as written). A network imported with one dangling bus refuses every edit, even an unrelated one, until it is fixed. The batch route (Decision 9) is then the way to fix it.
  - **Option B: only the references this write touches,** plus the delete guard. An unrelated edit to a broken network succeeds, and a full check stays available as `Network.validate()` (#472).
  - **Option C: HTTP only;** the Python save stays lenient. Two behaviours for one model.
- **Strength:** `required` is refused with 422. `advisory` is saved and warned about (Decision 7). `strength: None` (the `attribute` kind, GlobalConstraint `carrier_attribute`) is not checked. An empty or absent reference is not checked, as #472 has it.
- **`type_from_field`** (Shape `idx`): resolved against the type named by `component`. It is `advisory` (`generate_pydantic_models.py:288-292`).
- **`also_catalogue`:** satisfied by a component of the target type or a catalogue entry (Decision 12).
- **Forward references:** the Python add stays lenient (#280). A batch is checked once, after all its operations.

**Recommendation:** (i), (a) and Option A, so that one rule holds everywhere and #453 stays the source the framework routes already publish. Agree (i) with `@jed72` before #472 merges, since it changes #472's generator and model changes.

**Decided:** (i) and (a). The owner agreed with `@jed72` that the owner's stacks and this epic land first. `@jed72`'s stack (#441 → #468 → #470 → #471 → #472) rebases onto them, and the stack's fluent API follows once they have landed. So #453's `FieldReference` is the one source, sub-issue 4 builds the check on it, and #472 is reconciled onto that check. Scope: Option A, the whole network at every save.

### 7. How a warning reaches the client — **Decided** (owner, 2026-10-02)

- **Option A: a `warnings` array in the write response,** `[{type, location, message}]`, with `type` a slug such as `unresolved-advisory-reference`. The SDK reads it, because it reads bodies only.
- **Option B: a `Warning` header.** RFC 9111 removed it, and the SDK cannot read headers (`frontend/orval.config.ts:28`).
- **Option C: no warnings on write, and a `GET …/networks/{n}/problems` report** built on `Network.validate()` (#472).
- **Option D: A and C together.**

**Recommendation:** A now; C is left to a later part.

**Decided:** A now, a `warnings` array in the write response; C is left to a later part.

### 8. The shape of a component write's response — **Decided** (owner, 2026-10-02)

- **Option A: an envelope, `ComponentWrite {version_id, component, warnings}`** (for a delete, `component` is null). `ComponentPage` also gains `version_id`, and the component lists and reads set `ETag`.
- **Option B: the bare component, as today,** and the client re-reads the network for its `version_id`. That is two round trips per edit, and it races.
- **Option C: a `version_id` field inside the component body.** #429 put `version_id` in the `Network` body (`schemas.py:181-190`), but there it is a fact of the network. In a component it mixes a network fact into a component, and the body is then not round-trippable as an `Input`.

**Recommendation:** A. It changes `create_component`'s 201 body, which is a breaking change, acceptable while the API is dev-only (framework spec, Decision 9, `:309-310`).

**Decided:** A, `ComponentWrite {version_id, component, warnings}`. A cascade delete (sub-issue 9) adds the list of components removed, each as `{type, name}`.

### 9. Versions per write, and batching — **Decided** (owner, 2026-10-02)

- **Option A: one version per item write, plus a batch route.**
  - `POST …/components:batch` (or `PATCH …/components`) takes ordered operations, such as `{op: "create" | "update" | "delete", type, name, body}`.
  - It applies them all or none, checks references once at the end, and writes one version (one write on JSON, which keeps one version, `backend/CLAUDE.md:718-728`).
  - Errors are located as `operations[3].bus`.
- **Option B: one version per write, no batch.** A form save of five fields is five versions, five unsolved networks and five git commits. An imported broken network cannot be fixed under Decision 6 A, because no single write makes it whole.
- **Option C: a draft or session that accumulates edits and commits once.** It is a new stored concept, and large.

**Also:**
- Titles use fixed wording (`backend/CLAUDE.md:373-375`), in the lower-case imperative #429 chose (`change description`, `routes.py:326`): `add {token} {name}` (kept), `update {token} {name}`, `rename {token} {old} to {new}`, `delete {token} {name}`, and `edit {n} components` for a batch.
- An empty diff writes nothing (Decision 2).

**Recommendation:** A.

**Decided:** A. The frontend starts with single-component updates through the item routes, and later sends a set of edits through the batch route.

### 10. `If-Match` on component writes — **Decided** (owner, 2026-10-02)

- **Option A: optional on every component write, `DELETE` included,** as for create (`routes.py:552`). A component `DELETE` is a network update, so the warehouse guard applies. This needs `backend/CLAUDE.md:423-424` ("`DELETE` takes no `If-Match`") narrowed to say it is about a network or project delete, whose storage takes no guard.
- **Option B: required on `PATCH`, `DELETE` and batch** (428 Precondition Required). Safer for a UI, but it breaks Python-style and script clients that create blind, and it is unlike #429's optional guard.
- **Option C: optional, and a `DELETE` takes none,** copying the network rule. That rule's reason does not hold here.

**Also:** a no-op write answers 200 whatever `If-Match` says (Decision 2, `backend/CLAUDE.md:425-431`). A `DELETE` of a component that is already absent is a 404 `component-not-found`, not a no-op, because the client named a component.

**Recommendation:** A.

**Decided:** A. `If-Match` is optional on every component write, `DELETE` included.

### 11. Listing: paging and filtering — **Decided** (owner, 2026-10-02)

- **Option A: none, as today.** An imported network's `generators` can be large, and `GET …/components` returns everything.
- **Option B: `limit`/`offset` and `total` on `GET …/components/{type}`,** as `ProjectPage` has (`schemas.py:144-148`), in insertion order. Add `?name_prefix=` for pickers. `GET …/components` (all types) is unchanged.
- **Option C: cursor paging.**

**Also:**
- `ComponentPage` keeps its name or is renamed; renaming it "is component work" (`docs/specs/2026-09-21-networks-crud-design.md:436`).
- `NetworkPage` is still unpaged (`schemas.py:193-194`); #327 is open. Both must use one envelope.
- The framework routes are unpaged by decision (framework spec, Decision 10, `:323-328`), which is no precedent here: 15 types against an imported network's thousands of components.

**Recommendation:** B.

**Decided:** B. `limit`/`offset` and `total` on `GET …/components/{type}`, with `?name_prefix=`. **Amended on review (owner, 2026-10-03):** the list is in name (code-point) order, not insertion order, because a saved network holds its components in key order and every read reloads it. `name_prefix` ignores case and full- or half-width forms (NFKC, then casefold), as #337 sets out for project and network names, while addressing a component stays exact.

### 12. The standard-type catalogue — **Decided** (owner, 2026-10-02)

The framework routes now exist (`routes.py:660-770`), so the catalogue can hang off them.

- **Option A: `Framework.list_standard_types(component_type)` in the protocol,** implemented by PyPSA from `build_standard_type_table`. Add `GET /frameworks/{f}/component-types/{type}/standard-types` (for `line_types` and `transformer_types`), with each entry's name and values, cached on `Framework.revision` as its siblings are. The revision digest (`framework.py:132-144`) gains the catalogue. The `also_catalogue` check uses the same method.
- **Option B: the catalogue's names inline on `ComponentTypeDescription`** for the target type (a `standard_types: [name]` field). One fetch and one tag, and enough for a picker. A form that prefills a type's values would need A later.
- **Option C: no check;** any string passes for an `also_catalogue` field (#472 skips `type` today). The route is deferred.

**Recommendation:** A, as a small rung after the references check.

**Decided:** A, as a small rung after the references check.

### 13. Error types — **Decided** (owner, 2026-10-02)

- **Option A: reuse what exists, and add one new type.**
  - The new one is 409 for the delete guard: `component-referenced`, or `component-has-referrers` to mirror #431's `project-has-networks` (`app.py:243`).
  - An unresolved required reference is 422 `invalid-network-values`, as #472 maps it (its `InvalidNetworkValuesError` with `errors` located like `Generator.wind.bus`). If #472 has not landed, sub-issue 4 adds that mapping.
  - Also reused: a rename collision is `component-exists`, a missing component is `component-not-found`, and an inline series or a cleared required field is `invalid-component-attributes`.
- **Option B: a distinct type per new cause:** the delete-guard slug, `reference-not-found` (422) and `component-name-reserved` (for `.`/`..`). Clients can then branch on the cause, but there are more slugs to keep.

**Also:** the contract's 409 "a referenced component does not exist" (`core-api.yaml:1509-1513`) is corrected either way. #472 already moves it to the 422 text; if #472 has not landed, sub-issue 4 does.

**Recommendation:** A, with `component-has-referrers` for consistency with #431, plus `component-name-reserved` only if Decision 1 A is taken.

**Decided:** A, with `component-has-referrers` (409) for the delete guard, and `component-name-reserved` for `.` and `..` (Decision 1 A).

### 14. Typed or generic routes (#24) — **Decided** (owner, 2026-10-02)

- **Option A: keep one generic `{type}` route family with typed, discriminated bodies,** as today (`core-api.yaml:1432-1544`; `components.gen.yaml:4273-4382`). Orval emits one hook per operation, with a union type. The server stays framework-neutral (`schemas.py:229-232`). The base strengthens this option: a client now builds a form for any type at run time from `GET /frameworks/{f}/component-types/{type}`, which is what #454's reference view does.
  *Superseded by #520:* the `{type}` routes stay, but their bodies are one generic component body, not typed, discriminated schemas (`docs/specs/2026-10-05-generic-component-bodies-design.md`).
- **Option B: per-type paths** (`/components/generators`), as `@Adam-Mould` suggested on #24. The SDK gets per-type hooks. But the contract grows by about 15 types × 5 operations, it is framework-specific in a neutral layer, and it must be regenerated on every registry change.
- **Option C: A on the wire, plus thin per-type wrappers in the frontend** over the generated union hooks.

**Recommendation:** A (C is the frontend's choice later), and close #24 with that answer.

**Decided:** A. #24 is closed with this answer; C is the frontend's choice later.

### 15. What the update path builds on while `@jed72`'s stack is open — **Decided** (owner, 2026-10-02)

Sub-issues 2, 5 and 6 need an in-memory update. On the base, the only one is `add_or_replace`, which drops the series (point 3). #468's `ComponentHandle` is the update API, but it is not on the base, and #441 under it renames the methods every route calls.

- **Option A: wait for #441 and #468.** Sub-issue 2 starts when #468 has merged, and applies the merge patch through `handle.set` / `set_curve` / `clear`. Nothing is built twice, but this epic's order then depends on another person's stack.
- **Option B: build a small composer update on the base,** such as `Network.update_component(type, name, set=…, clear=…)`, that keeps the series, and switch it to `ComponentHandle` when #468 lands. The epic is not blocked, but there are two update APIs for a time, and #468 must be rebased over it.
- **Option C: build the merge patch on `ComponentHandle` in this epic,** taking #468's design into sub-issue 2. It duplicates `@jed72`'s open work.

**Recommendation:** B. Under Decision 6's agreement, #441 and #468 land after this epic, so Option A would block it. `Network.update_component` keeps the series and is the update API the routes use. `@jed72`'s `ComponentHandle` later builds on it or replaces it, as `@jed72` chooses when rebasing #468.

**Decided:** B. `Network.update_component(type, name, set=…, clear=…)` on the base, keeping the series.

## Changes by package

- **`tz_ps_models`:**
  - One reference declaration (Decision 6): `FieldReference` stays, and a lookup that matches port-family members, such as `ComponentType.find_reference(attribute)`.
  - The reference check in `validate_values`, by strength, returning advisory problems instead of raising them (sub-issue 4, or #472 reconciled onto it).
  - The type-level `referenced_by`, moved down from `routes.py:803-811` and extended to port families and `type_from_field`.
  - Refuse assigning `name` on an attached component, or route it through the network.
  - If Decision 12 A: `Framework.list_standard_types`, and the catalogue in `Framework.revision`.
- **`backend/ci_scripts/generate_pydantic_models.py`:** only if Decision 6 (i) takes #472's registry rows for the `bus*` keys.
- **`tz_ps_pypsa`:** `PyPSAFramework.list_standard_types`.
- **`tz_ps_composer`:**
  - A referrer search over `FieldReference`, the port families and Shape `idx`, such as `Network.list_referrers(component_type, name)`.
  - The rename method, which re-keys and rewrites references (named in sub-issue 5).
  - A batch apply, built on `Network.update_component` (Decision 15 B) and the existing add and remove, so a batch saves once.
  - The delete-guard error (Decision 13).
- **`tz_ps_http`:**
  - `GET`, `PATCH` and `DELETE …/components/{type}/{name:path}`, and the batch route.
  - The `ComponentWrite` envelope, and `version_id` on `ComponentPage`.
  - `ETag` on component reads.
  - Paging parameters.
  - The array refusal on component bodies.
  - The delete-guard mapping in `app.py`, and `InvalidNetworkValuesError` if #472 has not added it.
  - Merge-patch media-type handling (FastAPI parses only `application/json` by default).
  - If Decision 12 A: the standard-types route beside `get_framework_component_type`.
- **`contracts/openapi/core-api.yaml`:**
  - The new operations, now referencing `ComponentUpdate`.
  - The envelope schemas.
  - The corrected 409/422 texts.
  - The `Location` of a create now points at the item.
- **`backend/ci_scripts/generate_openapi_components.py`:** only if `Update` needs a nullable property per field for merge-patch `null`. Today its properties are `Input`'s, which have no `null` (`components.gen.yaml:157`).
- **`frontend`:** regenerate the SDK only (no UI).
- **`backend/CLAUDE.md`:**
  - The HTTP resource rules for item addressing, merge patch and batch.
  - `DELETE` and `If-Match` (`:423-424`) narrowed to network and project deletes.
  - The rename verb.
  - The reference rule, and the one declaration.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| One component is read by type and name, including a name with `/` | BDD (`api_lifecycle`): create bus `north/south`; `GET …/buses/north/south` answers it with `version_id` and `ETag`; an absent name answers 404 `component-not-found`. |
| A write answers its version | BDD: create, then `PATCH` with `If-Match` taken from the create's `version_id` succeeds; a reused one answers 412. |
| A merge patch carries forward and clears | BDD: set `p_nom`; a `PATCH` naming only `marginal_cost` keeps `p_nom` and the uploaded series; `null` clears `p_nom`; `null` on `bus` (`required: true` on the framework route) answers 422. |
| A no-op patch follows #429's rule | BDD, on both backends: an unchanged `PATCH` writes no version, and with a stale `If-Match` answers 200 and the current `version_id`. |
| Inline series are refused | BDD: `POST` and `PATCH` with an array answer 422 `invalid-component-attributes` located at the attribute. |
| Expanded ports and curves | BDD: `PATCH` a Link adds `bus3` and `efficiency3` and clears them with `null`; a curve round-trips through `GET`. |
| Rename keeps references whole | BDD: rename bus `a` to `b`; the generators and the Link's `bus2` on it now name `b`; their series survive; a collision answers 409 `component-exists`. Composer test: `component.name = …` on an attached component is refused. |
| Delete is guarded | BDD: deleting a bus with a generator answers 409, listing `Generator.g.bus` and `Link.l.bus2`; deleting a carrier a generator names succeeds with a warning; deleting the generator, then the bus, succeeds. |
| `referenced_by` is complete | BDD (`framework_description`): Bus `referenced_by` includes the Link and Process `bus` port family; Line's includes Shape `idx`. |
| References are enforced by strength | BDD: a generator on a missing bus answers 422 `invalid-network-values` located at `Generator.g.bus`; a missing carrier saves, with a `warnings` entry; a GlobalConstraint `bus` naming no bus saves with a warning; Line `type` naming a catalogue entry saves. |
| A batch is one version and all or nothing | BDD: a batch creating a bus and a generator on it lands as one version titled `edit 2 components`; a batch whose third operation fails writes nothing and locates the error at `operations[2]`. |
| Lists page and filter | BDD: `limit`/`offset`/`total` on `…/generators`; `name_prefix` narrows; out-of-range is 422 `validation-failed`. |
| An edit drops results | BDD: solve, `PATCH` a generator; the network's status is `not_run` and `GET …/results` with no version still reports the solved version. |
| Contract and routes agree | `api_contract_conformance.feature`, both ways (existing). |
| A cascade removes the dependents | BDD: `DELETE …/buses/b?cascade=true` removes the bus, the generators and loads on it and the lines ending at it, in one version titled `delete bus b and 3 referrers`, and answers each one removed; a carrier a generator names is not removed; without `cascade` the same delete answers 409. |
| The catalogue is served | BDD: `GET /frameworks/pypsa/component-types/line_types/standard-types` lists the shipped types, with the framework's `ETag`, and a 304 to it; an unknown framework answers 404 `framework-not-found`. |

Each pinning test is proven by breaking the code.

## Sub-issues

1. #484 — Read one component, and answer the version from every component route
2. #485 — Update a component with a merge patch
3. #486 — Delete a component, refused while a required reference names it
4. #487 — Enforce references on write, and return warnings
5. #488 — Rename a component and rewrite what refers to it
6. #489 — Several component edits in one version
7. #490 — Page and filter a component list
8. #491 — Serve a framework's standard-type catalogue
9. #492 — Delete a component together with what requires it

## What this leaves to a later part

- The frontend component editor, starting with one update per save through the item routes and moving to the batch route for a set of edits (Decision 9): forms built from the framework routes, pickers from `referenced_by` and paged lists, the warnings UI, and a 412 Reload. #454's DataGrid is the base for its tables.
- A `GET …/networks/{n}/problems` report built on `Network.validate()` (Decision 7 C, #472).
- Allowed values and limits, once a framework supplies them.
- A series API design, a read of a network's input series included, as its own epic (Decision 4).
- A network-level `PUT`, if still wanted once a series read exists.
- A description or component write that does not load the whole network (PR #429, "Needs decision" point 5): a warehouse content form that changes the document alone.
- Geospatial roles and map routes (framework spec, Decision 8).
- Custom, user-defined component types and their JSON-Schema forms (#24, point 3 from `@Adam-Mould`).

## Could not verify

- That PyPSA 1.3.0 raises `ConsistencyError` for a missing bus and only warns for a missing carrier. This is taken from the framework spec (`:79-81`); no solve was run.
- How Orval encodes a path parameter holding `/`, and whether it supports `application/merge-patch+json` request bodies.
- Whether `<Type>Update` must allow `null` per property for merge patch to type-check in the generated Zod (`components.gen.yaml:157` reuses `Input`'s properties).
- That the frontend suite and Biome pass on the combined base; only the backend suite was run.
- How #472 will be reconciled with #453. The conflict files come from a trial merge onto the base, aborted unresolved. `@jed72` has agreed to rebase onto this epic (Decision 6).
- That #441 → #468 → #472 still pass once rebased onto the base; their `routes.py` changes were read, not run.
- The cost of a whole-network load and save per component write on a large imported network, which was not measured.
- Real component counts in the networks users import, which bear on Decision 11.
