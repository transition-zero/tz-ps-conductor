# Workflow editor, rung 12: functions in the editor — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A workflow with functions opens editable, which removes rung 11's read-only banner. The canvas draws the **Functions** strip under the Inputs strip, with each function's number of uses and **+ New function**. A call step is a pill that folds open to show its function's steps, and those steps are edited in place there. Selecting a function shows it in the dock's Step tab: its Name, Parameters, **+ Add a parameter**, Returns, Used by and **Delete function**, which is refused while a call still uses the function. Calls are added from the step picker. Check, placed refusals, statuses, outputs, pass circles, out-of-date marks, Run to and Run from all work inside a call, separately for each use.

**Architecture:** A **use path** names one drawing of a node. It is the ids of the calls around the node, then the node's own id, joined by `/`, as in `top-up/add-gas-change`. That is the node's step key with the pass numbers taken out (rung 11's Decision 7).
- The URL's `?step=` holds a use path. A top-level node's path is its id, so every existing URL and test still holds.
- Every hook that draws one use takes a path: selection, the tree stop, drag, folds, status, run target, output, toolbar and reveal. Every edit takes the node's id, because step ids are unique across the workflow and its functions (rung 11).
- `form.ts`'s walkers reach function bodies through a `function` field on `BlockRef`. So `findNode`, `updateNode`, `insertNode`, `moveTo` and `removeNode` work inside a function unchanged.
- A new pure `functions.ts` holds the function edits.
- `layout.ts` draws a `ColumnCall` whose body is its function's block under the call's path.
- `scope.ts` scopes a function's body to its parameters (`$param`).
- The function signatures come from check (`WorkflowCheck.functions`). The dock's type choices come from `GET /workflow-parameter-types`.

**Tech Stack:** React, TanStack Router + Query + Form, zustand, Lingui, Tailwind, dnd-kit, `ui/popover`, `ui/select`, `ui/input`, `ui/command`, `features/forms`, vitest + testing-library + MSW, Playwright, generated `@tz-ps-conductor/sdk`.

**Spec:** `docs/specs/2026-12-11-workflow-editor-design.md`. This plan covers:
- Goals: "functions and call nodes".
- Decided 2: the Functions strip at the top of the designer.
- Proposed:
  - Step look: a function's `--info`.
  - Dock: Step, for a function: its name, parameters, return, the call steps that use it, and **Delete function**, refused while a call uses it.
  - Inputs and Functions: each function with its number of uses, **+ New function**, and a call step that folds open.
  - Check as you type: a refusal with only a `location` inside a function is drawn on that function's frame.
  - Prototype interactions kept: signature and result editing, and the delete guard.
- States to draw, Designer: "a refusal … on a function".
- Rungs item 12.
- Rung 11's Decision 12: every call of an edited function is marked out of date.
- Rung 11's Gaps: `hasOutput` and `not_converged`, a call's preview, and refusals placed at `functions.<i>…`.
- API needs rows 43–45, and rows 46 and 47, which this plan adds.
- Mockups 18 (the strip, a call folded open and one folded shut, the function in the dock, the delete guard) and 07 (a refusal on a function, with no step).

**Base:** rung 11, branch `feature/no-ticket-workflow-editor-rung-11-functions` (worktree `.claude/worktrees/wf-rung-11`, PR #3467, head 27bb9cb8f or later).
- Create `feature/no-ticket-workflow-editor-rung-12-functions-editor` from its head in a new worktree, `.claude/worktrees/wf-rung-12`.
- Install it as the root `CLAUDE.md` says for a worktree.
- Open the PR against 11's branch. When 11's branch moves, merge it in; never rebase. Never use `git stash`.
- **Rung 11's eight ⚑ conventions are not yet ruled on by the owner.** This plan builds on them as rung 11 built them. Each Decision below that depends on one names it. If the owner overturns a convention, the dependent Decisions are re-planned before the build.

**Backend:** none. Rung 11 serves everything this rung reads:
- `WorkflowForm.functions?` (`{name, parameters: [{name, type, default?}], steps, result}`).
- The `call` node (`{kind: "call", id, function, input?, arguments?}`) and the `$param` marker.
- `WorkflowCheck.functions` (signatures in the step catalog's vocabulary; null exactly when `code` is null).
- `GET /api/workflow-parameter-types` (`listWorkflowParameterTypes`).
- Step keys with a call level, and a call's own node, row and preview.
- Refusals placed at `functions.<i>`, `.name`, `.parameters.<j>`, `.result` and `.steps.…`. On a call, `step_id` is the call and `parameter` is the argument. The `<i>` is the sent form's index.

API needs rows 46 and 47 are new, and both are for later.

**Source to port (logic only):** `origin/poc/workflow-editor-functions:frontend-next/src/features/workflows/`. Read it with `git show`. Nothing is ported verbatim.
- From `functions.ts`:
  - `renameFunction`, `renameParameter` and `removeParameter`, whose body handling changes under Decision 10.
  - `isFunctionName`, `isParameterName` and `listTakenNames`.
  - `suggestFunctionName`.
  - `makeFunction` and `inlineCall` (Task 9).
- The POC held a call as a `step` node named `function:<id>`, and turned it into a `call` node on the wire (`toWireForm`/`fromWireForm`). **Do not port that.** This tree holds `call` nodes as the SDK types them.
- From `statuses.ts`: `enterCall`, `isSameUse` (Decision 2 replaces it) and `findRunNode`.
- From `function-frame.tsx` and `functions-strip.tsx`: what each control does. Mockup 18 moves the signature editing from the frame header into the dock.
- The look comes from mockups 18 and 07, and from main:
  - rung 5b's `WorkflowFrame`, `WorkflowFrameHeader` and `WorkflowFramePane`
  - rung 4a's `WorkflowInputs` strip
  - rung 4b's `WorkflowStepPane`, `WorkflowValueChip` and `WorkflowReferenceMenu`
  - rung 5a's `WorkflowStepPicker`
  - `features/forms` (`FloatingField`)

## Global Constraints

- Root and `frontend/CLAUDE.md` apply throughout:
  - Comments default to none.
  - One exported component per file, named for it. Values go in `constants.ts`, and each hook in its own `use-*.ts`.
  - Lingui for every string (`make -C frontend extract`). Use `plural` where a count is said.
  - Match a refusal on its problem `type`, and show the server's `detail` and a check's `message` as received.
  - Use British English for text no mockup shows. No help lines or descriptions of the obvious.
- Add no npm dependency and no colour token. A function and a call use `--info` (spec, Step look). The open call's dashed border is `border-info/50`.
- **A use path is a node's step key without its pass numbers.** A part that is a number is never a path part. A bare id of a function's step is that step in its function's own frame (Decision 6), not a use.
- **Every per-use hook takes a path, and every edit takes an id.** The same function step drawn under two calls is one node in the form, and two treeitems, two statuses and two outputs on the canvas.
- **A form whose last function goes has no `functions` key** (rung 11's Decision 3). `withFunctions` drops it, so a form with no function is byte for byte what it was before this rung.
- **A function's steps read parameters as `{"$param": name}`, never `$var`.** No workflow input, and no workflow step's output, is offered inside a function (rung 11's Decision 4).
- **Inside a function, no node takes the id `recorded` or `output`** (rung 11's Decision 8, `RESERVED_IN_FUNCTION`).
- **Never pass `select` to `storedWorkflowQueryOptions`** (rung 8's rule).
- Test at a public boundary: `renderWithRouter` + `server.use(<SDK msw handler>)` on the editor's route. Pure logic keeps its own test files: `form.test.ts`, the new `functions.test.ts`, `scope.test.ts`, `run-keys.test.ts`, `stale.test.ts`, `problems.test.ts` and `layout.test.ts`.
  - Never assert a faker value.
  - Every check handler answers `functions` from a fixture.
  - Use bare `// Arrange` / `// Act` / `// Assert`.
  - Each pinned behaviour is shown to fail first (`prove-the-test`). Undo a sabotage with its inverse edit, never `git checkout --`.
- Builders run targeted tests only (`pnpm -C frontend exec vitest run <file> --maxWorkers 4`), one suite at a time. CI runs `make check`.
- Commit prefix `NO-TICKET:`; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. After each commit, `git status --short` is empty and `git log --oneline -1` is that commit.
- Fixture: add `TOP_UP_GAS` to `frontend/src/test/workflows.ts`. It is the form of rung 11's demo `top-up-gas`:
  - an input `base`
  - one function `add-gas(net: Network, mw: float)`, with one Change step `add-gas-change` that reads no input, so it reads `net`, and adds `{"$param": "mw"}` to `p_nom`; its result is `{"$output": "add-gas-change"}`
  - the steps: `load`; the call `head-start` (`arguments: {mw: 10}`); and the loop `top-up-loop`, whose body holds `top-up-solve`, then the call `top-up` (`input: {"$loop_input": {}}`, `arguments: {mw: 20}`)

  Add beside it `TOP_UP_GAS_SIGNATURES`:

  ```
  [{ name: "add-gas",
     parameters: [ { name: "net", type: { kind: "network", is_nullable: false }, is_required: true, is_keyword_only: false },
                   { name: "mw", type: { kind: "number", is_nullable: false }, is_required: true, is_keyword_only: true } ],
     output: { kind: "network", is_nullable: false } }]
  ```

  Add also `PARAMETER_TYPES`: `Network` "Network", `str` "Text", `int` "Whole number", `float` "Number", `bool` "True or false". Register a default handler for it in `test/server.ts`.

## Decisions (Claude's calls, for the owner to check; ⚑ depends on a rung-11 convention not yet ruled on)

1. **Scope.** This rung covers:
   - the strip
   - calls that fold open, and editing a function's steps inside them
   - the function's own frame (Decision 6)
   - the dock's function and call panes
   - signature and result editing
   - the delete guard
   - calls in the picker
   - runs inside calls
   - the lifted read-only state

   The prototype's **Make a function** and **Inline this use** are Task 9, which can be dropped (Decision 18).
2. ⚑ **A use path in `?step=`** (rung 11's Decision 7: a call adds `<call key>/<step id>` with no pass number).
   - **A (recommended):** `?step=` holds the use path, such as `top-up/add-gas-change`. `pathOfKey` turns a run's key into a path by dropping its number parts. A step id never starts with a digit, so this is safe.
   - B: `?step=<id>&use=<call path>`. That is two params to keep in step.
   - C: the full step key, passes and all. That would duplicate the picked passes that `useWorkflowPasses` already holds per run.

   If the owner picks a key grammar with its own marker, only `splitPath`, `pathOfKey` and `nodePlaceOf` change.
3. ⚑ **Selecting a function is `?function=<name>`** (rung 11's Decision 2: a function's identity is its name). It clears `step`, and selecting a step clears it. The dock's Step tab then shows the function. A rename of the function replaces the param. The alternative, `?step=@add-gas`, would put a non-node into every reader of `step`.
4. **The walkers reach function bodies.** `BlockRef` gains `function?: string`. A function's own list is `{ function: name, owner: null, branch: "steps" }`, and a frame inside it carries the same `function`.
   - `walk` visits the workflow's steps first, then each function's, so `listIds`, `findNode`, `findPlace`, `updateNode`, `insertNode`, `moveTo`, `removeNode`, `renameNode`, `duplicateNode`, `listTakenIds` and `findNameClash` cover functions with no new API. Rung 11's rule that step ids are unique across the workflow and every function makes this sound.
   - `listOwners` stops at the function's own list.
   - `walkScopes` scopes each function by itself (Decision 14).
5. **Calls start folded; folds are keyed by path.**
   - A call is a step until it is opened. Mockup 18 draws `top-up` folded shut and `head-start` open.
   - `useWorkflowFolds` keeps folded frame paths, as today, and open call paths as `open:<path>`. A stored workflow's folds therefore read unchanged.
   - A frame inside a function folds per use.
   - **Collapse all** shuts every call and folds every frame.
   - Revealing a node opens every call and frame on its path.
   - `keepFolded` keeps the paths the form still draws.
6. **A function's own frame** (mockup 07: "add-gas mw Number → Network", its steps, and a refusal with no step). It is drawn directly under the strip, above the rail, in the look of `WorkflowFrame`, when any of these holds:
   - `?function=` names the function;
   - `?step=` is the bare id of one of its steps;
   - a refusal is placed on the function itself (Decision 19).

   It is where an unused function's body is edited, and its header is read only. Its steps are no use: they draw no status or output, and offer no Run to or Run from.
   - Alternative: edit a body only through a call, which leaves a new or unused function with nowhere to edit it, and a function's own refusal with no frame to draw it on.
7. **Where a first function comes from.** Mockup 04 draws no Functions strip when a workflow has none.
   - **Recommended A:** the step picker gains a **Functions** group, last before Flow, holding each callable function and **New function**. New function adds a function (Decision 8) and a call of it at the gap, then selects the call and opens it. Once the strip is drawn, its **+ New function** adds an unused function and selects it (`?function=`).
   - B: always draw the strip, with only + New function. That departs from mockup 04.
8. **A new function.**
   - Its name is the first free one of `function`, `function-2`, … (`suggestFunctionName`).
   - Its parameters are `[{ name: "net", type: "Network" }]` when a network flows at the gap, or always from the strip. Otherwise there are none.
   - Its steps are empty, and its result is `{"$param": "net"}`, or null when it has no parameter.
   - So a new function from the picker checks clean, and its call reads the step above it.
9. ⚑ **The signature is edited in the dock only** (mockup 18), and the frame and call headers are read only (rung 11's Decision 2).
   - The Name, a parameter's name and its default commit on blur or Enter, so a half-typed name never rewrites the calls. Each commit is one undo step.
   - The client refuses, in place:
     - a name outside `isFunctionName`;
     - a name `listTakenFunctionNames` holds: the workflow, an input, a loop's `-pass`, or another function;
     - a parameter name outside `isParameterName`, or one the function already has.
   - Any other refusal is the server's, placed on that field (Decision 19), such as a parameter named after a step's output (API needs row 47).
   - A rename of the function rewrites every call's `function`, and the URL's `?function=`.
10. ⚑ **Parameters** (rung 11's Decisions 4 and 17).
    - **+ Add a parameter** adds `value`, then `value_2`, typed `float`. It goes before the first parameter with a default, as Python asks.
    - **Type** is a `ui/select` of `GET /workflow-parameter-types`, with the server's labels. A stored parameter whose type is an Enum shows the Enum's name, and the select does not offer it.
    - **Default** is a value control of the parameter's type, under each parameter that is not a `Network`, with "No default" when empty. Mockup 18 draws none; this is an undrawn state. Setting or clearing a default moves the parameter so the required ones come first, in a stable order.
    - **Rename** rewrites every `$param` of it in the body and the result, and every call's argument of that name.
    - **Remove (×)** is refused while a step or the result reads the parameter, naming the reader, as Delete step is (`StepRemoval`). Otherwise it drops each call's argument, and each call's `input` when it was the first `Network`.
    - **Retyping the first parameter away from `Network`** drops every call's `input`. The server refuses an `input` on such a call (rung 11, ecb227c7a).
    - After a removal or a retype, a call that gives a new first `Network` parameter in `arguments` moves the value to `input`, as the server reads it back.
11. **Returns** is the reference menu at the end of the function's own list: its parameters, then each node's output and each field of a model. The trigger is a select-like chip showing `formatReference`. Mockup 18's "the network after top-up" is placeholder text. A null result reads "Choose what it gives". Deleting a step the result reads is refused, naming the function.
12. **The delete guard** (mockup 18). Delete function on a function with calls opens a popover:
    - "add-gas is still called"
    - "Remove its 2 call steps, then delete the function." (plural)
    - **Show the calls**, which reveals every call, folding each open path, and selects the first.

    An unused function is deleted at once, and Undo brings it back. A call inside another function counts as a use.
13. ⚑ **Signatures** (rung 11's Decision 16).
    - `useFunctionSignatures()` gives the last check that answered `functions`, by name. A refused check answers none, so the last ones are kept.
    - A function they lack, because it is new or renamed since, takes its parameters from the form through `parameterType`, and its output is unknown (API needs row 46).
    - If the owner picks Decision 16 B, `describeSignature(form, name, steps)` takes the result type from `scope.ts` instead, and the call sites do not change.
14. ⚑ **Scope inside a function** (rung 11's Decision 4).
    - `Scope.params` lists the parameters, typed by `parameterType`. There, `listReferenceOffers` offers the parameters as "Parameters", in place of the inputs.
    - A function's first step reads its first parameter when that parameter is a `Network` (the contract's rule), so that type flows in.
    - A call gives its signature's output.
    - An expression or an attribute change inside a function completes against the network the workflow's Load names, as rung 4 does. The server checks a function's step by syntax alone wherever a check needs a framework (API needs rows 21 and 45).
15. ⚑ **A call on the canvas** (mockup 18; rung 11's Decisions 16 and 17).
    - The pill is the `--info` round icon (`FunctionSquareIcon`), the function's name in bold, an input chip when `input` is given, a chip for every other parameter in signature order, the id in monospace and the status dot.
    - Folded open, it is a frame in the look of `WorkflowFrame`, with a dashed `border-info/50`. Its header is the pill. On the right it reads "calls add-gas(net, mw: Number) → Network", with each type label from the parameter types and `useTypeWords` for the result.
    - A call to a function the form lacks reads "calls a function this workflow does not have", and has no body.
16. **A call in the dock's Step tab** (undrawn; borrows mockup 04's Step tab).
    - The title is the function's name, then the id.
    - Then the signature line, a field for each parameter (the input first when it takes a network), **Edit function**, which selects the function, and **Delete step**.
    - The fields use rung 4b's value-control rules on the signature's `WorkflowStepParameter`s.
17. ⚑ **Editing inside a call edits the function.** Every open use redraws, and undo takes one step for both. Rung 11's Decision 8 applies.
    - A drag never crosses a function's edge, in either direction, because the scopes differ. Neither the drop targets nor the keyboard move offers it.
    - Inside function F, the picker's Functions group lists only the functions that do not call F, directly or not. It lists neither F nor New function.
    - A new or renamed node inside a function never takes `recorded` or `output` (`buildNodeId` skips them; the id field refuses them with "A step in a function cannot be named recorded or output.").
18. **Make a function and Inline this use** (the prototype's; neither the spec's rung list nor a mockup names them).
    - **Recommended A:** the ⋯ menu of a workflow step or frame gains **Make a function**, and a call's ⋯ menu gains **Inline this use**, porting `makeFunction` and `inlineCall` (Task 9). Goals says to keep every feature of the prototype. Menu items in the drawn ⋯ menu are a borrowed pattern.
    - B: leave them out, and file an issue.
19. **Where a refusal is drawn.** `placeProblem` reads `functions.<i>…` against the sent form.
    - A refusal on a step inside a function is placed on that step. It is drawn in every use drawn, and in the function's frame when that frame is open.
    - A refusal on a call's `arguments.<name>` or `input` is placed on that call's chip.
    - A refusal on the function itself (`functions.<i>`, `.name`, `.parameters.<j>`, `.result`) sets `functionName`. It opens the function's frame, which shows the message (mockup 07), marks the strip's chip, and marks the dock's field for that place.
    - The problems pill reveals each placed problem, as it does today.
20. ⚑ **Runs inside a call** (rung 11's Decisions 7, 9 and 11).
    - `nodePlaceOf(form, nodes, path)` walks each call on the path, adding the loops around it within its own list, then `<call>/`.
    - Run to here and Run from here work at any use. Run ▾ reads "Run to head-start › add-gas-change".
    - Live follow reveals the running key's path, opening the calls on it.
    - Rung 9's graph-unreadable list labels a key's call level as "head-start › add-gas-change".
21. **Outputs.** A call's card reads the preview at its own key (rung 11's Decision 10). `hasOutput(status, kind)` counts `not_converged` for a call (rung 11's Gap). A step inside a call shows the output of that use.
22. **Out of date** (rung 11's Decision 12). A call's signature in `stale.ts` includes its function, and every function that function calls. So editing a function marks every call of it out of date, and everything after each call. A node inside a call is out of date when the outermost call on its path is (`staleOf`).
23. ⚑ **The read-only state goes** (rung 11's Decision 20). `holdsFunctions`, `WorkflowFunctionsBanner` and its messages are removed, and so is each "a call is neither" branch rung 11 added. Rung 11's test `opens a workflow with functions read-only…` is replaced by `edits a workflow with functions`. In a version or run view, calls fold as they do in editing, and every dock field is disabled.
24. ⚑ **The form's `functions`** (rung 11's Decisions 3 and 6).
    - `withFunctions` drops the key when the list empties.
    - A new function is appended. The server sorts the functions into call order on save, so a draft whose function calls a later one comes back reordered. The draft then ends, as every save ends it.
25. **Rename and copy are unchanged.** A rename to a name one of the workflow's functions holds gets the server's 422 at `functions.<i>.name` (rung 11's Decision 15), which rung 10's dialog shows as received.
26. **Backend: none,** as the Backend section says.

## Review Focus

1. **One function called twice, both uses open, and a step selected in the second use.** Only that use reads as selected. Run from here sends `from_step_key: "top-up-loop/2/top-up/add-gas-change"` with pass 2 picked, and each use's output card reads its own preview. (Task 4: `selects one use of a function's step`; Task 8: `runs from a step inside the second use`.)
2. **A draft whose call names a missing function, or a function that calls itself** (an edit in another tab, or undo across a delete). The layout stops at a function already on the path, and draws the call with no body. The canvas never recurses. (Task 2: `stops a call of a function already on its path`; Task 4: `draws a call of a missing function without its steps`.)
3. **Deleting the last function, or undoing the only edit to a function.** The form has no `functions` key, the bar reads no unsaved changes, and check sends the stored form byte for byte. (Task 1: `drops functions when the last one goes`; Task 6: `ends with no changes when the only function edit is undone`.)
4. **Renaming a parameter that the body reads and a call gives.** The `$param` reads, the result and every call's argument follow, and one Undo restores all of them. (Task 1: `renames a parameter in the body, the result and each call`; Task 6: `renames a parameter and undoes it in one step`.)
5. **A refusal at `functions.0.result` while no call is open and nothing is selected.** The function's frame opens under the strip with the message, the strip's chip is marked, and the problems pill reads "1 problem". (Task 3: `places a refusal on the function itself`; Task 5: `opens a function's frame for its own refusal`.)

---

### Task 1: Functions in the form, as pure logic

**Files:**
- Modify: `frontend/src/features/workflows/form.ts`. Add `BlockRef.function`, and make `walk`, `getBlock`, `changeBlock`, `mapForm` and `removeNode` (a call after the removed node that names no input, and whose function takes a network first, now names it) reach function bodies. Extend `findNameClash` and `findFrameNameClash` with a `{ kind: "function"; name }` holder. Remove `holdsFunctions`.
- Create: `frontend/src/features/workflows/functions.ts`.
- Modify: `constants.ts` (`RESERVED_IN_FUNCTION = ["recorded", "output"]`, `NEW_FUNCTION_NAME = "function"`, `NEW_PARAMETER_NAME = "value"`).
- Test: `form.test.ts` (extend), `functions.test.ts` (new).

**Interfaces:**
- Produces, in `form.ts`:
  - `BlockRef { owner: string | null; branch: Branch; function?: string }`
  - `functionBlock(name: string): BlockRef`
  - `functionOf(form: WorkflowForm, id: string): string | undefined`, the function whose body holds the node
- Produces, in `functions.ts`. Every edit is `WorkflowForm → WorkflowForm` unless it says otherwise.
  - `readFunctions(form): WorkflowFunction[]`
  - `withFunctions(form, functions): WorkflowForm`, which drops the key when the list is empty
  - `findFunction(form, name): WorkflowFunction | undefined`
  - `listCalls(form, name): string[]`: call ids in canvas order, the workflow's first, then those inside functions
  - `isFunctionName(name): boolean`
  - `isParameterName(name): boolean`
  - `listTakenFunctionNames(form, except?: string): Set<string>`
  - `suggestFunctionName(form, base?: string): string`
  - `listCallableFunctions(form, inside?: string): WorkflowFunction[]`
  - `insertCall(form, steps, place, name, signatures): { form; id } | Blocked`: the id is `buildNodeId(form, name)`, there is no `input` when a network flows in, and every argument without a default is left out, as `insertStep` leaves out a parameter without a default
  - `insertNewFunction(form, steps, place): { form; id; name }`
  - `addFunction(form): { form; name }`
  - `renameFunction(form, from, to)`
  - `addParameter(form, fn)`
  - `renameParameter(form, fn, from, to)`
  - `setParameterType(form, fn, name, type: string)`
  - `setParameterDefault(form, fn, name, value: WorkflowValue | undefined)`
  - `removeParameter(form, fn, name): StepRemoval`
  - `setResult(form, fn, value: WorkflowValue | null)`
  - `removeFunction(form, name): StepRemoval`, blocked by the first call
  - `setCallArgument(form, callId, name, value: WorkflowValue | undefined)`
  - `setCallInput(form, callId, value: WorkflowValue | undefined)`

- [ ] **Step 1: Write the failing tests** on `TOP_UP_GAS`.
  - `form.test.ts`:
    - `finds a node inside a function`: `findNode(form, "add-gas-change")?.kind === "step"`, and `findPlace(...).block` is `{ function: "add-gas", owner: null, branch: "steps" }`.
    - `lists a function's ids after the workflow's`.
    - `updates and removes a node inside a function`.
    - `takes a function step's id as taken`: `buildNodeId(form, "add-gas-change") === "add-gas-change-2"`.
    - `finds a clash with a function's name`: an input `add_gas` clashes with `{ kind: "function", name: "add-gas" }`.
  - `functions.test.ts`:
    - `drops functions when the last one goes`: `"functions" in removeFunction(...).form` is false.
    - `refuses to delete a function a call uses`: `{ blockedBy: "head-start" }`.
    - `renames a function and each call of it`, including a call inside another function.
    - `refuses a function name the workflow, an input, a loop's pass or another function holds`.
    - `renames a parameter in the body, the result and each call`.
    - `refuses to remove a parameter a step reads`: `{ blockedBy: "add-gas-change" }`.
    - `removes a parameter and each call's argument of it`.
    - `drops each call's input when the first parameter stops being a Network`.
    - `adds a parameter before those with a default`.
    - `moves a parameter given a default after the required ones`.
    - `calls only functions that do not call the one it is in`: `g` calls `f`, so `listCallableFunctions(form, "f")` lacks `g` and `f`.
    - `adds a new function and its call that reads the step above`: after `load`, the call has no `input`, and the function is `net: Network` → `{"$param": "net"}`.
    - `adds a call with only its required arguments left out`.
    - `never names a function's step recorded or output`.
- [ ] **Step 2: Run them; they fail.** `pnpm -C frontend exec vitest run src/features/workflows/form.test.ts src/features/workflows/functions.test.ts`.
- [ ] **Step 3: Implement** Decisions 4, 8, 9, 10, 12, 17 and 24, porting the POC's rename and name rules.
- [ ] **Step 4: Run them; they pass.** Then run the workflows folder's `.test.ts` files; they pass unchanged.
- [ ] **Step 5: Prove two.** Leave the empty list in `withFunctions`, and `drops functions…` fails. Skip calls inside functions in `renameFunction`, and its test fails. Undo each with its inverse edit.
- [ ] **Step 6: Commit** `NO-TICKET: Edit a workflow's functions and calls in its form`.

### Task 2: Use paths, step keys, layout and out of date

**Files:**
- Modify: `run-keys.ts`, `layout.ts` (`ColumnCall`, `path` on every item, `ColumnBlock.prefix`), `stale.ts` (`staleOf`; a call's signature includes its functions).
- Test: `run-keys.test.ts`, `layout.test.ts`, `stale.test.ts` (extend).

**Interfaces:**
- Consumes: Task 1.
- Produces, in `run-keys.ts`:
  - `splitPath(path: string): { calls: string[]; id: string }`
  - `joinPath(prefix: string, id: string): string`
  - `pathOfKey(key: string): string`
  - `findPathNode(form, path): IdNode | undefined`: each call part must call a function whose body holds the next part, and a bare function-step id is valid
  - `isUse(form, path): boolean`: false for a bare id inside a function
  - `nodePlaceOf(form, nodes, path, picked)`, `stepKeyOf`, `findRunTarget` and `isRunTarget`, which now take a path; a top-level id is a path
  - `hasOutput(status, kind: IdNode["kind"])`
- Produces, in `layout.ts`:
  - `ColumnCall { kind: "call"; id; path; node: WorkflowCallNode; fn: WorkflowFunction | undefined; body: ColumnBlock | undefined }`
  - `ColumnBlock { ref; prefix: string; items }`
  - `buildColumn(form, steps?, prefix = "", calling: readonly string[] = [])`
  - `buildFunctionColumn(form, name, steps?): ColumnBlock`
- Produces, in `stale.ts`: `staleOf(stale: ReadonlyMap<string, string>, path: string): string | undefined`.

- [ ] **Step 1: Write the failing tests:**
  - `run-keys.test.ts`:
    - `places a step of a call inside a loop at its call's key`: `nodePlaceOf(TOP_UP_GAS, nodes, "top-up/add-gas-change", { "top-up-loop": 2 })` gives `{ key: "top-up-loop/2/top-up/add-gas-change", passes: [2] }`.
    - `places a loop inside a call`: with a loop `grow-loop` added to `add-gas`'s body, `head-start/grow-loop` gives key `head-start/grow-loop`, and its step `head-start/grow-add` with pass 3 picked gives `head-start/grow-loop/3/grow-add`.
    - `takes the call level out of a key for its path`: `pathOfKey("top-up-loop/2/top-up/add-gas-change") === "top-up/add-gas-change"`.
    - `names no use for a function's step by its bare id`: `isUse(form, "add-gas-change")` is false, and `isRunTarget` is false.
    - `refuses a path through a call that does not hold the step`.
    - `counts not converged as an output of a call only`.
  - `layout.test.ts`:
    - `draws a call's function under its path`: the call `head-start`'s body has `prefix: "head-start/"` and one item of path `head-start/add-gas-change`.
    - `stops a call of a function already on its path` (a hand-built cycle): `body` is undefined.
    - `draws a call of a missing function without its steps`.
  - `stale.test.ts`:
    - `marks every call of an edited function and what follows it`: `mw` added to 30 marks `head-start`, `top-up-loop` and everything after them.
    - `marks a step inside a call as its outermost call is`.
- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement** Decisions 2, 20, 21 and 22, and Review Focus 2.
- [ ] **Step 4: Run all three files; they pass,** the existing cases unchanged.
- [ ] **Step 5: Prove one.** Leave the call guard out of `buildBlock`, and the cycle test overflows. Undo it.
- [ ] **Step 6: Commit** `NO-TICKET: Give each drawing of a node a use path, and lay out calls`.

### Task 3: Scope, signatures and placed refusals inside functions

**Files:**
- Modify:
  - `values.ts`: a `{ kind: "param"; name }` reference, with `readReference`, `buildReferenceValue` and `formatReference`.
  - `scope.ts`: `Scope.params`, `parameterType`, and calls and function bodies in `walkScopes`. An optional `signatures` goes last on `findScope`, `findFlowingAt`, `findFinishedWhenScopes` and `findTestScope`. Update every call site.
  - `problems.ts`: `WorkflowProblem.functionName`, `readLocated` over `functions.<i>` and call nodes, and `findSaveTargetProblems` over function bodies.
  - `use-workflow-check.ts`: `functions`.
- Create: `use-function-signatures.ts`.
- Test: `scope.test.ts`, `problems.test.ts` (extend).

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces:
  - `type Signatures = ReadonlyMap<string, WorkflowFunctionSignature>`
  - `parameterType(parameter: WorkflowFunctionParameter): WorkflowStepValueType`
  - `describeSignature(form, name, signatures): WorkflowFunctionSignature | undefined`, the Decision 13 fallback
  - `WorkflowCheckState.functions: readonly WorkflowFunctionSignature[] | undefined`, the last one answered
  - `useFunctionSignatures(): Signatures`, read through the problems context the check already feeds
  - In `listReferenceOffers`: an offer group `"parameters"`

- [ ] **Step 1: Write the failing tests:**
  - `scope.test.ts`:
    - `scopes a function's step to its parameters`: `findScope(TOP_UP_GAS, steps, "add-gas-change", sigs)` has `params` `net` and `mw`, and no outputs.
    - `offers parameters, never inputs, inside a function`: offers include `{ kind: "param", name: "mw" }`, and no `var`.
    - `flows a first Network parameter into a function's first step`.
    - `types a call's output by its signature`: in `findScope(…, "top-up-solve")` after the loop, `head-start` is a network.
    - `types a call with no signature as unknown`.
  - `problems.test.ts`:
    - `places a refusal inside a function on its step`: `functions.0.steps.0.keywords.p_nom` gives `{ stepId: "add-gas-change", parameter: "p_nom" }`.
    - `places a refusal on a call's argument`: `steps.1.arguments.mw` gives `{ stepId: "head-start", parameter: "mw" }`.
    - `places a refusal on a call's input on its first parameter`: `parameter: "net"`.
    - `places a refusal on the function itself`: `functions.0.result` and `functions.0.parameters.1` give `{ functionName: "add-gas" }` with no `stepId`, and the second also gives `parameter: "mw"`.
    - `finds a Save step with no target inside a function`.
- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement** Decisions 13, 14 and 19.
- [ ] **Step 4: Run the workflows folder's `.test.ts` files; they pass.**
- [ ] **Step 5: Prove one.** Offer `var` reads when `params` is set, and `offers parameters, never inputs…` fails. Undo it.
- [ ] **Step 6: Commit** `NO-TICKET: Scope a function's steps to its parameters, and place refusals inside functions`.

### Task 4: Calls on the canvas, and every per-use hook on a path

**Files:**
- Create: `workflow-call.tsx` (the pill, which folds open into the call's frame), `workflow-call-sentence.tsx`.
- Modify:
  - `workflow-block.tsx` (a call item; gaps carry `block.prefix`) and `workflow-canvas.tsx` (paths for the tree stop, focus, scroll and `keepFolded`).
  - The per-use hooks: `use-workflow-selection.ts`, `use-workflow-node-drag.ts`, `use-workflow-node-shortcuts.ts`, `use-workflow-node-run.ts`, `use-workflow-node-status.ts`, `use-workflow-run-target.ts`, `use-workflow-output-shown.ts`, `use-workflow-step-preview.ts` and `use-workflow-reveal.ts`.
  - `use-workflow-folds.ts` (`open:` entries), `use-workflow-picker.ts` (`gapKey` takes the prefix), `workflow-collapse-all.tsx`.
  - `workflow-step-pill.tsx`, `workflow-frame.tsx`, `workflow-step-output.tsx`, `workflow-node-toolbar.tsx` and `workflow-drag-preview.tsx`: pass `item.path` to the per-use hooks, and `node.id` to edits and problems.
  - `use-workflow-editing.ts`, `workflow-editor-frame.tsx`, `workflow-output-pane.tsx`, `workflow-step-pane.tsx`: remove the read-only state and every call branch rung 11 added. Delete `workflow-functions-banner.tsx`.
- Test: `workflow-calls.test.tsx` (new); `workflow-read-only.test.tsx` (replace rung 11's functions test).

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `useWorkflowSelection(path)`, `useWorkflowNodeDrag(path)`, `useWorkflowNodeStatus(path)`, `useWorkflowNodeRun(path)`, `useWorkflowRunTarget(path)`, `useWorkflowOutputShown(path)`, `useWorkflowStepPreview(path)`, `useWorkflowReveal(): (path) => void`
  - `data-workflow-node={path}`
  - `isFoldedIn(folds, scope, path, kind)`
  - `useWorkflowFolds.setOpen(scope, paths, isOpen)`
  - `WorkflowCall({ item }: { item: ColumnCall })`

- [ ] **Step 1: Write the failing tests** on `TOP_UP_GAS` with `TOP_UP_GAS_SIGNATURES`:
  - `edits a workflow with functions`: there is no read-only notice, and a call's chip edits `mw`, giving a `PUT` body with `arguments.mw: 15`.
  - `draws a call folded shut`: the treeitem "add-gas head-start" has `aria-expanded=false`, and its sentence reads `mw 10`.
  - `opens a call to show its function's steps`: the "calls add-gas(net, mw: Number) → Network" text, and a treeitem "Change add-gas-change" inside.
  - `selects one use of a function's step`: with both calls open, clicking the second's step sets `?step=top-up/add-gas-change`, and only that treeitem has `aria-selected`.
  - `edits a function's step in one use and shows it in both`.
  - `draws a call of a missing function without its steps`.
  - `reveals a step inside a shut call from its URL`: `?step=top-up/add-gas-change` opens `top-up-loop` and `top-up`.
  - `shuts every call with Collapse all`.
  - `keeps a call open after a reload`.
  - `does not drag a step out of a function`: a keyboard move up from the function's first step leaves the form unchanged.
- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement** Decisions 2, 5, 15, 17 and 23.
- [ ] **Step 4: Run it, then every `workflow-*.test.tsx` that draws the canvas** (`workflow-canvas`, `workflow-folds`, `workflow-node-toolbar`, `workflow-step-picker`, `workflow-run-statuses`, `workflow-step-output`, `workflow-read-only`), one file at a time. They pass.
- [ ] **Step 5: Prove one.** Pass `node.id` to `useWorkflowSelection` in the pill, and `selects one use…` fails. Undo it.
- [ ] **Step 6: Commit** `NO-TICKET: Draw call steps that fold open, each use on its own path`.

### Task 5: The Functions strip and a function's own frame

**Files:**
- Create: `workflow-functions-strip.tsx`, `workflow-function-frame.tsx`, `use-workflow-function-selection.ts`.
- Modify: `utils.ts` (`validateEditorSearch` takes `function`), `workflow-canvas.tsx` (the strip under `WorkflowInputs`; the frame under it, Decision 6), `use-workflow-selection.ts` (selecting a step clears `function`).
- Test: `workflow-functions.test.tsx` (new).

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces:
  - `EditorSearch.function?: string`
  - `useWorkflowFunctionSelection(): { selected: string | undefined; select(name: string): void }`
  - `WorkflowFunctionsStrip({ form }: { form: WorkflowForm })`
  - `WorkflowFunctionFrame({ name }: { name: string })`

- [ ] **Step 1: Write the failing tests:**
  - `lists each function with its uses`: "add-gas", "2 uses".
  - `draws no strip for a workflow with no function`.
  - `selects a function from the strip`: `?function=add-gas`, the strip's chip pressed, and the frame "add-gas mw Number → Network" drawn under it.
  - `adds an unused function from the strip and selects it`: "function", "unused", and `?function=function`.
  - `opens a function's frame for its own refusal`: a check refusal at `body.workflow.functions.0.result` draws the message in the frame, `aria-invalid` on the chip, and "1 problem".
  - `edits an unused function's steps in its frame`: the frame's (+) adds a step inside the function.
  - `offers no run action in a function's frame`.
  - `shows the strip without New function in a run view`.
- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement** Decisions 3, 6, 7 (the strip half) and 19.
- [ ] **Step 4: Run it and `workflow-calls.test.tsx`; they pass.**
- [ ] **Step 5: Commit** `NO-TICKET: Draw the Functions strip and a function's own frame`.

### Task 6: The function and the call in the dock

**Files:**
- Create: `workflow-function-pane.tsx`, `workflow-function-parameters.tsx`, `workflow-function-delete.tsx` (the guard popover), `workflow-call-pane.tsx`.
- Modify: `workflow-dock.tsx` (the Step tab picks the pane), `workflow-node-id.tsx` (refuses `RESERVED_IN_FUNCTION` inside a function), `workflow-step-pane.tsx` (Delete step refused while a function's result reads the step, naming the function).
- Test: `workflow-function-pane.test.tsx`, `workflow-call-pane.test.tsx` (new).

**Interfaces:**
- Consumes: Tasks 1–5; `getListWorkflowParameterTypesQueryOptions()` with `staleTime: "static"`.
- Produces:
  - `WorkflowFunctionPane({ name }: { name: string })`
  - `WorkflowCallPane({ path }: { path: string })`

- [ ] **Step 1: Write the failing tests:**
  - `workflow-function-pane.test.tsx`:
    - `shows a function's name, parameters, return and uses` ("Function add-gas", `net` Network, `mw` Number, Returns `add-gas-change`, Used by "head-start · top-up-loop › top-up").
    - `renames a function and each call of it`: `?function=gas-top-up`, and the `PUT` body's calls name `gas-top-up`.
    - `refuses a function name the workflow holds`, with no edit.
    - `adds a parameter`: `value`, Number.
    - `offers the server's parameter types`: the select lists the five labels of `PARAMETER_TYPES`.
    - `renames a parameter and undoes it in one step`.
    - `says which step still reads a parameter it will not remove`.
    - `sets a parameter's default`.
    - `chooses what the function gives` (Returns → `net`, giving `result: {"$param": "net"}`).
    - `refuses to delete a function a call uses, and shows the calls`: the popover's three texts; Show the calls selects `head-start`, and `top-up-loop` and `top-up` are revealed.
    - `deletes an unused function, and undoes it`.
    - `ends with no changes when the only function edit is undone`.
    - `marks the field a refusal names`: `functions.0.parameters.1` is shown under `mw`.
    - `disables every field in a version view`.
  - `workflow-call-pane.test.tsx`:
    - `shows a call's function, signature and arguments`.
    - `edits a call's argument`.
    - `opens the function from a call` (Edit function sets `?function=add-gas`).
    - `refuses the id recorded for a step in a function`.
- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement** Decisions 9–13 and 16, with TanStack Form for the Name and parameter fields (`features/forms`).
- [ ] **Step 4: Run both files and `workflow-step-pane.test.tsx`; they pass.**
- [ ] **Step 5: Prove one.** Let Delete function delete a used function, and the guard test fails. Undo it.
- [ ] **Step 6: Commit** `NO-TICKET: Edit a function's signature and result in the dock, with the delete guard`.

### Task 7: Adding calls from the picker

**Files:**
- Modify: `steps.ts` (`listPickerSteps` takes the callable functions; a `{ kind: "function"; fn; signature }` entry and a `{ kind: "new-function" }` entry), `workflow-step-picker.tsx` (the Functions group; the right pane draws a function's takes and gives from its signature), `use-workflow-picker.ts` (inserts through `insertCall` and `insertNewFunction`; selects and opens the new call).
- Test: `workflow-step-picker.test.tsx` (extend).

**Interfaces:**
- Consumes: Tasks 1–6.
- Produces: `PickerEntry` gains the two kinds above.

- [ ] **Step 1: Write the failing tests:**
  - `offers the workflow's functions in the picker`: the Functions group, "add-gas", and the right pane's "Takes net, mw · Gives Network".
  - `adds a call of a function`: after `load`, `{ kind: "call", id: "add-gas", function: "add-gas" }` with no `input`.
  - `adds a new function and its call, and opens it`.
  - `offers inside a function only the functions that do not call it`.
  - `offers no New function inside a function`.
- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement** Decisions 7 and 17.
- [ ] **Step 4: Run it; it passes.**
- [ ] **Step 5: Commit** `NO-TICKET: Add a call, or a new function, from the step picker`.

### Task 8: Runs inside calls

**Files:**
- Modify: `use-workflow-run-follow.ts` (`pathOfKey` with `reveal`), `workflow-run-actions.tsx` and `workflow-run-button.tsx` (the target label with its calls), `workflow-run-steps.tsx` (a key's call level), `workflow-pass-circles.tsx` (a loop's key on its path), `workflow-output-pane.tsx` (a call's title is its function's name), `use-workflow-stale-steps.ts` callers (`staleOf`).
- Test: `workflow-call-runs.test.tsx` (new).

**Interfaces:**
- Consumes: Tasks 2 and 4.

- [ ] **Step 1: Write the failing tests:** a run of `TOP_UP_GAS` whose nodes list `head-start`, `head-start/add-gas-change`, `top-up-loop`, `top-up-loop/1/top-up`, `top-up-loop/1/top-up/add-gas-change` and pass 2's entries.
  - `shows the status of each use of a function's step`.
  - `shows a call's output under it`: a preview read at `step=head-start`.
  - `shows the output of a not-converged call`.
  - `runs to a step inside a call`: `up_to: "head-start/add-gas-change"`, and Run ▾ reads "Run to head-start › add-gas-change".
  - `runs from a step inside the second use`: `from_step_key: "top-up-loop/2/top-up/add-gas-change"`.
  - `follows a live run into a call`: running `top-up-loop/1/top-up/add-gas-change` opens `top-up` and selects `top-up/add-gas-change`.
  - `marks each call of an edited function out of date`.
  - `labels a call's steps in the graph-unreadable list`.
  - `views a run of a workflow with functions read-only`.
- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement** Decisions 20–22.
- [ ] **Step 4: Run it, `workflow-run-statuses.test.tsx`, `workflow-run-view-start.test.tsx`, `workflow-step-output.test.tsx` and `workflow-output-pane.test.tsx`; they pass.**
- [ ] **Step 5: Prove one.** Drop the call level in `nodePlaceOf`, and `runs from a step inside the second use` fails. Undo it.
- [ ] **Step 6: Commit** `NO-TICKET: Show statuses, outputs and run targets inside each use of a function`.

### Task 9: Make a function, and inline a use (Decision 18; drop it if the owner picks B)

**Files:**
- Modify: `functions.ts` (`makeFunction`, `inlineCall`), `use-workflow-node-actions.ts` and `workflow-node-toolbar.tsx` (the ⋯ items).
- Test: `functions.test.ts`, `workflow-calls.test.tsx` (extend).

**Interfaces:**
- `makeFunction(form, steps, id, signatures): { form; callId: string; name: string } | undefined`. What the node read from outside becomes a typed parameter: what flows in is `net`. Its output is the result, and the call takes the node's id, so its readers keep reading it.
- `inlineCall(form, callId): WorkflowForm`. The function's steps go in place of the call, with fresh ids and its arguments put in. Whatever read the call reads the step the result named.

- [ ] **Step 1: Write the failing tests:**
  - `functions.test.ts`:
    - `makes a function of a step, its outside reads as parameters`.
    - `inlines a use with its arguments put in and fresh ids`.
  - `workflow-calls.test.tsx`:
    - `makes a function from a step's menu, and selects it`.
    - `inlines a use from a call's menu`.
- [ ] **Step 2: Run; they fail. Step 3: Implement. Step 4: Run; they pass.**
- [ ] **Step 5: Commit** `NO-TICKET: Make a function from a step, and inline a use`.

### Task 10: The journey, the spec, catalogues, screenshots and the PR

- [ ] **Step 1: Extend `frontend/e2e/workflows.spec.ts`** with `builds a function, calls it twice and runs from inside a call`.
  - Arrange: rung 7's `run-demo`.
  - Act:
    - In the picker, choose New function after Load. Add a Change step inside the open call.
    - Rename the function to `add-gas`, and add a parameter `mw` that the Change reads.
    - Add a second call inside a new loop, and save.
    - Run to the end, then use Run from here on the second use's Change.
  - Assert:
    - the strip reads "add-gas 2 uses";
    - every node succeeds, and the call's output card shows;
    - the second run reuses the first call (the first call reads "Reused");
    - Delete function shows the guard.

  Run only `pnpm -C frontend exec playwright test e2e/workflows.spec.ts -g "function"`, after `make -C frontend build`.
- [ ] **Step 2: The spec copy on this branch.** Add API needs rows 46 and 47, exactly as the epic branch's spec has them. Run `make -C frontend extract`. Commit the e2e test, the spec and the catalogues with `NO-TICKET: Add the functions journey, and extract the functions messages`.
- [ ] **Step 3: Screenshots** at 1440×900, light and dark, design beside build:

  | Mockup | State | Build capture |
  |---|---|---|
  | 18 | The strip with `add-gas 2 uses`, `head-start` open, `top-up` shut, the function in the dock | Decision 15's signature line |
  | 18 | Delete function's guard | — |
  | 07 | A refusal on a function, with no step | Decision 6: the frame under the strip |

  Then the **undrawn states**, each beside the screen whose pattern it borrows, and captioned with its Decision:
  - the picker's Functions group with New function (7, beside mockup 06)
  - a call in the Step tab (16, beside mockup 04)
  - a parameter's Default, and a refused name (10 and 9, beside mockup 18)
  - an unused function and its frame (6 and 8, beside mockup 07)
  - a live run inside a call: statuses, the call's card and the pass circles of a loop in the function (20 and 21, beside mockup 12)
  - viewing a run with an open call (23, beside mockup 16)
  - Make a function and Inline this use in ⋯ (18, beside mockup 06's ⋯), if Task 9 stands

  Run the backend and Vite as rung 10's Task 6 says, with the `top-up-gas` workflow rung 11 seeded in Demo. Reuse the capture scripts in `/private/tmp/claude-501/-Users-jamesdunkerley-repos-tz-ps-conductor/24b66f6c-34be-4e4d-a668-53f9a9c3079b/scratchpad`. Commit the PNGs to `pr-assets` under `pr-<n>/`, and embed them in the PR description.
- [ ] **Step 4: Push.** Open a draft PR against 11's branch, titled `NO-TICKET: Workflow editor rung 12: functions in the editor`. The body lists:
  - Decisions 1–26, the ⚑ ones first, each naming the rung-11 convention it rests on. Call out those that depart from the letter of the spec or the mockups:
    - the function's own frame (6)
    - the first function comes from the picker (7)
    - the signature is edited in the dock only (9)
    - the Default field (10)
    - the call's Step tab (16)
    - Make a function and Inline (18)
  - The undrawn states of Step 3.
  - API needs rows 46 and 47.
  - "No backend change".

  CI runs `make check`.
- [ ] **Step 5:** `git status --short` is empty, and `git log --oneline -1` is the last commit.
