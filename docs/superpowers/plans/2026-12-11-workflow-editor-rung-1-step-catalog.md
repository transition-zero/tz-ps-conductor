# Workflow editor, rung 1: step catalog and variable types — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve `GET /api/workflow-steps` (every installed step with typed parameters and output) and `GET /api/workflow-variable-types`, so the editor can offer steps and input types.

**Architecture:** Port the prototype's step type introspection (`tz_ps_workflow/_step_types.py` on `origin/poc/workflow-editor-api`) into the workflow library, read lazily from `StepDescription`. `tz_ps_http` widens `WorkflowStepDescription` and adds two registry reads modelled on `list_frameworks`. The contract and the generated SDK follow.

**Tech Stack:** Python 3 (uv workspace), FastAPI + Pydantic in `tz_ps_http`, pytest, pytest-bdd conformance feature, OpenAPI 3.1 contract, Orval-generated `frontend-sdk`.

**Spec:** `docs/specs/2026-12-11-workflow-editor-design.md` — Rungs item 1; API needs log rows 1 and 2.

**Source to port:** `origin/poc/workflow-editor-api` (read with `git show origin/poc/workflow-editor-api:<path>`); variable types are identical on draft PR #2199 (branch `issue-2191-fill-name-and-suggest`). Port only the step-type parts: that branch also carries rung 2's refusal places, for-each nodes and `LoopItem`, which stay out.

## Global Constraints

- Branch: a new branch `issue-<rung-1-sub-issue>-step-catalog` off `feature/no-ticket-workflow-editor`'s base once the epic is approved; until then, build on `feature/no-ticket-workflow-editor`.
- Comments and docstrings: default to none (root `CLAUDE.md`, Comments). The POC's docstrings are mostly paraphrase; trim on port.
- Every test that pins a behaviour is proved to fail first (`backend/CLAUDE.md:111`, `prove-the-test`).
- A route holds no logic, has a `description=`, and a registry read answers through `_respond_unless_unchanged` with an `ETag` that moves whenever its body would.
- A check that names a route, status code or body is plain pytest under `backend/tests/contract/` (`backend/CLAUDE.md:170-175`), not BDD.
- `tz_ps_http` reusing a domain model (`StepValueKind`) puts it on the wire: its members are then contract (`backend/CLAUDE.md:414`). Accepted for this rung.
- New contract schemas set `additionalProperties: false`.
- Never hand-edit `frontend-sdk/src/generated/**`; regenerate with `make -C frontend-sdk api`.
- Owner rule (memory): no local full-suite runs for review fixes; for this first build, run the targeted tests below, and `make check` once before the PR, one heavy suite at a time.

## Decisions taken for this rung (Claude's calls)

