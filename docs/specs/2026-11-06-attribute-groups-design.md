# Attribute groups

The design of epic #1580.

## Goal and scope

The component grid's column picker groups its columns the way the redesign prototype does.
The picker has a search over label and key, one section per group with a tri-state "show
all" and an "x of y" count, required attributes pinned, and "Default columns" and "Reset
column widths" below the list. The prototype is `pypsa-studio/src/pages/net/ColumnsPicker.tsx`
in the owner's composer-designs bundle.

To draw it, the registry publishes two things for every attribute of every component type,
in PyPSA and in Calliope:

1. its **attribute group**;
2. for an **output attribute**, the **input attribute it sits after**, or none.

The full assignment (838 attributes: PyPSA 454, Calliope 384) is the owner-reviewed
proposal at https://claude.ai/artifact/5BcMyVsLVaTdqJGUy6x12j. That page is the content of
the hand-kept tables, and this epic is how they get into the code.

### Settled with the owner on 2026-11-06

- **One group vocabulary for every framework,** in this column order: Basics, Electrical,
  Capacity, Costs, Operation, Storage, Unit commitment, Maintenance, Emissions, Constraint,
  Model settings, Time, SPORES, Results. A framework leaves out the groups it does not use.
- **No "Time series" group.** Whether an attribute takes a series stays `series_support`.
- **Output attributes are grouped too,** because the results will join the component grid
  as read-only columns.
- **Each output sits straight after the input it answers and takes that input's group.**
  This holds for shadow prices too. Examples:
  - `p_nom_opt` after `p_nom`;
  - `mu_ramp_limit_up` after `ramp_limit_up`;
  - Calliope's `flow_cap` after `flow_cap_max`.

  An output with no input goes at the end of its group. The few with no group at all go in
  the output-only Results group: branch flows, and a bus's `marginal_price`.
- **The PyPSA groups stand as the proposal draws them:**
  - `ramp_limit_up`/`ramp_limit_down` are in Operation, and the start-up and shut-down
    ramps are in Unit commitment;
  - `build_year` and `lifetime` are in Capacity;
  - Emissions and Constraint stay as groups.
- **Column group bands in the grid header are out of this epic.** The group of each
  attribute and the vocabulary's order are enough to build them later as AG Grid
  `ColGroupDef`s.

### Out of scope

- Header bands, per the decision above.
- Friendly display names (decision 11).
- Changing which component types Calliope declares an input on. Nearly every Calliope input
  is on all four types (`component_types.py:125-132`), so Global shows a Capacity and a
  Costs section too.

## Why this is not trivial

- **The same attribute name belongs to different groups on different types.** PyPSA's `x`
  is the longitude on a Bus but the reactance on a Line. `type`, `bus`, `p`, `q`,
  `mu_upper` and `mu_lower` also take two or three groups each. A table keyed only by name
  cannot hold it.
- **The pairing is resolved per type.** `mu_upper` follows `p_max_pu`, `s_max_pu` or
  `e_max_pu`, whichever the type has.
- **The two frameworks build their types differently.**
  - PyPSA's are generated. `default_fields.py:5,122` is projected by
    `ci_scripts/generate_pydantic_models.py:915-924`, which writes `default_rank=` into each
    generated `ParameterType` (`:396-397`).
  - Calliope's are built at runtime by `_build_parameter_type`
    (`tz_ps_calliope/component_types.py:176-193`), which sets no rank at all.
- **Nothing fails today when a registry bump adds an attribute with no group.** No
  registry-check or narrowing job would catch it. Only
  `test_the_committed_models_match_the_generator`
  (`tests/test_generate_pydantic_models.py:33-35`) runs the generator in CI.
- **The client already places outputs by name.** `besideItsInput`
  (`frontend/src/features/components/grid/grid-fields.ts:98-124`) pairs `x_opt` with `x`,
  and `UNIT_COMMITMENT` (`:178-191`) hard-codes the ramp limits that this epic moves to
  Operation.
