Owner: @jdunkerley

This epic holds the design. After that, the spec
is the source, and this body links to it.

It was researched on `main` at `f0c57b3d`. Paths are relative to the repository root.

## Goal and scope

A client can find out, from the API alone:
- which frameworks the deployment has installed;
- which component types each framework defines;
- for each type, every field's:
  - name, value type, unit and default;
  - whether it is required;
  - whether it can be a per-timestep series or a curve;
  - whether it is an input or a solve output;
  - its description;
  - which component type it refers to, if any.

The frontend can then show components, and later edit them, without hard-coding PyPSA.

**In scope:**
- read-only `GET` routes and their contract schemas;
- the metamodel facts those routes need, added to `tz_ps_models`' `ParameterType` and
  `ComponentType`, and emitted by the PyPSA model generator;
- caching headers;
- the SDK;
- the New network dialog's framework select (from #324);
- a read-only reference view.

**Out of scope:**
- component editing;
- enforcing references on write;
- geospatial facts: coordinate and geometry roles, type topology and a coordinate system
  (Decision 8, revisited later);
- map or GeoJSON routes;
- storing a network's CRS.

## Why this is not trivial

1. **The HTTP layer cannot read the registry that holds the facts.** Neither `tz_ps_http` nor
   the composer may import `tz_ps_pypsa` (`backend/pyproject.toml:269-278, 289-295`). So the
   description must come from the framework-neutral `Framework` → `ComponentType` →
   `ParameterType` objects (`tz_ps_models/framework.py:98-101`, `component.py:763-822`,
   `parameter.py:112-142`).
2. **Those objects hold less than the registry does.** `ParameterType` holds only `name`,
   `framework_name`, `value_type`, `series_support`, `display_name`, `description` and
   `is_output_field` (`parameter.py:122-142`). The registry row also holds `unit`, `default`
   and `status` (`tz_ps_pypsa/registry/vocabulary.py:62-71`). Today:
   - **Unit** is folded into the description as `[kV]` (`ci_scripts/generate_pydantic_models.py:109-111`).
   - **Default** is only `json_schema_extra={"registry_default": …}` on the model class
     (`models/generator.py:59`). The repo rule is "`ParameterType` carries no default field;
     add one with the code that reads it" (`backend/CLAUDE.md:470-472`).
   - **Required** is computed as `Attribute.is_required_input` (`vocabulary.py:96-106`), and
     shows only as a pydantic required field on the model class.
   - **Curve capability** exists only in ClassVars on the model class (`models/generator.py:37-44`).
   - **Input port families** (`bus2`, `efficiency2`) exist only in the registry's
     `port_expansion`. `ComponentType` holds only the output pattern (`component.py:788-797`;
     the gap is noted at `backend/CLAUDE.md:476-484`).
   - **Allowed values and limits** exist nowhere except prose, for example Generator
     `control` "must be PQ, PV or Slack" (`models/generator.py:53-58`).
   - **Display names** are generated mechanically, as in `V Nom` (`generate_pydantic_models.py:225-227`).
3. **The generated models are drift-checked by a test.** #403 added a pytest test that fails
   when the committed models differ from the generator's output, since `make models-check`
   (`backend/Makefile:67-68`) runs in no workflow. The facts this epic adds are emitted by the
   same generator, so that test covers them.
4. **Units need cleaning.** Of 454 attribute rows, 138 have the unit `n/a` and one has `nan`.
5. **References are not declared anywhere.**
   - Every `bus`, `bus0`, `bus1`, `carrier` and `type` field is a plain `string` in the registry.
   - Some references are polymorphic: Shape's `component` plus `idx` can name any component.
   - Some name an attribute, not a component: GlobalConstraint's `carrier_attribute`.
   - Line `type` and Transformer `type` may name a standard type from the shipped catalogue
     instead of a component (`registry/__init__.py:51-77`).
6. **Integrity is not checked on write, and PyPSA is strict about some references and not
   others.**
   - `Network.add_component` checks only the type and duplicates
     (`backend/src/tz_ps_composer/network.py:419-434`).
   - A component naming a missing bus is saved. It fails only at solve: PyPSA 1.3.0
     `optimize()` raises `ConsistencyError`, "generators have buses which are not defined".
   - An undefined carrier is only a warning.
   - So a reference needs a strength.
