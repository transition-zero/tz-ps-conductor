# A contract-first HTTP layer

Date: 2026-09-25

## Why

The HTTP surface is written down twice, by hand. `contracts/openapi/core-api.yaml` is
what a client reads and what the frontend generates its SDK from. `tz_ps_http/schemas.py`
and the decorators in `routes.py` are what the app serves. The conformance suite
reconciles the two after the fact, and it compares less than its name suggests.

The direction is that the contract is the source of truth, and the Python types the
routes take and return are derived from it. A change to the wire is then one edit to the
contract, and a regeneration on each side.

## Scope

In: pydantic models for the schemas `core-api.yaml` defines itself; the route
declarations (path, method, operation id, success status, problem statuses, tags,
summary, description); the generator and its drift check; the contract edits generation
needs; what the conformance suite checks afterwards.

Out: component bodies, which stay the hand-written `ComponentCreate` (**What stays
hand-written** says why); problem slugs per status, which the contract states only in
prose; `Location` headers; the `{project}` path translation (`ProjectSegment`); serving
the contract itself as the app's OpenAPI document; a Python client.

## What exists

| Artefact | Written by | Checked by |
| --- | --- | --- |
| `contracts/openapi/core-api.yaml` | hand | the conformance suite; orval, through the frontend drift check |
| `contracts/openapi/components.gen.yaml` | `ci_scripts/generate_openapi_components.py` from `tz_ps_pypsa/registry/pypsa.gen.json` (`make openapi`) | `test_the_committed_artefact_matches_the_generator`, in pytest |
| `tz_ps_pypsa/models/` | `ci_scripts/generate_pydantic_models.py`, same registry (`make models`) | `make models-check`, which no CI job and no test runs |
| `tz_ps_http/schemas.py` | hand | mypy; the conformance suite, in part |
| route decorators in `routes.py` | hand | the conformance suite |
| `frontend/src/sdk/generated/` | orval, through `bundle-spec.ts` | `frontend.yml` regenerates and diffs |

The two YAML files combine by reference. `core-api.yaml` points into the generated file
four times: the `ComponentType` path parameter (`ComponentTypeUrlSegment`), the items of
`ComponentPage` and the `create_component` response (`Component`), and the
`create_component` request body (`ComponentInput`).
`TestTheHandWrittenContract.test_every_cross_file_reference_resolves` checks that each one
lands. The frontend pre-bundles the pair, because orval's external-`$ref` support
breaks on the generated file's root-level `#/Foo` references.

`api_contract_conformance.feature` builds the app's own description with
`build_app().openapi()` and compares four things with the contract:

1. the operations, both ways, and the operation id of each;
2. the response status codes of each operation, contract to app;
3. the same, app to contract;
4. for each success body, the fields the contract requires are required by the app.

It compares nothing else. It compares no request body, no parameter, no property type or
enum, no default, no `additionalProperties`, and no header. The drift this lets through
today:

- `ProjectCreate.description` defaults to `""` in Python. The contract gives no default.
- `Network.status`, `Network.metadata`, `Project.description` and every nullable
  response field are always sent, because FastAPI serialises every field. The contract
  marks them optional, so the generated TypeScript types say `metadata?:`, and a client
  must handle an absence that never happens.
- `Run.network` is the domain `NetworkRef`, so the app files its schema as `NetworkRef`.
  The contract calls it `RunNetwork`.
- The contract's summaries and descriptions and the `description=` strings on the routes
  say different things.
- `backend.yml` filters on `backend/**`. A pull request that edits only the contract
  runs no conformance scenario.

`schemas.py` already imports three names from `tz_ps_models`: `NetworkRef`,
`NetworkStatus` and `validate_addressable_name`. It also imports `MetadataValue` from
`tz_ps_models.values`. `tz_ps_http` sits above `tz_ps_models` in the layers contract, and
a forbidden contract (`tz_ps_http must not import the framework or solver packages`)
keeps it off `tz_ps_pypsa`.

