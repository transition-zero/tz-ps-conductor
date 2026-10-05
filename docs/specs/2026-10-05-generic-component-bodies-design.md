Owner: @jdunkerley

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/2026-10-05-generic-component-bodies-design.md`. After that, the
spec is the source, and this body links to it.

## Goal and scope

The published contract stops carrying typed, per-type component schemas. A
`<Type>`/`<Type>Input`/`<Type>Update` for each of PyPSA's 15 types, joined into discriminated
unions, gives way to one generic component body. Clients learn what a type accepts from the
framework routes (`GET /frameworks/{f}/component-types/{type}`, #449–#454). Everything that
exists only to produce, check or document the typed schemas is removed.

**Out of scope:**

- **The server's behaviour.** It is already generic, so no client sees it change:
  - `ComponentBody = dict[str, Any]`, at `schemas.py:31`;
  - `_ComponentAttributes` takes `extra="allow"`, at `schemas.py:229-265`;
  - the `{type}` segment is a plain `str`, at `routes.py:125`;
  - per-type validation runs at runtime through `Framework.build_component` → `parse_component`, at `tz_ps_pypsa/__init__.py:32-39`.
- **The PyPSA registry and the generated Pydantic models.** The server uses both, so they
  stay; see "What stays".
- **Building component forms from the framework routes** (#505, and the component editor in
  the UI plan). This epic only makes the contract generic.

Paths are relative to the repository root. `schemas.py`, `routes.py` and `app.py` are in
`backend/libs/tz_ps_http/src/tz_ps_http/`. Researched on `main` at `8c6dd85c`.

## Background: the question this epic settles

<details><summary>The options as first posed (A, B, C)</summary>

**Option A: keep typed bodies (today).**
- The frontend gets compile-time types per component type.
- The contract states exactly what each type accepts.
- #505 could generate zod schemas from it.
- **Cost:** the contract is PyPSA-specific, so a second framework needs a second generated
  set. Every registry bump also regenerates thousands of lines (#494 changed about 4,700),
  and the contract and the framework routes describe the same fields twice.

**Option B: a generic body, with clients driven by the framework routes.**
- The contract is framework-neutral, there is far less generated code, and the framework
  description is the one source of truth for fields.
- **Cost:** no compile-time types per component type, and #505's component schemas are
  built at runtime.

**Option C: both.** A generic body, plus an optional typed SDK per framework. This is the
most work, and it keeps two descriptions.

**Nothing in the frontend uses the typed models yet** (finding, 2026-10-03): no
hand-written code imports a per-type model, so B costs the frontend only a regeneration.

</details>

## Why this is not trivial

- **Eight `$ref`s in `core-api.yaml` point into the generated file.** They need generic
  replacements:
  - `:156`, the `{type}` parameter, as `ComponentTypeUrlSegment`;
  - `:466`, `:482`, `:516` and `:585`, the read bodies, as `Component`;
  - `:560`, the batch operation's body, as `ComponentUpdate`; it is used for create too, as
    in `schemas.py:296`;
  - `:1800`, the create body, as `ComponentInput`;
  - `:1937`, the merge patch, as `ComponentUpdate`.
- **The prose says "strongly typed".** It is at `core-api.yaml:13-25`, `:45-51`, `:467`,
  `:1754-1755` and `:1785-1787`, and `:49-51` sends readers to `ExtendedFloat` in the
  generated file.
- **Four facts exist only in `components.gen.yaml` today:**
  - which floats accept `"Infinity"`/`"-Infinity"`/`"NaN"` (`ExtendedFloat`;
    `FieldDescription.value_type` is only `bool|int|float|string`, at `core-api.yaml:769-772`);
  - the curve wire grammar (breakpoint keys matching `BREAKPOINT_PATTERN`,
    `minProperties: 2`);
  - that `unmapped` is read-only;
  - the port-family member pattern.
- **The generator cannot be removed on its own.** `tests/test_generate_openapi_components.py:182-185`
  is the only drift check, since no CI job runs `make openapi-check`. So deleting the
  generated file and deleting the generator must land together.
- **One hand-written frontend site uses the generated enum.** `delete-network-dialog.tsx:9,45`
  maps `Object.values(ComponentTypeUrlSegment)` to cache keys to remove. It is called from
  `:104` and from `delete-project-dialog.tsx:72`.
- **Orval reads a pre-bundled spec.** `frontend/src/sdk/bundle-spec.ts` exists only to
  inline `components.gen.yaml` (`orval.config.ts:7-10`, `frontend/CLAUDE.md:155-158`).

### What stays (the server uses it)

- **The registry artefact, `tz_ps_pypsa/registry/pypsa.gen.json`.** It feeds
  `Framework.version`, the standard-type catalogue (`tz_ps_pypsa/__init__.py:25-27, 61-69`),
  network import (`statics.py:12`) and the reader (`tz_ps_reader_pypsa/loader.py:7,18`).
  Its generator, the narrowing check, and the `pypsa-registry-drift` and `versions` jobs
  (`backend.yml:32-161`) stay.
- **The generated Pydantic models, `tz_ps_pypsa/models/`, and `generate_pydantic_models.py`.**
  They are the per-type validation on every write (`models/__init__.py:42-66`). They are also
  `component_types` (`tz_ps_pypsa/__init__.py:18-20`), which the `{type}` resolution and the
  framework description routes read (`routes.py:1215-1272`).
- **The `build_app` OpenAPI wrapper** (`app.py:500-514`), which handles problem schemas only.
  The conformance suite also stays, apart from one dead branch. So does the SDK drift check
  (`frontend.yml:58-73`).

## Decisions

### 1. Typed (A), generic (B) or both (C) — **Decided**

**Decided:** B, a generic body, agreed by the team (reported by @jdunkerley, 2026-10-05).

### 2. Whether the generated per-type schemas are dropped or kept as documentation — **Decided**

**Decided:** dropped. Only the generic models are kept (team, 2026-10-05). The framework
routes are the documentation of each type's fields.

### 3. Whether the frontend tidy-up (`bundle-spec.ts`) is in scope — **Decided**

**Decided:** in scope, as sub-issue 2, by @jdunkerley (2026-10-05).

### 4. Where the four facts with no generic home go — **Decided**

The facts are the non-finite floats, the curve wire grammar, the read-only `unmapped`, and
the port-family pattern.

- **Option A: the contract now, `FieldDescription` later.** Sub-issue 1 adds `ExtendedFloat`
  to `core-api.yaml` `components/schemas` and states the curve grammar and the read-only
  `unmapped` in the component prose. A follow-up issue then adds a per-field flag for
  non-finite floats and a pattern on `PortFamily` (`core-api.yaml:726-749`), so a client
  reads them per field.
- **Option B: `FieldDescription` now.** Sub-issue 1 also extends the framework description
  schemas and routes (`routes.py:1215-1272`). This grows sub-issue 1 into backend feature
  work.
- **Option C: prose only.** Nothing machine-readable, and clients hard-code the rules.

**Recommendation:** A. Nothing is lost from the contract now, and the per-field

**Decided:** A: `ExtendedFloat` and the curve and `unmapped` rules go in the contract in sub-issue 1. A follow-up issue adds a per-field non-finite flag and a `PortFamily` pattern to the framework description. By @jdunkerley (2026-10-05).
machine-readable work goes where the form-building work (#505) will need it.

### 5. How the delete dialogs clear cached component lists — **Decided**

- **Option A: by query-key prefix.** `removeQueries({queryKey: [<the list's key prefix>,
  project, name]})` clears every type's list without knowing the types. It works for any
  framework.
- **Option B: from the framework route.** Read the url tokens from
  `list_framework_component_types` and remove each key, as today. This needs the
  framework's types loaded in the dialog.

**Recommendation:** A. It is simpler, and needs no extra read.

**Decided:** A: by query-key prefix. By @jdunkerley (2026-10-05).

### 6. What happens to specs that assume typed bodies — **Decided**

The affected passages:

- Decision 14 of `docs/specs/2026-10-02-component-crud-design.md` (`:357`);
- the "one contract, two registries" sections of
  `docs/specs/2026-10-01-calliope-framework-design.md` (`:838`, `:995`, `:1171`, `:1401-1410`,
  including a planned sub-issue to make the generator take both registries).

- **Option A: a one-line "Superseded by #520" note** at each passage, in sub-issue 3.
- **Option B: leave them as history.**

**Recommendation:** A, so no one builds the Calliope work from the typed design.

**Decided:** A: a one-line "Superseded by #520" note at each passage, in sub-issue 3. By @jdunkerley (2026-10-05).

### 7. The untracked contract-first epic draft — **Decided**

`.claude/worktrees/epic-contract-first.md` is not in git. It assumes `components.gen.yaml`
and `openapi-check` stay (`:40-41`, `:274-275`, `:421-439`).

- **Option A: update it now** to the generic body.
- **Option B: leave it,** and update it when that epic is picked up.

**Recommendation:** B. It is a local draft, and #386 will be redesigned against the generic

**Decided:** A: update it now to the generic body. By @jdunkerley (2026-10-05).
contract anyway.

## Changes by package

- **`contracts/openapi/`:**
  - `core-api.yaml` gains generic `ComponentBody` (read), `ComponentCreate` and
    `ComponentUpdate` schemas, and the eight `$ref`s point at them;
  - `parameters/ComponentType` becomes `{type: string, minLength: 1}`, like
    `FrameworkComponentType` (`:170-177`);
  - the prose is rewritten, and the decision 4 facts are added;
  - `components.gen.yaml` is deleted.
- **`backend/`:** the following are removed:
  - `ci_scripts/generate_openapi_components.py`;
  - the Makefile `openapi` and `openapi-check` targets (`:58-62`) and the `codegen` group
    (`pyproject.toml:44-45`);
  - `tests/test_generate_openapi_components.py`, `tests/test_new_attributes_in_the_contract.py`
    and `tests/test_openapi_multiport.py`. Any model-only check worth keeping moves to
    `libs/tz_ps_pypsa/tests/test_multiport*.py`.
  - the "published schema agrees" scenario (`multi_port_components.feature:64-72`) and its
    steps;
  - the `components.gen.yaml` branch of `api_contract_conformance.py:144-149`;
  - the `jsonschema` dev dependency (`pyproject.toml:49-51`) and its entry in the mypy
    override (`:137`).

  Comments that cite "the OpenAPI projection" are reworded (`generate_pydantic_models.py:3,16-17`,
  `registry/vocabulary.py:11-13`, `tz_ps_models/types.py:13`).
- **`frontend/`:**
  - the SDK is regenerated, which removes about 159 per-type model files and most of
    `components.faker.ts`;
  - `delete-network-dialog.tsx` changes as decision 5 settles;
  - `bundle-spec.ts`, its entries in `scripts/check-boundaries*.ts`, the `yaml` dev
    dependency and the `frontend/CLAUDE.md:155-158` note are removed;
  - `orval.config.ts` reads `core-api.yaml` directly.
- **Docs and settings:**
  - `README.md:154, 206-226`, which also fixes the wrong registry path at `:209`;
  - `backend/CLAUDE.md:45-46, 60, 65-67`;
  - the two `openapi-check` entries in `.claude/settings.json:19-20`;
  - the spec notes, as decision 6 settles.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The published contract and the served OpenAPI agree on every component operation, its status codes and its required members | `features/api_contract_conformance.feature`, with no exemption for an external `$ref` |
| A component of any type is created, read, patched and batch-edited through the generic bodies, and per-type refusals still answer 422 | the existing component BDD features (`component_items`, `component_updates`, `component_batches`, …), unchanged |
| The committed SDK is what the contract generates | the `frontend.yml` drift step (`make api`, then `git diff --exit-code`) |
| Deleting a network or a project clears every cached component list | `delete-network-dialog` and `delete-project-dialog` tests asserting no component list query survives |
| Nothing references the removed generator, targets or file | `make check` at the root, and a grep in review for `components.gen`, `openapi-check` and `generate_openapi_components` |