7. **Geospatial facts are ambiguous, and partly lost.** Left to a later epic (Decision 8);
   kept here for that work.
   - Bus `x`/`y` are longitude and latitude, with default `0` and unit `n/a`, in the SRID
     `n.srid`. PyPSA's default is EPSG:4326.
   - `NetworkModel` carries no SRID or CRS, so an imported CRS is dropped.
   - Line `x` is reactance in Ohm and Transformer `x` is per unit, so detecting a role from the
     field name would be wrong.
   - Shape `geometry` is WKT (`models/shape.py:26-29`).
   - Lines and links have no geometry attribute.
   - A default of `0,0` cannot be told apart from a real position.
8. **An operation id is taken.** The existing `/component-types` is `list_component_types`
   (`routes.py:508-523`, `core-api.yaml:1032-1047`). It is removed (Decision 9), and the new
   routes keep their own ids.

## Already there

- **`GET /component-types`** (`routes.py:508-529`, `core-api.yaml:377-417`).
  - It answers `registry_revision` (a sha256 of the token/name pairs) and
    `[{url_token, component_type}]`, as a union across frameworks.
  - It has no framework, no fields and no caching headers. There is no `ETag` anywhere in the API.
- **Frontend:**
  - only a test calls `useListComponentTypes` (`src/test/stack.test.tsx:4,19`);
  - the New network dialog hard-codes `DEFAULT_FRAMEWORK = "PyPSA"`, with the note "No route
    lists the registered frameworks" (`frontend/src/features/networks/new-network-dialog.tsx:38-39`);
  - react-query's default `staleTime` is 30 s (`frontend/src/router.tsx:12`).
- **`contracts/openapi/components.gen.yaml`** already holds, per type, the default, required and
  description of each input field. It covers one framework, is fixed at build time, and folds
  the unit into the description (`:516-596`).
- **Discovery** runs once per process at startup (`tz_ps_http/app.py:345-351`), so installing a
  new framework means a redeploy. #343 (merged) also discovers on the first registry read,
  for notebooks.
- **Versions:**
  - the `Framework` protocol has none (`framework.py:88-101`);
  - PyPSA's version is readable (`registry/__init__.py:86-95`, "1.3.0");
  - a network stores only `framework_name` (`tz_ps_models/network.py:74`);
  - a registry bump may not narrow an attribute (`Makefile:49-56`).
- **Sizes:** 1 framework, 15 served types and 436 fields, with at most 64 fields per type. It is
  about 100 KB of JSON in all.
- **Related:**
  - **#324** (open): `GET /frameworks`, and the dialog select.
  - **#343** (merged): discovery on the first registry read.
  - **#403** (merged): typed expanded ports, and the models drift test. It edited the same
    generator; the port data this epic reads is unchanged.
  - **#149**: series capability as a predicate.
  - **#245**: a curve's x axis is not surfaced.
  - **#24**: typed against generic component API.
  - **#386** (contract-first HTTP types, all Open): it recommends named schemas only,
    every response property `required`, nullable as `type: [T,'null']`, a small keyword subset,
    and hand-written headers.

## Decisions

### 1. The shape of the resources — **Decided**

- **Option A: nested.** `GET /frameworks`, `GET /frameworks/{framework}`,
  `GET /frameworks/{framework}/component-types` (summaries) and
  `GET /frameworks/{framework}/component-types/{type}` (with its fields).
  - It mirrors `/projects/{p}/networks/{n}/components/{type}`.
  - It keeps each route to one framework's spellings, "never a dictionary flattened across all
    of them" (`backend/CLAUDE.md:375-377`).
- **Option B: flat, with a filter.** `GET /component-types?framework=…&include=fields`. It grows the
  union route that `CLAUDE.md` warns against.
- **Option C: one document per framework.** `GET /frameworks/{f}` returns every type and field,
  about 100 KB. One request, but heavy for a view that needs one type.

**Decided:** A. The list gives per-type summaries: `component_type`, `url_token`,
`description` and `field_count`. The detail gives the fields. Add
`?include=fields` to the list only if the frontend proves it needs everything at once.

### 2. Identifiers — **Decided**

- **The framework segment** is the registered name, matched normalised as everywhere else
  (`framework.py:25-28, 59-62`; `NetworkCreate`, `routes.py:227`). The body carries the declared
  spelling, `PyPSA`.