The contract's own schemas use eleven keywords and no others: `type`, `properties`,
`required`, `items`, `additionalProperties`, `$ref`, `enum`, `format`, `minLength`,
`oneOf` and `description`. It has 17 schemas and 18 operations.

## Sequencing

This design lands after the projects CRUD stack (#288 → #304, GitHub stack #305) merges
to `main`, and it changes nothing in that stack. The design in #306 (Python API objects
by default) changes route bodies. This design changes route declarations and the models
the routes build, so the two touch `routes.py` at different lines. Whichever lands second
rebases.

Five pull requests, one per step of **Steps**, each off `main` after the one before it
merges, or stacked. Each one passes `make -C backend lint`, `test`, `test-bdd` and
`openapi-check`, and `make -C frontend check`, on its own.

---

## 1. What "drive" means

| Option | What is generated | Consequence |
| --- | --- | --- |
| (a) | the pydantic request and response models | `schemas.py` becomes a small hand-written file. A body cannot differ from the contract. |
| (b) | (a), plus route signatures or stubs | The contract does not know about `WarehouseDep`, `Request`, `Response` or `ProjectSegment`, so a generated signature is wrong for every route. A stub that calls a hand-written handler doubles the functions and moves the `operation_id` name off the function that does the work. |
| (c) | (a), plus the route declarations | Path, method, operation id, success status, problem statuses, tags and prose come from the contract. The route body and its parameters stay hand-written. |
| (d) | (a), plus parameter and header aliases | Three query and header parameters carry a constraint (`limit`, `offset`, `Idempotency-Key`). The path segments carry dependencies the contract cannot express. |

**Recommended: (a) and (c).** (a) is the owner's direction taken literally. (c) removes
the second copy of each operation, which today is every `responses=` list and every
`status_code=`. After (c), a route cannot declare a problem status that the contract does
not publish. (b) is rejected, because the contract cannot describe what a FastAPI
signature carries. (d) is deferred. Three aliases do not pay for a generator feature, and
a conformance scenario that compares parameters (**What the conformance suite becomes**)
catches the same drift.

Rejected outright: serving the contract as `/openapi.json` in place of FastAPI's
description. The conformance suite would then compare the contract with itself, and a
route missing from the app would go unseen.

## 2. The generator

| | `datamodel-code-generator` | `fastapi-code-generator` | `openapi-python-client` | hand-rolled |
| --- | --- | --- | --- | --- |
| Output | pydantic v2 (`--output-model-type pydantic_v2.BaseModel`) | datamodel-code-generator's models, plus a `main.py` of route stubs | a client package with `attrs` models | whatever it emits |
| `additionalProperties: false` → `extra="forbid"` | yes | yes (through datamodel-code-generator) | no pydantic | yes |
| discriminator | yes | yes | yes, for the client | not needed: the only discriminated union is the component one, which is out of scope |
| `format: date-time` → aware `datetime` | `--output-datetime-class AwareDatetime` | inherited | `datetime` | yes |
| 3.1 `type: [string, 'null']` | yes | lags | yes | yes |
| enum as a `StrEnum` with upper-case members, as `backend/CLAUDE.md` requires | only through its enum options or a custom template. To be proven | inherited | no | yes |
| a named `format` → a hand-written type | through its `customTypePath` keyword, written into a copy of the contract by a wrapper script. To be proven | inherited | no | a table in the script |
| class names | inline schemas get invented names (`Status`, `Status1`) | inherited | invented names | the contract's names, and inline schemas are refused |
| operation table for (c) | no | stubs only, and they are overwritten on each run | no | yes |
| determinism | with `--disable-timestamp` and an exact version pin | the same | yes | ruff-formatted, as `generate_pydantic_models.py` is |
| new dependency | yes, with its own tree (formatter, template and inflection libraries) | yes, and it pins its own datamodel-code-generator range | yes | no: `pyyaml` is already in `codegen` and `dev` |

