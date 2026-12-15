# Workflow editor, rung 11: functions and call nodes (backend) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A workflow can define functions (typed parameters, steps, a result) and call them from call nodes, through the fluent API, the generated code, the parser, the engine, the HTTP form, check and save, and the contract, so rung 12 can build the Functions strip and call steps on it.

**Architecture:** Port the backend of `poc/workflow-editor-functions` onto main. A `FunctionDefinition` lives on `WorkflowGraph.functions`, and a `CallStep` node runs one. The generator writes each function as a `def` after the workflow and its passes, and each call as `run_function(<fn>, <input>, name=value, id="…")`. At run time a call has a row of its own, and each step of its function runs under the call's key (`top-up-loop/1/top-up/add-gas-change`). Every walker of step keys learns that level: node and pass statuses, run up to, run from, and output types. `tz_ps_http` adds `WorkflowForm.functions`, a `call` node and the `$param` marker. The replay builds each function before the functions that call it. Check also answers each function's signature, and a new registry read lists the types a parameter takes. The contract and the SDK follow, and the frontend changes only what the type check demands.

**Tech Stack:** Python (uv workspace), FastAPI + Pydantic, pytest and pytest-bdd, OpenAPI 3.1 contract, Orval-generated `frontend-sdk`, TypeScript (type check only).

**Spec:** `docs/specs/2026-12-11-workflow-editor-design.md`: Rungs items 11 and 12; API needs row 5, and rows 43–45, which this plan adds; Proposed: "Dock: Step" (function, its uses, Delete function), "Inputs and Functions", "Check as you type" (a refusal inside a function drawn on its frame), "Prototype interactions kept" (signature and result editing, the delete guard).

