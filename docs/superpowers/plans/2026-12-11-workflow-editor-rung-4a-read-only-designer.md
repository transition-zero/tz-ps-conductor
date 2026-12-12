# Workflow editor, rung 4a: the read-only designer and the Code tab — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Opening a workflow draws it: the Inputs strip, its steps on a rail as pills with their values, loops, for-each and conditions as plain frames; a step is selected through `?step` and shown read-only in the dock's Step tab; the Code tab shows the checked Python, highlighted, with the selected step's lines marked. Nothing edits or saves.

**Architecture:** Pure logic ported from the prototype (`form.ts` walkers, `values.ts`, `steps.ts`, `layout.ts`'s `buildColumn`, `python-tokens.ts`, `code-lines.ts`) without functions. `useShownWorkflow` reads the form the route opened: a draft's from the draft store, a stored one's from `getGetWorkflowQueryOptions` (no draft is made). The frame mounts `WorkflowCanvas` in the designer panel and calls `useWorkflowCheck` once, passing its state to the dock's Code tab.

**Tech Stack:** React, TanStack Router + Query, zustand, Lingui, Tailwind, `ui/` (tabs, scroll-area, input, button, skeleton), vitest + testing-library + MSW, generated `@tz-ps-conductor/sdk`.

**Spec:** `docs/specs/2026-12-11-workflow-editor-design.md` — Decided 2; Proposed: Step look, Dock: Step, Inputs and Functions (Inputs only), Check as you type (code only), Dock: Code, Layout; "Rung 4 calls"; Rungs item 4 (4a); Mockups 03 (empty new workflow), 04/05, 07 (check pending/failed), 08, 10.

**Base:** rung 3, branch `feature/no-ticket-workflow-editor-rung-3-project-page` (worktree `.claude/worktrees/wf-rung-3`). New branch `feature/no-ticket-workflow-editor-rung-4a-read-only-designer` off it.

**Source to port:** `origin/poc/workflow-editor-functions:frontend-next/src/features/workflows/` (worktree `.claude/worktrees/try-2407-stats-with-mcp`): `form.ts`, `values.ts`, `steps.ts`, `layout.ts`, `python-tokens.ts`, `code-lines.ts`, `use-workflow-check.ts`, `constants.ts` (`STEP_ICONS`, `FRAME_ICONS`, `CHECK_PAUSE_MS`), and the sentence rules of `step-node.tsx` (`StepSentence`, `OneOf`, `AttributeChanges`, `HIDDEN_LABELS`) and `node-frame.tsx` (frame headers). Logic only; markup is rebuilt on main's parts. In every file: `is_optional` → `is_nullable`, `WorkflowRefusal` → `PlacedError`, and remove every `FUNCTION_OWNER`, `readFunctions`, `withFunctions`, `FUNCTION_STEP`, `call`-node, `$param` and `scope.params` branch.

## Global Constraints

- Root and `frontend/CLAUDE.md` throughout: comments default to none; no docstring that paraphrases its name; one exported component per file named for it; values in `constants.ts`, helpers in `utils.ts` or a module named by concern, each hook in its own `use-*.ts`; Lingui for every string (`make -C frontend extract`); text the backend writes (a refusal's `message`, `unreadable_reason`) is shown as received.
- No new npm dependency: the Python tokenizer is hand-written, as the prototype's is. No new colour token.
- Tests at a public boundary: route/component tests with `renderWithRouter` + `server.use(<SDK msw handler>)`, never asserting a faker value. Committed pure unit tests only for `layout.ts` and `python-tokens.ts`. Bare `// Arrange` / `// Act` / `// Assert` markers.
- Builders run targeted tests only (`pnpm -C frontend exec vitest run <file>`, at most 4 workers), never the full suite; CI checks.
- Commit prefix `NO-TICKET:`; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. After each commit `git status --short` is empty and `git log --oneline -1` is that commit.
- No editing control, no (+), no hover toolbar, no ⋯, no Add input, no problems pill, no Save: each belongs to 4b, 4c or 5. No dead buttons.

## Decisions taken for this rung (Claude's calls, within the spec's "Rung 4 calls")

1. **Icon colour.** The catalog's groups are `Storage`, `Model` and `Calculate`, not the spec's load/solve/change/save keys, so `stepTone(step: string, group: string | null): StepTone` decides by step name first, then group: `workflow.load` → `type-store`; `workflow.solve` → `type-link`; `workflow.save` → `type-storage-unit`; group `Calculate` → `type-generator`; group `Model` → `brand` (change); group `Storage` → `type-storage-unit`; anything else, or a step the catalog lacks → `foreground-faint`. Frames (loop until, for each, if) → `type-node` (flow). `STEP_TONE_CLASSES: Record<StepTone, string>` holds whole `bg-*` strings in `constants.ts`. Icons: the prototype's `STEP_ICONS` by step name, `BoxIcon` otherwise; `FRAME_ICONS` for frames.
2. **Python colours** (`PYTHON_TOKEN_CLASSES` in `constants.ts`): keyword → `text-syntax-keyword`, string → `text-syntax-string`, function and type → `text-syntax-function`, number → `text-syntax-number`, comment → `text-foreground-faint italic`, attribute and plain → no class.
3. **The shown form.** `opens === "draft"` reads the draft store's form (it follows another tab's write); `opens === "stored"` reads `StoredWorkflow.workflow`. No draft is created for a stored workflow in 4a.
4. **Unreadable workflow** (`workflow === null`): the designer shows `WorkflowEditorNotice` with "This workflow cannot be shown as steps." and the `unreadable_reason` as received (omitted when null); no check runs; the dock's Code tab shows `StoredWorkflow.code`, highlighted, and the dock opens on Code when `tab` is unset.
5. **Selection.** Clicking or pressing Enter/Space on a pill sets `?step=<id>` (`replace: true`) and keeps the tab; clicking the canvas background clears it. A `step` naming no node selects nothing. The rail is `role="tree"` (`aria-label` "Workflow steps"); a pill is `role="treeitem"` with `aria-label` "`<label>` step `<id>`" and `aria-selected`.
6. **Check.** `useWorkflowCheck` runs in `WorkflowEditorFrame`, 450 ms (`CHECK_PAUSE_MS`) after the form's JSON last changed; the first check of a form runs at once. A stored workflow seeds the last good code with `StoredWorkflow.code`, so its Code tab draws at once. `step_id` placement from `location` (`readLocatedStep`) waits for 4c.
7. **Code tab header:** `<name with - as _>.py`, then "· the draft as it stands" for a draft only; on the right "Read only" and **Copy** (clipboard; toast "Copied." on success, "Could not copy the code." on failure).
8. **Canvas.** `ScrollArea` with a dotted background: a `@utility canvas-dots` in `styles.css` built from `--border-strong` (no new token). The rail is a 2px line in `bg-brand/40`. No zoom: the prototype has none.
9. **Empty workflow** (mockup 03): the Inputs strip reads "Inputs" alone, then the rail stub and "Add the first step." in faint text; the (+) arrives in rung 5.
10. **Values.** Each value is a read-only chip: references in `text-brand` monospace, a loop's or If's condition in `text-success` monospace, enums and strings as text, booleans "yes"/"no", network refs `project / name`, `$set/$add/$scale` changes as "set p_nom to 20" / "add 20 to p_nom" / "scale p_nom by 20" (the prototype's `AttributeChanges` order). An unset value shows the parameter's default in faint text, or nothing. `formatValue` and `formatReference` take their words ("loop input", "item", "pass", "yes", "no") from `t` in `@lingui/core/macro`.

## Review Focus

1. A `?step=` naming no node (a stale link, a step since renamed): nothing selected, Step tab "Select a step.", Code tab marks no line. (Task 4 `selects nothing for a step the workflow lacks`; Task 5 `marks no line for a step the code lacks`.)
2. A step the catalog does not list, or the catalog read failing: the pill still draws with its raw step name and no sentence; the canvas never waits on or fails with the catalog. (Task 3 `draws a step the catalog lacks by its name`, `draws the steps when the catalog cannot be read`.)
3. A draft refused on its very first check (no code ever): the refusal shows alone, no empty code block, no "out of date" line. (Task 5 `shows a first refusal with no code`.)
4. A draft changed by another tab while open: the canvas follows at once, the Code tab after 450 ms, and the old code stays until then. (Task 5 `checks again 450 ms after the draft changes`.)
5. An unreadable workflow opened with `?tab=step&step=x`: no crash, the notice shows, Step tab "Select a step.". (Task 3 `opens an unreadable workflow read-only with its reason`.)

---

### Task 1: The read-side logic and the test fixtures

**Files:** Create `frontend/src/features/workflows/form.ts`, `values.ts`, `steps.ts`, `layout.ts`; `frontend/src/test/workflows.ts`; Modify `frontend/src/test/server.ts` (default handlers); Test `frontend/src/features/workflows/layout.test.ts`.

**Interfaces:**
- Produces, `form.ts`: `Branch = "steps" | "body" | "then" | "otherwise"`, `BlockRef { owner: string | null; branch: Branch }`, `IdNode`, `FrameKind`, `ROOT`, `THEN`, `hasId`, `listShown(nodes) => IdNode[]`, `listBlocks(node) => [Branch, WorkflowNode[]][]`, `findNode(form, id) => IdNode | undefined`, `readFinishedWhen(node: WorkflowLoopUntilNode) => WorkflowFinishedWhenNode | undefined`. Edit operations stay in the prototype until 4b.
- `values.ts`: `Reference` (`var | output | loop_input | loop_item | pass_number`), `ChangeOperation`, `CHANGE_OPERATIONS`, `isValueObject`, `readReference`, `readChange`, `formatValue(value: unknown) => string`, `formatReference(reference) => string`.
- `steps.ts`: `stepListQueryOptions()` (`getListWorkflowStepsQueryOptions` from `generated/registry/registry`, `staleTime: Infinity`), `findField`, `stepLabel`, `findStep`, `findInputParameter`.
- `layout.ts`: `Scope`, `ScopeOutput`, `ScopeLoop`, `ColumnStep`, `ColumnFrame`, `ColumnBlock`, `ColumnItem`, `buildColumn(form, steps?) => ColumnItem[]`, `flattenColumn(items) => ColumnItem[]`. No `readWireType`/`FlowType`: wires are not coloured by type (Decision 8).
- `test/workflows.ts`: `WORKFLOW_STEPS: WorkflowStepDescription[]` (fixed `workflow.load`, `workflow.change`, `workflow.solve`, `workflow.save`, `workflow.calculate`, copied from `backend/libs/tz_ps_workflow/src/tz_ps_workflow/steps.py`'s labels, groups and parameters), `RAISE_GAS: WorkflowForm` (mockup 04: inputs `base` NetworkRef default `{project: "Demo", name: "short-of-supply"}` and `gas_price` 45; `load`; `raise-loop` loop until `$output solve.is_feasible`, at most 10, stop, gives `solve.network`, body `solve` then `raise` (change Generator `gas`, `p_nom: {$add: 20}`); `save` as new version of `base`), `RAISE_GAS_CODE` (mockup 08's text, its `update_component` written as the catalog's `change`), `storedWorkflow(name, form: WorkflowForm | null, extra?) => StoredWorkflow`.
- `test/server.ts` defaults: `getListWorkflowStepsMockHandler({ items: WORKFLOW_STEPS })` (match the page shape the SDK returns), `getCheckWorkflowMockHandler({ code: RAISE_GAS_CODE, refusal: null })`. Rung 3's tests that build `storedWorkflow` with `workflow: null` and expect the editor switch to an empty readable form.

- [ ] Step 1: Tests in `layout.test.ts`, ported from the prototype's and extended: `lays a loop out as a frame whose body reads what flows into it`, `puts what is above a node, and its loops, in its scope`, `lays out a condition's two branches with the same input`, `takes a for-each's start over what flows in`, `leaves the finished-when test out of the column`, `marks a step that reads a number where it takes a network`, `lays out a step the catalog lacks with an unknown output`, `flattens frames before their insides` (assert the id order of `RAISE_GAS`: `load, raise-loop, solve, raise, save`).
- [ ] Step 2: Run, fail: `pnpm -C frontend exec vitest run src/features/workflows/layout.test.ts`.
- [ ] Step 3: Port the four modules per Source to port; fixtures and handlers.
- [ ] Step 4: Run, pass; run rung 3's `-$workflow.test.tsx` and `workflows-section` tests, pass. Step 5: commit `NO-TICKET: Port the workflow editor's read-side form, value and layout logic`.

### Task 2: The Python tokenizer

**Files:** Create `frontend/src/features/workflows/python-tokens.ts`, `code-lines.ts`; Test `frontend/src/features/workflows/python-tokens.test.ts`.

**Interfaces:** Produces `PythonTokenKind`, `PythonToken { text; kind }`, `listPythonTokens(line: string) => PythonToken[]` (the prototype's, unchanged); `findStepLines(code: string, id: string) => [number, number] | undefined` (unchanged, tested through Task 5).

- [ ] Step 1: Tests (ported): `the tokens of a line join back to the line`; `a step call colours its function, keyword names, types and values` (`solve_output = solve(loop_input, on_infeasible=OnInfeasible.CONTINUE, id="solve")` → `solve` function, `on_infeasible` attribute, `OnInfeasible` type, `"solve"` string); `a definition colours its keywords and annotations` (`def raise_gas(` / `) -> None:`); `a comment holds everything after its hash, and a hash in a string is not one`; `an equality test is not a keyword argument`; plus `a number in an identifier is not a number` (`p_nom2`) and `an escaped quote stays inside its string`.
- [ ] Step 2: Run, fail. Step 3: Port. Step 4: Run, pass. Step 5: commit `NO-TICKET: Tokenize the generated Python for highlighting`.

### Task 3: The canvas, the Inputs strip and the step pills

**Files:** Create `features/workflows/use-shown-workflow.ts`, `workflow-canvas.tsx`, `workflow-inputs.tsx`, `workflow-block.tsx` (one block's items on the rail), `workflow-step-pill.tsx`, `workflow-step-sentence.tsx`, `workflow-value-chip.tsx`, `workflow-step-icon.tsx`; Modify `constants.ts` (`STEP_ICONS`, `FRAME_ICONS`, `STEP_TONE_CLASSES`, `HIDDEN_LABELS`), `utils.ts` (`stepTone`), `workflow-editor-frame.tsx:62-66` (mount the canvas), `styles.css` (`@utility canvas-dots`); Test `features/workflows/workflow-canvas.test.tsx`.

**Interfaces:**
- Consumes Task 1.
- Produces `useShownWorkflow(project, workflow, opens) => { form: WorkflowForm; stored?: StoredWorkflow } | { form: null; stored: StoredWorkflow }`; `WorkflowCanvas({ form })`; `WorkflowBlock({ items })` (Task 4 renders it inside frames); `WorkflowStepIcon({ tone, icon })`; `WorkflowValueChip({ type, value, tone? })`; `stepTone` (Decision 1).
- The sentence follows the prototype's `StepSentence` rules read-only: the input parameter first (with "from" before an output reference), then each parameter shown when it has a value, is required, or is an enum, boolean or network ref; its words (name with `_` as space) before it unless in `HIDDEN_LABELS`; a one-of group of optional network-ref keywords shows the given one's words then its value; `attribute_changes` entries as Decision 10.

- [ ] Step 1: Tests (open `/projects/Demo/workflows/raise-gas` with `getGetWorkflowMockHandler(storedWorkflow("raise-gas", RAISE_GAS))`, and a draft through `useWorkflowDrafts.getState().create`): `draws each step as a pill with its label, values and id` (treeitem "Load step load" holds "base"; "Change step raise" holds "Generator", "gas", "add", "20", "to", "p_nom"; "Save step save" holds "base"); `colours a step's icon by its kind` (the Load icon has `bg-type-store`, Solve `bg-type-link`, Change `bg-brand`, Save `bg-type-storage-unit`); `shows the inputs with their defaults` ("base" with "Demo / short-of-supply", "gas_price" with "45"); `opens a stored workflow without making a draft` (assert `useWorkflowDrafts.getState().drafts` stays `{}`); `draws a draft from the browser`; `follows a draft another tab changed` (`setState` a new form, the new step's pill appears); `draws an empty workflow` ("Inputs", "Add the first step."; no button inside the canvas); `draws a step the catalog lacks by its name`; `draws the steps when the catalog cannot be read` (catalog handler 500); `selects a step by click and by keyboard` (`?step=raise`, `aria-selected`; Enter on a focused pill); `clears the selection on the background`; `opens an unreadable workflow read-only with its reason` (`storedWorkflow("raise-gas", null, { unreadable_reason: "No step package tz-extra is installed.", code: RAISE_GAS_CODE })` at `?tab=step&step=x`: notice title and reason visible, no treeitem, Code tab selected when opened without `tab`).
- [ ] Step 2: Run, fail. Step 3: Implement. Step 4: Run, pass. Step 5: commit `NO-TICKET: Draw a workflow's inputs and steps on the designer`.

### Task 4: Loops, for-each and conditions as plain frames

**Files:** Create `features/workflows/workflow-frame.tsx`, `workflow-frame-header.tsx`; Modify `workflow-block.tsx` (render frames), `constants.ts`; Test `features/workflows/workflow-canvas.test.tsx` (extend).

**Interfaces:** Consumes `ColumnFrame`, `readFinishedWhen`, `WorkflowBlock`, `WorkflowValueChip`, `WorkflowStepIcon` (tone `type-node`). Produces `WorkflowFrame({ item: ColumnFrame })`, a `role="treeitem"` (`aria-label` "`<Loop until|For each|If>` `<id>`") selectable like a pill, its id at the header's right, its blocks inside a bordered card on its own rail. No fold chevron, no (+), no pass circles.

Header words (prototype `node-frame.tsx`): Loop until `<condition>` [`is true` when the condition is a bare reference], second line "at most `<max_passes>` passes, then `<stop|carry on>` · gives `<value>`"; For each "item in `<items>`"; If `<condition>` with "Then" and "Otherwise" labels over its two blocks. A missing condition, list or gives value shows an empty dashed chip.

- [ ] Step 1: Tests: `draws a loop until with its test, limit and what it gives` ("solve.is_feasible", "is true", "10", "stop", "solve.network"; Solve and Change pills inside the frame: `within(frame).getByRole("treeitem", { name: "Solve step solve" })`); `draws a for each over its list`; `draws an If with its Then and Otherwise steps`; `draws a frame nested in a frame`; `selects a frame`.
- [ ] Step 2: Run, fail. Step 3: Implement. Step 4: Run, pass. Step 5: commit `NO-TICKET: Draw loops, for-each and conditions as frames`.

### Task 5: The check and the Code tab

**Files:** Create `features/workflows/use-workflow-check.ts`, `workflow-code-pane.tsx`, `workflow-python.tsx` (highlighted lines); Modify `constants.ts` (`CHECK_PAUSE_MS = 450`, `PYTHON_TOKEN_CLASSES`), `workflow-editor-frame.tsx` (call the hook, pass to the dock), `workflow-dock.tsx` (Code tab content; default tab `code` for an unreadable workflow); Test `features/workflows/workflow-code-pane.test.tsx`.

**Interfaces:**
- Produces `WorkflowCheckState { refusal: PlacedError | null | undefined; code: string | undefined; isChecking: boolean; isCodeCurrent: boolean; hasFailed: boolean; retry: () => void }`; `useWorkflowCheck(project: string, form: WorkflowForm | null, seedCode?: string) => WorkflowCheckState` (prototype's, with `checkWorkflow(project, { workflow: form }, { signal })`, query key `["workflow-check", project, settled]`, `keepPreviousData`, `retry: false`, `staleTime: Infinity`; disabled for a null form); `WorkflowPython({ code, marked?: [number, number] })` (one `div` per line, `data-marked` on marked lines, the first marked line scrolled into view); `WorkflowCodePane({ check, fileName, isDraft, selectedStep? })`.
- States (mockup 08): current code; refused → the refusal's `message` in a `bg-destructive/10` band with **Show the step** when `step_id` is set (navigates `?step=<step_id>`), the last code faded under it with "Out of date: the code from before the last change."; refused with no code → the band alone; pending with no code → three `Skeleton` lines; failed → "Could not write the code. Try again." with **Try again** (`retry`).

- [ ] Step 1: Tests: `shows the generated code, highlighted` (`def` has `text-syntax-keyword`, `"solve"` `text-syntax-string`, `loop_until` `text-syntax-function`, `10` `text-syntax-number`, the comment `text-foreground-faint`); `names the file and says a draft's code is the draft as it stands`; `marks the selected step's lines` (at `?step=raise`, the three lines of the `raise` call carry `data-marked`, no other does); `marks no line for a step the code lacks`; `shows a stored workflow's code before its check answers` (check handler delayed: the stored code is visible, no skeleton); `shows the refusal above the out-of-date code` (check `{ code: null, refusal: { message: "Amount needs a number.", step_id: "raise", parameter: "p_nom", location: "steps[1].body[1]" } }` after a good check: band, faded code, out-of-date line); `shows the step a refusal names` (**Show the step** → `?step=raise`); `shows a first refusal with no code`; `shows the skeleton while the first check is pending` (draft, delayed handler); `offers Try again when the check fails` (500, then 200: the code appears); `checks again 450 ms after the draft changes` (fake timers: the check count stays 1 at 449 ms and is 2 at 450 ms; the old code stays visible meanwhile); `shows an unreadable workflow's stored code and runs no check` (check handler throws if called); `copies the code`.
- [ ] Step 2: Run, fail. Step 3: Implement. Step 4: Run, pass. Step 5: commit `NO-TICKET: Show a workflow's generated Python in the Code tab`.

### Task 6: The Step tab, read-only

**Files:** Create `features/workflows/workflow-step-pane.tsx`; Modify `workflow-dock.tsx` (Step tab content); Test `features/workflows/workflow-step-pane.test.tsx`.

**Interfaces:** Consumes `findNode`, `buildColumn` scope (for the frame), `findStep`, `stepLabel`, `formatValue`/`formatReference`. Produces `WorkflowStepPane({ form, steps, selected })`.

Mockup 04: the label in bold with the id in monospace beside it; the package step (`node.step`) in monospace; the description; then every parameter, including the ones the sentence leaves out, as a `Label` over a `readOnly` `ui/input` holding its formatted value (the input parameter's label reads "`<words>` · reads `<reference>`" when it reads a reference). A frame shows its kind's label and id, and its header values as the same fields. No Delete step (4b).

- [ ] Step 1: Tests: `shows the selected step's name, id, package step and description` (`?tab=step&step=raise`: "Change", "raise", "workflow.change", the catalog description); `lists every parameter, including those the sentence leaves out` (a parameter with no value and no default shows an empty read-only field); `offers no field to edit` (every textbox has `readonly`); `shows a selected frame`; `selects nothing for a step the workflow lacks` ("Select a step."); `shows a step the catalog lacks by its name and id only`.
- [ ] Step 2: Run, fail. Step 3: Implement. Step 4: Run, pass. Step 5: commit `NO-TICKET: Show the selected step in the dock`.

### Task 7: Catalogues, screenshots, PR

- [ ] Step 1: `make -C frontend extract`; commit the catalogues with `NO-TICKET: Extract the read-only designer's messages`.
- [ ] Step 2: Screenshots at 1440×900, light and dark, design (`docs/specs/2026-12-11-workflow-editor-mockups/` 03, 04/05, 08) beside build: `raise-gas` with Change selected and the Step tab; the Code tab with `raise` marked; the Code tab out of date (refusing check handler or a dev server answer); an empty new workflow; an unreadable workflow (no mockup: say so in its caption). Run the backend with `make -C backend serve` and Vite with `pnpm exec vite dev --host 127.0.0.1 --port <port>` in `frontend/`; before capturing, set `localStorage["conductor.welcome-seen"] = "true"` and reload, or the welcome dialog covers the page. Commit the PNGs to the `pr-assets` branch under `pr-<n>/` and embed them in the PR description.
- [ ] Step 3: Push the branch; open a draft PR against rung 3's branch, title `NO-TICKET: Workflow editor rung 4a: the read-only designer and the Code tab`, body listing Decisions 1–10 for the owner to check. CI runs `make -C frontend check`.
- [ ] Step 4: `git status --short` empty; `git log --oneline -1` is the last commit.