`openapi-python-client` generates a client, not server types, so it is out.
`fastapi-code-generator` generates a project skeleton once. It has no split between a
stub and its implementation, so running it again overwrites the implementation.

**Recommended: hand-rolled, as `backend/ci_scripts/generate_http_models.py`.** The
component union was the one part of the contract where a general-purpose tool would earn
its dependency, and that part stays out (**What stays hand-written**). What remains is 17
schemas that use eleven keywords. The repo already hand-rolls two generators from one
registry, and it has the patterns this one needs: `ruff format` on the output, a
`--check` that formats a scratch copy, and a refusal of any vocabulary it does not know
(`tz_ps_pypsa.registry.vocabulary`). One parse gives both modules that (c) needs, under
the contract's own names, with no invented names to review. The cost is a few hundred
lines to own. Also, a new keyword in the contract fails the generator until the generator
supports it. That is intended: the contract stays in the subset that the Python side can
prove.

The generator accepts this subset and raises on anything else, naming the schema and the
keyword:

| Contract | Python |
| --- | --- |
| a named object schema | `class <Name>(BaseModel)` |
| `additionalProperties: false` / `true` | `model_config = ConfigDict(extra="forbid")` / `"allow"` |
| `additionalProperties: <schema>` with no `properties` | `dict[str, <type>]` |
| a named `enum` schema | `class <Name>(StrEnum)`, members spelling their value in upper case |
| `type: [T, 'null']`, or `oneOf` of a `$ref` and `type: 'null'` | `T \| None` |
| a property in `required` | no default. Required and nullable means `T \| None`, still with no default |
| a property not in `required` | its `default`, which the contract must then state |
| `format: date-time` | see Open decision 5 |
| `format: trimmed-name` / `addressable-name` / `project-name` | the hand-written type of that name, from `tz_ps_http.schemas` |
| `minLength` | `Field(min_length=…)` |
| `description` | `Field(description=…)`, so the app's own description carries the contract's prose |
| `$ref: '#/components/schemas/X'` | `X` |
| `$ref: './components.gen.yaml#/…'` | `ComponentBody`, from `tz_ps_http.schemas` |
| an inline object or an inline enum | refused: name it in `components/schemas` |

The step 2 tests pin every row.

## What stays hand-written, and how a generated model carries it

**The name rules.** `TrimmedName`, `AddressableName` and `ProjectName` hold rules that
JSON Schema can state only in part. `validate_addressable_name` refuses `.` and `..`,
which needs `not: {enum: […]}`. `validate_project_name` refuses `_unassigned`, which
needs `not: {const: …}`. The options:

1. **A `pattern` and a `not` in the contract.** Every client validates identically. But
   the 422 message becomes pydantic's text for a failed regex, the generator needs `not`,
   and orval's faker must generate strings that satisfy the pattern.
2. **A named `format`** (`trimmed-name`, `addressable-name`, `project-name`), defined
   once in the contract's `info.description` and mapped by the generator to the
   hand-written type of that name. The validators and their messages stay the same. A
   client sees the rule by name, not as a check it can run.
3. **A subclass of the generated model that overrides the field.** The contract says
   nothing, and the override can drift from it.
4. **An `x-` extension that names a Python symbol.** This publishes the implementation in
   a public document.

**Recommended: 2.** It is the one option where the swap does not change a 422. It also
leaves the orval output as it is, because orval treats a format it does not know as a
plain string. A mapped format replaces the property's type outright. The generator
refuses any other constraint beside the format except `minLength: 1`, which the
hand-written type already holds. So the published rule and the enforced rule cannot say
different things.

**`ComponentCreate` stays as it is**, with `extra="allow"`, `_validate_unmapped` and
the `attributes` property. The contract's `ComponentInput` is one framework's union,
projected at build time. The app accepts any registered framework's types, checked at
runtime in the framework that the network names. `tz_ps_http` may not import
`tz_ps_pypsa`, and a generated copy of the union in `tz_ps_http` would duplicate
`tz_ps_pypsa.models` without the multi-port validator that only lives there. So the
generator stops at every `./components.gen.yaml#` reference and emits `ComponentBody`.