- **The type segment:**
  - **Option A: `url_token`,** the same value as the components route's `{type}`
    (`routes.py:95, 415`).
  - **Option B: the class name,** such as `Generator`. It is a second spelling in URLs, against
    the plural-URL rule (`CLAUDE.md:364-367`).
  - **Option C: a qualified id,** such as `PyPSA.Generator`. It is unnecessary once the route is
    nested.

**Decided:** A. Each body carries both `component_type` and `url_token`. The new
operation ids are `list_frameworks`, `get_framework`, `list_framework_component_types` and
`get_framework_component_type`.

### 3. Which facts a field carries, and whether the schema is framework-neutral — **Decided**

- **Option A: a neutral `FieldDescription`.** It carries:
  - `name`, `display_name` and `description`;
  - `value_type`: `bool`, `int`, `float` or `string` (`parameter.py:99-109`);
  - `unit`, nullable;
  - `default`, nullable, typed as `Network.metadata` is (`core-api.yaml:219-222`);
  - `required`;
  - `series_support`: `none`, `optional` or `required`;
  - `is_output`;
  - `curve`, nullable: `{x, scaled_by, one_sign}`, which closes #245;
  - `references` (Decision 7).

  The type also carries `port_families`: `[{name, base, input}]`. Every fact maps to data
  PyPSA already has, and a second framework fills the same schema.
- **Option B: PyPSA's table as it is,** with `type: "static or series"`, `status: "Input (required)"`
  and raw default strings. It leaks vocabulary the repo already interprets once
  (`vocabulary.py:1-14`), and `"Input (required)"` does not mean "must be written"
  (`vocabulary.py:96-106`).
- **Option C: A, plus an open `framework_extras` object.** An escape hatch, but it is an
  unbounded, untyped surface.

**Decided:** A.
- **Allowed values and limits** are omitted until a framework supplies them.
- **Units:** a unit of `n/a`, `""` or `nan` becomes `null`.
- **Defaults** are read with `parse_default` (`vocabulary.py:199-220`), with non-finite values
  sent as the `ExtendedFloat` strings.

### 4. Built from the metamodel, or a checked-in document — **Decided**

- **Option A: built per request from the registered `Framework` objects.**
  - It respects the import rules, and serves any installed framework, including test stubs.
  - It needs Decision 3's facts added to `ParameterType` and `ComponentType`, and emitted by
    `generate_pydantic_models.py`.
  - Drift is held by making `models-check` enforced.
- **Option B: a checked-in JSON document per framework,** generated by a CI script. It bypasses
  the metamodel, so a stub framework has no description, and it is a third copy of the registry.
- **Option C: read `pypsa.gen.json` directly.** The import rules forbid it (`pyproject.toml:289-295`).

**Decided:** A.
- **No memoising:** it is computed per request, since tests register stub frameworks
  (`CLAUDE.md:380-381`) and the work is about 436 small objects.
- **Drift:** #403's test already fails when the committed models differ from the
  generator's output, and it covers the new facts. No CI change is needed.
- **The repo rule:** the "no default field" rule (`CLAUDE.md:470-472`) goes in the same PR,
  because this epic is the code that reads the default.

### 5. Caching — **Decided**

- **Option A: `ETag` is the revision** (a sha256 of the whole description, not only the
  spellings), with `Cache-Control: no-cache`. The browser revalidates, and gets a 304, with
  no client code. It stays correct across a redeploy.
- **Option B: `Cache-Control: max-age=N`.** It sends no revalidation traffic, but is stale for up
  to N after a deploy.
- **Option C: no headers,** and the frontend sets `staleTime: Infinity` on these queries through
  an Orval per-operation override.

**Decided:** A and C together.
- **The ETag** is hand-written, since #386 keeps headers out of generation.
- **The revision** moves onto `Framework` as `revision`.
- **`/component-types`** is removed (Decision 9), so its digest goes with it.

### 6. Versions — **Decided**

