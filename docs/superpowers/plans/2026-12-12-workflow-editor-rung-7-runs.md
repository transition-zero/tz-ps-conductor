# Workflow editor, rung 7: start and cancel a run — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** **Run ▾** on the bar saves the draft and starts a run of the workflow, to a selected step, from a selected step of the run on the canvas, or with other inputs through a values dialog. The hover toolbar offers **Run to here** and **Run from here**. While the run is live, Run gives way to its status and **Cancel run**, each step shows its status dot, and the canvas follows the running step. A refused start is told apart by its problem `type`. Outputs are rung 8; the Runs tab's list and viewing a run are rung 9.

**Architecture:** A pure `run-keys.ts` builds a node's step key and finds its entry in a run's `nodes`, ported from the prototype's `statuses.ts`. `useWorkflowRuns` reads the workflow's newest runs, the shown run (the newest), and its `nodes` and `steps`, polled while it is live. A `WorkflowRunProvider` hands them to the canvas, so a pill or frame header reads its status with `useWorkflowNodeRun(id)`. `useStartWorkflowRun` is the one place a run starts: it saves first through 4c's save, then posts `createWorkflowRun` with `If-Match` and an `Idempotency-Key`, and sorts refusals by `type`. The bar's `WorkflowRunButton`, the node toolbar, the Runs tab and the shortcuts all call it. `WorkflowCancelRunDialog` follows main's `CancelSolve`.

**Tech Stack:** React, TanStack Router + Query + Form, zustand, Lingui, Tailwind, `ui/dropdown-menu`, `ui/dialog`, `ui/tooltip`, `ui/select`, `ui/input`, `ui/switch`, `features/forms`, `ui/toast`, vitest + testing-library + MSW, Playwright, generated `@tz-ps-conductor/sdk`.

**Spec:** `docs/specs/2026-12-11-workflow-editor-design.md`. This plan covers:
- Proposed: Run ▾, One live run, Live follow, Node statuses, Step actions (the run actions), and the run actions at the top of Dock: Runs.
- Proposed: Someone saved a newer version (the 412 on run).
- States to draw, Run: the values dialog; starting; live with follow; cancel requested; each finished status; a refused start. Runs tab: empty.
- Rungs item 7.
- API needs row 36, which this plan adds.
- Mockups 11 (Run ▾ and the values dialog), 12 and 13 (a live run), 14 (step statuses, cancel requested, refused starts, starting), 04 (the hover toolbar's run actions) and 15 (the Runs tab's actions, its empty state, the refused start).

**Base:** rung 6, branch `feature/no-ticket-workflow-editor-rung-6-history` (worktree `.claude/worktrees/wf-rung-6`, head 46ea6151f). Create `feature/no-ticket-workflow-editor-rung-7-runs` from its head in a new worktree `.claude/worktrees/wf-rung-7`. Install it as the root `CLAUDE.md` says for a worktree. Open the PR against 6's branch. When 6's branch moves, merge it in; never rebase. Never use `git stash`.

**Backend:** none. Main serves everything this rung reads and writes:
- `POST /projects/{p}/workflows/{name}/runs` (`createWorkflowRun`) with `WorkflowRunCreate` (`values`, `up_to`, `from_run_id`, `from_step_key`), `If-Match` and `Idempotency-Key`. It answers 202 with the `WorkflowRun`; 409 `workflow-run-in-progress`, `idempotency-conflict` or `earlier-run-not-ended`; 412 `precondition-failed`; 422 `invalid-workflow-values` (an `errors` entry at `body.values.<name>` for each), `step-not-available`, `step-key-not-found`, `earlier-run-of-another-workflow`, `earlier-run-not-stored`, `earlier-output-not-found` or `validation-failed`; 404 `workflow-not-found` or `workflow-run-not-found`.
- `GET /projects/{p}/workflow-runs?workflow=<name>` (`listWorkflowRuns`), newest first.
- `GET /workflow-runs/{id}/nodes` (`listWorkflowRunNodes`): the run's status, each node's status per pass, and each pass. A condition has no key; a step in a loop has the pass in its key, as `raise-loop/2/solve`.
- `GET /workflow-runs/{id}/steps` (`listWorkflowRunSteps`): each started step's `started_at`, `finished_at`, `detail` and `reused_from_run_id`.
- `POST /workflow-runs/{id}/cancel` (`cancelWorkflowRun`): 202 with the run, `is_cancel_requested` true until it stops.