**Also hand-written:** `ComponentBody` and the output aliases (`ComponentsByType`,
`OutputsByType`, `SeriesByField`, `SeriesByComponent`), which `results.py` builds with;
`PROBLEM_JSON`, `build_problem_responses` and `build_problem_schemas`; the `Operation`
type that step 5's generated table is made of. All of these stay in `schemas.py`. The
generated modules import from `schemas.py`, and `schemas.py` imports nothing generated,
so there is no cycle.

## 3. Where generated code lives, and how it is checked

```
backend/ci_scripts/generate_http_models.py
backend/libs/tz_ps_http/src/tz_ps_http/generated/__init__.py   # empty
backend/libs/tz_ps_http/src/tz_ps_http/generated/models.py     # step 2
backend/libs/tz_ps_http/src/tz_ps_http/generated/operations.py # step 5
```

The generated modules are never hand-edited, like `frontend/src/sdk/generated/`. Each
one opens with the `GENERATED FILE -- DO NOT EDIT` banner that `components.gen.yaml`
carries, naming its source and `make api-types`. They are ruff-formatted and must pass
`ruff check`, mypy strict and the maintainability gate as written, as
`tz_ps_pypsa/models/` must. No whitespace-hook exclusion is needed: unlike orval's
output, a ruff-formatted file ends clean.

`backend/Makefile` gains `api-types` and `api-types-check`, which run beside `openapi` and
`openapi-check`.

**The generators compose in one direction, with no cycle:**

```
pypsa.gen.json ─make openapi─► components.gen.yaml ◄─$ref── core-api.yaml (hand)
                                                              │
                                   make -C frontend api ◄─────┤
                                   make -C backend api-types ◄┘ ─► tz_ps_http/generated/
```

`api-types` reads `core-api.yaml` alone and never opens `components.gen.yaml`, so it does
not depend on `make openapi` having run. A registry bump regenerates the components file
and the SDK and leaves the Python types unchanged. Nothing generated from Python is
written back to either YAML file. `build_app().openapi()` is still derived from the
models, but it is only compared, never written.

**The drift check.** Today's checks are uneven. `openapi-check` is enforced only by a
pytest in the `test` job, which the draft guard skips on a draft onto a feature branch. `models-check` is enforced
nowhere. The options:

1. **A pre-commit hook**, `backend-api-types`, running `make -C backend api-types-check`
   with `pass_filenames: false`, scoped to `files:
   ^(contracts/openapi/core-api\.yaml|backend/libs/tz_ps_http/src/tz_ps_http/generated/|backend/ci_scripts/generate_http_models\.py)`.
   `make lint` runs pre-commit with `--all-files`, so the hook runs in `lint.yml`, the
   one workflow with no `paths:` filter and the one that can be required.
2. **A job in `backend.yml`** with no job-level `if`, like `pypsa-registry-drift`, pinned
   by a test. It still sits behind `backend.yml`'s paths filter.
3. **A pytest**, like `openapi-check`'s. It is skipped on a draft onto a feature branch.

**Recommended: 1, with 3 beside it** (the pytest costs nothing and fails locally in
`make test`), a test that pins the hook's presence the way
`test_the_drift_check_runs_in_ci` pins the registry job, and `contracts/**` added to
both triggers of `backend.yml`. The last closes the gap where a contract-only edit runs
no conformance scenario. It is needed whatever the generator.

## 4. The `tz_ps_models` boundary

Structured domain types never become wire types. A route's `_build_*` helpers map the
domain to the wire, and they already exist for every body:

- `Run.network` becomes the generated `RunNetwork`, built in `_build_run_network` from
  the `NetworkRef`. It stops being the domain model on the wire.
