# Workflow editor, rung 5a: adding and arranging steps — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A step is added from a **(+)** on the rail through the two-pane step picker, which folds away the steps this editor cannot add. Each step and frame has a hover toolbar whose ⋯ menu moves it up or down, duplicates it and deletes it, with keyboard shortcuts. A step or frame can be dragged to another place. A frame folds to one line, and **Collapse all** folds every frame. A step that reads by position a value it does not take says so. A step's id can be renamed. Adding and editing loops, for-each and conditions is rung 5b.

**Architecture:** Pure operations in `form.ts` (`insertNode`, `moveNode`, `moveTo`, `duplicateNode`, a generalised `removeNode`, `renameNode`, `buildNodeId`) and in `steps.ts` (`listPickerSteps`, `insertStep`) carry the logic, ported from the prototype's `form.ts` and `step-browser.tsx`. Every edit computes from the form its change is given, never from the rendered one, so another tab's write cannot produce a duplicate id. `useWorkflowNodeActions` is the one place the menu, the shortcuts, the drag and the Step tab change the tree. Folds live in a small zustand store kept in `localStorage`, apart from the draft. Drag uses `@dnd-kit/react`, which the dashboard tabs already use.

**Tech Stack:** React, TanStack Router + Query, zustand, Lingui, Tailwind, `ui/command` (cmdk), `ui/popover`, `ui/dropdown-menu`, `ui/collapsible`, `ui/editable`, `@dnd-kit/react` + `@dnd-kit/dom` (installed), vitest + testing-library + MSW, Playwright, generated `@tz-ps-conductor/sdk`.