- **Option A: the description carries `version`** (PyPSA's `1.3.0`) and `revision`, and networks
  stay unpinned, as today (`network.py:74`). The narrowing gate protects stored networks.
- **Option B: networks pin a framework version, and the API serves several.** A deployment ships
  one registry (`registry/__init__.py:31`), so this is a large change.
- **Option C: no version.** It fails #324's acceptance criterion.

**Decided:** A. `Framework` gains `version: str | None`, defaulting to `None`, and
`PyPSAFramework` implements it.

### 7. References between fields — **Decided**

- **How a reference is declared:**
  - **Option A: `references` on the field.**
    - `{kind: "component", component_types: ["Bus"], strength: "required" | "advisory", also_catalogue: bool}`.
    - `{kind: "component", type_from_field: "component"}`, for Shape's `idx`.
    - `{kind: "attribute", component_type: "Carrier"}`, for `carrier_attribute`.
    - The target is always the component's `name`.
  - **Option B: a reference value type** (`ValueType.REFERENCE`). It breaks `ValueType` as the
    stored scalar type (`parameter.py:99-109`).
  - **Option C: a JSON Schema `$ref`.** It is the wrong tool: `$ref` composes schemas, and does not
    model a foreign key between instances.
- **Where PyPSA's references come from.** The registry holds none, so:
  - **(i) a hand-kept table in `generate_pydantic_models.py`:**
    - `bus`, `bus0`, `bus1` and the `bus` port family → Bus, `required`;
    - GlobalConstraint `bus` → Bus, `advisory`;
    - `carrier` → Carrier, `advisory`;
    - Line `type` → LineType and Transformer `type` → TransformerType, each with
      `also_catalogue`;
    - Shape's `component`/`idx`;
    - GlobalConstraint's `carrier_attribute`.

    A test checks that every input `string` field named `^bus\d*$` or `carrier` has an entry,
    and that every target type exists.
  - **(ii) a name heuristic at run time.** It is fragile: Bus `generator` is an output name.
  - **(iii) parsing the descriptions.** It is fragile.
- **Direction.** Forward, on the field. The reverse, `referenced_by: [{component_type, field}]`,
  is computed on the type detail from the same data, because editing will need "what points
  at this Bus" for its delete guard and pickers.
- **Integrity on write** is unchanged here. `strength` is how the editing epic decides what it
  refuses and what it only warns about.

**Decided:** A, with (i), and `referenced_by` computed on the detail.

### 8. Geospatial fields — **Decided: left out of this epic**

The owner will revisit geospatial later. This epic adds no `role`, `topology` or `default_crs`;
the options below are kept for that work.

- **How they are marked:**
  - **Option A: a `role` on the field:** `longitude`, `latitude`, `geometry_wkt` or `null`. PyPSA
    sets it on Bus `x`/`y` and Shape `geometry`, never by field name, because of Line `x`.
  - **Option B: a `topology` on the type:**
    - `node`: Bus;
    - `attached`: one required Bus reference (Generator, Load, Store, StorageUnit, ShuntImpedance);
    - `branch`: `bus0`/`bus1` (Line, Transformer);
    - `multi_branch`: a branch plus a `bus` port family (Link, Process);
    - `shape`: Shape;
    - `none`: Carrier, the standard types and GlobalConstraint.
  - **Option C: both,** with `topology` derived in the route from `references` and `role`, so the
    two cannot disagree.
- **The coordinate system:**
  - **(i)** the framework description states `default_crs: "EPSG:4326"`, and the contract says a
    network's own CRS is not yet stored;
  - **(ii)** add `crs` to `NetworkModel`, and carry it through import.
- **What a map layer needs, and this provides:**
  - which types are points, and which are attached to a point, so they are drawn at their bus;
  - edges, from their bus references;
  - a line's route from a Shape row (`component=Line`, `idx=<name>`), or else a straight
    segment between the buses.

  The role's description records that a default of `0,0` means "no position".

**Recommendation when revisited:** C; CRS option (i) first, and (ii) with map work.

### 9. #324, #386 and the old `/component-types` — **Decided**

- **Decided:** `/component-types` is **removed**, as the API is still dev-only. Sub-issue 2
  removes it with its contract entry, schemas and SDK hook, once the type list replaces it.
- **Decided:** absorb #324 as sub-issue 1, and keep the new schemas within #386's subset.

- **#324:**
  - **(a)** absorb it as sub-issue 1;
  - **(b)** keep it as a prerequisite outside the epic;
  - **(c)** leave it, and start the epic at component types.
- **#386:** no ordering dependency, as long as the new schemas stay inside its recommended
  subset. That means named schemas, every response property required, nullable as
  `[T,'null']`, and named enums (`SeriesSupport`, `ReferenceStrength`, `ReferenceKind`). Whichever lands second regenerates.
**Decided:** absorb #324 (a). Its "accepted formats" is not in the model, so it is
dropped. The #386 subset as above.

### 10. Paging and search — **Decided**

There are 15 types and 436 fields in all.

**Decided:** no paging or search. Lists come in a stable order: types by `url_token`,
fields in their declared order.

### 11. The unit in the description — **Decided**

- **Option A: stop folding the unit into the description,** now that `unit` is its own fact.
- **Option B: keep it in both places.**

**Decided:** A. The generated models' descriptions change once, in the PR that adds
`unit`.

## Changes by package

- **`tz_ps_models`:**
  - `ParameterType` gains `unit`, `default`, `required`, `curve` and `references`;
  - `ComponentType` gains `port_families`;
  - `Framework` gains `version`;
  - new small models and StrEnums in `parameter.py` and `component.py`.
- **`backend/ci_scripts/generate_pydantic_models.py`:** it emits the new facts, with unit
  cleaning and the references table.
- **`tz_ps_pypsa`:** `PyPSAFramework.version`, and the regenerated models.
- **`tz_ps_http`:**
  - four routes under the `registry` tag, and `/component-types` removed;
  - the revision and `ETag`;
  - the schemas `Framework`, `FrameworkPage`, `ComponentTypeSummary`,
    `ComponentTypeSummaryPage`, `ComponentTypeDescription`, `FieldDescription`,
    `CurveSupport`, `FieldReference`, `PortFamily` and `IncomingReference`.
- **`contracts/openapi/core-api.yaml`:** the four paths and those schemas;
  `/component-types` and `ComponentTypesResponse` removed, and the two descriptions that
  point readers at `GET /component-types` (`:26`, `:108`) pointed at the new routes.
- **CI:** `contracts/**` added to `backend.yml`'s `paths:`, unless #386 has already done it.
- **`frontend`:**
  - the SDK regenerated, and `src/test/stack.test.tsx` moved off `useListComponentTypes`;
  - `staleTime: Infinity` on these queries;
  - a framework select in `new-network-dialog.tsx`;
  - a read-only component-type reference view.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The old route is gone | Conformance: `/component-types` is in neither the contract nor the app. |
| Frameworks are listed | BDD: PyPSA is listed with version `1.3.0` and a revision; `GET /frameworks/pypsa` matches case-insensitively; an unknown framework answers 404 `framework-not-found`. |
| Types and fields are described | BDD, on the Generator detail: `bus` is required and refers to Bus (`required`); `p_nom` has unit `MW` and default `0`; `p_max_pu` has series support `optional`; `p` is an output; `marginal_cost` has a curve with x `p_pu`, scaled by `p_nom`. An unknown type answers 404 `component-type-not-found`. |
| References are declared both ways | BDD: Bus `referenced_by` includes `Generator.bus` and `Line.bus0`. A generator test: every `bus*` and `carrier` string input has a table entry, and every target type exists. |
| It revalidates cheaply | BDD: a repeat GET with `If-None-Match` answers 304. |
| The contract and the routes agree | `api_contract_conformance.feature` (existing, in both directions). |
| The generated models cannot drift | #403's existing test, which compares the committed models with the generator's output. |
| A framework without the new facts still works | A `tz_ps_models` test: a stub framework serves `null`s, not errors. |
| The UI uses the description | Vitest with MSW: the dialog offers the listed frameworks and preselects a single one; the reference view shows a type's fields, and a reference links to its target type. |

Each pinning test is proven by breaking the code.

## What this leaves to a later part

- **Component editing:**
  - enforcing references on write: refusing a `required` reference that is missing, and warning
    on an `advisory` one;
  - a delete guard from `referenced_by`;
  - pickers of existing components per referenced type;
  - a route listing a framework's standard-type catalogue;
  - allowed values and limits, when a framework supplies them.
- **Geospatial and map work** (Decision 8):
  - a `role` on coordinate and geometry fields, and a `topology` on types;
  - a default CRS on the framework, and `crs` on `NetworkModel`, carried through import;
  - a GeoJSON route per network: points for `node`, segments for `branch` from the bus
    coordinates, and Shape WKT where present;
  - deciding what a default `0,0` means.
- **Other:**
  - framework versions per network (Decision 6, option B);
  - #149's series predicate;
  - better display names.

## Sub-issues

1. #443 List the installed frameworks over HTTP
2. #444 Describe a framework's component types, with the facts the metamodel already holds
3. #445 Carry unit, default and required on `ParameterType`
4. #446 Describe curves and input port families
5. #447 Declare references between fields
6. #448 A read-only component-type reference view