- `RunStatus` is already wire-only. `_RUN_STATUS_BY_JOB_STATUS` keys onto the generated
  enum.

**One closed vocabulary is shared, by name:** `NetworkStatus`. The domain owns it, stores
it, and the wire repeats it one for one, which `schemas.py` already relies on. The
options:

- **Map it to the domain type.** The generator keeps a table, `{"NetworkStatus":
  "tz_ps_models.NetworkStatus"}`, and emits an import in place of a class. A test pins
  that the contract's enum lists the domain enum's values in order. A domain rename then
  fails that test instead of moving the wire.
- **Generate a wire copy and map at the edge.** This is one more table, like
  `_RUN_STATUS_BY_JOB_STATUS`, with a test for exhaustiveness. The two vocabularies can
  then diverge on purpose.

**Recommended: map it to the domain type.** No reason exists yet for the two to diverge,
and the pin turns an accidental divergence into a failed test.

The generated modules import `pydantic`, `tz_ps_models` and `tz_ps_http.schemas`, and
nothing more. A new import-linter contract, `the generated wire types import no service`,
makes `tz_ps_http.generated` a source, and forbids `tz_ps_composer`,
`tz_ps_datawarehouse`, `tz_ps_runner`, `tz_ps_http.routes` and `tz_ps_http.app`. The
layers contract already stops the domain from importing anything in `tz_ps_http`.

## 5. What the conformance suite becomes

| Scenario | After this design |
| --- | --- |
| Every operation is served, under its id, and nothing unpublished | Kept. A generated table does not make a route exist. |
| Status codes, contract → app | Kept. True by construction after step 5, and still cheap. It catches a route that passes its own `responses=`. |
| Status codes, app → contract | Kept, for the same reason. |
| Required fields of a success body | Replaced by the next row, which is stronger. |
| **New:** every request and success body is the contract's schema | Two checks. For each operation, the served `$ref` names the component the contract names. And every schema in the contract's `components/schemas` is a served component under the same name, which reaches a nested body such as `Run.network`. A generated class carries its contract name. A hand-written look-alike either has a different name or collides with the generated one, and FastAPI then qualifies both names with their modules. So only the generated model passes. References into `components.gen.yaml` are exempt, as today. |
| **New:** every parameter the contract declares is served | Name, `in`, `required`, `minimum`, `maximum`, `minLength`, `default`. This is what (d) would have generated. |
| **New:** each route function is named by its operation id | Reads `router.routes`. It turns the naming exception in `backend/CLAUDE.md` into a check. |

`openapi-check` stays. It checks the registry against `components.gen.yaml`, which this
design does not touch.

---

## Steps

Each step writes its tests first, then the change, then the sweep. Contract edits
regenerate `frontend/src/sdk/generated/` in the same pull request (`make -C frontend
api`). The TypeScript renames listed below are expected. What orval actually emits is
the record.

### Step 1 — Name what the contract leaves inline

The generator refuses inline objects and enums (step 2), so they get names first.

Change, in `contracts/openapi/core-api.yaml`:

- `NetworkStatus`, a named enum, referenced by `Network.status` and
  `NetworkVersion.status`;
- `RunStatus`, referenced by `Run.status`;
- `FieldError`, referenced by `Error.errors.items`;
- `ComponentTypeSpelling`, referenced by `ComponentTypesResponse.component_types.items`;
- `Error` gains `additionalProperties: true`, which states the RFC 9457 rule that its
  description gives in prose.

And in `.github/workflows/backend.yml`, `contracts/**` goes in both `paths:` lists, so
that this step's own pull request runs the conformance suite.

Expected orval renames: `NetworkVersionStatus` → `NetworkStatus`, `ErrorErrorsItem` →
`FieldError`, `ComponentTypesResponseComponentTypesItem` → `ComponentTypeSpelling`. No
hand-written frontend file imports any of them. `src/test/server.ts` and
`stack.test.tsx` only have to typecheck.

No new test: the backend is unchanged, and step 2's refusal of inline schemas is what
holds this.