**Spec:** `docs/specs/2026-12-11-workflow-editor-design.md`. This plan covers:
- Proposed: Adding a step, Step actions (without the run actions), Prototype interactions kept (drag, fold, Collapse all).
- Decided 2 (Collapse all on the bar).
- Rungs item 5 (5a), as this plan's commit splits it.
- API needs row 30, added by this plan.
- The 4a note: the "reads <kind>" chip (Decision 14).
- Mockups 04/05 (Collapse all, the end-of-block (+), the hover toolbar's place) and 06 (picker, ⋯ menu, drag, folded frame).

**Base:** rung 4c, branch `feature/no-ticket-workflow-editor-rung-4c-save-and-check` (worktree `.claude/worktrees/wf-rung-4c`, head 97b33fccf). Create `feature/no-ticket-workflow-editor-rung-5a-adding-and-arranging` from it in a new worktree `.claude/worktrees/wf-rung-5a`, and open the PR against 4c's branch. When 4c's branch moves, merge it in; never rebase. Never use `git stash`.

**Source to port (logic only):** `origin/poc/workflow-editor-functions:frontend-next/src/features/workflows/` (worktree `.claude/worktrees/try-2407-stats-with-mcp`):
- `form.ts`: `Place`, `findPlace`, `listIds`, `listOwners`, `getBlock`, `changeBlock`, `withBlock`, `rebuild`, `insertNode`, `moveNode`, `moveTo`, `duplicateNode`, `insertCopy`, `buildNodeId`, `isStepId`, `renameNode`, `countSteps`.
- `values.ts`: `renameOutputReads`.
- `steps.ts`: `matchInput`, `filterSteps` (without the type filter, Decision 3).
- `step-browser.tsx`: `useKeepLowerInput`, `buildDefaults`, the via wiring.
- `use-folds.ts`, `node-frame.tsx` (fold keys), `add-gap.tsx` (drop marks), `node-actions.tsx` (menu items).

Port none of: functions, `call`, `fn:` owners, "Wrap in a loop / an If" (mockup 06's menu has no such item), "Make a function", the run buttons, the HTML5 drag events.

## Global Constraints

- Root and `frontend/CLAUDE.md` apply throughout:
  - Comments default to none.
  - One exported component per file, named for it. Values go in `constants.ts`, and each hook in its own `use-*.ts`.
  - Lingui for every string (`make -C frontend extract`). Use `plural` for "N steps" and "N more this editor cannot add".
  - Show text the backend writes (a step's `label`, `description`, `group`, `package`) as received.
  - Use British English for text no mockup shows.
- Add no npm dependency and no colour token. Drag uses the installed `@dnd-kit/react` and `@dnd-kit/dom`. The drop line is `bg-brand`; a mismatch is `border-destructive text-destructive`.
- Every edit goes through `useWorkflowEditing().edit(change, coalesce?)` and keeps the drafts store's contract (`use-workflow-drafts.ts`): `change` is a pure function of the form it is given, and anything it decides (a new id, a place) is worked out inside it from that form.
- Test at a public boundary: `renderWithRouter` + `server.use(<SDK msw handler>)`, and never assert a faker value. Commit pure unit tests only for `form.ts` and `steps.ts`. Use bare `// Arrange` / `// Act` / `// Assert`.
- Builders run targeted tests only (`pnpm -C frontend exec vitest run <file>`, at most 4 workers, one suite at a time), never the full suite. CI checks the rest.
- Commit prefix `NO-TICKET:`; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. After each commit, `git status --short` is empty and `git log --oneline -1` is that commit.
- Out of 5a, with no dead control for any of it:
  - Adding a loop, for-each or If from the picker; editing a frame's header; the Step tab's frame fields (5b). The picker has no Flow group here.
  - Run to here, Run from here and Output in the toolbar (rungs 7 and 8).
  - The picker's Functions group (rung 12).
  - History and read-only views (rung 6).
- Constants (`constants.ts`): `STEP_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/` (the server's `validate_step_id`), `FOLDS_STORAGE_KEY = "conductor.workflow-folds"`, `DRAG_DISTANCE = 5` (the dashboard tabs' value).

## Decisions taken for this rung (Claude's calls, for the owner to check)

1. **Rung 5 is split into 5a and 5b.** Rung 5 holds about fifteen tasks, and rung 4, with fewer, was split into three. 5a adds and arranges nodes; 5b adds and edits frames. The spec's Rungs list is changed in the commit that holds this plan.
2. **Where (+) shows** (mockups 04 and 06):
   - Between two nodes: a round (+) on the rail, shown on the gap's hover and focus and while its picker is open; `aria-label` "Add a step after <id>".
   - At the end of every block: a dashed round (+), always shown. Its `aria-label` is "Add a step at the end" for the workflow, "Add a step at the end of <id>" for a loop or for-each body, and "Add a step at the end of <id>'s Then" / "… Otherwise" for a branch.
   - An empty workflow: the dashed (+) and "Add the first step." beside it, in place of 4a's text alone.
   - No (+) for a workflow the server cannot read.
3. **What the picker lists** (mockup 06):
   - Every step the catalog has, grouped by its `group`, the groups in alphabetical order, then the steps with no group under "Other". There is no filter by what flows in, since the mockup draws no control for it. Mockup 06's Flow group comes in 5b and its Functions group in rung 12.
   - The search matches a step's label, name and group, case-blind. With no match: "No step matches."
   - In an empty workflow `workflow.load` comes first, as in the prototype.
   - The first row is highlighted. ↑↓ move, Enter adds, Escape closes (cmdk and `Popover`). The left pane's foot reads "↑↓ move · Enter add · Esc close" in `Kbd`, as drawn.
   - The right pane describes the highlighted step: its icon, label, a `Badge` "<package> · v<version>", its description, then **Takes** (its input parameter's type words), **Gives** (its output's type words, in its tone's text class), and each other parameter's name in monospace with its type words and ", optional" when it is not required.
4. **Folded-away steps** (mockup 06). Steps whose `is_editable` is false are left out of the groups. They sit under a `Collapsible` at the list's foot, closed: "▸ N more this editor cannot add". Open, it lists them as disabled rows, with one line above them: "This editor has no control for some of their values." The search filters them too. API needs row 30: the catalog gives no reason per step, so the picker gives this one.
5. **What a new step starts with** (the prototype's `buildDefaults`, `useKeepLowerInput` and via wiring), all inside the edit's change:
   - Its id is the step name's last part, hyphenated (`workflow.update_component` → `update-component`), then `-2`, `-3`, … while taken (`buildNodeId`). "step" when the name gives nothing that `STEP_ID` takes.
   - Load reads the first `NetworkRef` input (`{ $var }`). Save writes `as_new_version_of` it. Solve inside a `loop_until` gets `on_infeasible: "continue"`. No catalog default is written: the server applies them.
   - When the step's input parameter does not take what flows in, but takes a field of it (Solve's result → `network`), its input reads that field: `{ $output: <node above>, attributes: [<field>] }`. At a block's start there is no node above, and nothing is wired.
   - The step below the place, if it reads by position (no `input`) and its input parameter's kind differs from the new step's output kind, is pinned to what it read: `{ $output: <node above> }`, or `{ $loop_input: {} }` at the start of a loop body. Otherwise it reads the new step.
   - A loop's finished-when test keeps its place after the node it followed (`rebuild`).
6. **After adding:** `?step` is the new id, the dock stays on its tab, the picker closes, and focus moves to the new node. It is one undo step.
7. **The hover toolbar** (mockups 04 and 06) shows on a node's hover, on focus within it, and while it is selected, to the right of the pill or the frame header. In 5a it holds only ⋯ (`aria-label` "More for <id>"); rungs 7 and 8 add their buttons before it. The menu (`ui/dropdown-menu`), as drawn:
   - **Move up** ⌥↑ and **Move down** ⌥↓. A node moves within its block only; each item is disabled at that end of the block.
   - **Duplicate** ⌘D.
   - A separator, then **Delete** ⌫ (destructive).

   Off a Mac the shortcuts read Alt+↑, Alt+↓, Ctrl+D and ⌫, told apart as `use-workflow-history-shortcuts.ts` tells them. Frames get the same toolbar and menu.
8. **A move is by position** (the prototype's rule). A node reads what flows at its new place, and the node that read it by position reads what now flows there. A read named by `$output` is left as it is; if the move leaves it unreadable, 4b's "needs a source" chip shows it, and the check refuses it. Nothing is refused on the client. This differs from Delete, which pins the follower (Decision 10), because the moved node still exists and the user placed it.
9. **Duplicate:** a deep copy under free ids (`raise-loop` → `raise-loop-2`, `solve` → `solve-2`), with the reads inside the copy pointed at the copy's own nodes, inserted after the original by Decision 5's rule. The copy is selected and focused.
10. **Delete** from the menu or ⌫ is 4b's Delete step, generalised to frames:
    - `removeStep` becomes `removeNode`, taking any node. A frame goes with everything inside it.
    - The node after it that read it by position is pinned to it, so it shows "needs a source". A loop or a condition after it that reads it by position blocks the delete, with 4b's toast "<id> cannot be deleted: <blockedBy> after it reads it."
    - There is no confirmation: Undo brings it back (mockup 06 draws none).
    - `?step` is cleared when it named the node or a node inside it. Focus moves to the next node, else the one before.
11. **Shortcuts** act only on the focused node (`event.target === event.currentTarget`), so a value's field, a popover and a dialog never see them. Each shortcut prevents the browser's own action (⌘D bookmarks). The spec lists them in `HelpMenu`, which holds no shortcut list (a spec gap). They show in the ⋯ menu as drawn.
12. **Folding** (mockups 04 and 06):
    - A chevron left of a frame's icon ("Fold <id>" / "Unfold <id>") folds the frame to a one-line card (`w-fit`): the chevron, icon, label, the header's first line, and "N steps" at the right (`countSteps`, plural).
    - The frame's `treeitem` gets `aria-expanded`. ← folds and → unfolds the focused frame.
    - Folds are kept per viewer in `localStorage` under `FOLDS_STORAGE_KEY`, by `JSON.stringify([project, name])`. A write the browser refuses keeps them for the page. They are never part of the draft and never undone.
    - When `?step` names a node inside folded frames, they unfold, so Show the step (4c) and a picker's new step are always in view.
13. **Collapse all** (mockup 04): a ghost button on the bar, left of the problems pill.
    - It folds every frame. When every frame is folded it reads **Expand all** and unfolds them.
    - It is disabled in a workflow with no frames. There is none for a workflow the server cannot read.
14. **Drag** (mockup 06): `@dnd-kit/react` with `PointerSensor` and a `DRAG_DISTANCE` activation, as `dashboard-tabs.tsx` does, so a click still selects.
    - The whole pill, or a frame's header, is the handle.
    - The `DragOverlay` shows the node as a pill (its icon, label and id) with `shadow-menu`.
    - Every gap of Decision 2 is a drop target. The one under the pointer shows a `h-1.5 rounded-full bg-brand` line. A gap inside the dragged frame takes no drop.
    - A drop is `moveTo`: one undo step, Decision 8's rule, and the moved node is selected. Escape cancels.
    - There is no keyboard drag: the menu and ⌥↑/⌥↓ move. There is no drag in a workflow the server cannot read.
15. **"reads <kind>"** (the 4a note: 4b ported the scope rules it needs). A step whose input parameter has no value shows a chip before its sentence's values when the type flowing in is known and `isFitting(flowing, wants)` is false.
    - The chip reads "reads <type words>" (as "reads a number") with `PROBLEM_CHIP_CLASS`, and has the `aria-label` "<label> reads <type words>, and takes <type words>; choose what it reads".
    - A click opens the reference menu for the input parameter.
    - It never stops a save, and the check still refuses the step.
16. **Renaming a step's id.** The prototype renames by clicking the id. The spec gives it no rung (a gap); 5a puts it in the Step tab's heading, where the id stands in mockup 04.
    - The id is an `Editable` (`ui/editable`), written on Enter or blur and dropped on Escape.
    - An id `STEP_ID` refuses shows "Use lower-case letters, digits and single hyphens, starting with a letter." One another node holds shows "Another step is called <id>." Neither is written.
    - A rename rewrites every `$output` read of it, and `?step` follows. It applies to frames too.
17. **End-to-end:** a workflow is built from the picker and reordered by dragging, in `frontend/e2e/workflows.spec.ts`.

## Review Focus

1. **A step added at the end of a loop body whose finished-when test sits last.** The test stays after the node it followed, and the new step goes after it. Task 1 `keeps a loop's test after the node it followed when a node is added after it`.
2. **A frame dropped into a gap inside itself.** Nothing changes, and there is no crash. Task 1 `does not move a frame into itself`, and Task 6's gaps inside the dragged frame are disabled.
3. **Another tab's write lands between render and click.** A new step's id is taken from the form the change is given, so two Calculates never share an id. Task 2 `names a new step apart from the form it is added to`, and Task 3 `names a second Calculate calculate-2`.
4. **⌫ or ⌘D typed in a value's field on a selected step.** The step is neither deleted nor duplicated. Task 4 `leaves the step alone on Backspace in a value's field`.
5. **A step selected inside a folded loop** (Show the step, or a step just added there). The loop unfolds. Task 5 `unfolds the frames around the step the URL selects`.

---

### Task 1: Placing, moving, copying, removing and renaming nodes

**Files:** Modify `features/workflows/form.ts`, `values.ts` (`renameOutputReads`), `constants.ts` (`STEP_ID`), `workflow-step-pane.tsx` (call `removeNode`). Test `form.test.ts` (extend).

**Interfaces:** Produces, in `form.ts`:
- `Place { block: BlockRef; index: number }`, counted over shown nodes.
- `findPlace(form, id): Place | undefined`; `listIds(form): string[]` (draw order); `listOwners(form, id): string[]` (innermost first); `getBlock(form, block: BlockRef): WorkflowNode[]`; `countSteps(node: WorkflowNode): number`.
- `isStepId(id: string): boolean`; `buildNodeId(form, base: string, taken?: ReadonlySet<string>): string`.
- `insertNode(form, place: Place, node: IdNode): WorkflowForm`.
- `moveNode(form, id, delta: -1 | 1): WorkflowForm` (within the block; unchanged at its ends).
- `moveTo(form, id, place: Place): WorkflowForm` (unchanged into itself; `place.index` counted before the node is taken out).
- `duplicateNode(form, id): { form: WorkflowForm; id: string | undefined }`.
- `removeNode(form, id, readsPrevious): StepRemoval`, replacing `removeStep` with the same contract for any node.
- `renameNode(form, from, to): WorkflowForm`.
- In `values.ts`, `renameOutputReads<T>(value: T, from: string, to: string): T`.

- [ ] Step 1: Tests in `form.test.ts` (fixture `RAISE_GAS`):
  - `places a node at the start, between and at the end of a block`.
  - `keeps a loop's test after the node it followed when a node is added after it` (insert at `raise-loop` body index 1, between `solve` and `raise`: the body is `solve`, the test, the new node, `raise`).
  - `moves a node up and down within its block, and not past its ends`.
  - `moves a node into a loop body and out of it`.
  - `does not move a frame into itself` (`moveTo(form, "raise-loop", { block: { owner: "raise-loop", branch: "body" }, index: 0 })` returns the form unchanged).
  - `counts a drop below the node's own place before it is taken out` (root `[load, raise-loop, save]`; `moveTo(load, index 2)` gives `raise-loop, load, save`).
  - `duplicates a loop with its test reading the copy's steps` (`raise-loop-2` holds `solve-2` and `raise-2`; its test reads `{ $output: "solve-2", attributes: ["is_feasible"] }`).
  - `names an id from a step name, apart from the ids taken` (`workflow.update_component` → `update-component`; taken → `update-component-2`; `"9x"` → `x`; `"___"` → `step`).
  - `removes a loop and everything in it, pinning the node after it` (a `save` with no input after the loop gets `input: { $output: "raise-loop" }`).
  - `refuses to remove a node a loop after it reads by position` (`load` → `{ blockedBy: "raise-loop" }`).
  - `renames a node and every read of it` (`solve` → `run`: the test reads `run`).
  Adapt 4b's `removeStep` tests to the new name.
- [ ] Step 2: Run `pnpm -C frontend exec vitest run src/features/workflows/form.test.ts`, and see the new tests fail.
- [ ] Step 3: Implement, porting the prototype's operations onto 4c's `form.ts` (no `fn:` owner). `removeNode` keeps `removeStep`'s follower rule.
- [ ] Step 4: Run it, and 4b's `workflow-step-pane.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Place, move, copy, remove and rename a workflow's nodes`.

### Task 2: What the picker lists, and what a new step starts with

**Files:** Modify `features/workflows/steps.ts`, `scope.ts` (`findFlowingAt`). Create `steps.test.ts`. Modify `test/workflows.ts`: add `UNADDABLE_STEP` (`extra.opaque`, label "Opaque", group "Model", `is_editable: false`).

**Interfaces:**
- `scope.ts`: `findFlowingAt(form, steps, place: Place): { type: WorkflowStepValueType | undefined; above: string | undefined }`. It gives the type flowing into a node at `place`, from the walk `findScope` already makes, and the id of the node above in the block.
- `steps.ts`:
  - `PickerGroup { name: string | null; steps: WorkflowStepDescription[] }`, where `null` is "Other".
  - `listPickerSteps(steps, query: string, isEmpty: boolean): { groups: PickerGroup[]; unaddable: WorkflowStepDescription[] }` (Decisions 3 and 4).
  - `matchInput(step, type): { via?: string } | undefined`.
  - `insertStep(form, steps, place: Place, step: WorkflowStepDescription): { form: WorkflowForm; id: string }` (Decision 5).

- [ ] Step 1: Tests in `steps.test.ts`:
  - `groups the steps as the catalog does, with Other last`.
  - `finds a step by its label, name or group, case-blind`.
  - `puts Load first in an empty workflow`.
  - `folds away the steps this editor cannot add` (`UNADDABLE_STEP` is in `unaddable`, and in no group).
  - `names a new step apart from the form it is added to` (a form already holding `calculate` → `calculate-2`).
  - `reads the workflow's network input in a new Load, and writes a new Save to it`.
  - `carries on past an infeasible pass in a Solve added to a loop`.
  - `wires a step that takes a network to the network of a Solve above it` (a Change after `solve` in the body: `input: { $output: "solve", attributes: ["network"] }`).
  - `keeps the step below reading what it read when the new step gives something else` (`[load, save]`, Save with no input; Calculate inserted between: Save's `input` is `{ $output: "load" }`).
  - `lets the step below read the new step when it gives what it takes` (Change inserted between `load` and `save`: Save keeps no `input`).
- [ ] Step 2: Run it, and see it fail.
- [ ] Step 3: Implement, porting `filterSteps`, `matchInput`, `buildDefaults` and `useKeepLowerInput` as pure functions.
- [ ] Step 4: Run: pass.
- [ ] Step 5: Commit `NO-TICKET: List the steps a workflow can add, and build a new step where it goes`.

### Task 3: (+) and the step picker

**Files:** Create `features/workflows/workflow-add-gap.tsx`, `workflow-step-picker.tsx`, `workflow-step-summary.tsx` and `use-type-words.ts` (the reference menu's `typeWord`, moved). Modify `workflow-reference-menu.tsx` (use it), `workflow-block.tsx` (take a `ColumnBlock`; a gap after each item and at the end), `workflow-frame.tsx` (pass each block), and `workflow-canvas.tsx` (the empty workflow's gap). Test `features/workflows/workflow-step-picker.test.tsx`.

**Interfaces:**
- `useTypeWords(): (type: WorkflowStepValueType | undefined) => string`.
- `WorkflowAddGap({ place, label, isEnd }: { place: Place; label: string; isEnd: boolean })`. Task 6 makes it a drop target.
- `WorkflowStepPicker({ place, onDone }: { place: Place; onDone: (id: string) => void })`. It adds with `edit((form) => insertStep(form, steps, place, step).form)`, reading the id from the same call.
- `WorkflowStepSummary({ step }: { step: WorkflowStepDescription })`.
- `WorkflowBlock({ block }: { block: ColumnBlock })`.

- [ ] Step 1: Tests (a stored `raise-gas` unless said):
  - `adds a step at the end from the (+)` ("Add a step at the end" → Calculate: a Calculate pill after Save, "Unsaved · 1 change", `?step=calculate`).
  - `adds a step between two steps` ("Add a step after load").
  - `adds the first step of an empty workflow` (a new draft with a `NetworkRef` input: "Add the first step." beside the (+); Load's chip reads the input).
  - `adds a step at the end of a loop body, after its test` ("Add a step at the end of raise-loop").
  - `adds a step to each branch of an If` (`conditionNode` fixture: "… Then" and "… Otherwise").
  - `describes the highlighted step` (ArrowDown to Solve: the right pane shows "Solve", "tz-ps-workflow · v1" from the fixture, its description, Takes and Gives).
  - `finds a step by what is typed` ("calc" leaves Calculate only; "zzz" shows "No step matches.").
  - `folds away the steps this editor cannot add, and gives the reason once` (the catalog holds `UNADDABLE_STEP`: "1 more this editor cannot add"; opened, Opaque is disabled under the reason).
  - `names a second Calculate calculate-2`.
  - `closes on Escape and adds nothing`.
  - `offers no (+) in a workflow the server cannot read`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement (Decisions 2–6). The picker is a `Popover` (`w-180`, `p-0`) holding a `Command` whose `value` / `onValueChange` drives the right pane. The list is `ScrollArea` `h-80`, two fifths wide.
- [ ] Step 4: Run it, and 4b's `workflow-value-control.test.tsx` and 4a's `workflow-canvas.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Add a step from the rail through the step picker`.

### Task 4: The hover toolbar, the ⋯ menu and its shortcuts

**Files:** Create `features/workflows/use-workflow-node-actions.ts`, `workflow-node-toolbar.tsx` and `use-workflow-node-shortcuts.ts`. Modify `workflow-step-pill.tsx` and `workflow-frame.tsx` (mount the toolbar; shortcuts in `onKeyDown`), `workflow-step-pane.tsx` (Delete step through the hook), and `workflow-canvas.tsx` (focus a node by id, through the tree's stop). Test `features/workflows/workflow-node-toolbar.test.tsx`.

**Interfaces:**
- `useWorkflowNodeActions(id: string): { canMoveUp: boolean; canMoveDown: boolean; moveUp: () => void; moveDown: () => void; duplicate: () => void; remove: () => void; moveTo: (place: Place) => void }`. It is the only caller of Task 1's operations from a component, owns Decision 10's toast and `?step` clearing, and selects and focuses after a duplicate or move.
- `WorkflowNodeToolbar({ id, label }: { id: string; label: string })`.
- `useWorkflowNodeShortcuts(id: string): (event: KeyboardEvent) => boolean`, true when it handled the key.

- [ ] Step 1: Tests:
  - `moves a step up and down from its menu` ("More for save" → Move up: the root reads `load, save, raise-loop`; the count is 1).
  - `disables Move up at the top of a block and Move down at its foot`.
  - `duplicates a step after itself and selects the copy` (`save-2`, `?step=save-2`).
  - `duplicates a loop with everything in it` (the canvas shows `raise-loop-2`, `solve-2`, `raise-2`).
  - `deletes a step from its menu, and Undo brings it back`.
  - `deletes a loop and everything in it`.
  - `says why a step a loop reads cannot be deleted` (`load`: the toast, and `load` stays).
  - `moves, duplicates and deletes with the keys on the focused step` (⌥↑, ⌥↓, ⌘D, ⌫).
  - `leaves the step alone on Backspace in a value's field` (Change's Amount popover open: ⌫ edits the field and `raise` stays).
  - `lists the menu's shortcuts` (the items show ⌥↑, ⌥↓, ⌘D, ⌫).
  - `offers no menu in a workflow the server cannot read`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement (Decisions 7–11).
- [ ] Step 4: Run it, and `workflow-step-pane.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Move, duplicate and delete a workflow's steps from their menu`.

### Task 5: Folding frames, and Collapse all

**Files:** Create `features/workflows/use-workflow-folds.ts` and `workflow-collapse-all.tsx`. Modify `workflow-frame.tsx` (chevron, the folded line, `aria-expanded`, ←/→), `workflow-frame-header.tsx` (a `isFolded` prop: the first line only, and the count), `workflow-bar.tsx`, `workflow-canvas.tsx` (unfold the owners of `?step`), and `constants.ts`. Test `features/workflows/workflow-folds.test.tsx`.

**Interfaces:**
- `useWorkflowFolds`: a zustand store with `folds: Record<string, string[]>` and `setFolded(project: string, name: string, ids: readonly string[], isFolded: boolean): void`.
- `useIsFolded(project: string, name: string, id: string): boolean`.
- `WorkflowCollapseAll({ form }: { form: WorkflowForm })`.

- [ ] Step 1: Tests:
  - `folds a frame to one line with its count of steps, and unfolds it` ("Fold raise-loop": "2 steps", no Solve pill, `aria-expanded="false"`; "Unfold raise-loop" brings it back).
  - `folds with ← and unfolds with → on the focused frame`.
  - `collapses every frame and expands them again from the bar`.
  - `disables Collapse all in a workflow with no frames`.
  - `keeps the folds after a reload` (a fresh store reads `localStorage`).
  - `keeps folding when the browser will not store the folds` (`setItem` throws).
  - `unfolds the frames around the step the URL selects` (fold `raise-loop`, then `?step=raise`: the Change pill shows).
  - `leaves the draft alone when folding` (no Unsaved badge).
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement (Decisions 12 and 13), porting `use-folds.ts`.
- [ ] Step 4: Run it, and `workflow-bar.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Fold a workflow's frames, one at a time or all at once`.

### Task 6: Drag to reorder

**Files:** Create `features/workflows/workflow-drag-preview.tsx`. Modify `workflow-canvas.tsx` (`DragDropProvider` around the tree; `onDragEnd` calls the dragged node's `moveTo`), `workflow-step-pill.tsx` and `workflow-frame.tsx` (`useDraggable`), and `workflow-add-gap.tsx` (`useDroppable` with `data: { place }`, disabled inside the dragged node; the drop line). Test `frontend/e2e/workflows.spec.ts` (extend), written first.

**Interfaces:** `WorkflowDragPreview({ id }: { id: string })`. Each draggable's `id` is the node id, and each droppable's is `JSON.stringify(place)`.

- [ ] Step 1: Write `frontend/e2e/workflows.spec.ts` test `builds a workflow from the step picker and reorders it by dragging`:
  - Arrange: create a project through `request`, as the save journey does.
  - Act: New workflow `build`. "Add the first step" → Load; "Add a step at the end" → Calculate; "Add a step at the end" → Solve. Then drag the Solve pill (`page.mouse` down, a move of more than 5 px, a move onto "Add a step after load"'s gap, up).
  - Assert: the tree's `treeitem`s read Load, Solve, Calculate; Save version, then reload: the same order and no Unsaved badge.
- [ ] Step 2: `make -C frontend build`, then `pnpm -C frontend exec playwright test e2e/workflows.spec.ts -g "reorders"`: it fails at the drag.
- [ ] Step 3: Implement (Decision 14). The overlay and the drop line follow mockup 06.
- [ ] Step 4: Run it again: pass. Run `workflow-step-picker.test.tsx` and `workflow-node-toolbar.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Drag a workflow's step or frame to another place`.

### Task 7: A step that reads a value it does not take

**Files:** Create `features/workflows/workflow-mismatch-chip.tsx`. Modify `workflow-step-sentence.tsx`. Test `features/workflows/workflow-mismatch-chip.test.tsx`.

**Interfaces:** `WorkflowMismatchChip({ node, step, flowing }: { node: WorkflowStepNode; step: WorkflowStepDescription; flowing: WorkflowStepValueType })`. The sentence gets `flowing` from `findFlowingAt(form, steps, findPlace(form, node.id))`.

- [ ] Step 1: Tests:
  - `says when a step reads by position a value it does not take` (`[load, calculate, change]` with Change's input unset: Change's chip reads "reads a number").
  - `chooses what the step reads from the chip` (click → the reference menu → `load`: the chip goes, and Change's `input` is `{ $output: "load" }`).
  - `says nothing when what flows in is unknown, or fits`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement (Decision 15).
- [ ] Step 4: Run it, and `workflow-value-control.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Say when a step reads by position a value it does not take`.

### Task 8: Renaming a step's id

**Files:** Create `features/workflows/workflow-node-id.tsx`. Modify `workflow-step-pane.tsx` (the heading's id, for steps and frames). Test `workflow-step-pane.test.tsx` (extend).

**Interfaces:** `WorkflowNodeId({ id }: { id: string })`. It edits with `edit((form) => renameNode(form, id, next))` after checking `next` against the form it is given, and sets `?step` to `next`.

- [ ] Step 1: Tests (`?tab=step&step=solve`):
  - `renames a step and the reads of it follow` (`run`: the loop's test reads `run.is_feasible`; `?step=run`).
  - `refuses an id the server cannot take` (`Run 1`: the message; nothing written).
  - `refuses an id another step has` (`load`: "Another step is called load.").
  - `drops a rename on Escape`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement (Decision 16).
- [ ] Step 4: Run the file: pass.
- [ ] Step 5: Commit `NO-TICKET: Rename a workflow step's id`.

### Task 9: The spec, catalogues, screenshots and the PR

- [ ] Step 1: The spec copy on this branch: the Rungs list's item 5 and API needs row 30, exactly as the epic branch's spec has them (committed with this plan).
- [ ] Step 2: Run `make -C frontend extract`. Commit the spec and the catalogues with `NO-TICKET: Extract the adding and arranging messages`.
- [ ] Step 3: Screenshots at 1440×900, light and dark, design beside build:
  - **Mockup 06:** the picker from "Add a step after load" with Calculate highlighted; Solve's ⋯ menu; a step mid-drag with the drop line; `raise-loop` folded.
  - **Mockup 04:** the bar with Collapse all, and the end-of-block (+)s.
  - **Undrawn states,** each beside the screen whose pattern it borrows and captioned with its Decision: the folded-away steps opened (4), an empty workflow's (+) (2), Expand all (13), the "reads a number" chip (15), the id being renamed and refused (16), the refused-delete toast (10).

  Run the backend with `HOME=<scratch> backend/.venv/bin/tz-ps-http --root <worktree>/.context/tz_ps_conductor`, where `<scratch>/tz-ps-conductor/config.json` holds `{"http_server": {"host": "127.0.0.1", "port": <api port>}}`. Run Vite with `VITE_API_PROXY_TARGET=http://127.0.0.1:<api port> pnpm exec vite dev --host 127.0.0.1 --port <port>` in `frontend/`. Before capturing, set `localStorage["conductor.welcome-seen"] = "true"` and reload. Reuse the capture scripts in the session scratchpad (`shoot-4c.cjs`, `render-mockups.mjs` under `/private/tmp/claude-501/-Users-jamesdunkerley-repos-tz-ps-conductor/24b66f6c-34be-4e4d-a668-53f9a9c3079b/scratchpad`). For a catalog step the server marks not editable, use `page.route` on `**/workflow-steps`. Commit the PNGs to `pr-assets` under `pr-<n>/` and embed them in the PR description.
- [ ] Step 4: Push. Open a draft PR against 4c's branch, titled `NO-TICKET: Workflow editor rung 5a: adding and arranging steps`. Its body lists Decisions 1–17 for the owner to check, the spec gaps (no shortcut list in `HelpMenu`; renaming a step's id had no rung), and API needs row 30. CI runs `make -C frontend check`.
- [ ] Step 5: `git status --short` is empty, and `git log --oneline -1` is the last commit.
