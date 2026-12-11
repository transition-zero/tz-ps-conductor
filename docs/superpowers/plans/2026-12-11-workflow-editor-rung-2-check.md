# Workflow editor, rung 2: check without saving, and placed refusals — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `POST /api/projects/{project}/workflows:check` answers the generated code or one refusal placed on a step and parameter, and save's 422 carries the same place.

**Architecture:** The fluent API learns which step and parameter a refusal belongs to (`set_refusal_place`, ported from draft PR #2018). `tz_ps_http` copies that place onto `InvalidWorkflowError`, answers it from a new check route, and adds it to save's 422 items. The contract and SDK follow.

**Tech Stack:** Python (uv workspace), FastAPI + Pydantic, pytest, OpenAPI contract, Orval SDK.

**Spec:** `docs/specs/2026-12-11-workflow-editor-design.md` — "Check as you type"; API needs log rows 3–4; Rungs item 2.

**Source to port:** #2018 (branch `issue-1988-refusal-places`): `tz_ps_workflow/errors.py` and the wrapped sites; its test `tz_ps_workflow/tests/test_refusal_places.py`. #2197 (branch `issue-1993-save-a-workflow`): the schemas and the `check_workflow` handler only. Do **not** copy whole files from either: the POC's `workflow_routes.py` and `workflow_replay.py` differ from main by hundreds of lines and drop main's `_Workflows` dependency, copy, restore and `RecursionError` handling. Do not port `stored-workflows`.

## Global Constraints

- Branch `feature/no-ticket-workflow-editor-rung-2-check`, off rung 1's branch; PR targets rung 1's branch until it merges into `feature/no-ticket-workflow-editor`.
- Commit prefix `NO-TICKET:`; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Comments and docstrings: default to none (root `CLAUDE.md`).
- Route checks are plain pytest in `backend/tests/contract/` (`backend/CLAUDE.md:170-175`); no new BDD.
- Every pinned behaviour is proved to fail first; undo a sabotage with its inverse edit.
- The message of every refusal stays exactly as it is today.

## Decisions taken for this rung (Claude's calls)

1. The context manager is `set_refusal_place(step_id: str, parameter: str | None = None)`; the innermost place wins.
2. Places also cover main's own sites #2018 predates: for-each validation (`_validation.py` `_validate_for_each_step`, `_for_each.py` `EmptyLoopItemsError` → `(for_each_id, "items")`) and an unknown argument from `bind_partial` (`_arguments.py:196` → `(step_id, <the unknown name>)`).
3. The replay's own refusals before the builder runs (unknown step, unknown keyword, bad annotation, unnamed input) carry `step_id = node.id` and the keyword name where the replay knows them.
4. Save's 422: each `invalid-workflow` item gains `step_id: str | null` and `parameter: str | null`, always present (a new `PlacedError` schema extending `LocatedError`, as `PositionedError` does). Other 422s keep `LocatedError`.
5. Check's `location` is the same `body.workflow.…` path a save answers.
6. The code is exactly the text a save stores: add `Workflow.build_stored_module_text() -> str` delegating to `_generator.build_stored_module_text(self._graph)`.
7. Check runs the same name checks a save runs (`validate_stored_workflow_name`), so a name save refuses is refused by check too, with `step_id: null`, `location: "body.workflow.name"`.
8. Check depends on `_Workflows`, so an unknown project answers 404; it takes no `If-Match` and writes nothing.
9. `WorkflowCheck` is two required nullable fields (`code`, `refusal`), exactly one non-null, said in its description; no `oneOf` (Orval types it poorly).

## Review Focus

1. A refusal from deep inside a loop inside a for-each: the innermost step wins, not the loop. (Task 1, `test_the_innermost_step_names_a_refusal_inside_a_loop`.)
2. A refusal with no step (a variable's bad name): check answers it with `step_id: null` and the editor can still place it by `location`. (Task 1 port; Task 3, `test_check_answers_an_unplaced_refusal_with_its_location`.)
3. Check and save disagree: a document check accepts that save then refuses. (Task 3, `test_check_refuses_the_name_save_refuses`, and `test_the_code_check_gives_is_the_code_save_stores`.)
4. A check of a huge or recursive form: answered as a refusal or a 422, never a 500. (Task 3, `test_a_check_of_a_recursive_expression_is_a_refusal`.)
5. Check writes nothing: no version, no workflow, even when the document is valid. (Task 3, `test_check_stores_nothing`.)

---

### Task 1: Refusal places in the workflow library

**Files:**
- Modify: `backend/libs/tz_ps_workflow/src/tz_ps_workflow/errors.py:9` (`WorkflowError`), add `set_refusal_place`
- Modify the sites #2018 wraps, at main's lines: `_arguments.py:55,62,185,196,233`; `_blocks.py:127`; `_expressions.py:52`; `_loop_steps.py:31,123`; `_validation.py:94,98,104,119,121,130,220`; `_for_each.py:44`
- Test: `backend/libs/tz_ps_workflow/tests/test_refusal_places.py` (port of #2018's)

**Interfaces:**
- Produces: `WorkflowError.step_id: str | None` and `WorkflowError.parameter: str | None` (class defaults `None`); `set_refusal_place(step_id: str, parameter: str | None = None) -> ContextManager[None]`, exported from `tz_ps_workflow`.

- [ ] **Step 1: Port the tests** from #2018 as they are (`("raise","component_type")`, `("raise",None)`, `("load",None)`, `("cost","expression")`, `(None,None)`, loop `max_passes`, the framework-less network step, `test_the_message_of_a_refusal_is_unchanged`), and add:
  - `test_the_innermost_step_names_a_refusal_inside_a_loop`: a loop `raise-loop` whose inner step `raise` has a wrong `component_type`; assert `(step_id, parameter) == ("raise", "component_type")`.
  - `test_an_empty_for_each_names_its_items`: a for-each `years` over an empty list; assert `("years", "items")`.
  - `test_an_unknown_argument_names_itself`: a step called with keyword `colour`; assert `(step_id, parameter) == (<that step's id>, "colour")`.
- [ ] **Step 2: Run; they fail** (`AttributeError: step_id`). `cd backend && uv run pytest libs/tz_ps_workflow/tests/test_refusal_places.py -q`.
- [ ] **Step 3: Implement** `set_refusal_place` and wrap each site. Port #2018's code; keep its splits of `build_loop_step` and the condition/loop validators.
- [ ] **Step 4: Run them and the whole library suite; all pass.** `uv run pytest libs/tz_ps_workflow -q -n 4`.
- [ ] **Step 5: Prove two.** Make the outer place win (set only if not already set → always set); the innermost test fails. Drop the `_for_each.py` wrap; the for-each test fails. Undo each.
- [ ] **Step 6: Commit** `NO-TICKET: Name the step and parameter a workflow refusal belongs to`.

### Task 2: The place on save's 422, and the stored module text

**Files:**
- Modify: `backend/libs/tz_ps_http/src/tz_ps_http/errors.py:100-108` (`InvalidWorkflowError(location, detail, step_id=None, parameter=None)`)
- Modify: `backend/libs/tz_ps_http/src/tz_ps_http/workflow_replay.py` — `_run_builder_call` (`:353-367`) copies the two fields; the replay's own refusals (`:251, 272, 288, 432, 579, 620`) pass `node.id` and the keyword
- Modify: `backend/libs/tz_ps_http/src/tz_ps_http/schemas.py:96-109` (add `PlacedError(LocatedError)` with `step_id: str | None`, `parameter: str | None`)
- Modify: `backend/libs/tz_ps_http/src/tz_ps_http/problems.py:268-282` (`_build_workflow_fault` emits `PlacedError`)
- Modify: `backend/libs/tz_ps_workflow/src/tz_ps_workflow/_workflow.py` (add `Workflow.build_stored_module_text() -> str`)
- Test: `backend/tests/contract/workflows.py`

**Interfaces:**
- Consumes: Task 1's `WorkflowError.step_id/parameter`.
- Produces: `InvalidWorkflowError.step_id/parameter`; save and create 422 items `{location, message, step_id, parameter}`; `Workflow.build_stored_module_text()`.

- [ ] **Step 1: Write the failing contract tests** in `tests/contract/workflows.py`:
  - `test_a_refused_save_names_the_step_and_parameter`: save `_FORM` with the loop's `max_passes` 0 (build it like the POC scenario); 422, `body["type"].endswith("/invalid-workflow")`, `errors[0]["step_id"] == "raise-loop"`, `errors[0]["parameter"] == "max_passes"`, `errors[0]["location"].startswith("body.workflow.")`.
  - `test_a_refused_save_of_an_unknown_step_names_the_node`: a node with `step: "nope.nothing"`; `errors[0]["step_id"] ==` that node's id, `parameter is None`.
- [ ] **Step 2: Run; they fail** (`KeyError: 'step_id'`). `uv run pytest tests/contract -k workflows -q`.
- [ ] **Step 3: Implement** the error fields, the replay copying, `PlacedError`, and `Workflow.build_stored_module_text`.
- [ ] **Step 4: Run `tests/contract -k workflows` and `libs/tz_ps_http/tests`; all pass**, including the existing location assertions at `workflows.py:136-150, 193-206, 258-271, 342-361, 477-488`.
- [ ] **Step 5: Prove one.** Stop copying `step_id` in `_run_builder_call`; the first test fails. Undo.
- [ ] **Step 6: Commit** `NO-TICKET: Name the step and parameter on a refused save`.

### Task 3: The check route

**Files:**
- Modify: `backend/libs/tz_ps_http/src/tz_ps_http/schemas.py` (add `WorkflowCheckRequest{workflow: WorkflowForm}` with `extra="forbid"`, `WorkflowRefusal{message, location, step_id, parameter}`, `WorkflowCheck{code: str | None, refusal: WorkflowRefusal | None}`)
- Modify: `backend/libs/tz_ps_http/src/tz_ps_http/workflow_routes.py` (add `check_workflow` beside `create_workflow`, `:65`)
- Test: `backend/tests/contract/workflows.py`

**Interfaces:**
- Consumes: Task 2's `InvalidWorkflowError` fields and `Workflow.build_stored_module_text()`; main's `build_workflow(form)` (`workflow_replay.py:90`), `validate_stored_workflow_name`, `_Workflows`.
- Produces: `POST /api/projects/{project}/workflows:check`, `operation_id="check_workflow"`, tag as `create_workflow`'s; 200 `WorkflowCheck`, 404 `project-not-found`, 422 request validation.

- [ ] **Step 1: Write the failing contract tests:**
  - `test_the_code_check_gives_is_the_code_save_stores`: check `_FORM` → 200, `refusal is None`; then save `_FORM` and read back its stored module text the way main's existing code-read test does; assert equal.
  - `test_check_stores_nothing`: after a valid check, `GET /api/projects/Demo/workflows` lists no workflow of that name.
  - `test_check_places_a_refusal_on_its_step`: the `max_passes` 0 form → 200, `code is None`, `refusal["step_id"] == "raise-loop"`, `refusal["parameter"] == "max_passes"`, `refusal["location"].startswith("body.workflow.")`.
  - `test_check_answers_an_unplaced_refusal_with_its_location`: a variable with an invalid name → `refusal["step_id"] is None`, `refusal["location"].startswith("body.workflow.variables.")`.
  - `test_check_refuses_the_name_save_refuses`: form named `new` → `refusal["location"] == "body.workflow.name"`.
  - `test_a_check_of_a_recursive_expression_is_a_refusal`: an expression nested deeper than the recursion limit → 200 with a refusal (`_run_builder_call` already catches `RecursionError`).
  - `test_check_in_an_unknown_project_is_not_found`: 404, `type` ends `/project-not-found`.
- [ ] **Step 2: Run; they fail with 404/405.**
- [ ] **Step 3: Implement `check_workflow`.** Depend on `_Workflows` for the 404; validate the name as save does; call `build_workflow`; on `InvalidWorkflowError` answer `WorkflowCheck(code=None, refusal=…)` with the `body.workflow.` prefix the save fault adds; else `code=workflow.build_stored_module_text()`. Give it a one-sentence `description=`.
- [ ] **Step 4: Run; all pass.**
- [ ] **Step 5: Prove two.** Skip the name check; `…refuses_the_name_save_refuses` fails. Answer the raw form path without the prefix; `…places_a_refusal…` fails. Undo each.
- [ ] **Step 6: Commit** `NO-TICKET: Check a workflow without saving it`.

### Task 4: Contract and SDK

**Files:**
- Modify: `contracts/openapi/core-api.yaml` — `PlacedError` and its use in `Error.errors.items` for `invalid-workflow`; `WorkflowCheckRequest`, `WorkflowRefusal`, `WorkflowCheck` (`additionalProperties: false`); the path `/projects/{project}/workflows:check`
- Regenerate: `frontend-sdk/src/generated/**`

**Interfaces:**
- Produces: SDK `checkWorkflow(project, body)` and the `WorkflowCheck`, `WorkflowRefusal`, `PlacedError` models, for rung 4.

- [ ] **Step 1: Run the conformance feature; it fails** on the undeclared path. `uv run pytest tests/test_features.py -k conformance -q`.
- [ ] **Step 2: Port the schemas and path** from #2197's YAML, adapted: `location` described as "the path a save answers"; `WorkflowCheck`'s description says exactly one of `code` and `refusal` is null.
- [ ] **Step 3: Run the conformance feature; it passes.**
- [ ] **Step 4: Regenerate the SDK.** `make -C frontend-sdk api`; `make -C frontend-sdk drift` clean; stage the refreshed frontend lockfile.
- [ ] **Step 5: `make check` at the root once; it passes.** Then `git status --short` empty and `git log --oneline -1` is the commit.
- [ ] **Step 6: Commit** `NO-TICKET: Publish the workflow check in the contract`.