Commit: *Name the enums and objects the contract left inline*.

### Step 2 — The generator and its drift check, with nothing using them

Test first, in a new `backend/tests/test_generate_http_models.py`, at the script's `main`
boundary, as `test_generate_openapi_components.py` loads its generator:

- the committed modules match (`main(["--check"]) == 0`). A hand-edited module fails the
  check, and so does a missing one;
- two runs produce identical bytes;
- a fixture contract using `allOf` raises, naming the schema and `allOf`. So does one
  with an inline enum;
- `models.ProjectUpdate` forbids an extra member, and `models.Error` allows one;
- `models.RunStatus` is a `StrEnum` whose members are `QUEUED`, `RUNNING`, `SUCCEEDED`,
  `FAILED`, `CANCELLED`;
- `models.NetworkStatus is tz_ps_models.NetworkStatus`, and the contract's enum is its
  values in order;
- no generated class takes a name from `ComponentTypeDiscriminator`'s enum, and
  `models.ComponentPage.model_fields["items"]` is `list[ComponentBody]`;
- `.pre-commit-config.yaml` carries `backend-api-types` with `pass_filenames: false`.

Change:

- `backend/ci_scripts/generate_http_models.py`, emitting `generated/models.py` by the
  table in **The generator**;
- `backend/libs/tz_ps_http/src/tz_ps_http/generated/__init__.py` and `models.py`;
- `backend/Makefile`: `api-types`, `api-types-check`, and both in `.PHONY`;
- `.pre-commit-config.yaml`: the `backend-api-types` hook;
- `backend/pyproject.toml`: the import-linter contract from **The `tz_ps_models`
  boundary**;
- `backend/CLAUDE.md`: the Commands table gains both targets, and a convention bullet
  records the decisions below as the owner rules on them.

Commit: *Generate the HTTP models from the contract, and check they do not drift*.

### Step 3 — Build every response from the generated models

Contract edits, which land with the swap because the conformance suite compares required
fields:

- every property of a response schema is `required`, and a nullable one says so with
  `'null'`. Affected: `Project.description`; `Network.version_id`, `status`,
  `metadata`; `NetworkVersion.description`, `parent_version_id`, `authoring_run_id`,
  `status`; `NetworkComponents.version_id`; `NetworkResults.version_id`,
  `authoring_run_id`; `Run.error`, `network`, `output_version_id`. `Error` is exempt,
  because `Problem` writes it as a dict and `errors` is present on one problem type only;
- `Network.metadata`'s values become `[string, integer, number, boolean]`, to match
  `MetadataValue`.

Test first:

- `api_contract_conformance.feature`: *Every request and success body is the contract's
  schema*, which replaces the required-fields scenario. It fails before the swap on
  `Run.network`, which is served as `NetworkRef`;
- `api_lifecycle.feature`: every `created_at` and `updated_at` in a project, network and
  version body parses with an offset. Also, each network in a listing carries `status`
  and `metadata`;
- `test_generate_http_models.py`: `models.Network(…, metadata={"n": 3})` dumps `3`, not
  `3.0`.

Change, in `routes.py`: every `schemas.<Body>` a route builds or returns becomes
`models.<Body>`. `_build_run_network` answers a `models.RunNetwork`, and
`_RUN_STATUS_BY_JOB_STATUS` maps onto `models.RunStatus`. `_build_network_resource` now
has to pass `metadata` explicitly. It passes `{}`, which is what the listing sends today:
a `NetworkRecord` carries no metadata. The required field makes that choice visible, and
**What this leaves** records it. `app.py` takes `FieldError` from the generated models,
and `build_problem_schemas` reads `models.Error`.

