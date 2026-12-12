# Workflow editor, rung 5b: loops, for each and conditions — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A loop, a for-each or an If is added from the step picker's Flow group. Each frame's header values edit in place on the canvas (mockup 04 draws them as editable chips): a loop's tests, pass limit, what it does at the limit and what it gives; a for-each's items and start; an If's condition. A test is built from a read, an operator and an operand, turned with "not" and joined with "and" or "or". The Step tab shows a frame's fields, editable, marking a read whose source is gone, with a Delete button.

**Architecture:** Pure frame operations go in `form.ts`: `buildFrameNode`, `setFrameField`, and the finished-when ones (`setFinishedWhen`, `addFinishedWhen`, `removeFinishedWhen`), which place a test as the prototype's `placeTest` does. A pure `conditions.ts` reads a condition value into parts and writes it back. One `WorkflowConditionControl`, ported from the prototype's `condition-editor.tsx`, serves the frame header (`variant="chip"`) and the Step tab (`variant="field"`). Every other frame value uses 4b's `WorkflowValueControl` with a frame-field type. All edits go through `useWorkflowEditing().edit`; Delete goes through 5a's `useWorkflowNodeActions`.

**Tech Stack:** React, TanStack Router + Query, zustand, Lingui, Tailwind, `ui/select`, `ui/popover`, `ui/command`, `features/workflows`' 4b controls, vitest + testing-library + MSW, Playwright, generated `@tz-ps-conductor/sdk`.