**Source to port (logic only):** `origin/poc/workflow-editor-functions:frontend-next/src/features/workflows/` (worktree `.claude/worktrees/try-2407-stats-with-mcp`): `statuses.ts` (`isRunLive`, `enterPass`, `buildStepKey`, `findRunNode`, `listLoopPasses`, `choosePass`), `use-followed-step.ts` (`readFollowedStep`), `use-shown-run.ts` (the shown run and its polls), `use-run-actions.ts` (the start body and the 409 toast), and `run-values-dialog.tsx` (the values' conversion). Port none of: `stale.ts` (Decision 18), pass circles and outputs (rung 8), `runs-pane.tsx`'s list (rung 9), `enterCall` (rung 12). The look comes from main: `RunControls`, `CancelSolve`, `RunStatusDot`, `RunStatusLabelElapsed` and `shortId` in `features/runs/`.

## Global Constraints

- Root and `frontend/CLAUDE.md` apply throughout:
  - Comments default to none.
  - One exported component per file, named for it. Values go in `constants.ts`, and each hook in its own `use-*.ts`.
  - Lingui for every string (`make -C frontend extract`). Use `plural` where a count is said.
  - TanStack Form for the values dialog.
  - Match a refusal on its problem `type`, and show the server's `detail` as received.
  - Use British English for text no mockup shows.
- Add no npm dependency and no colour token. Status colours are `RUN_STATUS_DOT`'s and `bg-warning`, `bg-success`, `border-success`, `border-foreground-faint`.
- The capability rule holds: nothing in this rung shows where `workflow_runs` is unavailable, which the editor already handles.
- Test at a public boundary: `renderWithRouter` + `server.use(<SDK msw handler>)` on the editor's route. Commit pure unit tests only for `run-keys.ts`. Never assert a faker value. Use bare `// Arrange` / `// Act` / `// Assert`. Poll timing is driven with `vi.useFakeTimers({ shouldAdvanceTime: true })`, as main's run tests do.
- Builders run targeted tests only (`pnpm -C frontend exec vitest run <file>`, at most 4 workers, one suite at a time). CI checks the rest.
- Commit prefix `NO-TICKET:`; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. After each commit, `git status --short` is empty and `git log --oneline -1` is that commit.
- Out of 7, with no dead control for any of it: the Output button, outputs under steps, the Output tab and the pass circles (rung 8); the Runs tab's Earlier runs, viewing a run, the `run` search param and running from a viewed run (rung 9); the bar's ⋯ (rung 10); call steps (rung 12).
- Constants (`constants.ts`): `WORKFLOW_RUN_POLL_MS = 1_000` (the prototype's `POLL_MS`, Decision 6), `WORKFLOW_RUNS_LISTED = 10` (main's `RECENT_RUNS`).

## Decisions taken for this rung (Claude's calls, for the owner to check)

1. **The run the canvas shows** is the workflow's newest run, live or ended, from `listWorkflowRuns(project, { workflow: name, limit: WORKFLOW_RUNS_LISTED })`. Its statuses are drawn over the draft, matched by step id. A node the run lacks shows no status; a run node the draft lacks is ignored. Nothing is read for a new workflow before its first save. Rung 9 replaces "newest" with the run the `run` search param names.
2. **A node's step key and pass** (the prototype's rule; the server's `_stop_keys.py`). A node's key is the key of each loop or for-each around it with that loop's shown pass, then its id: `raise-loop/3/solve`. A condition adds nothing and has no key of its own. The shown pass is the newest pass the shown run has for that loop, or pass 1 when it has none. Rung 8's pass circles change the shown pass.
3. **Run targets.** Steps, loops and for-each frames are targets of Run to and Run from. A condition is not, since the server keeps no row for it. Its toolbar has no run actions, and its menu items read as for no selection.
4. **Run ▾** (mockups 04, 11 and 14) replaces nothing; it sits right of **Save version**.
   - A split button: the primary part reads **Run** with `PlayIcon` and does Save and run. The chevron part has the `aria-label` "More ways to run".
   - The menu (`ui/dropdown-menu`, `align="end"`, `w-80`), as mockup 11 draws it:
     - "Save and run", with ⌘↵ (Ctrl+Enter off a Mac).
     - "Run to <key>", with ⇧↵.
     - "Run from <key>", with "reuses run <shortId> above it" at the end in `text-muted-foreground`.
     - A separator, then "Run with other inputs…".
   - `<key>` is the selected node's step key (Decision 2), as mockup 15's "Run to raise-loop/5/solve". With no target selected the items read "Run to the selected step" and "Run from the selected step", disabled.
   - Run from is disabled while the shown run is undefined or live. It is not refused on the client otherwise: the server answers `earlier-output-not-found` when the run holds no output it needs.
   - **Starting** (mockup 14): from the click until the start answers, through the save, the split button reads "Starting…" and both parts are disabled.
   - Run is disabled while a save of this workflow is in flight (`saveMutationKey`). It is not disabled for a refusal of the check: as Save is (4c), it saves, and a refused save shows 4c's refusal and starts nothing.
   - There is no Run in the read-only view of an old version (rung 6).
5. **Saving first.** When the draft is a new workflow or holds edits, the start runs 4c's save, and starts only once it succeeds, under `If-Match` of the version it saved. Otherwise it starts under `If-Match` of the stored `version_id`. `useSaveWorkflow` gains `saveAsync(): Promise<StoredWorkflow | undefined>`, which resolves undefined when the save was refused (4c's toasts and placed refusals stay as they are).
6. **Polls.** The runs list is polled at `RUN_POLL_MS` (main's 5 s) while it holds a live run. The shown run's `nodes` and `steps` are polled at `WORKFLOW_RUN_POLL_MS`, 1 s as in the prototype, while `nodes.status` is live: a workflow step often lasts seconds, and 5 s would skip them. Neither poll uses `If-None-Match`, since the SDK has no 304 path. When `nodes.status` turns ended, the runs list and `getListWorkflowsQueryKey(project)` (the project page's Last run) are invalidated.
7. **A node's status** (mockup 14). Main's `RunStatusDot` gains `variant?: "solid" | "hollow"`; a hollow dot is `border-2` in the status's colour on no fill. A `useWorkflowNodeStatusLabels()` beside rung 3's `useWorkflowRunStatusLabels` gives each `NodeStatus` its word and dot, reusing main's words for the shared ones:

   | `NodeStatus` | Dot | Words |
   |---|---|---|
   | `not_started`, run live | `queued` | Queued |
   | `not_started`, run ended | faint, as main's "Not run" | Not run |
   | `running` | `running` | Running · <elapsed> |
   | `succeeded` | `succeeded` | Succeeded · <elapsed> |
   | `reused` | `succeeded`, hollow | Reused from run <shortId> |
   | `failed` | `failed` | Failed · <detail> |
   | `infeasible` | `bg-warning` | Infeasible, then · <detail> when set |
   | `not_converged` | `bg-warning` | Not converged |
   | `stopped` | `bg-warning` | Stopped |
   | `cancelled` | `cancelled` | Cancelled |
   | `skipped` | faint, hollow | Skipped |

   - The elapsed time and the source run come from the `steps` entry of the node's key (API needs row 36); while `running` it ticks with `RunStatusLabelElapsed`.
   - **Stopped is amber everywhere.** Mockups 14 and 15 draw it so, and rung 3's `useWorkflowRunStatusLabels` gave the run's `stopped` the grey `cancelled` dot. It changes to `bg-warning`, so the project page and the editor agree.
   - "Not run" is main's word for a network never solved. Mockup 14 draws no state for a node an ended run never reached.
8. **Where a status shows** (mockups 12 and 13).
   - On a step pill: the dot after its id. On a loop or for-each: the dot after the id in its header. A condition shows the dot of its entry, as the server marks it `succeeded` when the run went through it.
   - The dot is wrapped in a `Tooltip` holding the words, and the node's `aria-label` gains ", <words>".
   - While the run is live, a `not_started` pill or header is drawn at `opacity-60`, as mockup 12's Save is.
   - A `running` node has `border-warning ring-3 ring-warning/20`, which takes the place of the selection ring while it runs.
   - Mockup 13 colours the rail amber as far as the run has reached; mockup 12 does not. The rail is left as it is.
   - No status is drawn over an old version in rung 6's read-only view.
9. **The bar while a run is live** (mockups 12, 13 and 14; Proposed "One live run").
   - The Run ▾ split button gives way to the run's status, then **Cancel run** (`outline`).
   - The status is a dot and its words, "Queued" or "Running · 1m 12s", in a `role="status"` span. Once the cancel is requested it reads "Cancelling · 1m 20s", and Cancel run is disabled (mockup 14).
   - **Save version stays when the draft holds edits.** The spec says Save gives way too, but the run keeps the version it started with, so a save is harmless, and hiding it strands the edits until the run ends. Mockup 12 draws only a saved draft. If the owner prefers the spec's wording, Save version is hidden while live instead.
   - Once the run ends, the bar shows no status, as mockups 04 and 11 show none. Its statuses stay on the canvas.
   - In rung 6's read-only view the live status and Cancel run still show, since they are about the workflow, not the view.
10. **Cancel run** confirms first, on `CancelSolve`'s pattern; mockup 14 draws no dialog.
    - `WorkflowCancelRunDialog`, held in the bar's local state, has the title "Cancel run", a row "<name> · v<n>" with the run's status words, then **Cancel run** (`destructive`, `me-auto`) and **Keep running**, which has the first focus.
    - Cancel run sends `cancelWorkflowRun(id)`, then invalidates the runs list and refetches `nodes`.
    - The dialog closes when the run is read as ended, whether or not the cancel was sent.
    - A refused cancel shows the toast "Could not cancel the run", with the server's `detail`, or "Try again." when there is none.
11. **When a watched run ends.** A run this editor saw live shows a toast once it ends, as main's solves do (`claimAnnouncement`, keyed by run id): the title "<name>: <run status word>", for example "raise-gas: Failed", and the description `run.note` when it is set. `note` is the only place a run that failed before any step says why. Undrawn.
12. **Refused starts, told apart by `type`** (mockups 14 and 15):
    - `/problems/workflow-run-in-progress`: the toast "A run of this workflow is in progress", with "Wait for it to end, or cancel it, and run again." The runs list is refetched, so the bar shows the live run.
    - `/problems/precondition-failed`: 4c's newer-version banner, by the same re-read and `setNewer` as a stale save. The 412 handling moves out of `use-save-workflow.ts` into `use-raise-newer-version.ts`, which both call.
    - `/problems/invalid-workflow-values`: the values dialog opens, or stays open, with each `errors` entry at `body.values.<name>` on its field.
    - Any other refusal, `earlier-run-not-ended` among them: the toast "Could not start the run", with the server's `detail`.
    - When the version was saved first and the start is refused, the toast's description begins "The version was saved, but the run was not started.", as main's solve says.
13. **An unanswered start** (main's `solve-form` rule). Each start has an `Idempotency-Key` from `crypto.randomUUID()`.
    - A 4xx answer, or a 202, retires the key.
    - No answer, or a 5xx, keeps it for the next start with the same body on the same version, so a retry answers the first run rather than starting a second. The runs list is refetched, and the toast reads "Could not start the run" with "The server did not answer. Try again."
14. **The values dialog** (mockup 11), `WorkflowRunValuesDialog`, on TanStack Form.
    - It opens for "Run with other inputs…", and for any start, Run from aside, when an input has no default. A Run from takes what the earlier run gave, so it never asks.
    - The title is "Run <name>". It lists every input, labelled by its name, each starting at its default.
    - The controls by type: NetworkRef, a `Select` of the project's networks, reading "<project> / <name>"; `bool`, a `Switch`; `int` and `float`, an `Input` with `inputMode="decimal"`; `str` and an Enum, an `Input` (API needs row 24).
    - On submit, each empty field with no default is refused: "Enter a number." (`float`), "Enter a whole number." (`int`), "Choose a network." or "Enter a value.". A typed number that does not parse is refused the same way.
    - The values hold for this run only; the inputs' defaults are not changed.
    - The buttons are **Cancel** and "Save and run" when Decision 5 saves first, else "Run".
    - The dialog keeps the request it opened for, so a Run to that asks still runs to its step.
15. **Shortcuts.** ⌘↵ / Ctrl+Enter is Save and run anywhere in the editor, except inside a dialog or a popover, or while starting or live. ⇧↵ is Run to on the focused node only (5a's rule, `event.target === event.currentTarget`), so Shift+Enter in a field stays text.
16. **The hover toolbar** (mockup 04) gains **Run to here** (`PlayIcon`) and **Run from here** (`ArrowRightToLineIcon`), both `ghost` `size="xs"`, before ⋯. Run from here is disabled as in Decision 4. Both are hidden while a run is live and in a read-only view. A condition's toolbar has neither (Decision 3).
17. **The Runs tab** (mockup 15).
    - With no runs: "No runs yet" and a **Save and run** button.
    - With runs: the four run actions in a bordered list, as the menu holds them (one `WorkflowRunActions` drawing both). They are disabled while a run is live.
    - Earlier runs, below them, come in rung 9. This rung draws nothing there.
18. **What is not in 7.** Marking a step's output out of date after an edit (the prototype's `stale.ts`) goes with the outputs in rung 8, since only an output can be out of date. The activity tray lists solves only; workflow runs stay out of it.
19. **Live follow** (spec "Live follow"; mockup 12).
    - While the shown run is live, the step it runs is selected through `useWorkflowReveal`, which unfolds the frames around it and scrolls to it. When no step runs, the last that gave an output is selected (the prototype's `readFollowedStep`).
    - Following stops once the user selects another node, which is a `step` the follow did not set. It starts again with the next run the editor sees go live.
    - Follow replaces the URL (`replace: true`), so it adds no history entries.
    - Follow selects a condition's step by its node id, as Decision 2 keys it.
20. **A workflow the server cannot read** (4a) still offers Save and run and Run with other inputs, since its stored code may run. It has no Run to or Run from, since no node is drawn.
21. **The run journey** is added to Playwright here: starting a run and seeing it end is the part this rung completes. Outputs (8) and the runs list (9) extend it.

## Review Focus

1. **Save and run on a new workflow.** The save creates it, the editor moves to the stored slot (4c's handover), and the run started under the new version's `If-Match` shows live in the moved editor. Task 3: `saves a new workflow first and follows its run`.
2. **A retried start after no answer.** The second click sends the same `Idempotency-Key`, so the server can answer the first run, and only one run shows. Task 3: `sends the same key again after a start the server did not answer`.
3. **A run started elsewhere.** A start refused `workflow-run-in-progress` shows the toast, and the bar turns to that run's status and Cancel run once the runs are read. Task 3: `shows the live run when a start is refused for it`.
4. **The run ends while the cancel dialog is open.** The dialog closes without sending a cancel. Task 6: `closes the cancel dialog when the run ends first`.
5. **The draft and the run differ.** A step added since the run shows no status; a run node whose step was deleted draws nothing and does not break follow. Task 2: `draws no status on a step the run does not have`; Task 7: `follows on past a running step the draft has deleted`.

---

### Task 1: Step keys, and the words of a node's status

**Files:**
- Create: `features/workflows/run-keys.ts`, `run-keys.test.ts`, `use-workflow-node-status-labels.ts`.
- Modify: `features/runs/run-status-dot.tsx` (`variant`), `features/workflows/use-workflow-run-status-labels.ts` (`stopped` → `bg-warning`, Decision 7), `workflows-table.tsx` if it maps the dot itself, `constants.ts`.

**Interfaces:**
- Produces, in `run-keys.ts`:
  - `isRunLive(run: { status: WorkflowRunStatus } | undefined): boolean`.
  - `stepKeyOf(form: WorkflowForm, nodes: WorkflowRunNodes | undefined, id: string): { key: string; passes: number[] } | undefined`, undefined for a condition or an id the form lacks (Decision 2).
  - `findRunNode(nodes: WorkflowRunNodes | undefined, id: string, passes: readonly number[]): WorkflowRunNode | undefined`.
  - `isRunTarget(form: WorkflowForm, id: string): boolean` (Decision 3).
- `useWorkflowNodeStatusLabels(): (node: WorkflowRunNode, step: WorkflowRunStep | undefined, isLive: boolean) => { words: ReactNode; dot: RunStatus | "warning" | "faint"; variant: "solid" | "hollow" }`.
- `RunStatusDot({ status, partly, variant })`, with `variant` defaulting to `"solid"`.

- [ ] Step 1: Tests in `run-keys.test.ts` (fixture `RAISE_GAS` and `conditionNode` from `test/workflows.ts`):
  - `keys a top-level step by its id` (`load` → `{ key: "load", passes: [] }`).
  - `keys a step in a loop by the loop's newest pass` (nodes with passes 1–3 of `raise-loop` → `raise-loop/3/solve`, `[3]`).
  - `keys a step in a loop the run has not reached by pass 1` (no nodes → `raise-loop/1/solve`).
  - `keys a loop by its id alone` (`raise-loop` → `raise-loop`).
  - `adds nothing for a condition around a step` (a step in a Then branch → its id).
  - `has no key for a condition`, and `isRunTarget` is false for it and true for a step, a loop and a for-each.
  - `finds a run node by id and passes`.
- [ ] Step 2: Run `pnpm -C frontend exec vitest run src/features/workflows/run-keys.test.ts`, and see them fail.
- [ ] Step 3: Implement, porting the prototype's `statuses.ts` without `enterCall`. Add the hook and the `variant`; change `stopped`'s dot.
- [ ] Step 4: Run it, and `workflows-section` tests in `routes/_shell/projects/$project/-index.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Key a workflow's nodes in a run, and name each node status`.

### Task 2: The shown run, and statuses on the canvas

**Files:**
- Create: `features/workflows/use-workflow-runs.ts`, `workflow-run-provider.tsx`, `use-workflow-node-run.ts`, `workflow-node-status.tsx`.
- Modify: `workflow-editor-frame.tsx` (the provider round the canvas, not in a version view), `workflow-step-pill.tsx`, `workflow-frame.tsx` / `workflow-frame-header.tsx` (the dot, the fade, the running ring, the `aria-label`).
- Test: `features/workflows/workflow-run-statuses.test.tsx`. Add run fixtures to `test/workflows.ts`: `workflowRun(overrides)`, `runNodes(status, entries)`, `runSteps(entries)`.

**Interfaces:**
- `useWorkflowRuns(project: string, name: string, isStored: boolean): { runs: WorkflowRun[] | undefined; shown: WorkflowRun | undefined; live: WorkflowRun | undefined; nodes: WorkflowRunNodes | undefined; steps: ReadonlyMap<string, WorkflowRunStep>; isLive: boolean; refetch: () => Promise<void> }`. `shown.status` follows `nodes.status` once read. It owns Decision 6's polls and invalidations.
- `WorkflowRunProvider({ value, children })`; `useWorkflowRunContext(): ReturnType<typeof useWorkflowRuns> & { form: WorkflowForm | null }`.
- `useWorkflowNodeRun(id: string): { key: string; node: WorkflowRunNode | undefined; step: WorkflowRunStep | undefined; isLive: boolean } | undefined`.
- `WorkflowNodeStatus({ id }: { id: string })`: the dot and its tooltip, or nothing.

- [ ] Step 1: Tests (stored `raise-gas`; `listWorkflowRuns` answering one run):
  - `draws each step's status from the newest run` (load succeeded, solve failed with `detail` "Solver error": the dots' tooltips read "Succeeded · 2s" and "Failed · Solver error"; each pill's name ends ", Succeeded · 2s").
  - `marks a reused step with a hollow dot and its source run` ("Reused from run <shortId>").
  - `fades the steps a live run has not reached, and rings the running one` (save `not_started` in a live run: `opacity-60`, "Queued"; solve `running`: "Running · 48s").
  - `reads Not run for a step an ended run never reached`.
  - `shows the loop's status in its header, from its newest pass` (passes 1–3; `raise-loop/3/solve` running).
  - `draws no status on a step the run does not have` (a step added to the draft).
  - `polls a live run until it ends, then reads the runs again` (fake timers: nodes `running`, then `succeeded`; the list and `listWorkflows` are read again; the polls stop).
  - `reads no runs for a new workflow` (`?draft=true`: no `listWorkflowRuns` request).
  - `draws no status over an old version` (`?version=<v1 id>`).
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement Decisions 1, 6, 7 and 8, porting `use-shown-run.ts` without `stale` and without the graph read.
- [ ] Step 4: Run it, then `workflow-canvas.test.tsx` and `workflow-read-only.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Draw each workflow step's status in the newest run`.

### Task 3: Run ▾, starting, and refused starts

**Files:**
- Create: `features/workflows/use-start-workflow-run.ts`, `use-raise-newer-version.ts`, `workflow-run-button.tsx`, `workflow-run-actions.tsx` (the menu's items, drawn as menu items or as a list), `workflow-live-run-status.tsx`, `use-workflow-run-shortcut.ts`.
- Modify: `use-save-workflow.ts` (`saveAsync`; the 412 path through `useRaiseNewerVersion`), `workflow-bar.tsx` (Run ▾; Decision 9's live bar, without Cancel run's dialog, which is Task 6), `constants.ts`.
- Test: `features/workflows/workflow-run-start.test.tsx`.

**Interfaces:**
- `type RunRequest = { upTo?: string; from?: { runId: string; stepKey: string }; askValues?: boolean; values?: Record<string, unknown> }`.
- `useStartWorkflowRun(): { start: (request: RunRequest) => void; isStarting: boolean; asking: RunRequest | undefined; valueErrors: Record<string, string>; closeAsking: () => void }`. It owns Decisions 5, 12 and 13, and opens the dialog of Decision 14 by setting `asking`; Task 4 draws it.
- `useSaveWorkflow()` adds `saveAsync: () => Promise<StoredWorkflow | undefined>`.
- `useRaiseNewerVersion(project: string, name: string): (baseVersionId: string | undefined) => Promise<boolean>`, true once the banner is raised.
- `WorkflowRunActions({ as }: { as: "menu" | "list" })`.
- `WorkflowLiveRunStatus({ run }: { run: WorkflowRun })`.

- [ ] Step 1: Tests (stored `raise-gas` v7, inputs with defaults, no runs unless said):
  - `runs the saved workflow` (Run: `createWorkflowRun` gets `{}` with `If-Match: "<v7 id>"` and an `Idempotency-Key`; the bar then shows "Running · 0s" and Cancel run, and no Run).
  - `saves the edits first, then runs the new version` (1 edit: `saveWorkflow`, then the run under v8's id; the bar reads "v8 Saved").
  - `saves a new workflow first and follows its run` (`?draft=true`: `createWorkflow`, then the run; the editor moves to the stored slot and shows the run live).
  - `runs to the selected step` (`?step=solve` inside `raise-loop`: "Run to raise-loop/1/solve" sends `up_to: "raise-loop/1/solve"`).
  - `runs from the selected step, reusing the shown run` (an ended run `r1` with 3 passes: "Run from raise-loop/3/solve" with "reuses run <shortId(r1)> above it" sends `from_run_id: r1`, `from_step_key: "raise-loop/3/solve"`).
  - `offers no Run from without an ended run`.
  - `reads the menu's items for no selection` (no `step`, or a condition selected: both items read "… the selected step", disabled).
  - `says Starting… until the start answers` (held response: "Starting…", both parts disabled).
  - `shows the live run when a start is refused for it` (409 `workflow-run-in-progress`: the toast; the runs list is read again and the bar shows the live run).
  - `raises the newer-version banner on a stale start` (412: 4c's banner).
  - `shows the server's detail on any other refusal` (409 `earlier-run-not-ended`, and 422 `step-key-not-found`: "Could not start the run" with each `detail`).
  - `says the version was saved when the start after it is refused`.
  - `sends the same key again after a start the server did not answer` (a network error, then 202: the two requests carry the same `Idempotency-Key`; one run shows).
  - `starts with ⌘↵, and not from inside a dialog`.
  - `runs while the check refuses, through the save's refusal` (a placed refusal: Run sends a save, its 422 places the refusal, and no run is sent).
  - `offers no Run in an old version, but shows the live run` (`?version=<v6 id>` with a live run: status and Cancel run, no Run).
- [ ] Step 2: Run `pnpm -C frontend exec vitest run src/features/workflows/workflow-run-start.test.tsx`, and see them fail.
- [ ] Step 3: Implement Decisions 4, 5, 9, 12, 13, 15 (⌘↵) and 20, porting the prototype's start body and 409 toast.
- [ ] Step 4: Run it, then `workflow-save.test.tsx`, `workflow-newer-version-banner.test.tsx` and `workflow-bar.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Save and run a workflow from Run ▾, and tell refused starts apart`.

### Task 4: The values dialog

**Files:**
- Create: `features/workflows/workflow-run-values-dialog.tsx`.
- Modify: `workflow-bar.tsx` (mount it, fed by `useStartWorkflowRun`).
- Test: `features/workflows/workflow-run-values.test.tsx`.

**Interfaces:**
- `WorkflowRunValuesDialog({ request, form, errors, savesFirst, onRun, onClose }: { request: RunRequest | undefined; form: WorkflowForm; errors: Record<string, string>; savesFirst: boolean; onRun: (values: Record<string, unknown>) => void; onClose: () => void })`.

- [ ] Step 1: Tests (inputs `base: NetworkRef` with a default, `gas_price: float` default 45, `carbon_price: float` no default, `years: int`, `strict: bool`):
  - `asks for the inputs with no value before a run` (Run: "Run raise-gas", every input listed at its default; no `createWorkflowRun` yet).
  - `refuses an empty number, and runs once it is given` ("Enter a number."; then 30: the body's `values.carbon_price` is 30).
  - `refuses a number that is not whole for an int` ("Enter a whole number.").
  - `runs with other inputs, leaving the defaults as they were` ("Run with other inputs…": gas_price 50 is sent; the Inputs strip still reads 45; no Unsaved badge).
  - `runs to the step it was asked for` (Run to with a missing input: the dialog, then `up_to` sent).
  - `puts the server's refusal on its field` (422 `invalid-workflow-values` with `body.values.gas_price`: the field shows its `message`; the dialog stays).
  - `names the button for a save first` (1 edit: "Save and run"; none: "Run").
  - `never asks before a Run from`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement Decision 14, porting the prototype's value conversion.
- [ ] Step 4: Run it, and `workflow-run-start.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Ask for a workflow's inputs before a run`.

### Task 5: Run actions on the toolbar and in the Runs tab

**Files:**
- Modify: `workflow-node-toolbar.tsx` (Decision 16), `use-workflow-node-shortcuts.ts` (⇧↵), `workflow-dock.tsx` (the Runs tab, Decision 17), `workflow-editor-frame.tsx` (hand the tab its content).
- Test: `workflow-node-toolbar.test.tsx` and `workflow-run-start.test.tsx` (extend).

- [ ] Step 1: Tests:
  - `runs to a step from its toolbar` (hover `solve`: Run to here sends `up_to: "raise-loop/1/solve"`).
  - `runs from a step from its toolbar` (an ended run: Run from here sends `from_*`).
  - `runs to a loop from its header's toolbar` (`up_to: "raise-loop"`).
  - `offers no run actions on a condition, nor while a run is live`.
  - `runs to the focused step with ⇧↵, and not from a value's field`.
  - `offers Save and run in an empty Runs tab` (`?tab=runs`, no runs: "No runs yet", Save and run starts a run).
  - `lists the run actions at the top of the Runs tab` (one ended run: the four actions; disabled while live).
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement Decisions 15 (⇧↵), 16 and 17.
- [ ] Step 4: Run both files: pass.
- [ ] Step 5: Commit `NO-TICKET: Run to or from a workflow step from its toolbar and the Runs tab`.

### Task 6: Cancel run, and the end of a run

**Files:**
- Create: `features/workflows/workflow-cancel-run-dialog.tsx`, `use-workflow-run-ended.ts`.
- Modify: `workflow-bar.tsx` (Cancel run opens the dialog; Cancelling), `workflow-editor-frame.tsx` (mount the ending toast).
- Test: `features/workflows/workflow-run-cancel.test.tsx`.

**Interfaces:**
- `WorkflowCancelRunDialog({ run, open, onOpenChange }: { run: WorkflowRun; open: boolean; onOpenChange: (open: boolean) => void })`.
- `useWorkflowRunEnded(project: string, name: string): void`, which toasts Decision 11 once per run.

- [ ] Step 1: Tests (a live run `r1`):
  - `cancels a run after asking` (Cancel run → "Cancel run" dialog with "raise-gas · v7" and "Running · …"; Keep running has focus; Cancel run sends `cancelWorkflowRun(r1)`).
  - `says Cancelling until the run stops` (the run with `is_cancel_requested`: "Cancelling · …", Cancel run disabled; then `cancelled`: the bar shows Run ▾, and the toast "raise-gas: Cancelled").
  - `keeps running on Keep running` (no request).
  - `closes the cancel dialog when the run ends first` (the poll reads `succeeded` while it is open: it closes; no request).
  - `shows a refused cancel` (404: "Could not cancel the run" with the `detail`).
  - `says why a run failed before any step` (ended `failed` with `note`: the toast's description is the note).
  - `announces an ended run once` (two polls after the end: one toast).
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement Decisions 9 (Cancelling), 10 and 11, on `CancelSolve`'s pattern.
- [ ] Step 4: Run it, and `workflow-run-start.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Cancel a workflow run, and say when one ends`.

### Task 7: Live follow

**Files:**
- Create: `features/workflows/use-workflow-run-follow.ts`.
- Modify: `workflow-editor-frame.tsx` (call it in editing views only).
- Test: `features/workflows/workflow-run-follow.test.tsx`.

**Interfaces:** `useWorkflowRunFollow(): void`, reading `useWorkflowRunContext()` and selecting through `useWorkflowReveal()`.

- [ ] Step 1: Tests (fake timers; a live run whose running node moves `load` → `solve` → `raise`):
  - `selects the running step as the run moves` (`?step` reads each in turn; the router's history length does not grow).
  - `unfolds a folded loop to show the running step`.
  - `stops following once a step is selected` (click `save` mid-run: the next poll leaves `?step=save`).
  - `follows again with the next run`.
  - `follows on past a running step the draft has deleted` (the running node is not in the draft: `?step` stays; the next running node is followed).
  - `selects the last step with an output when none runs`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement Decision 19, porting `readFollowedStep`. Remember the id the follow last set; a `step` that differs from it is the user's.
- [ ] Step 4: Run it, and `workflow-folds.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Follow the running step of a live workflow run`.

### Task 8: The journey, the spec, catalogues, screenshots and the PR

- [ ] Step 1: Extend `frontend/e2e/workflows.spec.ts` with `runs a workflow and sees each step end`:
  - Arrange: create a project and a network through `request`, as the loop journey does, then a stored workflow `run-demo`: an input `base` (NetworkRef, its default the network), Load, Solve.
  - Act: open it, and Run.
  - Assert: the bar shows a live status, then Run ▾ again; Load's and Solve's statuses read "Succeeded"; the project page's Last run reads "Succeeded".

  Run only `pnpm -C frontend exec playwright test e2e/workflows.spec.ts -g "runs a workflow"` (after `make -C frontend build`).
- [ ] Step 2: The spec copy on this branch: API needs row 36, exactly as the epic branch's spec has it. Run `make -C frontend extract`. Commit the e2e test, the spec and the catalogues with `NO-TICKET: Add the run journey, and extract the run messages`.
- [ ] Step 3: Screenshots at 1440×900, light and dark, design beside build:
  - **Mockup 11:** Run ▾ open with `solve` selected; the values dialog with "Enter a number.".
  - **Mockups 12 and 13:** a live run with the loop on its third pass, followed, and the bar's status and Cancel run. The Output tab and the output card are rung 8's, so the build's dock shows the Step tab.
  - **Mockup 14:** each status's tooltip (one capture per status is not needed: a run whose nodes cover them), Cancelling, Starting…, and both refused-start toasts.
  - **Mockup 04:** the hover toolbar with Run to here and Run from here.
  - **Mockup 15:** the Runs tab's actions, and its empty state.
  - **Undrawn states,** each beside the screen whose pattern it borrows and captioned with its Decision: the cancel dialog (10, beside main's Cancel solve), the ending toast (11), "Not run" (7), Save version beside a live run (9), the saved-then-refused toast (12).

  Run the backend with `HOME=<scratch> backend/.venv/bin/tz-ps-http --root <worktree>/.context/tz_ps_conductor`, where `<scratch>/tz-ps-conductor/config.json` holds `{"http_server": {"host": "127.0.0.1", "port": <api port>}}`. Run Vite with `VITE_API_PROXY_TARGET=http://127.0.0.1:<api port> pnpm exec vite dev --host 127.0.0.1 --port <port>` in `frontend/`. Before capturing, set `localStorage["conductor.welcome-seen"] = "true"` and reload. A real solve ends fast, so draw the live and refused states with `page.route` on `**/workflow-runs**` and `**/workflows/*/runs`. Reuse the capture scripts (`shoot-4c.cjs`, `render-mockups.mjs`) in `/private/tmp/claude-501/-Users-jamesdunkerley-repos-tz-ps-conductor/24b66f6c-34be-4e4d-a668-53f9a9c3079b/scratchpad`. Commit the PNGs to `pr-assets` under `pr-<n>/` and embed them in the PR description.
- [ ] Step 4: Push. Open a draft PR against 6's branch, titled `NO-TICKET: Workflow editor rung 7: start and cancel a run`. Its body lists:
  - Decisions 1–21, for the owner to check, calling out the two that depart from the spec's or the mockups' letter: Save version stays beside a live run (9), and Stopped is amber on the project page too (7).
  - The undrawn states of Task 8 Step 3.
  - API needs row 36.
  - That no backend change was needed.

  CI runs `make -C frontend check`.
- [ ] Step 5: `git status --short` is empty, and `git log --oneline -1` is the last commit.
