# Workflow editor, rung 8: outputs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Once a run has given a step an output, a small card under the step shows its pass path, its key values and a **Tables** menu. The dock's **Output** tab shows the selected step's output in full: its status in the shown pass, its values, the run's `detail`, and its tables with their first rows. A loop's header carries pass circles, and the Output tab has its own. Picking a pass shows that pass on the canvas, the cards and the tab. The hover toolbar gains **Output**. An output the draft has changed since the run is marked out of date (rung 7's Decision 18). Each refusal of the preview shows the server's `detail`. The Runs tab's list and viewing an earlier run are rung 9.

**Architecture:** `run-keys.ts`'s `nodePlaceOf` takes the passes the user picked, held per run in a zustand `useWorkflowPasses`, so every status, card and preview reads the same shown pass. `useWorkflowStepPreview(id)` reads `GET /workflow-runs/{id}/preview` for one node in the shown pass, only when its status says it has an output. A pure `stale.ts`, ported from the prototype, compares the draft with the form of the version the run ran, read by `useWorkflowStaleSteps`. `WorkflowStepOutput` draws the card under a pill, `WorkflowPassCircles` the circles in a loop's header and in the tab, and `WorkflowOutputPane` the tab. `WorkflowOutputValue` draws a preview's `value` for both the card and the tab.

**Tech Stack:** React, TanStack Router + Query, zustand, Lingui, Tailwind, `ui/dropdown-menu`, `ui/tooltip`, `ui/badge`, `ui/skeleton`, `ui/button`, `components/data-grid` (`DataGrid`), `lib/format-number`, vitest + testing-library + MSW, Playwright, generated `@tz-ps-conductor/sdk`.