1. `is_editable` is false only when a **parameter** holds an `unknown` kind; the output does not count (the POC's code and test agree; its contract text and docstring were wrong and are corrected).
2. `GET /workflow-variable-types` also carries an `ETag` and answers 304, like every `registry` read.
3. Variable types keep the POC's fixed label table: `NetworkRef`→"Network", `str`→"Text", `int`→"Whole number", `float`→"Number", `bool`→"True or false".
4. Widening `WorkflowStepDescription` also widens `WorkflowRunGraph.step_descriptions`. Accepted: one type, no summary twin.
5. Library tests go through the public `list_steps()`; the one lazy-read test checks `StepDescription.__dict__` rather than importing `_step_types`.

## Review Focus

1. A step package with `*args`, `tuple[X, ...]` or a type outside the vocabulary: the catalog still lists it, `is_editable: false`, and no 500. (Task 1, `test_a_step_with_a_parameter_outside_the_vocabulary_cannot_be_edited`; Task 3, `test_an_uneditable_step_is_listed_and_marked`.)
2. A default JSON cannot hold (`10**1000`, a self-referencing dict): the parameter reads as it is or as `unknown`, the response still serialises. (Task 1 tests; Task 3, `test_the_step_list_serialises_odd_defaults`.)
3. Two packages announcing the same step name: neither appears, as `list_usable_steps()` already drops them; the catalog must use that, not `list_steps()`. (Task 3, `test_a_step_two_packages_announce_is_left_out`.)
4. A step package installed after the first read: the `ETag` changes and a stale `If-None-Match` gets 200, not 304. (Task 3, `test_the_step_list_etag_moves_when_a_step_is_installed`.)
5. A solve child reading the registry under a memory limit: no signature is built until asked. (Task 1, `test_the_registry_reads_no_signature_until_a_caller_asks`.)

---

### Task 1: Step signatures in the workflow library

**Files:**
- Create: `backend/libs/tz_ps_workflow/src/tz_ps_workflow/_step_types.py` (port of `P:…/_step_types.py`)
- Modify: `backend/libs/tz_ps_workflow/src/tz_ps_workflow/_registry.py:22-34` (`StepDescription`), `:197-213` (`_iterate_steps_of` passes `function=value`)
- Modify: `backend/libs/tz_ps_workflow/src/tz_ps_workflow/__init__.py` (exports)
- Test: `backend/libs/tz_ps_workflow/tests/test_step_parameters.py` (port of `P:…/tests/test_step_parameters.py`)

**Interfaces:**
- Produces, exported from `tz_ps_workflow`:
  - `class StepValueKind(StrEnum)`: `network, network_ref, boolean, integer, number, string, enum, tuple, list, mapping, attribute_changes, bound_change, expression, model, unknown`
  - `@dataclass(frozen=True) StepField(name: str, type: StepValueType)`
  - `@dataclass(frozen=True) StepValueType(kind: StepValueKind, is_optional: bool = False, allowed_values: tuple[str, ...] | None = None, items: tuple[StepValueType, ...] | None = None, fields: tuple[StepField, ...] | None = None)`
  - `@dataclass(frozen=True) StepParameter(name: str, type: StepValueType, is_required: bool, is_keyword_only: bool, has_default: bool = False, default: object = None)`
  - `StepDescription` gains `function: Callable[..., object] = field(compare=False, repr=False)` and the cached reads `parameters: tuple[StepParameter, ...]`, `output: StepValueType`, `is_editable: bool`
- Internal: `build_step_signature(function) -> StepSignature`; on `WorkflowError` or `RecursionError` returns no parameters, `unknown` output, not editable.

- [ ] **Step 1: Port the tests.** Copy the POC test file; keep these tests and their assertions as they are on the POC: `test_a_step_lists_its_network_reference_parameter_and_its_network_output`, `test_the_double_star_parameter_of_change_is_an_attribute_changes_parameter`, `test_the_bound_of_change_constraint_is_one_bound_change`, `test_an_enum_parameter_lists_its_allowed_values_and_its_default`, `test_a_parameter_that_takes_none_is_optional_and_defaults_to_none`, `test_a_model_parameter_lists_the_type_of_each_of_its_fields`, `test_a_model_output_lists_the_type_of_each_of_its_fields`, `test_an_expression_parameter_is_an_expression_and_calculate_answers_a_number`, `test_a_keyword_only_parameter_says_so`, `test_every_built_in_step_can_be_edited`, `test_a_step_whose_output_has_no_control_can_still_be_edited`, `test_a_step_with_a_parameter_outside_the_vocabulary_cannot_be_edited`, `test_a_tuple_of_any_length_cannot_be_edited`, `test_an_integer_default_beyond_a_float_is_listed_as_it_is`, `test_a_mapping_default_is_kept_and_its_parameter_stays_a_mapping`, `test_a_default_that_holds_itself_leaves_the_registry_readable`, `test_a_model_default_is_read_as_its_written_fields`, `test_an_optional_marked_type_keeps_its_kind`, `test_a_mapping_of_values_no_json_control_can_give_is_unknown`, `test_the_registry_reads_no_signature_until_a_caller_asks`. Drop the `_step_types` import; rewrite the last test to assert:

```python
def test_the_registry_reads_no_signature_until_a_caller_asks() -> None:
    # Arrange
    step = _find_step("workflow.calculate")
    # Act
    cached_before = "signature" in step.__dict__
    step.is_editable
    # Assert
    assert not cached_before
    assert "signature" in step.__dict__
```

- [ ] **Step 2: Run them; they fail on import.** `cd backend && uv run pytest libs/tz_ps_workflow/tests/test_step_parameters.py -q` → ImportError for `StepField`.
- [ ] **Step 3: Port `_step_types.py` and the registry change.** Port the POC module as is, minus docstrings that paraphrase; keep the comments that name a trap (why `RecursionError` is caught; why `*args` is unknown). In `_registry.py` add `function` with `compare=False, repr=False`, `@cached_property signature`, and `parameters`, `output`, `is_editable` reading it. Correct any docstring that says "a parameter or the output".
- [ ] **Step 4: Run them; all pass.** Same command → all pass.
- [ ] **Step 5: Prove two of them.** Make `is_editable` also count the output; `test_a_step_whose_output_has_no_control_can_still_be_edited` fails. Make `signature` a plain `property`; `test_the_registry_reads_no_signature_until_a_caller_asks` fails. Undo each with its inverse edit.
- [ ] **Step 6: Commit** `ISSUE <n>: Read each installed step's parameters and output`.

### Task 2: Variable types

**Files:**
- Modify: `backend/libs/tz_ps_workflow/src/tz_ps_workflow/_types.py` (add after `get_annotations`, `:83`)
- Modify: `backend/libs/tz_ps_workflow/src/tz_ps_workflow/__init__.py`
- Test: `backend/libs/tz_ps_workflow/tests/test_variable_types.py`

**Interfaces:**
- Produces: `@dataclass(frozen=True) VariableTypeDescription(name: str, label: str)`; `list_variable_types() -> tuple[VariableTypeDescription, ...]`, in the order Network, Text, Whole number, Number, True or false; names are the type names a stored form's variable `type` carries (`NetworkRef`, `str`, `int`, `float`, `bool`).

- [ ] **Step 1: Write the failing test.**

```python
def test_the_variable_types_are_the_five_a_form_can_hold() -> None:
    # Act
    types = list_variable_types()
    # Assert
    assert [(t.name, t.label) for t in types] == [
        ("NetworkRef", "Network"),
        ("str", "Text"),
        ("int", "Whole number"),
        ("float", "Number"),
        ("bool", "True or false"),
    ]
```

- [ ] **Step 2: Run it; it fails on import.** `uv run pytest libs/tz_ps_workflow/tests/test_variable_types.py -q`.
- [ ] **Step 3: Implement** from the POC's `_types.py` (or #2199, identical).
- [ ] **Step 4: Run it; it passes.** Check each name is one the form's variable parser accepts: grep the stored-form variable reader in `tz_ps_workflow` for the accepted type names and add any mismatch to the spec's API needs log rather than renaming here.
- [ ] **Step 5: Commit** `ISSUE <n>: List the types a workflow input can take`.

### Task 3: The HTTP models and the two reads

**Files:**
- Modify: `backend/libs/tz_ps_http/src/tz_ps_http/workflow_forms.py:111-115` (`WorkflowStepDescription`), `:284-287` (`_build_step_description` → public `build_step_description`)
- Modify: `backend/libs/tz_ps_http/src/tz_ps_http/schemas.py` (near `WorkflowPage`, `:1277`)
- Modify: `backend/libs/tz_ps_http/src/tz_ps_http/routes.py` (beside `list_frameworks`, `:3956-3972`)
- Modify: `backend/libs/tz_ps_http/tests/test_workflow_forms.py:575-590`
- Create: `backend/tests/contract/workflow_steps.py` (modelled on `backend/tests/contract/framework_figures.py`)

**Interfaces:**
- Consumes: Task 1's `StepDescription.parameters/output/is_editable`, `StepValueKind`; Task 2's `list_variable_types()`; `StepRegistry.list_usable_steps()` (`_registry.py:58`).
- Produces (wire names are contract):
  - `WorkflowStepValueType(kind: StepValueKind, is_optional: bool, allowed_values: list[str] | MISSING, items: list[WorkflowStepValueType] | MISSING, fields: list[WorkflowStepField] | MISSING)`
  - `WorkflowStepField(name: str, type: WorkflowStepValueType)`
  - `WorkflowStepParameter(name: str, type: WorkflowStepValueType, is_required: bool, is_keyword_only: bool, default: JsonValue | MISSING)`
  - `WorkflowStepDescription` adds `name: str, package: str, is_editable: bool, parameters: list[WorkflowStepParameter], output: WorkflowStepValueType`
  - `WorkflowStepPage(items: list[WorkflowStepDescription])`, `WorkflowVariableType(name: str, label: str)`, `WorkflowVariableTypePage(items: list[WorkflowVariableType])`
  - `GET /api/workflow-steps` → `list_workflow_steps`, tag `registry`, `IfNoneMatch`, 200/304
  - `GET /api/workflow-variable-types` → `list_workflow_variable_types`, tag `registry`, `IfNoneMatch`, 200/304

- [ ] **Step 1: Write the failing contract tests** in `tests/contract/workflow_steps.py`:
  - `test_the_step_list_gives_each_step_its_parameters_and_output`: 200; the item named `workflow.calculate` has `is_editable is True`, `output == {"kind": "number", "is_optional": False}`, and a parameter whose `type["kind"] == "expression"`.
  - `test_an_uneditable_step_is_listed_and_marked`: with `install_step_package` holding the POC's `_UNEDITABLE_STEPS`, the item `odd.shift` has `is_editable is False` and its parameter `value` has `type == {"kind": "unknown", "is_optional": False}`.
  - `test_the_step_list_serialises_odd_defaults`: with the POC's `_ODD_DEFAULT_STEPS`, 200, and `defaults.scale_all`'s `factors` default is `{"gas": 1.0}`.
  - `test_a_step_two_packages_announce_is_left_out`: two packages each announce `twice.step`; no item has that name.
  - `test_the_step_list_answers_304_to_its_own_etag` and `test_the_step_list_etag_moves_when_a_step_is_installed` (second read after `install_step_package` with the first `ETag` → 200, new `ETag`).
  - `test_the_variable_types_are_listed_with_their_labels`: body `items` equals the five `(name, label)` pairs of Task 2, and a 304 test for its `ETag`.
  - Check how `framework_figures.py` reaches `install_step_package`; if the contract `conftest.py` has no such fixture, add one that wraps the library's, in the contract `conftest.py`.
- [ ] **Step 2: Run them; they fail with 404.** `cd backend && uv run pytest tests/contract -k workflow_steps -q`.
- [ ] **Step 3: Implement the models, `build_step_description`, and the two routes.** Port from `P:…/tz_ps_http/workflow_forms.py`, `schemas.py` and `routes.py:4310-4347`. Both routes build the body, hash `body.model_dump_json()` as `get_capabilities` does (`routes.py:3989-4007`), and answer through `_respond_unless_unchanged`. Each gets a one-sentence `description=`.
- [ ] **Step 4: Update `test_workflow_forms.py:575-590`** to the widened description, and port `test_the_step_descriptions_give_the_parameters_and_the_output_of_each_step` from the POC.
- [ ] **Step 5: Run the contract tests and `uv run pytest libs/tz_ps_http/tests/test_workflow_forms.py -q`; all pass.**
- [ ] **Step 6: Prove two.** Build the catalog from `list_steps()` instead of `list_usable_steps()`; `test_a_step_two_packages_announce_is_left_out` fails. Hash a constant instead of the body; `…etag_moves…` fails. Undo each with its inverse.
- [ ] **Step 7: Commit** `ISSUE <n>: Serve the step catalog and the input types`.

### Task 4: Contract and SDK

**Files:**
- Modify: `contracts/openapi/core-api.yaml` — `WorkflowStepDescription` (`:5206`), new schemas after it, the `WorkflowStepValueKind` enum, and the two paths under the `registry` tag (`:68`)
- Regenerate: `frontend-sdk/src/generated/**`; refreshed `frontend/` lockfile

**Interfaces:**
- Consumes: Task 3's models and routes.
- Produces: SDK functions `listWorkflowSteps`, `listWorkflowVariableTypes` and their query options in `frontend-sdk/src/generated/registry/registry.ts`, for rung 3 onward.

- [ ] **Step 1: Run the conformance feature; it fails** on the two undeclared paths. `cd backend && uv run pytest tests/test_features.py -k conformance -q`.
- [ ] **Step 2: Port the schemas and paths** from `P:contracts/openapi/core-api.yaml` (`:4178-4290` schemas, `:3810` variable types, `:8114` and `:9069` paths), with `additionalProperties: false` on each new object, `IfNoneMatch`, and `ETag` + `Cache-Control: no-cache` on both 200s. Correct `is_editable`'s description to "false when a parameter has a type the editor has no control for".
- [ ] **Step 3: Run the conformance feature; it passes.**
- [ ] **Step 4: Regenerate the SDK.** `make -C frontend-sdk api`, then `make -C frontend-sdk drift` → no drift; stage the frontend lockfile `make refresh` touched.
- [ ] **Step 5: Run `make check` at the root once**; it passes. Then `git status --short` is empty after the commit and `git log --oneline -1` is it.
- [ ] **Step 6: Commit** `ISSUE <n>: Publish the step catalog and input types in the contract`.