**Base:** rung 10, branch `feature/no-ticket-workflow-editor-rung-10-menu` (worktree `.claude/worktrees/wf-rung-10`, PR #3466, head a210b0167 or later). Create `feature/no-ticket-workflow-editor-rung-11-functions` from its head in a new worktree `.claude/worktrees/wf-rung-11`. Install it as the root `CLAUDE.md` says for a worktree. Open the PR against 10's branch, and merge 10's branch in when it moves; never rebase. Never use `git stash`. Rung 10 added `RunArguments.workflow_name` and `WorkflowRunFilter.is_live`; neither changes here.

**Source to port:** `origin/poc/workflow-editor-functions`. Read with `git show <sha>:<path>`.
- `2be739bc9`, "Functions in the workflow library and its HTTP form", is the whole backend. The library parts are `_functions.py`, `_call_steps.py` and `_function_calls.py` (new), plus `_graph`, `_blocks`, `_condition_steps`, `_engine`, `_generator`, `_imports`, `_import_parser`, `_module_names`, `_node_statuses`, `_parsed`, `_parsed_graph`, `_pass_statuses`, `_run_starts`, `_statement_parser`, `_step_keys`, `_stop_keys`, `_stored_runs`, `_validation`, `_workflow_builder`, `_workflow_parser`, `errors`, `graph` and `__init__`. The HTTP parts are `workflow_forms.py` and `workflow_replay.py`. The tests are `test_functions.py` and `test_workflow_function_forms.py`.
- `cb0b57a70` is the contract (`core-api.yaml` only; regenerate the SDK, never copy it).
- `85dd7cd88`, `4174fb4bb` and `9a3f93235` are frontend only. They are reference for rung 12, not for this rung.

Main has moved since the POC branched (`git diff 2be739bc9^ HEAD -- backend/libs/tz_ps_workflow`). Port the POC's behaviour onto main's code, not its files:
- `set_refusal_place` is now `locate_refusal`.
- `_find_previous_output` is now `find_input_for_the_next_step`.
- `validate_module_names(graph, previous)` places a clash on the new claim.
- The replay is `_replay_block`/`_replay_node`, with `_StepCatalog.declared` and `outputs` and `_set_refusal_place`.
- `list_node_statuses`/`list_pass_statuses` take `find_recording_row`.
- `_run_starts` has `_iterate_passes`, `_iterate_needed_keys` and `validate_passes_ran`.
- `check_workflow` and `PlacedError` exist (rung 2).

## Global Constraints

- Root and `backend/CLAUDE.md` apply. Comments and docstrings default to none. The POC's docstrings are mostly paraphrase: keep only a trap, a magic value or a contract. Its decision IDs and history stay out.
- **A module with no function writes byte for byte the text it wrote before.** No stored workflow's code, version or `ETag` changes. Every existing generator, parser and form test passes unchanged.
- **Step ids are unique across the workflow and every function** (the POC's rule). A refusal's `step_id` therefore names one node in the whole form.
- A pinned behaviour is proved to fail first (`prove-the-test`). Undo a sabotage with its inverse edit, never `git checkout --`.
- A check that names a route, status, body or problem slug is plain pytest in `backend/tests/contract/`. A run through the service is a scenario in `tests/features/`. Library tests go through the public fluent API, `Workflow.run` and `parse_generated_text`.
- New contract objects set `additionalProperties: false`. Never hand-edit `frontend-sdk/src/generated/**`; regenerate with `make -C frontend-sdk api`.
- Builders run targeted tests only (`backend/.venv/bin/pytest <path> -n 4`, `pnpm -C frontend typecheck`), one heavy suite at a time. CI runs `make check`.
- Commit prefix `NO-TICKET:`; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. After each commit, `git status --short` is empty and `git log --oneline -1` is that commit.
- **No migration.** Workflows are stored as module text. Step keys are `Text` columns and object-key segments, so a longer key with a call level needs no schema change.

## Decisions (Claude's calls; ⚑ sets a convention or a contract shape, for the owner per root `CLAUDE.md` "Decisions")

1. **Scope.** This rung ports `2be739bc9` and the contract of `cb0b57a70`. It adds what Decisions 7, 8, 13, 15, 16 and 17 need, and nothing of the POC's frontend.
2. ⚑ **A function's identity in the form is its `name`.** The POC's `WorkflowFunction` carries `id` and `name`, always the same text. **Recommended B:** drop `id`, so the form is `{name, parameters, steps, result}` and a call names it by `function: <name>`. A: keep both, as the POC does; rung 12's POC code reads `id`. A function name follows the workflow name's pattern (`add-gas`), and the code uses its Python name (`add_gas`).
3. ⚑ **`functions` is optional, and absent when the workflow defines none,** in requests and responses (the POC's choice). Every existing document, stored version and answer stays the same, and a caller that never sends it is not refused. The alternative, always `[]`, changes every response and refuses older callers.
4. ⚑ **A function's steps read a parameter as `{"$param": <name>}`, never `$var`.** The replay refuses `$var` inside a function and `$param` outside one, each as a placed refusal at that value's `location`. The POC took both as `Var`, so a `$var` inside a function read back as `$param`, and a saved form came back different from the one sent.
5. **The call node** is `{kind: "call", id, function, input?, arguments?}`, as in the POC. `input` goes to the function's first parameter when that parameter is a `Network`. It is absent when the call reads the node above it, or when the first parameter is not a `Network`, as a step node's `input` is. `arguments` maps each other parameter's name to a value, and a parameter with a default may be left out.
6. **Function order.** The library needs each function after every function it calls. That is how it refuses recursion, and the generator writes the functions in that order.
   - **Recommended A** (the POC's): the replay sorts the functions depth first, in the form's order. A form already in a valid order is stored, and read back, in that order. Only a form whose function calls a later one is reordered. A cycle is refused at `functions.<i>`, "calls itself".
   - B: refuse a call to a later function at the call, and leave the editor to keep the order.
7. ⚑ **Step keys: a call adds one level, `<call key>/<step id>`, with no pass number.** Examples: `head/first-add`, `grow/2/again/second-add`. A part after an id is a pass when it is a number. Otherwise it is a step of the call's function, which is safe because a step id never starts with a digit (`_HYPHENATED`).
   - Every walker learns the call level: `_stop_keys._holds_row`, `_run_starts._iterate_passes`, `_iterate_needed_keys`, `_is_before`, `OutputTypes.get_output_type`, and node and pass statuses.
   - `WorkflowRunNode.passes` stays the pass numbers alone.
   - The contract's key descriptions (`up_to`, `from_step_key`, `WorkflowRunNode.step_key`, the `step` query) gain the call level.
   - Alternative: a marker of its own, such as `head:first-add`. It would tell the levels apart without the id rule, but it is a second key grammar for every reader and for the frontend's `run-keys.ts`.
8. ⚑ **Inside a function, a step may not be named `recorded` or `output`.** A call's own objects live under `<call key>/recorded/` and `<call key>/output/`, and a step of its function lives under `<call key>/<step id>/`. So a function step named `recorded` would sit inside the call's owned prefix, and `_Place.holds` would take that step's handover for the call's. This trap is new with calls: a loop's children sit under a pass number.
   - **Recommended A:** refuse those two ids inside a function with `ReservedNameError`, placed on the step.
   - B: refuse them everywhere, which would make any stored workflow with such a top-level step unreadable.
   - C: give a call's steps a different object layout.
9. **Node statuses.** Each call has its own node: the status of its row. Then come the steps of its function, once per call, at the call's key (the POC's `_iterate_call`).
   - A reused call shows its steps as reused, and a call that succeeded has gone past each of its steps.
   - A call in a branch that was not taken shows them as skipped.
   - The passes of a loop inside a function are listed under each call.
   - `WorkflowRunNode` gains no field: rung 12 builds the call level from the form, as `nodePlaceOf` builds the pass levels.
10. **Previews.** A call writes a preview of its result at its own key, and its steps write their own. So a call step's output card works, unlike a loop's (row 38).
11. **Run to, and run from, inside a call.** Every key the form can name is a target: a call, and any step, loop or pass inside its function.
    - Up to a step inside a call: that step's row and each row around it read `stopped`, the call's included.
    - From a step inside a call: the steps before it in that use of the function are reused, and so is every row before the call. The call around the start runs again.
    - A call is a recorded row. A later start reuses it whole and runs none of its steps.
12. **A changed function is not refused on reuse.** A run from a step reuses a call's recorded output even when the function has changed since. The backend already reuses a changed step's output in the same way. Showing what is stale is the editor's job: rung 12 marks every call of an edited function as stale, and what follows it.
13. **Framework checks inside a function.** A function's network parameter has no framework (`ANY_FRAMEWORK`, the POC's choice). So its steps are checked by syntax alone wherever a check needs a framework, and a call's result takes the framework of the call's input.
    - **Recommended A:** this, with API needs row 45 ("checked per call") for later. Task 1 lists in the PR which of main's framework checks this skips.
    - B: check the function's steps again for each call's framework.
14. **Where a refusal is placed** (rung 2's `PlacedError`; no new field):
    - A step inside a function: `step_id` is that step's id. `location` is `functions.<i>.steps.…`, or `functions.<i>` when the refusal comes as the function joins the workflow.
    - A call: `step_id` is the call's id. `parameter` is the argument's name for `arguments.<name>`, and the function's first parameter for `input`.
    - The function itself (recursion, a parameter, the result, the name): `step_id` is null, and `location` is `functions.<i>`, `.parameters.<j>`, `.result` or `.name`. The spec draws these on the function's frame.
15. **A function whose name clashes with the workflow's** is placed at `functions.<i>.name`, not at `name`. Main maps every `WorkflowNameClashError` to `name`, but the replay adds functions after naming the workflow, so the function is the new claim. A rename to a function's name is refused this way too. Rung 10's dialog shows the server's `detail` whatever the place.
16. ⚑ **Check answers each function's signature.**
    - **Recommended A:** `WorkflowCheck` gains a required `functions: WorkflowFunctionSignature[] | null`. It is null when `code` is null. Each item is `{name, parameters: WorkflowStepParameter[], output: WorkflowStepValueType}`, in the step catalog's vocabulary, with the result type the library works out (`LoopTypes.results`). Rung 12 offers call steps and filters the reference menu with it, as it does for steps (API needs row 43).
    - B: the client infers result types, as the POC's `readResultType` did. That is wrong for an attribute of a model, a loop's result, or a call of a call.
17. ⚑ **The types a function parameter takes.**
    - **Recommended A:** `GET /api/workflow-parameter-types` (`list_workflow_parameter_types`, tag `registry`, `ETag`/304 as `list_workflow_variable_types` has). It lists `Network` "Network", then `str` "Text", `int` "Whole number", `float` "Number", `bool` "True or false". `NetworkRef` is left out: a function takes a loaded network, and its call passes a Load's output (API needs row 44).
    - B: a frontend constant, which the anti-goal "a frontend name for what the server labels" rules out once the server labels types.
    - Either way, the library still accepts what `validate_variable_type` accepts.
18. **The step catalog lists no function.** A function belongs to its workflow. Rung 12 builds its call steps from the form and Decision 16's signatures.
19. **One live run and rename are unchanged.** A call runs inside its run. A function's name belongs to its workflow and does not move with a rename.
20. ⚑ **The frontend in this rung** (the SDK regenerated):
    - **Recommended A:** only the changes `pnpm -C frontend typecheck` demands, with no behaviour and no UI. Where code narrows `WorkflowNode`, a call node is a node with no blocks and no step. `functions` is carried through the draft untouched. Rung 12, stacked directly above, adds the behaviour.
    - B: open a form holding functions read-only, through rung 4a's unreadable state, until rung 12.
21. **A division by zero inside a function** names its place as "in the call 'head'", or as "in the pass 'grow/2'" when the innermost level is a pass. Today `run_module_function` would call a call's key a pass.

## Review Focus

1. **One function called twice, once inside a loop.** Each use has its own statuses, previews and outputs under its own key, and run-from inside the second use reuses the first use whole. (Task 3: `test_a_function_called_twice_keeps_each_use_apart`.)
2. **A run from a step inside a call, inside a pass of a loop the earlier run reused whole.** `validate_passes_ran` and `_iterate_needed_keys` meet a step id where they once expected a pass number. The answer is a refusal or a run, never a `ValueError` from `int()` or a 500. (Task 3: `test_a_start_key_with_a_call_level_names_only_passes_as_passes`; Task 6: `test_a_start_inside_a_call_of_a_pass_that_never_ran_is_refused`.)
3. **A function step named `recorded` or `output`.** It is refused at the step. Without the refusal, the call would claim that step's network. (Task 1: `test_a_function_step_may_not_take_a_name_a_call_keeps_its_objects_under`.)
4. **A saved form with functions reads back unchanged:** functions in a valid order, `$param` reads, a call with its input left out, and defaults typed `10` for a `float`. (Task 4: `test_a_saved_form_with_functions_reads_back_unchanged`.)
5. **A function named as the workflow, or a rename to a function's name:** a placed 422 at `functions.<i>.name`, never a 500. (Task 4: `test_a_function_named_as_its_workflow_is_refused_at_its_name`.)

---

### Task 1: Functions in the graph, the builder and validation

**Files:**
- Create: `backend/libs/tz_ps_workflow/src/tz_ps_workflow/_functions.py`, `_call_steps.py` (ports)
- Modify: `_graph.py` (`CallStep`, `FunctionDefinition`, `WorkflowGraph.functions`/`find_function`, `iterate_graph_steps`, `iterate_step_values`), `_blocks.py` (`add_call`), `_condition_steps.py` (a call in a branch reads the branch input), `_validation.py` (`_validate_function`, `_validate_call_step`, `LoopTypes.calls`/`results`, `ANY_FRAMEWORK`), `_workflow_builder.py` (`add_function`; `_set_graph` runs `validate_functions` first), `_module_names.py` (functions' names and loops, the Decision 8 reservation), `errors.py`, `graph.py`, `__init__.py`
- Test: `backend/libs/tz_ps_workflow/tests/test_functions.py` (port; this task adds its builder tests)

**Interfaces:**
- Produces, from `tz_ps_workflow`: `FunctionBody` (a `StepBlock`) with `add_parameter(name: str, value_type: type, *, default: object = Parameter.empty) -> Self`, `set_result(result: Reference, /) -> Self` and `build_definition(name: str) -> FunctionDefinition`; `Workflow.add_function(name: str, body: FunctionBody, /) -> Self`; `StepBlock.add_call(call_id: str, function_name: str, call_input: Reference | None = None, /, **arguments: object) -> Self`; the errors `DuplicateFunctionError`, `UnknownFunctionError`, `RecursiveFunctionError` and `MissingFunctionResultError`.
- Produces, from `tz_ps_workflow.graph`: `CallStep(step_id: str, function_name: str, input: Reference | None, arguments: tuple[tuple[str, object], ...])`; `FunctionDefinition(name: str, parameters: tuple[Variable, ...], steps: tuple[Step, ...], result: Reference)` with `build_graph() -> WorkflowGraph`; `iterate_graph_steps(graph) -> Iterator[Step]`.
- Internal for Tasks 2–3: `LoopTypes.calls: Mapping[str, object]` (by call id) and `LoopTypes.results: Mapping[str, object]` (by function name); `_functions.RUN_FUNCTION_NAME = "run_function"`, `get_function`, `find_call_input_parameter`, `list_call_arguments`.

- [ ] **Step 1: Port the POC's builder tests** in `test_functions.py`, with its `fn.add` step package, `_build_add_twice` and `_build_workflow`, swapping `set_refusal_place` for `locate_refusal` where the tests read places:
  - `test_a_call_to_a_function_the_workflow_does_not_define_is_refused`
  - `…leaves_out_a_parameter_with_no_default_is_refused`
  - `…gives_a_name_the_function_does_not_take_is_refused`
  - `…whose_argument_has_another_type_than_its_parameter_is_refused`
  - `test_a_step_of_a_function_that_reads_a_variable_of_the_workflow_is_refused`
  - `test_a_function_that_calls_itself_is_refused`
  - `test_a_step_id_of_a_function_that_the_workflow_also_holds_is_refused`

  Add:
  - `test_a_call_refusal_names_the_call_and_its_argument`: `add_call("head", "add-twice", value=Var("path"), path=Var("path"))` raises `TypeMismatchError`, with `(step_id, parameter) == ("head", "value")`.
  - `test_a_refusal_inside_a_function_names_its_own_step`: a function step that reads `Output("nowhere")`. The refusal's `step_id` is that step's id.
  - `test_a_function_step_may_not_take_a_name_a_call_keeps_its_objects_under`: parametrised over `recorded` and `output`. A function step with that id raises `ReservedNameError`, with `step_id` that id. The same id at the top level is accepted.
  - `test_a_function_may_call_one_added_before_it`: `g` calls `f`, added first, and the call is accepted.
- [ ] **Step 2: Run them; they fail on import** (`FunctionBody`). `cd backend && .venv/bin/pytest libs/tz_ps_workflow/tests/test_functions.py -q`.
- [ ] **Step 3: Implement.** Port the POC's library parts named in Files, onto main's names (Source to port). Put the Decision 8 reservation in `_functions.py`, and check it when a step joins a `FunctionBody`.
- [ ] **Step 4: Run `libs/tz_ps_workflow/tests -n 4`; all pass,** the existing suites unchanged.
- [ ] **Step 5: Prove two.** Let `_validate_called` accept `call.function_name == function.name`, and `…calls_itself…` fails. Drop the Decision 8 check, and its test fails. Undo each with its inverse edit.
- [ ] **Step 6: Record for the PR** which framework checks `ANY_FRAMEWORK` skips (grep `_frameworks`, `validate_call_expressions` and `UndeclaredFrameworkError` for the paths that read a parameter's framework).
- [ ] **Step 7: Commit** `NO-TICKET: Let a workflow define functions and call them`.

### Task 2: Functions in the generated code and the parser

**Files:**
- Modify: `_generator.py` (`_Module.scope`, `_build_function_lines`, `_build_function_call_items`, read step ids across functions), `_imports.py`, `_import_parser.py` (`RUN_FUNCTION`), `_statement_parser.py` (`_parse_function_call`), `_parsed.py` (`ParsedCall`, `ParsedFunction`), `_workflow_parser.py` (`_parse_function`, `_has_loop_input`), `_parsed_graph.py` (`_add_built_function`), `_stored_runs.py` (`list_step_calls` and `build_output_types` across functions)
- Test: `test_functions.py`

**Interfaces:**
- Consumes: Task 1.
- Produces: `run_function` named in the generated module, imported from `tz_ps_workflow` (Task 3 defines it; this task needs only the import name). Code shape: `def add_twice(value: float, path: str, amount: float = 1.0) -> float:` after the workflow and its passes, and `head_output = run_function(add_twice, value=start, path=path, id="head")`. The input goes by position and every other argument by keyword.

- [ ] **Step 1: Port** `test_a_function_is_written_after_the_workflow_and_read_back_into_the_same_text`, `test_a_workflow_with_no_function_imports_no_run_function` and `test_a_module_whose_function_another_function_calls_before_it_is_defined_is_refused`. Add:
  - `test_a_loop_inside_a_function_passes_the_function_parameters_it_reads`: a function holding a `loop_until` whose body reads `Var("amount")`. The pass `def` takes `amount`, the `loop_until(...)` call passes `amount=amount`, and the module round-trips.
  - `test_a_call_with_a_network_input_passes_it_by_position`: a function whose first parameter is a `Network`, called after a Load step with no input named. The code holds `run_function(add_gas, load_output, mw=10.0, id="head-start")`, and it round-trips.
- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement** the port.
- [ ] **Step 4: Run `libs/tz_ps_workflow/tests -n 4`.** Every `test_write_*`, `test_parse_generated_text` and `test_load_module` test passes unchanged; that is the Global Constraint that a module with no function writes the same text.
- [ ] **Step 5: Prove one.** Write the call's input as a keyword; the network-input test fails. Undo it.
- [ ] **Step 6: Commit** `NO-TICKET: Write a workflow's functions into its code and read them back`.

### Task 3: Running a call, and the call level of a step key

**Files:**
- Create: `_function_calls.py` (`run_function`)
- Modify: `_engine.py` (`set_call_key`, a public `write_preview`, `get_active_preview_writer`, Decision 21 in `run_module_function`), `_step_keys.py` (`build_call_key_prefix`), `_stop_keys.py`, `_run_starts.py` (`_iterate_passes`, `_iterate_needed_keys`, `_get_step`, `_build_order` over `iterate_graph_steps`), `_step_outputs.py` (`OutputTypes.get_output_type` reads `calls`), `_node_statuses.py` (`_Place.prefix`, `build_call_place`, `_iterate_call`), `_pass_statuses.py` (loops inside calls), `__init__.py`
- Test: `test_functions.py`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: `run_function[T](function: Callable[..., T], /, *arguments: object, id: str, **keywords: object) -> T`, exported. `build_call_key_prefix(call_key: str) -> str`, giving `"<call key>/"`. Node and pass statuses as Decision 9 says. Keys as Decision 7 says.

- [ ] **Step 1: Port the run tests:**
  - `test_each_step_of_a_function_runs_under_the_key_of_its_call`
  - `test_a_call_node_reads_its_own_row_and_each_of_its_steps_reads_its_use`
  - `test_a_run_up_to_a_step_inside_a_call_stops_after_that_step`
  - `test_a_run_up_to_a_key_that_names_no_step_of_the_function_is_refused`
  - `test_a_run_from_a_step_inside_a_call_reuses_each_step_before_it`
  - `test_a_call_inside_a_condition_reads_the_branch_input`

  Add:
  - `test_a_function_called_twice_keeps_each_use_apart`: `get_step_output("head/first-add") == 2.0` and `get_step_output("grow/2/again/first-add") == 33.0`. A run from `grow/2/again/second-add` reuses `head` whole: `head/first-add` and `head/second-add` read reused, and `_read_calls` shows one `add`.
  - `test_a_start_key_with_a_call_level_names_only_passes_as_passes`: `run_from(earlier, "grow/2/again/first-add")` and `run_from(earlier, "head/second-add")` both finish. Neither raises `ValueError`, and `run_from(earlier, "grow/3/again/first-add")` raises `StepKeyNotFoundError` (the earlier run's `grow` ends after pass 2).
  - `test_a_call_writes_the_preview_of_its_result`: `run.get_step_preview("head").value == 3.0`.
  - `test_a_call_in_the_branch_not_taken_shows_its_steps_skipped`: the condition's other branch holds the call. Its node and `…/first-add` read `NodeStatus.SKIPPED`.
  - `test_a_division_by_zero_inside_a_call_names_the_call`: a function holding a condition that divides by zero. The run's failure detail holds "in the call 'head'".
- [ ] **Step 2: Run; they fail** (`run_function` undefined).
- [ ] **Step 3: Implement** the port. Rewrite main's `_iterate_passes` and `_iterate_needed_keys` with the POC's index walk: a numeric part after an id is a pass, and any other part enters the call's function. Keep main's generator form and its early return.
- [ ] **Step 4: Run `libs/tz_ps_workflow/tests -n 4`; all pass,** with `test_node_statuses`, `test_pass_outputs`, `test_run_from`, `test_run_up_to` and `test_step_previews` unchanged.
- [ ] **Step 5: Prove three.** Treat every part after an id as a pass in `_iterate_passes`, and `…call_level_names_only_passes…` fails. Leave out `build_reused_place` for a reused call in `_iterate_call`, and `…called_twice…` fails. Say "pass" in Decision 21's message, and its test fails. Undo each.
- [ ] **Step 6: Commit** `NO-TICKET: Run a call with its steps under the call's key`.

### Task 4: Functions in the HTTP form, the replay, check and save

**Files:**
- Modify: `backend/libs/tz_ps_http/src/tz_ps_http/workflow_forms.py`:
  - `WorkflowCallNode`, `WorkflowFunctionParameter`, `WorkflowFunction` (Decision 2: no `id`), and `WorkflowForm.functions: list[WorkflowFunction] | MISSING`
  - `build_workflow_form` writes functions and call nodes, and `$param` inside a function. Main's `_NodeBuilder` threads an in-function flag (not the POC's `ContextVar`).
  - `build_step_descriptions` covers function steps.
- Modify: `workflow_replay.py`:
  - `_sort_functions` (Decision 6) and `_replay_function`, which scopes `_StepCatalog.declared` to the parameters while it replays the body, and restores it after.
  - `_replay_call` turns an argument back by its parameter's type.
  - `$param` and `$var` are refused where Decision 4 says.
  - `_set_refusal_place` and `_find_parameter` cover a call node (Decision 14).
  - A function's `WorkflowNameClashError` goes to `functions.<i>.name` (Decision 15).
  - Add `"$param"` to the marker set.
- Test: `backend/libs/tz_ps_http/tests/test_workflow_function_forms.py` (port); `backend/tests/contract/workflows.py`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces (wire names are contract):
  - `WorkflowFunctionParameter{name: str, type: str, default?: JsonValue}`, where `type` is `"Network"` or a variable type name
  - `WorkflowFunction{name, parameters, steps: WorkflowNode[], result: JsonValue}`
  - `WorkflowCallNode{kind: "call", id, function, input?, arguments?: dict[str, JsonValue]}`
  - `WorkflowForm.functions?`

- [ ] **Step 1: Port the form tests:**
  - `test_a_form_with_a_function_replays_into_a_module_that_defines_and_calls_it`
  - `test_a_workflow_with_a_function_reads_back_into_the_form_it_came_from`
  - `test_a_form_whose_functions_call_each_other_is_refused_at_the_function`
  - `test_a_call_that_gives_a_parameter_a_text_for_a_number_is_refused_at_the_call`, which also asserts `parameter == "mw"`

  Drop `id` from `_ADD_GAS`. Add:
  - `test_a_var_inside_a_function_is_refused_where_it_is`: the location is `functions.0.steps.0.keywords.p_nom`, the step is `add-gas-change`, and the message names `$param`.
  - `test_a_function_listed_before_the_one_it_calls_is_stored_after_it`: the form lists `outer`, which calls `inner`, before `inner`. It is accepted, and reads back as `[inner, outer]`.
- [ ] **Step 2: Write the failing contract tests** in `tests/contract/workflows.py`, with a `_FUNCTION_FORM` built like the POC's `_TOP_UP_GAS` on the contract suite's demo network:
  - `test_a_saved_form_with_functions_reads_back_unchanged`: `PUT` then `GET …/workflows/{name}`. `body["workflow"] == sent`, `functions` and call nodes included.
  - `test_check_gives_the_code_of_a_workflow_with_a_function`: `code` holds `def add_gas(` and `run_function(add_gas,`.
  - `test_check_places_a_refusal_inside_a_function_on_its_step`: a bad `component_type` in `add-gas-change` gives `refusal["step_id"] == "add-gas-change"`, with `location` starting `body.workflow.functions.0`.
  - `test_check_places_a_bad_argument_on_the_call`: a call with `{"mw": "ten"}` gives `step_id == "head-start"`, `parameter == "mw"`.
  - `test_a_function_named_as_its_workflow_is_refused_at_its_name`: a 422 `invalid-workflow`, `errors[0]["location"] == "body.workflow.functions.0.name"`.
  - `test_a_form_without_functions_answers_without_the_field`: a stored workflow with no function answers no `functions` key.
- [ ] **Step 3: Run both files; they fail.**
- [ ] **Step 4: Implement** as Files says.
- [ ] **Step 5: Run** `libs/tz_ps_http/tests/test_workflow_*.py` and `tests/contract -k workflows -n 4`; all pass.
- [ ] **Step 6: Prove two.** Accept `$var` inside a function, and `…var_inside_a_function…` fails. Leave `functions` in the form's order, and `…stored_after_it` fails. Undo each.
- [ ] **Step 7: Commit** `NO-TICKET: Take functions and call nodes in the workflow form`.

### Task 5: Function signatures in check, and the parameter types (Decisions 16, 17)

Drop this task if the owner picks B for both.

**Files:**
- Modify: `backend/libs/tz_ps_workflow/src/tz_ps_workflow/_step_types.py` (`FunctionSignature`, `build_function_signature`), `_workflow.py` (`Workflow.describe_functions`), `_types.py` (`list_parameter_types`), `__init__.py`
- Modify: `backend/libs/tz_ps_http/src/tz_ps_http/schemas.py` (`WorkflowFunctionSignature`; `WorkflowCheck.functions`), `workflow_routes.py` (`check_workflow`), `routes.py` (`list_workflow_parameter_types`, beside `list_workflow_variable_types`), `workflow_forms.py` (shares the step description's parameter and type builders)
- Test: `backend/libs/tz_ps_workflow/tests/test_functions.py`; `backend/tests/contract/workflows.py`, `workflow_steps.py`

**Interfaces:**
- Produces:
  - `@dataclass(frozen=True) FunctionSignature(name: str, parameters: tuple[StepParameter, ...], output: StepValueType)`
  - `Workflow.describe_functions() -> tuple[FunctionSignature, ...]`, in graph order
  - `list_parameter_types() -> tuple[VariableTypeDescription, ...]`
  - Wire: `WorkflowFunctionSignature{name, parameters: WorkflowStepParameter[], output: WorkflowStepValueType}`; `WorkflowCheck.functions` (required, null exactly when `code` is null); `GET /api/workflow-parameter-types` → `WorkflowVariableTypePage`, `ETag`/304.

- [ ] **Step 1: Write the failing tests:**
  - `test_a_function_signature_gives_its_parameters_and_result_type` (library): `add-twice` gives parameters `value` and `path` required, `amount` with `has_default` and default `1.0`, and output `kind == "number"`.
  - `test_a_signature_reads_a_result_field_of_a_model`: a result `Output("solve", "network")` gives `kind == "network"`.
  - `test_check_answers_each_function_signature` (contract): `functions == [{"name": "add-gas", "parameters": [...net network..., ...mw number default 10.0...], "output": {"kind": "network", "is_nullable": False}}]`.
  - `test_a_refused_check_answers_no_signatures`: `functions is None`.
  - `test_the_parameter_types_are_listed_with_their_labels` (contract): `[("Network","Network"),("str","Text"),("int","Whole number"),("float","Number"),("bool","True or false")]`, and a 304 test for its `ETag`.
- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement.** The parameter type is `_step_types`' guarded type of the parameter's annotation, and `Network` is kind `network`. The output is the type of `LoopTypes.results[name]`. `check_workflow` builds the signatures only when it has code.
- [ ] **Step 4: Run; all pass.**
- [ ] **Step 5: Prove one.** Answer the signatures with a refusal, and `…refused_check_answers_no_signatures` fails. Undo it.
- [ ] **Step 6: Commit** `NO-TICKET: Give each function's signature from check, and list the parameter types`.

### Task 6: Calls through the service

**Files:**
- Modify: `backend/tests/features/workflow_run_graph.feature` and its steps module; `backend/tests/contract/workflow_runs.py`

- [ ] **Step 1: Write the scenario**, before building on it: `Scenario: The nodes of a run with a function answer the call and each step of its function at the call's key`. It saves `top-up-gas`, runs it to its end, and then:
  - The run's nodes list `head-start` and `head-start/add-gas-change`, and `top-up-loop/1/top-up/add-gas-change` for pass 1.
  - Each reads succeeded.
  - The run's graph answers the form with its function.
  - The preview of `head-start` answers a network.

  Name the status codes as the file's other HTTP scenarios do.
- [ ] **Step 2: Write the contract tests:**
  - `test_a_run_up_to_a_step_inside_a_call_answers_stopped`: `up_to: "head-start/add-gas-change"`, so the run and `head-start` read stopped.
  - `test_a_start_inside_a_call_of_a_pass_that_never_ran_is_refused`: `from_step_key: "top-up-loop/9/top-up/add-gas-change"` against a run with one pass answers 422 `step-key-not-found`, never 500.
- [ ] **Step 3: Run** `tests/test_features.py -k run_graph` and `tests/contract -k workflow_runs`; they pass on Tasks 1–5. If one fails, fix the cause in the task that owns it.
- [ ] **Step 4: Prove one.** Skip `_iterate_call` in `_node_statuses`; the scenario fails. Undo it.
- [ ] **Step 5: Commit** `NO-TICKET: Run a workflow with a function through the service`.

### Task 7: Contract, SDK, the frontend's types, the spec and the PR

**Files:**
- Modify: `contracts/openapi/core-api.yaml`:
  - Add `WorkflowForm.functions`, `WorkflowFunction`, `WorkflowFunctionParameter`, and `WorkflowCallNode` in `WorkflowNode`'s `oneOf` and discriminator ("six kinds").
  - Add `$param` to `WorkflowValue`.
  - Describe the call level (Decision 7) in the key descriptions: `up_to`, `from_step_key`, `WorkflowRunNode.step_key`, and `StepKey`'s.
  - Add `WorkflowFunctionSignature` and `WorkflowCheck.functions`, and the `/workflow-parameter-types` path (Task 5).
  - Port the schemas from `cb0b57a70`, less `id` (Decision 2).
- Regenerate: `frontend-sdk/src/generated/**`, and the frontend lockfile `make refresh` touches
- Modify: `frontend/src/**`, only where `pnpm -C frontend typecheck` fails (Decision 20)
- Modify: `docs/specs/2026-12-11-workflow-editor-design.md` (this branch's copy): API needs rows 43–45, exactly as the epic branch's spec has them

- [ ] **Step 1: Run the conformance feature; it fails** on the undeclared shapes. `cd backend && .venv/bin/pytest tests/test_features.py -k conformance -q`.
- [ ] **Step 2: Write the contract,** then run the conformance feature again; it passes.
- [ ] **Step 3: Regenerate.** Run `make -C frontend-sdk api`; then `make -C frontend-sdk drift` is clean.
- [ ] **Step 4: Run `pnpm -C frontend typecheck`.** Fix each error as Decision 20 A says, and add no behaviour. A test that builds a form from the SDK's faker passes its nodes explicitly where a generated `call` node would change it. Then run `pnpm -C frontend exec vitest run src/features/workflows --maxWorkers 4`; it passes.
- [ ] **Step 5: Commit** `NO-TICKET: Publish functions and call nodes in the contract`, with the spec rows.
- [ ] **Step 6: Push,** and open a draft PR against 10's branch, titled `NO-TICKET: Workflow editor rung 11: functions and call nodes (backend)`. The body lists:
  - Decisions 1–21, the ⚑ ones first, for the owner.
  - Task 1 Step 6's list of skipped framework checks.
  - The contract changes.
  - "No migration".
  - API needs rows 43–45.

  CI runs `make check`.
- [ ] **Step 7:** `git status --short` is empty, and `git log --oneline -1` is the last commit.