Sweep: `schemas.py` loses `Error`, `FieldError`, `RunStatus`, `Project`, `ProjectPage`,
`Network`, `NetworkPage`, `NetworkVersion`, `NetworkVersionPage`, `NetworkComponents`,
`NetworkResults`, `ComponentPage`, `ComponentTypeSpelling`, `ComponentTypesResponse`,
`Run` and `RunResults`, along with the comment on `RunResults` about defaults. mypy
refuses a construction that leaves out a required field, because pydantic's `BaseModel`
is a `dataclass_transform`. That is what makes every route set every field.

Commit: *Build every response from the models the contract generates*.

### Step 4 — Take every request as a generated model

Contract edits:

- `ProjectCreate.name` gets `format: project-name`, `NetworkCreate.name` gets `format:
  addressable-name`, and `NetworkCreate.framework` gets `format: trimmed-name`.
  `info.description` defines each format once;
- `ProjectCreate.description: default: ""`.

Test first:

- `api_problem_documents.feature`: the outline gains a `location` column, asserted for
  each `validation-failed` case (`body.name` for the four name cases, `body.framework`
  for the framework case);
- `api_lifecycle.feature`: a project created with no description reads back with
  `description: ""`;
- `test_generate_http_models.py`: a fixture with a `format` the table does not map
  raises, and so does a mapped format carrying `pattern`.

Already pinned, and left alone: *Renaming a project through a description update is
refused* (the `extra="forbid"`), *Changing a project without a description is refused*
(the required field), *A project cannot be created under the unassigned project's name*,
and the padded-name cases (no trimming, only refusal).

Change: `create_project`, `update_project` and `create_network` take
`models.ProjectCreate`, `models.ProjectUpdate` and `models.NetworkCreate`. `schemas.py`
loses all three. The comment on `NetworkCreate.framework` (a blank framework reaches
`Framework.get` as `""`) moves to the `TrimmedName` docstring, because that is now the
only place a reader meets the rule.

Sweep: `backend/CLAUDE.md`, the paragraph on `validate_addressable_name`. It now says
that the contract's `addressable-name` format reaches `tz_ps_http.schemas.AddressableName`.

Commit: *Take every request body as a model the contract generates*.

### Step 5 — Declare every route from the contract

This step lands only if Open decision 1 takes (c).

Test first:

- `api_contract_conformance.feature`: *Every parameter the contract declares is served*,
  and *Each route function is named by its operation id*. Both pass before the change,
  and they pin it afterwards;
- `test_generate_http_models.py`: `operations.CREATE_PROJECT` has status code 201,
  problem statuses `(409, 422, 503)`, and the contract's summary.

Change:

- the generator also emits `generated/operations.py`: one constant per operation, named
  by its operation id in upper case, each an `Operation`;
- `schemas.py`: `Operation`, a frozen dataclass (`path`, `method`, `operation_id`,
  `status_code`, `problem_statuses`, `tags`, `summary`, `description`), whose
  `route_arguments()` answers the keyword arguments for `APIRouter.api_route`. It builds
  `responses` with `build_problem_responses(*problem_statuses)`;
- `routes.py`: every `@router.<method>(…)` becomes
  `@router.api_route(**operations.<ID>.route_arguments())`. The `response_model=`
  arguments go, because FastAPI takes the model from the return annotation. The route
  `description=` strings go too: the contract's prose replaces them.
  `_set_openapi_description`'s removal of the 422 still keys on `route.responses`, which
  now holds the contract's statuses.

Sweep: `backend/CLAUDE.md`, **Error responses**, the paragraph beginning "A route
documents its error responses". The route no longer lists its statuses, because the
contract does. The paragraph's rule that the two agree both ways now holds by
construction, and the conformance scenarios stay as the check.

Commit: *Declare every route from the contract's operation*.

### What this leaves

- Parameter aliases (option (d)), if the parameter scenario ever shows they are needed.
- Problem slugs per status in machine-readable form, which would let `_PROBLEM_BY_ERROR`
  be checked against the contract.
- `list_networks` reports `metadata: {}` for a solved network, because a `NetworkRecord`
  carries no metadata. Step 3 keeps that behaviour and makes it explicit. The stage-2
  networks work, which rewrites that route, decides whether the listing carries metadata
  at all.