**Spec:** `docs/specs/2026-12-11-workflow-editor-design.md`. This plan covers:
- Decided 2 (the dock's Output tab; a step's output under it; the loops' pass circles).
- Proposed: Outputs; Step actions (the **Output** action).
- States to draw, Output: loading, each preview refusal, the pass circles.
- Rungs item 8, and rung 7's Decision 18 (marking an output out of date).
- API needs row 8, which this plan corrects, and rows 38 and 39, which it adds.
- Mockups 12 and 13 (the card, the header's pass circles, the Output tab), 14 (Output tab loading and refused), 04 (the toolbar's **Output**), and 16 for the pass circles of a loop with more passes than fit (its run view is rung 9's).

**Base:** rung 7, branch `feature/no-ticket-workflow-editor-rung-7-runs` (worktree `.claude/worktrees/wf-rung-7`, PR #3463, head e88b8afc4). Create `feature/no-ticket-workflow-editor-rung-8-outputs` from its head in a new worktree `.claude/worktrees/wf-rung-8`. Install it as the root `CLAUDE.md` says for a worktree. Open the PR against 7's branch. When 7's branch moves, merge it in; never rebase. Never use `git stash`.

**Backend:** none. Main serves everything this rung reads:
- `GET /workflow-runs/{id}/preview?step=<key>` (`getWorkflowRunStepPreview`): a `StepPreview` of `step_key`, `value` (a plain output whole, or one entry for each plain field of a model; lists cut to ten items), `is_cut`, and `tables` (each `name`, `columns`, the first ten `rows` or fewer, and `row_count`; a number JSON cannot hold is `"Infinity"`, `"-Infinity"` or `"NaN"`). A reused step answers the output of the run that recorded it. It answers 404 `workflow-run-not-found` or `step-preview-not-found` (the step did not run, failed, or its preview was not written), 409 `workflow-run-unreadable`, 410 `step-output-expired`, and 422 `validation-failed` for a malformed key. The engine writes a preview for a step only, never for a loop or a pass.
- `GET /projects/{p}/workflows/{name}?version=<id>` (`getWorkflow`): the form of the version a run ran (`WorkflowRun.workflow_version_id`).
- Rung 7's reads: `listWorkflowRuns`, `listWorkflowRunNodes` (each node's and each pass's status, a pass's `item` and `detail`) and `listWorkflowRunSteps`.

**Source to port (logic only):** `origin/poc/workflow-editor-functions:frontend-next/src/features/workflows/` (worktree `.claude/worktrees/try-2407-stats-with-mcp`): `stale.ts` and `stale.test.ts` (`findStaleSteps`, without the call-step branch, which is rung 12's), `use-step-preview.ts` (when a preview is read, and `staleTime: Infinity`), `node-output.tsx` (which card shows, and `SMALL_VALUE_CHARS`), `output-view.tsx` (how a value's fields, ids and a saved network read), `output-pane.tsx` (the reasons a node has no output), and `pass-scrubber.tsx` (picking the newest pass unpins it). The look comes from mockups 12 to 14 and main: `RunStatusDot`, `shortId`, `Badge`, `DataGrid`, `Skeleton`, `shownNumber`, `columnNumber` and `unboundedAsNumber`.

## Global Constraints

- Root and `frontend/CLAUDE.md` apply throughout:
  - Comments default to none.
  - One exported component per file, named for it. Values go in `constants.ts`, and each hook in its own `use-*.ts`.
  - Lingui for every string (`make -C frontend extract`). Use `plural` where a count is said. Numbers through `i18n.number()`.
  - Match a refusal on its problem `type`, and show the server's `detail` as received.
  - Use British English for text no mockup shows.
- Add no npm dependency and no colour token. Status colours come from rung 7's `useWorkflowNodeStatusLabels` dots and `RUN_STATUS_DOT`; out of date is `text-warning-text`.
- **Never pass `select` to `storedWorkflowQueryOptions`** (the head cache rule in `utils.ts`): its `structuralSharing` runs on a `select`'s result. Read the head's form from the query's data.
- The capability rule holds: nothing in this rung shows where `workflow_runs` is unavailable, which the editor already handles.
- Test at a public boundary: `renderWithRouter` + `server.use(<SDK msw handler>)` on the editor's route. Commit pure unit tests only for `run-keys.ts` and `stale.ts`. Never assert a faker value; give every preview handler a fixture. Use bare `// Arrange` / `// Act` / `// Assert`. Poll timing with `vi.useFakeTimers({ shouldAdvanceTime: true })`, as rung 7's tests do.
- Builders run targeted tests only (`pnpm -C frontend exec vitest run <file>`, at most 4 workers, one suite at a time). CI checks the rest.
- Commit prefix `NO-TICKET:`; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. After each commit, `git status --short` is empty and `git log --oneline -1` is that commit.
- Out of 8, with no dead control for any of it: the Runs tab's Earlier runs, the `run` search param, viewing a run and its banner's "of run …" (rung 9); saving a step's output (later, spec Non-goals); call steps (rung 12).
- Constants (`constants.ts`): `SMALL_VALUE_CHARS = 240` (the prototype's), `WORKFLOW_PASSES_SHOWN = 5` (mockup 16), `PREVIEW_ROWS = 10` (the server's cut).

## Decisions taken for this rung (Claude's calls, for the owner to check)

1. **One shown pass for each loop.** The header's circles, the Output tab's and the canvas share it: statuses, cards and the tab all read the pass a loop shows.
   - Picking a pass pins it. Picking the newest unpins it, so the loop follows the newest again (the prototype's rule).
   - The pins are held in memory for the shown run (`useWorkflowPasses`, keyed by run id and loop key), not in the URL, and are dropped when another run is shown.
   - A pin outlives a live run's new passes: picking pass 2 keeps pass 2 while pass 4 starts.
   - Mockup 12 fills pass 3 in the header while the tab shows pass 2. With one shown pass, the build fills 2 in both: a design difference, named in the PR. Its badge "Running · 48s · pass 3" reads the newest pass too; the build's badge reads the shown pass (Decision 10).
   - The alternative is a pass for the tab apart from the canvas. It needs a second store, and the card under the step would then disagree with the tab or the header.
2. **The pass circles** (mockups 12 and 16): "Pass", then a `size-5` round button for each pass, numbered.
   - The border takes the pass's status dot colour from `useWorkflowNodeStatusLabels`: green, amber, red or faint, and dashed for `reused`. The shown pass is filled `bg-brand text-brand-foreground`.
   - The buttons sit in a `fieldset` with the `aria-label` "Passes of <loop id>". Each is `aria-pressed`, and has a `Tooltip` "Pass 2 · Infeasible", with " · <detail>" when the pass has one.
   - In a header they sit after the loop's status dot, as mockup 12 draws them. A loop the run has not reached shows none.
3. **More passes than fit** (mockup 16 shows passes 6 to 10 of 10). At most `WORKFLOW_PASSES_SHOWN` circles show: the five that end at the newest pass, or that hold the shown pass when it is older. A `…` button before them (`ui/dropdown-menu`, `aria-label` "All passes") lists every pass with its status words, to pick any. Mockup 16 draws no way to reach pass 1; the `…` is undrawn.
4. **A for-each's passes** use the same circles, numbered, and the tooltip adds the item: "Pass 2 · 2030 · Succeeded". The prototype labelled them by item in a segmented control, and no mockup draws a for-each. The alternative is the prototype's control, which needs a look of its own.
5. **Which steps read a preview.** A step reads one when its node in the shown pass is `succeeded`, `reused` or `infeasible`, the three a step ends with an output on. A loop, a for-each, a condition, and a step with any other status read none.
   - The read is `getGetWorkflowRunStepPreviewQueryOptions(runId, { step: key })` with `staleTime: Infinity`, since an ended step's output never changes.
   - A 4xx is not retried; anything else keeps the query client's default.
   - The canvas reads one for each drawn step that has an output, since the preview decides whether its card shows. A step in a folded frame is not drawn, so it reads none.
6. **The card under a step** (mockup 12) shows under the pill, inside the rail, when the preview's `value` is set and small (its JSON at most `SMALL_VALUE_CHARS`), or when **Output** opened it.
   - Its header is the step key in mono ("raise-loop/2/solve"), then "Tables · 7 ▾" when the preview has tables.
   - Its body is the value as `WorkflowOutputValue` draws it (Decision 7). A card that **Output** opened on a step with no value shows its header alone.
   - A step whose preview is refused, loading or failed shows no card; the Output tab says why.
   - Load's and Change's outputs are networks, with no value, so they show no card unless opened. Mockup 12 draws a card for Solve alone, which this matches.
7. **A preview's value** (`WorkflowOutputValue`, mockup 12's rows).
   - An object is one row for each field: the name with `_` read as a space ("is feasible", API needs row 39), then the value.
   - A boolean reads "Yes" or "No", and null reads "—", as the mockup's objective does.
   - A number goes through `unboundedAsNumber` and `shownNumber`. A string of 16 or more hex digits is an id, in mono, as the mockup's run id is.
   - An object with `project` and `name` is a saved network: a link "<project> / <name>" to its network page, as the prototype draws Save's output.
   - A list is its items as small chips, and a lone value is one line.
   - When `is_cut`, a faint line follows: "Lists are cut to their first 10 items." Undrawn.
8. **The Tables menu** (mockup 12's "Tables · 7 ▾") is a `ui/dropdown-menu` with an item for each table: "Generator · p" (the name with `.` read as " · "), and its size "8,760 × 12" (`row_count` × columns) in `text-muted-foreground`. Picking one selects the step, opens the Output tab, and opens that table's rows there (Decision 10). The open table is held in `useWorkflowPasses`'s store beside the pins, not in the URL.
9. **Output on the toolbar** (mockup 04): `TableIcon`, `ghost` `size="xs"`, after Run from here.
   - It toggles the card under the step and is `aria-pressed` while the card is open.
   - It is disabled, with the tooltip "No output in this run", when the step has none in the shown pass.
   - It stays while a run is live, unlike Run to and Run from here. A loop's, a for-each's and a condition's toolbars have none, nor does a read-only view.
   - Which cards are open is held per step id in `useWorkflowPasses`'s store, so it survives a change of pass.
10. **The Output tab** (mockups 12 and 16), for the selected node:
    - **Title.** The step's label in bold, then its id in mono ("Solve solve").
    - **Status.** A `Badge` tinted as the dot, holding the dot and rung 7's status words, then " · pass N" when it is in a loop, for the shown pass.
    - **Passes.** One pass row for each loop around it, outer first: "Pass ①②③ showing pass 2". With two loops, each row starts with its loop's id.
    - **Value.** The value, as Decision 7 draws it, with no size cap.
    - **Detail.** The node's `detail`, when set, as a sentence (mockup 16).
    - **Tables.** The heading "Tables", then a `DataGrid` (`compact`, `fitRows`) with the columns Table and Rows. Clicking a row opens, under the list, that table's first rows in a second `DataGrid`, each number column formatted by `columnNumber`. Under it, "First 10 of 8,760 rows", or "8 rows" when it holds them all. Mockup 12 draws the list; the open table is undrawn, and borrows the list's look.
11. **When the Output tab has no output to show.** Each case is drawn as mockup 14's Output card: a header "<Label> · run <shortId>", then one sentence. Each sentence is the client's own:
    - No node selected: rung 7's "Select a step to see what it gave in the run." stays.
    - The workflow has no run, or is a new workflow: "This workflow has not run yet.", with **Save and run** (rung 7's `WorkflowRunActions` start). This borrows mockup 15's empty Runs tab.
    - `not_started` or `running` in a live run: "<Label> has not finished, so it has no output to show yet." Mockup 14 draws this sentence under 409; Decision 12 says why it moves here.
    - `not_started` in an ended run: "Run <shortId> ended before <Label>."
    - `skipped`: "<Label> was skipped: the run took the other branch."
    - `failed`: "<Label> failed, so it has no output." The node's `detail` follows.
    - `cancelled`: "Run <shortId> was cancelled before <Label> ended."
    - A condition: "A condition gives no output."
    - A loop or for-each: its title, status and pass rows, then "Select a step inside <id> to see its output." (API needs row 38).
    - Loading: mockup 14's three skeleton lines.
    - An earlier version (rung 6's view): "An earlier version shows no run." Undrawn.
12. **Refusals, told apart by `type`, each with the server's `detail` in mockup 14's refused card.** This corrects the spec and mockup 14:
    - The server answers 404 `step-preview-not-found`, 409 `workflow-run-unreadable`, 410 `step-output-expired`, and 422 `validation-failed`.
    - Mockup 14 reads 409 as "not finished" and 422 as "a value with no preview". The server answers neither: a step that has not finished is told by its status before any read (Decision 11), and every output has a preview.
    - So the tab draws the 410 as mockup 14 does, and every other refusal in the same card with its own `detail`. API needs row 8 is corrected to say so.
    - Any other failure, a 5xx or no answer, reads "Could not load the output." with **Try again**, borrowing mockup 08's failed Code tab.
13. **Out of date** (rung 7's Decision 18; the prototype's `stale.ts`).
    - The draft is compared with the form of the version the run ran. That is the stored head's form when `workflow_version_id` is the head's `version_id`, else `getWorkflow(project, name, { version })`.
    - A step is out of date when it, or a node the run ran before it, differs, or a node above it was removed. The first such edit is named.
    - Nothing is marked while that form is unread, when the read fails, or when the run has no `workflow_version_id`.
    - **On the card:** `opacity-75`, and "before your edit to <id>" in `text-warning-text` after the key.
    - **In the tab:** the badge reads "Before your edit to <id>" in `text-warning-text`. Under it is a box with "Out of date", "Shown as it was. Run to here to see the new one." and **Run to here**, which starts through `useStartWorkflowRun({ upTo: key })` and is hidden while a run is live.
    - Statuses on the canvas are drawn as rung 7 draws them. No mockup draws out of date; the PR shows it beside mockup 12's card.
14. **While a run is live**, a step's card and tab content appear on the poll that sees it end, since its status then enables the read. An unpinned loop moves to its newest pass as it starts, so the card under a step in it shows nothing until that pass's step ends. The Output tab is not opened for the user. Rung 7's live follow already selects the running step, so an open Output tab follows it.
15. **No outputs in a read-only view.** Rung 6's view of an earlier version draws no card, circles or Output tab content (`drawsStatuses` false), as rung 7 draws no status there. Rung 9 turns them on for a viewed run.
16. **The journey.** Rung 7's run journey is extended to see Solve's output, since this rung completes "run, then read what it gave".

## Review Focus

1. **A picked pass while a live run adds passes.** Pass 2 stays shown, on the header, the canvas and the tab, while passes 3 and 4 start. Picking the newest follows the newest again. Task 2: `keeps a picked pass while the run adds passes`.
2. **A draft that removed a step above an output.** Every output below the removed step is out of date, naming the removed step, and the card of a step the draft lacks is not drawn. Task 1: `marks every step below a removed node`; Task 3: `marks an output out of date after an edit above it`.
3. **A run whose outputs have expired.** Every step's preview answers 410. The cards vanish, and the tab shows the server's detail for whichever step is selected. Nothing retries. Task 4: `shows the server's detail when the run's outputs have expired`.
4. **The run's version cannot be read.** Its read fails, or it was never stored. No output is marked out of date, and the outputs still show. Task 3: `marks nothing when the run's version cannot be read`.
5. **Another run is shown.** A newer run starts while pass 2 is picked. The pin is dropped, and the new run's loop shows its own newest pass, not a pass 2 it may not have. Task 2: `forgets picked passes when another run is shown`.

---

### Task 1: Picked passes and out-of-date steps, as pure logic

**Files:**
- Create: `features/workflows/stale.ts`, `stale.test.ts`, `use-workflow-passes.ts`.
- Modify: `features/workflows/run-keys.ts`, `run-keys.test.ts`, `use-workflow-node-run.ts`, `constants.ts`.

**Interfaces:**
- `type PickedPasses = Readonly<Record<string, number>>`, keyed by loop key (`raise-loop`, or `years/2/inner` inside another loop).
- `nodePlaceOf(form, nodes, id, picked?: PickedPasses)` and `stepKeyOf(form, nodes, id, picked?)`. A loop shows its picked pass when the run has it, else its newest, else 1.
- `listLoopPasses(nodes: WorkflowRunNodes | undefined, loopKey: string): WorkflowRunPass[]`, in pass order.
- `findStaleSteps(draft: WorkflowForm, ran: WorkflowForm): Map<string, string>`, mapping each out-of-date step id to the id of the first edit at or above it.
- `useWorkflowPasses` (zustand): `{ runId: string | undefined; picked: PickedPasses; openOutputs: Record<string, boolean>; openTable: { id: string; table: string } | undefined; pick(runId: string, loopKey: string, pass: number, newest: number): void; showRun(runId: string | undefined): void; toggleOutput(id: string): void; openTableOf(id: string, table: string): void }`. `pick` with `pass === newest` deletes the pin. `showRun` drops the pins and the open table when the id changes.
- `useWorkflowNodeRun(id)` passes the store's `picked` for the context's shown run.

- [ ] Step 1: Tests:
  - `run-keys.test.ts`:
    - `keys a step in a loop by the picked pass`. Passes 1 to 3, with `{ "raise-loop": 2 }` → `raise-loop/2/solve`, `[2]`.
    - `keys a step by the newest pass when the picked one is absent`. `{ "raise-loop": 7 }` with 3 passes → `raise-loop/3/solve`.
    - `lists a loop's passes in order`.
  - `stale.test.ts`, ported from the prototype's tests less the call-step cases:
    - `marks nothing when the draft is the run's form`.
    - `marks an edited step and every node after it, naming the edit`.
    - `marks every step below a removed node` (remove `load`: `solve` → `load`).
    - `marks an added step and every node after it`.
    - `marks a loop's steps when its finished-when test changes, but not when a step inside it alone changes`.
- [ ] Step 2: Run `pnpm -C frontend exec vitest run src/features/workflows/run-keys.test.ts src/features/workflows/stale.test.ts`, and see them fail.
- [ ] Step 3: Implement Decision 1's store and the picked pass in `nodePlaceOf`. Port `findStaleSteps`.
- [ ] Step 4: Run both, and `workflow-run-statuses.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Pick a loop's shown pass, and find the steps a draft has put out of date`.

### Task 2: Pass circles in a loop's header

**Files:**
- Create: `features/workflows/workflow-pass-circles.tsx`.
- Modify: `workflow-frame-header.tsx` (after `WorkflowNodeStatus`), `workflow-editor-frame.tsx` (`showRun` on the shown run's id).
- Test: `features/workflows/workflow-pass-circles.test.tsx`. Add `runPasses(loopKey, statuses, items?)` to `test/workflows.ts` if `runNodes` does not already build passes.

**Interfaces:** `WorkflowPassCircles({ loopId }: { loopId: string })`. It reads `useWorkflowRunContext()` and `useWorkflowPasses`, and draws nothing when the run has no pass of that loop.

- [ ] Step 1: Tests, with stored `raise-gas` and an ended run whose `raise-loop` has three passes: 1 and 2 `infeasible`, 3 `succeeded`.
  - `draws a circle for each pass, the newest shown` (the header's fieldset "Passes of raise-loop": three buttons, 3 pressed).
  - `shows a picked pass on the canvas` (click 2: 2 pressed; Solve's dot tooltip reads pass 2's status, "Infeasible").
  - `follows the newest again when it is picked` (click 2, then 3: the store holds no pin).
  - `keeps a picked pass while the run adds passes` (live, fake timers: pick 2; the poll adds pass 4 running; 2 stays pressed and Solve reads pass 2).
  - `forgets picked passes when another run is shown` (pick 2; a new run is listed first with one pass: its circle 1 is pressed).
  - `shows the five newest passes, and every pass from …` (10 passes: circles 6–10. "All passes" lists 1–10, and picking 1 shows circles 1–5 with 1 pressed).
  - `adds the item to a for-each pass's tooltip` ("Pass 2 · 2030 · Succeeded").
  - `draws no circles for a loop the run has not reached, nor in an earlier version`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement Decisions 2 to 4.
- [ ] Step 4: Run it, then `workflow-run-statuses.test.tsx` and `workflow-frame-header.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Show a workflow loop's passes, and pick one`.

### Task 3: The preview, the card under a step, the Tables menu, Output on the toolbar, and out of date

**Files:**
- Create: `features/workflows/use-workflow-step-preview.ts`, `workflow-output-value.tsx`, `workflow-step-output.tsx`, `workflow-output-tables-menu.tsx`, `use-workflow-stale-steps.ts`.
- Modify: `run-keys.ts` (`hasOutput`), `constants.ts`, `test/workflows.ts` (`stepPreview(key, overrides)`, and `SOLVE_PREVIEW`: `value: { is_feasible: false, objective: null, run_id: "8c1d04b2e1aa4c1f9e0b7d3a5c6f2e10" }`, with tables `Generator.p` (8,760 × 12), `Bus.marginal_price` (8,760 × 4) and `Line.p0` (8,760 × 6), each with ten rows), `workflow-block.tsx` (the card after a step's pill), `workflow-node-toolbar.tsx` (Output, Decision 9), `workflow-run-provider.tsx` / `use-workflow-run-context.ts` (carry `stale: ReadonlyMap<string, string>`), `workflow-editor-frame.tsx` (compute it).
- Test: `features/workflows/workflow-step-output.test.tsx`.

**Interfaces:**
- `hasOutput(status: NodeStatus | undefined): boolean`, in `run-keys.ts` (Decision 5).
- `useWorkflowStepPreview(id: string): { key: string; node: WorkflowRunNode | undefined; runId: string; query: UseQueryResult<StepPreview, ErrorType<Error>> } | undefined`. Undefined where `useWorkflowNodeRun` is, or for a condition. The query is enabled only when `hasOutput(node?.status)` holds.
- `WorkflowOutputValue({ value, isCut }: { value: unknown; isCut: boolean })`: Decision 7.
- `useWorkflowStaleSteps(project: string, name: string, form: WorkflowForm | null, run: WorkflowRun | undefined): ReadonlyMap<string, string>`. It reads the head through `storedWorkflowQueryOptions` (no `select`) or the version through `getGetWorkflowQueryOptions(project, name, { version })`.
- `WorkflowStepOutput({ id }: { id: string })`.
- `WorkflowOutputTablesMenu({ id, preview }: { id: string; preview: StepPreview })`.

- [ ] Step 1: Tests (stored `raise-gas` v7; an ended run of v7, Solve `infeasible` in passes 1–3, Load and Change `succeeded`; `SOLVE_PREVIEW` for `raise-loop/3/solve`, and a network preview with no value for `load`):
  - `shows a step's small output under it` (under Solve: "raise-loop/3/solve", "is feasible" "No", "objective" "—", the id in mono; no card under Load).
  - `reads no preview of a step with no output` (a `failed` step and a `not_started` one: no request).
  - `opens a card with Output, and closes it again` (hover Load: Output is enabled, and its card shows "Tables · 3"; again: gone).
  - `disables Output for a step with no output in the shown pass` (tooltip "No output in this run").
  - `lists the tables in the card's menu, and opens one in the Output tab` ("Generator · p" with "8,760 × 12"; picking it: `?tab=output&step=solve`, and the store's `openTable` names it; Task 4 draws its rows).
  - `shows the output of the picked pass` (pick pass 2: the card's key reads `raise-loop/2/solve`, and a request for that key is sent).
  - `shows the output of a reused step` (a `reused` Load: its card opens with Output).
  - `marks an output out of date after an edit above it` (edit Load's value: Solve's card is faded and reads "before your edit to load").
  - `compares with the version the run ran` (the run ran v6, the head is v7: `getWorkflow` with `version` is read; a step changed between them is out of date).
  - `marks nothing when the run's version cannot be read` (that read answers 404: no mark; the card still shows).
  - `shows no card while the preview is refused` (410: no card).
  - `draws no card in an earlier version`.
- [ ] Step 2: Run `pnpm -C frontend exec vitest run src/features/workflows/workflow-step-output.test.tsx`, and see them fail.
- [ ] Step 3: Implement Decisions 5, 6, 7, 8, 9, 13 (the card) and 15, porting `use-step-preview.ts` and `output-view.tsx`'s value rules.
- [ ] Step 4: Run it, then `workflow-node-toolbar.test.tsx`, `workflow-canvas.test.tsx` and `workflow-run-statuses.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Show a workflow step's output under it, and mark it out of date after an edit`.

### Task 4: The Output tab

**Files:**
- Create: `features/workflows/workflow-output-pane.tsx`, `workflow-output-tables.tsx`, `workflow-output-notice.tsx` (mockup 14's card: a title and a body).
- Modify: `workflow-dock.tsx` (an `output` slot in place of the fixed sentence), `workflow-editor-frame.tsx` (hand it `WorkflowOutputPane`).
- Test: `features/workflows/workflow-output-pane.test.tsx`.

**Interfaces:**
- `WorkflowOutputPane({ selected, isReadOnly }: { selected: string | undefined; isReadOnly: boolean })`.
- `WorkflowOutputTables({ id, preview }: { id: string; preview: StepPreview })`.
- `WorkflowOutputNotice({ title, children }: { title: ReactNode; children: ReactNode })`.
- `WorkflowDock` gains `output: ReactNode`.

- [ ] Step 1: Tests (`?tab=output&step=solve`, the run and fixtures of Task 3):
  - `shows the selected step's output in full`. "Solve", "solve", the badge "Infeasible · pass 3", the row "Pass" with 3 pressed and "showing pass 3", the values, then the Tables grid with three rows: "Generator · p" and "8,760 × 12".
  - `shows the node's detail under its values` ("HiGHS found no solution that meets every constraint.").
  - `opens a table's first rows` (click "Generator · p": a grid of its columns, and "First 10 of 8,760 rows").
  - `opens the table the card's menu picked` (pick "Bus · marginal_price" from Solve's card: the tab shows its rows).
  - `picks a pass from the tab, and the canvas follows` (click 2 in the tab: the badge reads "· pass 2", and the header's 2 is pressed).
  - `shows skeletons while the preview loads` (held response).
  - `says why a step has no output`. Each case of Decision 11 gives its sentence, under "Solve · run <shortId>": live and not started, running, ended and not started, skipped, failed with its detail, and cancelled.
  - `offers Save and run when the workflow has not run` (no runs: the sentence and Save and run, which starts a run).
  - `says a condition gives no output, and a loop names its steps` (`?step=raise-loop`: its badge and passes, then "Select a step inside raise-loop to see its output."; no preview request).
  - `shows the server's detail on each refusal`. A 404 `step-preview-not-found`, a 409 `workflow-run-unreadable` and a 422 `validation-failed`, each with its own `detail`.
  - `shows the server's detail when the run's outputs have expired` (410 `step-output-expired` for every key: the selected step shows the `detail`, and one request is sent per key).
  - `offers Try again when the preview could not be read` (500, then 200: "Could not load the output.", then Try again shows it).
  - `marks the output out of date, and runs to it` (edit Load: "Before your edit to load", "Out of date", and Run to here sends `up_to: "raise-loop/3/solve"`).
  - `says an earlier version shows no run` (`?version=<v6 id>`).
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement Decisions 10, 11, 12 and 13 (the tab), porting `output-pane.tsx`'s reasons.
- [ ] Step 4: Run it, then `workflow-step-output.test.tsx` and `routes/_shell/projects/$project/workflows/-$workflow.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Show a workflow step's output in full in the dock's Output tab`.

### Task 5: The journey, the spec, catalogues, screenshots and the PR

- [ ] Step 1: Extend rung 7's `runs a workflow and sees each step end` in `frontend/e2e/workflows.spec.ts`, or add `runs a workflow and reads what Solve gave` beside it:
  - Act: once the run ends, select Solve and open the Output tab.
  - Assert: Solve's card shows "is feasible" with "Yes". The tab lists a table whose name starts "Generator", and opening it shows "rows".

  Run only `pnpm -C frontend exec playwright test e2e/workflows.spec.ts -g "runs a workflow"` (after `make -C frontend build`).
- [ ] Step 2: The spec copy on this branch: API needs row 8 as corrected, and rows 38 and 39, exactly as the epic branch's spec has them. Run `make -C frontend extract`. Commit the e2e test, the spec and the catalogues with `NO-TICKET: Add the outputs to the run journey, and extract the output messages`.
- [ ] Step 3: Screenshots at 1440×900, light and dark, design beside build:

  | Mockup | State | Build capture |
  |---|---|---|
  | 12, 13 | A live run: the loop on pass 3 with pass 2 picked, Solve's card, the Output tab | Decision 1's difference named in the caption |
  | 14 | Output tab loading; refused 410; a 409 and a 404 refusal with their own `detail` | Decision 12's correction named |
  | 14 | "Solve has not finished, so it has no output to show yet." | Decision 11 |
  | 04 | The hover toolbar with Output, pressed | — |
  | 16 | The header's five circles of ten passes | rung 8's editing view, not the run view |

  Then the **undrawn states**, each beside the screen whose pattern it borrows and captioned with its Decision:
  - the `…` list of every pass (3, beside mockup 16)
  - a for-each's tooltip (4, beside mockup 12)
  - a table's first rows (10, beside mockup 12's Tables list)
  - "This workflow has not run yet." (11, beside mockup 15's empty Runs tab)
  - "Could not load the output." (12, beside mockup 08's failed Code tab)
  - the card and the tab out of date (13, beside mockup 12)
  - the cut-list line (7, beside mockup 12's card)

  Run the backend with `HOME=<scratch> backend/.venv/bin/tz-ps-http --root <worktree>/.context/tz_ps_conductor`, where `<scratch>/tz-ps-conductor/config.json` holds `{"http_server": {"host": "127.0.0.1", "port": <api port>}}`. Run Vite with `VITE_API_PROXY_TARGET=http://127.0.0.1:<api port> pnpm exec vite dev --host 127.0.0.1 --port <port>` in `frontend/`. Before capturing, set `localStorage["conductor.welcome-seen"] = "true"` and reload. A real run gives real previews. Draw the live and refused states with `page.route` on `**/workflow-runs/*/nodes` and `**/workflow-runs/*/preview*`. Reuse the capture scripts (`shoot-4c.cjs`, `render-mockups.mjs`) in `/private/tmp/claude-501/-Users-jamesdunkerley-repos-tz-ps-conductor/24b66f6c-34be-4e4d-a668-53f9a9c3079b/scratchpad`. Commit the PNGs to `pr-assets` under `pr-<n>/` and embed them in the PR description.
- [ ] Step 4: Push. Open a draft PR against 7's branch, titled `NO-TICKET: Workflow editor rung 8: outputs`. Its body lists:
  - Decisions 1–16, for the owner to check, calling out the three that depart from the spec's or the mockups' letter:
    - one shown pass for the header and the tab (1)
    - the preview's refusals as the server gives them, not as mockup 14 names them (12)
    - the "not finished" sentence moved to the client (11)
  - The undrawn states of Step 3.
  - API needs row 8, corrected, and rows 38 and 39.
  - That no backend change was needed.

  CI runs `make -C frontend check`.
- [ ] Step 5: `git status --short` is empty, and `git log --oneline -1` is the last commit.