- **The redesign now lives in `frontend-next/`, which has no grid yet** (#1555). `frontend/`
  stays as the reference and the shipped app, and nothing is shared between the two trees.
- **The contract and the ETag move.** `Framework.revision` digests each
  `component_type.model_dump()` (`tz_ps_models/framework.py:178-199`), so a new
  `ParameterType` field moves every framework read's ETag. That is the right outcome, and
  it needs no extra work.

## Decisions

### 1. Where the hand-kept tables live — **Decided**

- **Option A: one module per framework, beside its registry.**
  - PyPSA's `registry/attribute_groups.py` holds a group by name, overrides by (type,
    name), and the pairs. The generator resolves them per type and writes `group=` and the
    paired input into the generated models, the way `default_rank` travels.
  - Calliope's `attribute_groups.py` is read by `_build_parameter_type`.
- **Option B: one shared table in `tz_ps_models`.** It cannot work: the same name takes
  different groups on different types and in different frameworks.

**Recommendation:** A. It follows `default_fields.py`, and it matches the plug-in overlay
that #1133 decision 3 proposes.

**Decided:** A, one module per framework, beside its registry, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1580#issuecomment-6695781432).

### 2. How a group is typed — **Decided**

- **Option A: a `ParameterGroup` StrEnum in `tz_ps_models.parameter`.**
  - Its members are in column order, with snake-case slugs on the wire (`unit_commitment`,
    `model_settings`).
  - The backend rule is that a closed set of values is a StrEnum (`backend/CLAUDE.md`,
    Domain model).
  - Sienna (#984) adding a group becomes a core change. The change is additive, but every
    exhaustive switch in a client then has a case to add.
- **Option B: a free string, with a list of groups each framework declares.**
  - This suits #1133's aim that a new framework needs only plug-in packages.
  - The vocabulary stops being one list, which the owner settled it should be.
- **Option C: a free string holding the label.**
  - Labels belong on the client: frontend-next is adopting Lingui (#1574, #1575), and the
    client keys an icon on each group.

**Recommendation:** A. The owner settled on one shared vocabulary, and a closed set is what
an enum states. The order published in the contract is the column order.

**Decided:** A, a `ParameterGroup` StrEnum in `tz_ps_models`, in column order, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1580#issuecomment-6695781432).

### 3. Whether `group` is required — **Decided**

- **Option A: required on `ParameterType`.**
  - It breaks about 25 test construction sites and the reflection fallback in
    `tz_ps_pypsa/parameters.py:84-97`.
  - It breaks the open Sienna stack (#1160).
  - It breaks stub and unsupported frameworks (`framework.py:389`).
- **Option B: `group: ParameterGroup | None = None`.**
  - It is required on the wire but may be null.
  - A test proves that each shipped framework leaves no attribute null.

**Recommendation:** B.

**Decided:** B, nullable, and a test proves that PyPSA and Calliope leave no attribute null, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1580#issuecomment-6695781432).

### 4. The shape and name of the paired input — **Decided**

- **Option A: an optional string naming an input attribute of the same type, set only on
  outputs.**
  - A `ComponentType` validator checks two things: the name is a declared input of that
    type, and the output's group equals that input's group.
  - The table resolves the per-type fallbacks (`mu_upper`) before the types are built.
- **Option B: no published pairing.** The output only takes its input's group, and order
  carries the rest (decision 5B). A client that wants to say "optimised `p_nom`" then
  cannot.

The name is part of the choice: `paired_input`, `follows` or `answers`.

**Recommendation:** A, named `paired_input`.

**Decided:** A, named `paired_input`, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1580#issuecomment-6695781432).

### 5. The order of attributes on the wire — **Decided**

Today attributes come in `parameter_types` order (`tz_ps_http/routes.py:2662-2665`), and the
contract says "in the order the framework declares them" (`core-api.yaml:1943-1946`). That
means:

- PyPSA: registry order.
- Calliope: the identity attributes first, then the registry entries in alphabetical order,
  with inputs and outputs mixed (`component_types.py:105-108`).

The options:

- **Option A: the server keeps declared order,** and each client works out the grouping and
  the placement.
- **Option B: the server orders `parameter_types` by group.**
  - Within a group, the inputs come in table order, each paired output follows its input,
    and unpaired outputs come last.
  - Every reader sees that order: the add sheet, the import plan and Python's
    `list_parameter_types`.
- **Option C: B's order, with the paired input published as well.**

**Recommendation:** C. The order becomes a fact the server states once, and the client
groups a stable list. `besideItsInput` goes.

**Decided:** C, the server orders by group and also publishes `paired_input`, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1580#issuecomment-6695781432).

### 6. Where an output member of a family sits — **Decided**

A family member resolves to its base `ParameterType` (`tz_ps_models/component.py:965-972`).
In the client, `memberField` spreads the base (`grid-fields.ts:50-66`). So `flow_cap[nodes=…]`
inherits the base's group and `paired_input=flow_cap_max`, and not the matching member.

- **Option A: a member output sits after its own base output.**
- **Option B: a member output sits after the member of its paired input.** This needs a
  dimension match the registry does not state.

**Recommendation:** A.

**Decided:** A, each sits after its own base output, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1580#issuecomment-6695781432).

### 7. Which frontend gets the picker — **Decided**

The current chooser is a dropdown (`column-chooser.tsx:74-131`). It is used in two places:

- inputs, in `component-type-grid-page.tsx:219,471`;
- outputs, in `component-version-grid.tsx:157-163,212` (`view="solved"`).

The options:

- **Option A: rebuild it in `frontend/` now.** It ships in the desktop app at once, and the
  redesign rebuilds it again in `frontend-next/`.
- **Option B: build it in `frontend-next/` in this epic.** That waits for a grid there.
- **Option C: this epic is backend only, and the picker is a rung of the redesign's
  Components epic (E3a).** That epic draws it against the contract this one publishes.

**Recommendation:** C. B, if the redesign's grid lands first. Take A only if the desktop app
needs it before the redesign replaces `frontend/`.

**Decided:** A, rebuild the picker in `frontend/` now, so it ships in the desktop app, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1580#issuecomment-6695781432).

### 8. View presets (Essentials / Advanced / All) — **Decided**

Kickoff decision 8 asks the registry for a view tier per attribute.

- **Option A: out.** "Default columns" stays, driven by `default_rank`.
- **Option B: Essentials and All only.**
  - Essentials is the ranked and required attributes, and All is every attribute.
  - Calliope has no ranks, so its Essentials would be its required attributes alone.
- **Option C: a `view_tier` per attribute.** This is a third hand-kept table. The prototype
  only has Advanced extras for Generator (`STANDARD_EXTRA`) and a `RARELY_NEEDED` list.

**Recommendation:** B. Make C a follow-up once the tier names are settled.

**Decided:** B, Essentials and All; Advanced is a follow-up, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1580#issuecomment-6695781432).

### 9. How CI refuses an attribute with no group — **Decided**

- **PyPSA:** the generator raises when an attribute has no group. A test refuses an entry
  for an attribute the registry no longer has, as `test_default_fields.py:27-51` does for
  default fields.
- **Calliope, option A: a test over `build_component_types(load_registry())`,** as
  `test_component_types.py:49` does. A bump then fails CI, but it cannot stop the framework
  from loading.
- **Calliope, option B: `_build_parameter_type` raises.** A bump then breaks the framework
  at runtime.

The narrowing checks need nothing, because a group change is not a narrowing.

**Recommendation:** the generator raise and the stale-entry test for PyPSA, and option A for
Calliope.

**Decided:** the generator raises for PyPSA, with a stale-entry test, and option A for Calliope, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1580#issuecomment-6695781432).

Under option A, a Calliope attribute with no group is listed under Operation, and a warning names the entry to add to `attribute_groups.py`. The CI test fails while any attribute takes that fallback. Decided by @jdunkerley in the review of #1586, on 9 Nov 2026.

### 10. What the Unit commitment default-columns rule reads — **Decided**

`UNIT_COMMITMENT` (`grid-fields.ts:178-191`) shows its attributes by default when a
component is committable. The list includes `ramp_limit_up` and `ramp_limit_down`.

- **Option A: keep the hand list in the client.**
- **Option B: read the Unit commitment group.** The two ramp limits then drop out of that
  rule.

**Recommendation:** B, in the rung that rebuilds the picker.

**Decided:** B, read the Unit commitment group, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1580#issuecomment-6695781432).

### 11. Friendly display names — **Decided**

PyPSA's names are made by rule: `_display_name` (`generate_pydantic_models.py:228-230`)
turns `v_nom` into "V Nom". Calliope uses the registry's titles (`component_types.py:183`),
and some of those are sentences.

- **Option A: out of this epic.** The picker shows the name and the key, so a rule-made
  label still reads.
- **Option B: a fourth hand-kept table, for labels.**

**Recommendation:** A.

**Decided:** A, out of this epic, by @jdunkerley (https://github.com/transition-zero/tz-ps-composer/issues/1580#issuecomment-6695781432).

## Changes by package

- **`tz_ps_models`:** `ParameterGroup`, and `group` and `paired_input` on `ParameterType`. A
  `ComponentType` validator for the pairing.
- **`tz_ps_pypsa`:** `registry/attribute_groups.py`. The generator writes both fields, raises
  on a gap, and orders the attributes by group. The generated models are regenerated.
- **`tz_ps_calliope`:** `attribute_groups.py`. `_build_parameter_type` reads it, and the
  types are ordered by group.
- **`tz_ps_http`:** `FieldDescription` gains `group` and `paired_input`.
  `contracts/openapi/core-api.yaml` gains the enum in column order and the new order
  statement.
- **`frontend/`:** the grouped picker. `besideItsInput` goes, and so does the
  `UNIT_COMMITMENT` list, replaced by the Unit commitment group. The SDK is regenerated with
  `make -C frontend api`, and `make -C frontend-next api` so its SDK stays current.
- **`GLOSSARY.md`:** an **Attribute group** entry (_Avoid_: category, section), and `paired_input`.
- **`docs/specs/2026-11-06-attribute-groups-design.md`:** the spec.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A component type read gives each attribute its group and an output its paired input | BDD scenario in `framework_description.feature` over `GET /frameworks/{f}/component-types/{t}` |
| Attributes arrive grouped in column order, each paired output straight after its input | The same feature, one PyPSA type (Generator) and one Calliope type (Tech) |
| Every PyPSA and Calliope attribute has a group | Completeness tests in `tz_ps_pypsa` and `tz_ps_calliope` |
| A pairing names a declared input of the same type, in the same group | A `ComponentType` validation test in `tz_ps_models` |
| A table entry for an attribute the registry no longer declares is refused | Stale-entry tests, as `test_default_fields.py` |
| The picker groups, searches, shows all or none of a group, and pins required attributes | MSW integration test of the picker in `frontend/` |

## Sub-issues

1. [#1581](https://github.com/transition-zero/tz-ps-composer/issues/1581) Attribute groups on the model and the wire, with the spec
2. [#1582](https://github.com/transition-zero/tz-ps-composer/issues/1582) PyPSA attribute groups and pairs
3. [#1583](https://github.com/transition-zero/tz-ps-composer/issues/1583) Calliope attribute groups and pairs
4. [#1584](https://github.com/transition-zero/tz-ps-composer/issues/1584) The grouped column picker