- `make models-check` has no CI enforcement. That belongs with the `tz_ps_pypsa`
  generator, not here.

---

## Risks

| Behaviour that could move | Step | Pinned before the swap by |
| --- | --- | --- |
| A 422's field location | 4 | the `location` column in `api_problem_documents.feature` |
| A 422's message | 4 | nothing, deliberately: the format maps to the same validator, so the text is the same, and prose is not the contract |
| Extra members refused on `PATCH` | 4 | *Renaming a project through a description update is refused* |
| `description` defaulting to `""` on create | 4 | the new lifecycle scenario |
| A name trimmed rather than refused | 4 | the padded-name cases |
| A field going out as `null` | 3 | the required edits, mypy, and *the network reports status "not_run" and no metadata* |
| An integer in `metadata` going out as a float | 3 | the generator test |
| A stamp with no offset | 3 | the new lifecycle scenario. With an aware `datetime` it fails as a 500 instead of going out wrong |
| `Run.network`'s schema name | 3 | the new conformance scenario |
| The PyPSA component union | none | the generator test that no component class is emitted. `multi_port_components.feature` and `component_write_requirements.feature` are untouched |
| The orval output | 1, 3, 4 | `frontend.yml`'s drift check and `typecheck`, with the SDK regenerated in the same PR |
| The app's own OpenAPI prose | 5 | nothing: not a contract. `/docs` reads the contract's wording afterwards |

## Tests

Following `backend/CLAUDE.md`, the tests sit at boundaries. The HTTP surface is tested
through scenarios. The generator is tested at its `main`, as the two registry generators
are. There is no unit test per emitted construct beyond the table's rows.

- `api_contract_conformance.feature`: three new scenarios and one replaced.
- `api_problem_documents.feature`: the `location` column.
- `api_lifecycle.feature`: stamp offsets, listing fields, and the default description.
- `backend/tests/test_generate_http_models.py`: drift, determinism, the refused keywords,
  the emission rules, the domain-enum pin, and the hook.

## Open decisions

1. **What "drive" means.** (a) models only; (a) and (c), models and route declarations;
   (b) and (d) as described. Recommended: (a) and (c), with (d) deferred and (b)
   rejected.
2. **The generator.** Hand-rolled, which adds no dependency; `datamodel-code-generator`,
   as a new `codegen`-group dependency with an exact pin and a wrapper for
   `customTypePath`; or `fastapi-code-generator`. Recommended: hand-rolled.
3. **How the name rules reach a generated model.** A named `format`, a `pattern` and
   `not`, a subclass override, or an `x-` extension. Recommended: the named format.
4. **`NetworkStatus`.** Map it to the domain enum and pin its values, or generate a wire
   copy and map at the edge. Recommended: the domain enum.
5. **`format: date-time`.** `AwareDatetime`, which refuses a naive stamp and so can turn
   one into a 500, or `datetime`, as today. Recommended: `AwareDatetime`. RFC 3339
   requires the offset, and step 3's scenario proves that every current path supplies
   one.
6. **Response fields.** Every property of a response schema is `required`, nullable
   where it can be null, or the contract states a `default` for each optional one.
   Recommended: required. It is what the server does, it tightens the TypeScript types,
   and mypy then holds every route to it.
7. **The drift check.** A pre-commit hook plus a pytest, or a dedicated `backend.yml`
   job. Recommended: the hook and the pytest, and `contracts/**` on `backend.yml`'s
   triggers either way.
8. **Names.** `tz_ps_http/generated/`, `make api-types` / `api-types-check`,
   `ci_scripts/generate_http_models.py`, the formats `trimmed-name` /
   `addressable-name` / `project-name`, and upper-case constants in `operations.py`.
9. **The orval renames** in step 1, and the tightened TypeScript types in step 3. Both
   are public SDK changes. No hand-written frontend code consumes them yet.