**Spec:** `docs/specs/2026-12-11-workflow-editor-design.md`. This plan covers:
- Proposed: Adding a step (the Flow group), Values in place (frame headers), Dock: Step (a frame's fields).
- Decided 2 (the designer's frames).
- Rungs item 5 (5b).
- The 4b note: the Step tab's frame fields mark reads that are gone.
- Mockups 04/05 (the loop header) and 06 (the picker's Flow group).

**Base:** rung 5a, branch `feature/no-ticket-workflow-editor-rung-5a-adding-and-arranging` (worktree `.claude/worktrees/wf-rung-5a`). Create `feature/no-ticket-workflow-editor-rung-5b-frames` from its head in a new worktree `.claude/worktrees/wf-rung-5b`, and open the PR against it. When 5a's branch moves, merge it in; never rebase. Never use `git stash`.

**Source to port (logic only):** `origin/poc/workflow-editor-functions:frontend-next/src/features/workflows/` (worktree `.claude/worktrees/try-2407-stats-with-mcp`):
- `form.ts`: `buildFrameNode`, `readFinishedWhen`, `setFinishedWhen`, `placeTest`.
- `condition-editor.tsx`: `readKind`, `Joined`, `Test`, the operator list, "not", and "a pass before" (`$previous`).
- `step-browser.tsx`: the frame entries, and the Solve that gives an empty loop its test.
- `node-frame.tsx` and `frame-summary.tsx`: the header's parts.

Port no `$param`, `call` or function branch.

## Global Constraints

- Root and `frontend/CLAUDE.md` apply throughout:
  - Comments default to none.
  - One exported component per file, named for it. Values go in `constants.ts`, and each hook in its own `use-*.ts`.
  - Lingui for every string (`make -C frontend extract`).
  - Use British English for text no mockup shows.
- Add no npm dependency and no colour token. A condition reads in `text-success` and a reference in `text-brand` (4a's chip tones). A gone read uses 4b's dashed `PROBLEM_CHIP_CLASS`.
- Every edit goes through `useWorkflowEditing().edit(change, coalesce)` and keeps the drafts store's contract: `change` is a pure function of the form it is given. Coalescing keys are `<id>:<field>`, and `<id>:test:<n>:<part>` for a loop test.
- Test at a public boundary: `renderWithRouter` + `server.use(<SDK msw handler>)`. Commit pure unit tests only for `form.ts` and `conditions.ts`. Use bare `// Arrange` / `// Act` / `// Assert`.
- Builders run targeted tests only (`pnpm -C frontend exec vitest run <file>`, at most 4 workers, one suite at a time). CI checks the rest.
- Commit prefix `NO-TICKET:`; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. After each commit, `git status --short` is empty and `git log --oneline -1` is that commit.
- Out of 5b, with no dead control for any of it: pass circles and a loop's live pass (rung 8), run actions (rung 7), functions (rungs 11–12), and read-only views (rung 6).

## Decisions taken for this rung (Claude's calls, for the owner to check)

1. **The picker's Flow group** (mockup 06) comes after the catalog's groups, and before "Other"'s folded-away foot. It holds **Loop until**, **For each** and **If**, each with its `FRAME_ICONS` icon in the `node` tone. Mockup 06's "For each… · If…" row is read as two rows. The search matches their labels. The right pane shows the icon, the label and one sentence:
   - Loop until: "Runs the steps inside again, pass after pass, until a test passes or the pass limit is reached."
   - For each: "Runs the steps inside once for each item of a list."
   - If: "Runs the steps under Then when a test passes, and those under Otherwise when it does not."
2. **What a new frame starts with** (the prototype's `buildFrameNode`):
   - `loop_until`: `{ id: "loop", max_passes: 10, on_limit: "stop", body: [] }`, with no test.
   - `for_each`: `{ id: "each", items: null, body: [] }`.
   - `condition`: `{ id: "branch", condition: null, then: [], otherwise: [] }`. The stem is `branch`, not the prototype's `if`, so no id reads as a Python keyword.

   Ids are freed as 5a's `buildNodeId` frees them. A frame is added, selected and focused as a step is (5a Decision 6). 5a's rule for the node below applies, with a frame giving what flows into it.
3. **A Solve added to a loop with no test** gives the loop its usual test: `condition` `solve.is_feasible`, `value` `solve.network`, as in the prototype. A loop that has a test keeps it.
4. **A loop's header** (mockup 04), each part edited in place:
   - The first test's condition, by the condition control (Decision 6).
   - "at most" then `max_passes`, a whole-number chip that may also read a value (4b's `WorkflowValueControl`, type `integer`, with the reference menu).
   - "passes, then" then `on_limit`, a `ui/select` of **stop** / **carry on** (`stop` / `continue`).
   - "· gives" then the test's `value`, a reference chip whose menu offers anything in the test's scope.
   - Each further test is an "or" line, with an ✕ on hover and focus ("Remove this test from <id>").
   - A dashed "+ or" chip on the header's hover and focus adds a test with a null condition and value, placed by `placeTest`. This is undrawn, and borrows 4b's "Change another value" chip.
   - The last test cannot be removed. Clearing it writes `null`.
5. **A for-each's header:** "item in" then `items`, a reference chip that wants a list. When `start` is set, "starting from" then `start`, with an ✕ that removes it. Adding a start is done from the Step tab only, so the canvas draws no new control. An **If's** header holds its condition, by the condition control.
6. **The condition control** (mockup 04's "solve.is_feasible" and "is true ▾"; the prototype's editor):
   - A test reads a reference, picked from 4b's reference menu with every offer fitting.
   - It then shows an operator `ui/select`:
     - When the read is a yes-or-no: **is true**, =, ≠.
     - When it is a number: <, ≤, >, ≥, =, ≠.
     - When it is anything else, or unknown: **is true** and all six.
   - **is true** writes the reference alone. Any other operator writes `{ $compare: { left, operator, right } }`, with `operator` one of `<` `<=` `>` `>=` `==` `!=`.
   - The right operand is a number popover, or a reference through the link icon. In a loop's test only, it may also be **a pass before** (`{ $previous: <left> }`), as the prototype offers.
   - A **not** chip on hover and focus wraps the test in `{ $not }`; pressed, it shows in brand.
   - A **+ and** chip on hover and focus makes `{ $all: [test, null] }`. In a join, the joining word is a select of **and** / **or** (`$all` / `$any`), each part has an ✕, and a dashed "+ and" or "+ or" adds a part. A join left with one part becomes that part.
   - The pass number is offered only in a loop's test (4b's `readsGone` rule). A test holding shapes the control cannot build (`$abs`, `$subtract`, `$divide`, a nested join) shows 4a's read-only text chip with an ✕ that clears it to `null`. This is undrawn, and recorded as a gap.
7. **The Step tab's frame fields** (the 4b note; mockup 04's field look):
   - A loop: **Finished when** (n) and **Gives** (n) for each test, **At most** and **At the limit**.
   - A for each: **Items** and **Starting from**. An empty Starting from reads "What flows in" as its placeholder, and setting it writes `start`.
   - An If: **Condition**.

   Each field is the control the header uses, in its `field` variant. A field whose value reads a source that is gone shows 4b's dashed destructive look, "needs a source" under it, and `aria-invalid`. The tab ends with **Delete loop**, **Delete for each** or **Delete If** (5a's `remove`).
8. **The loop's type follows `on_limit`** (4b's scope rule): carrying on makes the loop give `{ value, is_converged }`. A step after it that reads it by position then shows 5a's "reads a value" chip, and the check refuses it. Nothing is rewritten.

## Review Focus

1. **Switching a loop to carry on at its limit while a Save after it reads it by position.** The Save shows "reads a value", and the offers after the loop list `raise-loop.value` and `raise-loop.is_converged`. Task 4 `types the loop as a loop result once it carries on at its limit`.
2. **The pass number offered outside a loop's test.** It is never offered to an If inside a loop, nor to a for-each's items. Task 3 `offers the pass number only in a loop's test`.
3. **A join reduced to one part.** It writes the part itself, not `{ $all: [part] }`. Task 2 `writes a join of one part as that part`.
4. **A second test whose value reads a step after the first test.** It is placed after the last node it reads (`placeTest`), so it reads that step in scope. Task 1 `places a new test after the last node it reads`.
5. **A Solve added to a loop that already has a test.** The test is kept. Task 5 `keeps a loop's test when a Solve is added to it`.

---

### Task 1: Frame operations

**Files:** Modify `features/workflows/form.ts`. Test `form.test.ts` (extend).

**Interfaces:**
- `FrameKind = "loop_until" | "for_each" | "condition"`.
- `buildFrameNode(form: WorkflowForm, kind: FrameKind): IdNode` (Decision 2).
- `FrameField = "max_passes" | "on_limit" | "items" | "start" | "condition"`.
- `setFrameField(form, id, field: FrameField, value: WorkflowValue | undefined): WorkflowForm`. An undefined `start` removes the key. A field the node's kind lacks changes nothing.
- `setFinishedWhen(form, loopId, index: number, patch: Partial<Pick<WorkflowFinishedWhenNode, "condition" | "value">>): WorkflowForm`. It re-places the test with `placeTest`.
- `addFinishedWhen(form, loopId): WorkflowForm`.
- `removeFinishedWhen(form, loopId, index): WorkflowForm`. It changes nothing for the last test.

- [ ] Step 1: Tests:
  - `builds a loop, a for each and an If under free ids` (a form holding `loop` gives `loop-2`).
  - `sets a loop's pass limit and what it does at the limit`.
  - `sets a for each's items and start, and removes its start`.
  - `places a new test after the last node it reads` (a test whose value reads `raise` goes after `raise`).
  - `adds a test with nothing in it at the end of the body`.
  - `removes a test, but not the last one`.
- [ ] Step 2: Run `pnpm -C frontend exec vitest run src/features/workflows/form.test.ts`, and see them fail.
- [ ] Step 3: Implement, porting `buildFrameNode`, `setFinishedWhen` and `placeTest`.
- [ ] Step 4: Run: pass.
- [ ] Step 5: Commit `NO-TICKET: Build a workflow's frames and set their values`.

### Task 2: Conditions as parts

**Files:** Create `features/workflows/conditions.ts` and `conditions.test.ts`. Modify `constants.ts` (`CONDITION_OPERATORS`).

**Interfaces:**
- `CONDITION_OPERATORS = ["<", "<=", ">", ">=", "==", "!="] as const`, and `ConditionOperator`.
- `ConditionTest { isNegated: boolean; left: Reference | null; operator: ConditionOperator | null; right: WorkflowValue | null }`, where a null `operator` means "is true".
- `Condition = { kind: "test"; test: ConditionTest } | { kind: "join"; join: "$all" | "$any"; parts: (ConditionTest | null)[] } | { kind: "other"; value: WorkflowValue }`.
- `readCondition(value: WorkflowValue | null | undefined): Condition`.
- `writeTest(test: ConditionTest): WorkflowValue | null`.
- `writeCondition(condition: Condition): WorkflowValue | null`.
- `operatorsFor(kind: WorkflowStepValueType["kind"] | undefined): (ConditionOperator | null)[]` (Decision 6).

- [ ] Step 1: Tests in `conditions.test.ts`:
  - `reads and writes a bare read as is true`.
  - `reads and writes a comparison`.
  - `reads and writes a test turned with not`.
  - `reads and writes a join of and and or`.
  - `writes a join of one part as that part`.
  - `writes an empty test as null`.
  - `reads a shape it cannot build as other` (`{ $abs: … }`; a join inside a join).
  - `offers is true and equality for a yes-or-no, the orderings for a number, and all for anything else`.
- [ ] Step 2: Run it, and see it fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run: pass.
- [ ] Step 5: Commit `NO-TICKET: Read a workflow condition into tests, and write it back`.

### Task 3: The condition control

**Files:** Create `features/workflows/workflow-condition-control.tsx` and `workflow-condition-test.tsx`. Modify `scope.ts` (`listReferenceOffers` gets `options?: { isLoopTest?: boolean }`, which offers the pass number only then), and `workflow-reference-menu.tsx` (pass it). Test `features/workflows/workflow-condition-control.test.tsx`.

**Interfaces:**
- `WorkflowConditionControl({ value, onChange, scope, label, isLoopTest, variant }: { value: WorkflowValue | null | undefined; onChange: (value: WorkflowValue | null) => void; scope: Scope; label: string; isLoopTest: boolean; variant: "chip" | "field" })`.
- `WorkflowConditionTest({ test, onChange, scope, label, isLoopTest })`, one test.

The tests mount it in an If's header (an `RAISE_GAS` variant with `conditionNode`), since Task 4 wires the headers. Write the If header's wiring here, and the loop and for-each headers in Task 4.

- [ ] Step 1: Tests:
  - `reads a test from an earlier step's yes-or-no output` (the empty condition → the menu → `solve.is_feasible`: the chip reads it in `text-success`, then "is true").
  - `compares a number with a value` (left `gas_price`; ">" → 100: `{ $compare: { left: { $var: "gas_price" }, operator: ">", right: 100 } }`).
  - `offers only the orderings for a number` (no "is true").
  - `turns a test around with not, and back`.
  - `joins two tests with and, then switches to or`.
  - `removes a part of a join, leaving one plain test`.
  - `offers the pass number only in a loop's test` (an If inside `raise-loop`: no pass number offered).
  - `offers a pass before only in a loop's test`.
  - `clears a condition it cannot build` (`{ $abs: … }`: read-only text; ✕ writes `null`).
  - `marks a read whose source is gone` (`$output: "gone"`: dashed, "needs a source").
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement (Decision 6), porting `condition-editor.tsx` onto 4b's `WorkflowReferenceMenu`, `WorkflowValuePopover` and `ui/select`.
- [ ] Step 4: Run it, and 4b's `workflow-value-control.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Build a workflow condition from reads, comparisons, not, and and or`.

### Task 4: Frame headers edited in place

**Files:** Modify `features/workflows/workflow-frame-header.tsx` (the loop and for-each parts; 5a's folded line keeps the first test's chips, still editable). Test `features/workflows/workflow-frame-header.test.tsx`.

**Interfaces:** Consumes Tasks 1–3, `WorkflowValueControl` (4b), `findFinishedWhenScopes` (4b) and `useWorkflowEditing`. The header renders read-only chips only when `useWorkflowEditing().form` is unreadable, as 4b's sentence does.

- [ ] Step 1: Tests (stored `raise-gas`):
  - `edits a loop's pass limit` (10 → 12: "Unsaved · 1 change"; the chip reads 12).
  - `reads a loop's pass limit from an input` (a form with an `int` input `passes`: the link icon's menu offers it among what fits, and picking it writes `{ $var: "passes" }`).
  - `changes what a loop does at its limit` (stop → carry on: `on_limit: "continue"`).
  - `types the loop as a loop result once it carries on at its limit` (a Save after the loop with no input shows "reads a value"; the menu after the loop offers `raise-loop.value`).
  - `edits what a loop gives` (`solve.network` → `raise`).
  - `adds a second test, and removes it` ("+ or": an "or" line; its ✕ removes it).
  - `edits what a for each walks` (a `for_each` fixture: items → a list output).
  - `removes a for each's start`.
  - `edits an If's condition` (covered by Task 3's tests; one smoke test that the canvas header writes it).
  - `keeps a folded loop's test editable`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement (Decisions 4, 5 and 8).
- [ ] Step 4: Run it, and 5a's `workflow-folds.test.tsx` and 4c's `workflow-placed-problems.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Edit a loop's, a for each's and an If's values in their header`.

### Task 5: Adding frames from the picker

**Files:** Modify `features/workflows/steps.ts` (`listPickerSteps` gives the Flow entries; `insertStep` sets an empty loop's test, Decision 3; `insertFrame`), `workflow-step-picker.tsx` and `workflow-step-summary.tsx` (a frame's summary). Test `workflow-step-picker.test.tsx` and `steps.test.ts` (extend).

**Interfaces:** `insertFrame(form, steps, place: Place, kind: FrameKind): { form: WorkflowForm; id: string }`. `PickerEntry = { kind: "step"; step: WorkflowStepDescription } | { kind: "frame"; frame: FrameKind }`, which `listPickerSteps`' groups now hold.

- [ ] Step 1: Tests:
  - `steps.test.ts`: `gives an empty loop its usual test when a Solve is added to it`; `keeps a loop's test when a Solve is added to it`; `lets the step below read a new frame as it read the step above`.
  - `workflow-step-picker.test.tsx`:
    - `adds a loop from the Flow group` ("Add a step at the end" → Loop until: a `loop` frame after Save, selected, with empty test chips and "at most 10").
    - `adds a for each and an If`.
    - `describes a frame` (the right pane shows its sentence).
    - `adds a Solve to a new loop, and the loop tests it` (the header reads `solve.is_feasible` … gives `solve.network`).
- [ ] Step 2: Run both, and see them fail.
- [ ] Step 3: Implement (Decisions 1–3).
- [ ] Step 4: Run: pass.
- [ ] Step 5: Commit `NO-TICKET: Add a loop, a for each or an If from the step picker`.

### Task 6: A frame's fields in the Step tab

**Files:** Create `features/workflows/workflow-frame-pane.tsx`. Modify `workflow-step-pane.tsx` (a frame renders `WorkflowFramePane`; its read-only `Field` for frames goes). Test `features/workflows/workflow-frame-pane.test.tsx`; move 4b's frame cases out of `workflow-step-pane.test.tsx`.

**Interfaces:** `WorkflowFramePane({ node }: { node: WorkflowLoopUntilNode | WorkflowForEachNode | WorkflowConditionNode })`. It keeps 4c's placed problems on the heading and on each field, by parameter (`max_passes`, `on_limit`, `items`, `start`, `condition`).

- [ ] Step 1: Tests:
  - `edits a loop's fields, and the header follows` (`?tab=step&step=raise-loop`: At most → 5; At the limit → carry on).
  - `edits each test of a loop` (Finished when (2), Gives (2) after "+ or").
  - `sets a for each's start from the Step tab, and clears it`.
  - `edits an If's condition from the Step tab`.
  - `marks a frame field whose read is gone` (items `{ $output: "gone" }`: the field is dashed and destructive, "needs a source" under it, `aria-invalid`).
  - `marks a refused frame field` (4c's placed problem on `max_passes`).
  - `deletes a loop from the Step tab, and Undo brings it back`.
  - `renames a frame's id` (5a's `WorkflowNodeId` in the heading).
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement (Decision 7).
- [ ] Step 4: Run it, and `workflow-step-pane.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Edit a frame's fields in the Step tab, marking reads that are gone`.

### Task 7: The journey, catalogues, screenshots and the PR

- [ ] Step 1: Extend `frontend/e2e/workflows.spec.ts` with `builds a loop that solves until feasible, and saves it`:
  - Arrange: create a project through `request`.
  - Act: New workflow `looped`, then Load, then Loop until, then a Solve inside the loop (its test is set). Set "at most" to 5, then Save version.
  - Assert: after a reload, the loop header reads `solve.is_feasible`, 5 and `solve.network`, with no Unsaved badge.

  Run only `pnpm -C frontend exec playwright test e2e/workflows.spec.ts` (after `make -C frontend build`).
- [ ] Step 2: Run `make -C frontend extract`. Commit the e2e test and the catalogues with `NO-TICKET: Add the loop journey, and extract the frame messages`.
- [ ] Step 3: Screenshots at 1440×900, light and dark, design beside build:
  - **Mockup 04:** the loop header with its chips editable; the pass-limit popover open.
  - **Mockup 06:** the picker's Flow group with Loop until highlighted.
  - **Undrawn states,** each beside the screen whose pattern it borrows and captioned with its Decision: the operator select (6), an and/or join with "+ and" (6), "not" pressed (6), "+ or" and a second test (4), a for-each header with a start (5), an If header (5), the Step tab's loop fields (7), a frame field that needs a source (7), and a loop carrying on with the Save after it reading a value (8).

  Run the backend with `HOME=<scratch> backend/.venv/bin/tz-ps-http --root <worktree>/.context/tz_ps_conductor`, where `<scratch>/tz-ps-conductor/config.json` holds `{"http_server": {"host": "127.0.0.1", "port": <api port>}}`. Run Vite with `VITE_API_PROXY_TARGET=http://127.0.0.1:<api port> pnpm exec vite dev --host 127.0.0.1 --port <port>` in `frontend/`. Before capturing, set `localStorage["conductor.welcome-seen"] = "true"` and reload. Reuse the scratchpad capture scripts (`shoot-4c.cjs`, `render-mockups.mjs` in `/private/tmp/claude-501/-Users-jamesdunkerley-repos-tz-ps-conductor/24b66f6c-34be-4e4d-a668-53f9a9c3079b/scratchpad`). Commit the PNGs to `pr-assets` under `pr-<n>/` and embed them in the PR description.
- [ ] Step 4: Push. Open a draft PR against 5a's branch, titled `NO-TICKET: Workflow editor rung 5b: loops, for each and conditions`. Its body lists Decisions 1–8 for the owner to check, and the gap in Decision 6 (conditions the control cannot build). CI runs `make -C frontend check`.
- [ ] Step 5: `git status --short` is empty, and `git log --oneline -1` is the last commit.
