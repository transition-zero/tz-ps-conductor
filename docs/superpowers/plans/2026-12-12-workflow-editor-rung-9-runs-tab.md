# Workflow editor, rung 9: the Runs tab and viewing a run — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The dock's Runs tab lists **Earlier runs** under rung 7's run actions: each run's status dot, id, version, status words and when it started. Picking one shows that run on the canvas, read-only, as the run stored it: its steps, its input values, its statuses, its outputs and pass circles, its code, under a banner "Viewing run … · Started … · version … · <status>" with **Back to editing**. From a viewed run, **Run from here** and the bar's **Run from <step>** start a run of the saved workflow that reuses the viewed run above that step. A run whose graph the server cannot read shows the server's reason, and the dock lists the run's steps instead.

**Architecture:** `useWorkflowView` gains a `run` kind, read from the route's `run` search param, with the run (`getWorkflowRun`) and its graph (`getWorkflowRunGraph`). `useWorkflowRuns` takes the viewed run's id, so its `shown` run, nodes and steps are the viewed run's while `live` stays the workflow's live run. The frame hands the canvas, the Step tab, the Code tab and the run context the graph's form, with the run's values in place of the inputs' defaults, and sets `drawsStatuses` for the run view, so rung 7's statuses and rung 8's outputs and passes draw over it unchanged. `WorkflowRunBanner` is built on rung 6's `WorkflowReadOnlyBanner`. `WorkflowRunsList` draws the Earlier runs; `WorkflowRunStatusWords` gives a run's dot and words to both. `WorkflowRunSteps` is the graph-unreadable fallback.

**Tech Stack:** React, TanStack Router (search params) + Query (incl. `useInfiniteQuery`), zustand, Lingui, Tailwind, `ui/button`, `ui/skeleton`, `ui/tooltip`, `ui/badge`, `components/data-grid` (`DataGrid`), `lib/relative-time`, vitest + testing-library + MSW, Playwright, generated `@tz-ps-conductor/sdk`.

**Spec:** `docs/specs/2026-12-11-workflow-editor-design.md`. This plan covers:
- Decided 2 (the dock's Runs tab).
- Proposed: Dock: Runs (Earlier runs); Viewing a run; Run ▾'s "Run from <selected step>" reusing a run opened from the Runs tab; Step actions in a viewed run.
- States to draw: "Viewing a run … the read-only banner, and the graph-unreadable fallback"; "The dock's Runs … tab: empty, loading, failed".
- Rungs item 9; rung 6's "The run views in rung 9 reuse this"; rung 7's Decision 17 (Earlier runs) and Decision 1 (the shown run follows `run`); rung 8's Decision 15 (outputs on for a viewed run).
- API needs row 40, which this plan adds.
- Mockups 15 (the Runs tab and its states), 16 (viewing a run), 14 (the graph-unreadable list: "A run's graph not ready yet").

**Base:** rung 8, branch `feature/no-ticket-workflow-editor-rung-8-outputs` (worktree `.claude/worktrees/wf-rung-8`, PR #3464, head 99175a035 or later). Create `feature/no-ticket-workflow-editor-rung-9-runs-tab` from its head in a new worktree `.claude/worktrees/wf-rung-9`. Install it as the root `CLAUDE.md` says for a worktree. Open the PR against 8's branch. When 8's branch moves, merge it in; never rebase. Never use `git stash`.

**Backend:** none. Main serves everything this rung reads:
- `GET /projects/{p}/workflow-runs?workflow=<name>&limit=&offset=` (`listWorkflowRuns`): newest first, with `total`.
- `GET /workflow-runs/{id}` (`getWorkflowRun`): the run, whichever page lists it; 404 `workflow-run-not-found`.
- `GET /workflow-runs/{id}/graph` (`getWorkflowRunGraph`): the run's `workflow` form, `code`, `step_descriptions` and `values` (each variable's value the run started with, a NetworkRef with its pinned `version_id`), read from the code the run stored. It reads while the run is live: the code is stored at the start. It answers 404 `workflow-run-not-found`, or 409 `workflow-run-unreadable` with a `detail` and no code.
- `GET /workflow-runs/{id}/nodes`: answers the same 409 when the graph is unreadable. `GET /workflow-runs/{id}/steps` stays readable then.
- `GET /projects/{p}/workflows/{name}/versions` (rung 6): a version id's number.
- `POST …/workflows/{name}/runs` (rung 7) with `from_run_id` naming any ended run of the workflow.

**Source to port (logic only):** `origin/poc/workflow-editor-functions:frontend-next/src/features/workflows/` (worktree `.claude/worktrees/try-2407-stats-with-mcp`): `runs-pane.tsx` (the list's rows and which one is shown) and `use-shown-run.ts` (the shown run chosen by id, its graph read and the 409 fallback). The look comes from mockups 15, 16 and 14 and main: rung 6's `WorkflowReadOnlyBanner`, rung 3's `LastRunCell` in `workflows-table.tsx` (dot, word, elapsed), `RunStatusDot`, `RunStatusLabelElapsed`, `formatElapsed`, `shortId`, `useRelativeTime`, `Skeleton`, `DataGrid`.

## Global Constraints

- Root and `frontend/CLAUDE.md` apply throughout:
  - Comments default to none.
  - One exported component per file, named for it. Values go in `constants.ts`, and each hook in its own `use-*.ts`.
  - Lingui for every string (`make -C frontend extract`). Use `plural` where a count is said. Numbers through `i18n.number()`.
  - Match a refusal on its problem `type`, and show the server's `detail` as received.
  - URLs: one segment per tab; a view is a search param. The viewed run is `run`, which `validateEditorSearch` already reads; no new route.
  - Use British English for text no mockup shows.
- Add no npm dependency and no colour token. The shown row is `bg-brand-soft`, as the banner is.
- **Never pass `select` to `storedWorkflowQueryOptions`** (rung 8's rule).
- The capability rule holds: nothing here shows where `workflow_runs` is unavailable.
- Test at a public boundary: `renderWithRouter` + `server.use(<SDK msw handler>)` on the editor's route. Commit pure unit tests only for `run-keys.ts` and `form.ts`. Never assert a faker value. Use bare `// Arrange` / `// Act` / `// Assert`. Poll timing with `vi.useFakeTimers({ shouldAdvanceTime: true })`.
- Builders run targeted tests only (`pnpm -C frontend exec vitest run <file>`, at most 4 workers, one suite at a time). CI checks the rest.
- Commit prefix `NO-TICKET:`; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. After each commit, `git status --short` is empty and `git log --oneline -1` is that commit.
- Out of 9, with no dead control for any of it: the bar's ⋯ with Rename and Make a copy (rung 10); deleting a run (API needs row 10); call steps (rung 12).
- Constants (`constants.ts`): `WORKFLOW_RUNS_LISTED` (rung 7's 10) is also the page size of older runs.

## Decisions taken for this rung (Claude's calls, for the owner to check)

1. **Which form a viewed run is drawn with.** The run's own graph (`getWorkflowRunGraph`), not the stored version its `workflow_version_id` names.
   - The graph is what the run ran, carries the values it started with, and is the source the spec names for the 409 fallback.
   - It is read with `staleTime: "static"`: a run's code never changes. A 4xx is not retried.
   - The alternative, `getWorkflow(…, { version })`, has no values, is missing for a run no project stores (`workflow_version_id` null), and would hide the 409 the spec asks to show.
2. **The view.** `run=<id>` makes the editor a run view, read-only by rung 6's rules (Decisions 6–8 there).
   - `run` and `version` never stand together: a run link drops `version`, and a version link (the badge's rows) drops `run`. A URL with both shows the run and replaces `version` away.
   - `run` on a new workflow (`opens === "draft"`) is read as editing and replaced away, as rung 6 does `version`.
   - The run is read with `getWorkflowRun(id)`, so a run older than the listed page still opens. A run whose `project` or `name` is not this workflow's is shown as not found (Decision 6).
3. **The run context in a run view.** `useWorkflowRuns(project, name, isStored, viewedRunId)`:
   - `shown` is the viewed run. Its `nodes` and `steps` are read and polled as rung 7 polls the newest run's, by the same query keys.
   - `live` stays the workflow's live run, whichever run is shown. `isLive` is the shown run's liveness.
   - Rung 7's code that means "a run of this workflow is live" moves from `isLive` to `live !== undefined`: the hover toolbar's run actions and the Runs tab's actions. Over the newest run the two agree; over an older run they do not.
   - The context's `form` and `ran` are the graph's form; `drawsStatuses` is true; `stale` is empty, since the run's own form is shown. Rung 8's cards, pass circles and Output tab draw unchanged (its Decision 15).
   - `useWorkflowPasses.showRun` takes the viewed run's id, so picked passes are dropped on each move between runs.
   - Live follow (rung 7 Decision 19) stays off outside editing.
4. **The run's input values.** The Inputs strip shows each input at the value the run started with, from `graph.values`, in place of its default: `withRunValues(form, values)`. A NetworkRef reads "<project> / <name>", as the strip draws a default; its pinned `version_id` is not shown. An input the values lack keeps its default. Mockup 16 draws "Demo / short-of-supply" and "40".
5. **The banner** (mockup 16), `WorkflowRunBanner` on `WorkflowReadOnlyBanner`:
   - Heading: "Viewing run <shortId>", the id in mono.
   - Detail: "Started <relative time>", then " · version <n>" when the run's `workflow_version_id` is in the version list, then " · " and `WorkflowRunStatusWords` (dot and words, Decision 8). A run not yet started reads "Submitted <relative time>".
   - Actions: Back to editing alone, which already drops `run` and `version`.
   - Loading: "Viewing run…", with no detail.
   - The status words tick and change while the viewed run is live, from the polled nodes.
6. **A run that will not show** (undrawn; rung 6 Decision 10's patterns).
   - **404 `workflow-run-not-found`, or a run of another workflow:** the designer shows `WorkflowEditorNotice` "This run is not one of this workflow's runs." The banner keeps only Back to editing.
   - **Loading:** a `Skeleton` canvas, as rung 6.
   - **Any other failure of the run or the graph:** "Could not load this run.", with **Try again**, which refetches both.
7. **The graph-unreadable fallback** (spec "Viewing a run"; mockup 14's "A run's graph not ready yet").
   - On 409 `workflow-run-unreadable` from the graph, the designer shows `WorkflowEditorNotice` "This run cannot be shown as steps." with the server's `detail`.
   - The dock opens on Output, which holds `WorkflowRunSteps`: the `detail` as its lead sentence, then a `DataGrid` (`compact`, `fitRows`) of Step, Pass and Status. Step is the key's last id in mono; Pass is the key's pass numbers joined with " / ", or "—"; Status is the dot and words of rung 7's labels.
   - A pass's own entry (`raise-loop/2`) is left out, as mockup 14 lists only steps; a loop's entry lists as its id.
   - **Correction of mockup 14.** Its sentence, "The run's graph is written when the run ends", is not what the server does: the graph is read from the code stored at the start, so a live run has one. The fallback is for an unreadable run only, and leads with the server's sentence.
   - The Code tab says "The run's code cannot be read." with the `detail` (the 409 holds no code). The Step tab shows its empty state.
   - While the run is live, the steps are polled at `WORKFLOW_RUN_POLL_MS` and the run at `RUN_POLL_MS`, since `nodes` answers the same 409.
   - Run to and Run from are not offered: no node is drawn (rung 7 Decision 20's rule).
8. **A run's status words** (`WorkflowRunStatusWords`; mockup 15's rows). The dot and word from rung 3's `useWorkflowRunStatusLabels`, then:
   - " · <elapsed>", ticking with `RunStatusLabelElapsed` while running, and `formatElapsed` once ended (rung 3's `LastRunCell`, whose logic moves here and which then draws this).
   - For `failed` and `stopped`, " · <note>" in place of the elapsed time when `note` is set: the note says why it failed, or where it stopped ("after 'years/7'").
   - Mockup 15's "Cancelled · to raise-loop/2" has no source: a run does not name its `up_to` (API needs row 40). The row reads "Cancelled · 4s".
9. **Earlier runs** (mockup 15), `WorkflowRunsList`, under the run actions with the heading "Earlier runs".
   - Each row is a `Link` with `run=<id>`, keeping `tab` and `step`. It holds the dot, `shortId` in mono, the version chip `v7` (`Badge variant="secondary"`), the status words, and `useRelativeTime(started_at ?? submitted_at)` at the end.
   - A run of no stored version, or one the version list lacks, shows no chip. While the versions are unread, no chip shows.
   - The shown run's row (the newest while editing, the viewed one in a run view) is `bg-brand-soft` with `aria-current="true"`, as mockup 15 draws run52d.
   - The list includes the newest run: picking it views it as it ran, rather than over the draft. The alternative, the newest row going back to editing as the latest version's row does in rung 6, makes the newest run impossible to see without the draft's edits.
   - **Loading:** three `Skeleton` lines (mockup 15). **Failed:** "Could not load the runs. Try again." with **Try again**, which refetches. **Empty:** rung 7's "No runs yet" with Save and run.
   - **More than a page:** rung 7's polled query holds the newest `WORKFLOW_RUNS_LISTED`. When `total` is larger, **Show older runs** reads the next pages through `useInfiniteQuery` from offset `WORKFLOW_RUNS_LISTED`, under its own key, not polled. Undrawn.
10. **The Runs tab in each view.** While editing and in a run view: the run actions, then Earlier runs. In rung 6's version view: Earlier runs only, as rung 7 hides the actions there. A live run disables the actions (`live !== undefined`).
11. **Running from a viewed run** (spec "Viewing a run": "Run from a step there starts against the current saved version, reusing the viewed run").
    - The hover toolbar draws in a run view with **Run to here**, **Run from here** and **Output**, and no ⋯ menu. Run from here sends `from_run_id` = the viewed run and `from_step_key` = the node's key in the viewed run's shown pass, through rung 7's `useWorkflowRunTarget`, which already reads the context's `shown`.
    - The bar's split button shows in a run view (rung 6 hid it). Its primary part reads **Run from <step id>** (`ArrowRightToLineIcon`) when a run target is selected and the viewed run has ended, as mockup 16 draws "Run from solve", and **Run** otherwise. The menu is rung 7's, with Run from reusing the viewed run. ⌘↵ stays Save and run.
    - **Saving first.** The start goes through rung 7's `useStartWorkflowRun` unchanged: when the draft holds edits it saves them first, then starts under the new version. The spec's "the current saved version" is read as "not the viewed run's version". The alternative, starting under the stored version and leaving the edits unsaved, needs a second start path and runs a version that is not what Back to editing shows. Mockup 16 draws a saved draft, where both agree.
    - The values dialog mounts in a run view, over the draft's form, not the graph's.
    - **After the start answers 202,** the editor goes back to editing (drops `run`, a push, not a replace), so the new run shows live on the canvas and live follow takes it.
    - Nothing is offered while a run of the workflow is live.
12. **The bar in a run view** keeps rung 6 Decision 7: the Unsaved badge stays, and Undo, Redo, Discard, Save version and the problems pill are hidden. Mockup 16 draws "Saved" and "No problems" for a draft with no edits; the pill is hidden here as in a version view. The version badge reads the current version (mockup 16's "v7"), with no lock: the run is not a version.
13. **The Output tab in a run view** (mockup 16's "Infeasible · pass 10 of run1b7"): the badge's pass part reads "pass <n> of run <shortId>"; a node in no loop adds " · run <shortId>". Rung 8's "An earlier version shows no run." stays for the version view only.
14. **The Code tab in a run view** shows the graph's `code`, through `useWorkflowCheck(project, null, { code })`, which never checks. Its parameter is widened from `StoredWorkflow` to `Pick<StoredWorkflow, "code" | "workflow">`. The selected step's line is marked when the graph holds that step.
15. **The journey.** Rung 7's run journey is extended: the history of runs, viewing an earlier one, and running from it complete "run from a step of an earlier run".

## Review Focus

1. **Viewing an older run while a newer one is live.** The canvas and the banner show the viewed run; the bar shows the live run's status and Cancel run; no Run from is offered anywhere; the newest row is not highlighted. Task 1: `shows an older run while a newer one is live`.
2. **A stale or foreign `run` link.** An unknown id, or a run of another workflow of the project, shows the not-found notice with Back to editing, and draws no statuses. Task 2: `shows a run of another workflow as not found`.
3. **The draft while a run is viewed.** Edits survive viewing a run and Back to editing; Run from in the view saves them first, then runs with `from_run_id` of the viewed run, and the editor returns to editing on the live run. Task 4: `saves the draft's edits before running from a viewed run`.
4. **Moving between runs.** Picking pass 2 in one run, then viewing another, shows the other run's newest pass; a selected step the other run lacks selects nothing, and comes back after Back to editing. Task 1: `drops picked passes and keeps the step when another run is viewed`.
5. **A viewed run that is live, then ends.** Its statuses, banner words and row update from the polls; the outputs appear on the poll that sees each step end; Run from appears once it has ended. Task 1: `polls a viewed live run until it ends`.

---

### Task 1: The run view

**Files:**
- Modify:
  - `features/workflows/use-workflow-view.ts`: the `run` kind (Decision 2).
  - `use-workflow-runs.ts`: `viewedRunId`, `shown`, `live` (Decision 3); export `runNodesQueryOptions` and `runStepsQueryOptions` if another hook needs them.
  - `workflow-editor-frame.tsx`: the graph's form to the canvas, Step tab, bar and run context; `drawsStatuses`; `showRun`; replacing `run` on a draft and `version` beside `run`.
  - `workflow-node-toolbar.tsx` and `workflow-runs-tab.tsx`: `isLive` → `live !== undefined` where it means the workflow (Decision 3).
  - `form.ts`, `form.test.ts`: `withRunValues`.
  - `features/shell/crumbs.tsx`: the version rows' links drop `run`.
  - `test/workflows.ts`: `runGraph(form, overrides)` → `WorkflowRunGraph` (`code` `RAISE_GAS_CODE`, `values` `{ base: { project: "demo", name: "short-of-supply", version_id: "…" }, gas_price: 40 }`).
- Test: `features/workflows/workflow-run-view.test.tsx`.

**Interfaces:**
- `WorkflowView` gains `{ kind: "run"; runId: string; run: WorkflowRun | undefined; graph: WorkflowRunGraph | undefined; unreadable: string | undefined; isNotFound: boolean; isError: boolean; retry: () => void }`. `unreadable` is the 409's `detail` (Task 5 draws it).
- `useWorkflowRuns(project: string, name: string, isStored: boolean, viewedRunId?: string): WorkflowRuns`, same shape as rung 7's.
- `withRunValues(form: WorkflowForm, values: Readonly<Record<string, unknown>>): WorkflowForm`.

- [ ] Step 1: Tests. `form.test.ts`: `puts a run's values in place of the inputs' defaults` and `keeps the default of an input the run's values lack`. `workflow-run-view.test.tsx` (stored `raise-gas` v7; runs `r2` newest, ended, of v7, and `r1` of v6 whose graph lacks `raise`; nodes and steps for each):
  - `draws a viewed run's own steps and statuses` (`?run=<r1>`: r1's steps read-only with r1's statuses; no `raise`).
  - `shows the values the run started with in the Inputs strip` ("Demo / short-of-supply", "40").
  - `shows the run's code in the Code tab` (`?tab=code`: the graph's code; no check request).
  - `shows outputs and pass circles in a viewed run` (Solve's card and the header's circles for r1).
  - `shows an older run while a newer one is live` (r3 live, newest: the canvas shows r1, the bar "Running · …" and Cancel run, no Run from on the toolbar).
  - `polls a viewed live run until it ends` (fake timers: `?run=<r3>`; nodes `running` then `succeeded`; the polls stop).
  - `drops picked passes and keeps the step when another run is viewed` (pick 2 in r2; view r1: its newest pass pressed; `step=raise` selects nothing; Back to editing selects `raise`).
  - `edits on a new workflow, dropping run` (`?draft=true&run=<r1>`).
  - `shows the run when both run and version are named` (`?run=<r1>&version=<v6>`: run view; `version` gone).
  - `drops run from a version link` (open the badge, pick v6: version view, `run` gone).
- [ ] Step 2: Run `pnpm -C frontend exec vitest run src/features/workflows/workflow-run-view.test.tsx src/features/workflows/form.test.ts`, and see them fail.
- [ ] Step 3: Implement Decisions 1–4, 12 and 14, porting `use-shown-run.ts`'s choice of run by id.
- [ ] Step 4: Run them, then `workflow-read-only.test.tsx`, `workflow-run-statuses.test.tsx`, `workflow-pass-circles.test.tsx`, `workflow-step-output.test.tsx` and `workflow-history.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Show an earlier workflow run on the canvas, read-only`.

### Task 2: The run banner, and a run that will not show

**Files:**
- Create: `features/workflows/workflow-run-banner.tsx`, `workflow-run-status-words.tsx`, `use-workflow-version-numbers.ts`.
- Modify: `workflow-editor-frame.tsx` (the banner; Decision 6's designer states), `workflows-table.tsx` (`LastRunCell` draws `WorkflowRunStatusWords`).
- Test: `workflow-run-view.test.tsx` (extend).

**Interfaces:**
- `WorkflowRunStatusWords({ run }: { run: WorkflowRun })`: the dot and words of Decision 8.
- `useWorkflowVersionNumbers(project: string, name: string, enabled: boolean): ReadonlyMap<string, number> | undefined`, from `getListWorkflowVersionsQueryOptions`.
- `WorkflowRunBanner({ view }: { view: Extract<WorkflowView, { kind: "run" }> })`.

- [ ] Step 1: Tests:
  - `names the run viewed, when it started, its version and its status` ("Viewing run <shortId(r1)>", "Started 2h ago", "version 6", "Succeeded · 2m 1s").
  - `says why a failed run failed` (`failed` with `note` "Solver error": "Failed · Solver error").
  - `leaves out the version of a run no version names` (`workflow_version_id` null).
  - `goes back to editing from a run` (no banner; editable chips; `run` gone; `tab` and `step` kept).
  - `shows a run that is not in the server as not found` (404: "This run is not one of this workflow's runs."; Back to editing).
  - `shows a run of another workflow as not found` (`name: "other"`: the same notice; no status dots).
  - `offers to try again when a run will not load` (500, then 200).
  - and on the project page, rung 3's `LastRunCell` test still passes with the moved words.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement Decisions 5, 6 and 8.
- [ ] Step 4: Run it, and `routes/_shell/projects/$project/-index.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Name the workflow run viewed in a banner, with Back to editing`.

### Task 3: Earlier runs in the Runs tab

**Files:**
- Create: `features/workflows/workflow-runs-list.tsx`, `use-workflow-older-runs.ts`.
- Modify: `workflow-runs-tab.tsx` (Decision 10), `use-workflow-runs.ts` if the list's `total` and its query state are not yet returned (add `total: number | undefined`, `isListPending`, `isListError`, `refetchList`).
- Test: `features/workflows/workflow-runs-tab.test.tsx`.

**Interfaces:**
- `WorkflowRunsList()`, reading `useWorkflowRunContext()`, `useWorkflowView()` and `useWorkflowVersionNumbers`.
- `useWorkflowOlderRuns(project: string, name: string, total: number | undefined): { runs: WorkflowRun[]; hasMore: boolean; showMore: () => void; isLoading: boolean }`, reading pages from offset `WORKFLOW_RUNS_LISTED` only once `showMore` is first called.

- [ ] Step 1: Tests (`?tab=runs`; runs r4 succeeded v7, r3 stopped v6 with note "after 'raise-loop/2'", r2 cancelled v6, r1 failed v5 with note "Solver error"):
  - `lists the earlier runs under the run actions` ("Earlier runs": four rows with their short ids, "v7", "v6", "v6", "v5", the words of Decision 8, and each time).
  - `marks the run on the canvas` (editing: r4's row `aria-current`; `?run=<r2>`: r2's).
  - `opens a run from its row` (click r3: `run=<r3>`, the banner, `tab=runs` kept).
  - `shows no version for a run of no stored version`.
  - `shows the runs loading, and failing with Try again` (held: three skeletons; 500: "Could not load the runs. Try again.", Try again lists them).
  - `shows older runs` (`total` 23: "Show older runs" reads offset 10, then 20; gone after the last page).
  - `lists the runs without the run actions in an earlier version` (`?version=<v6>`).
  - `disables the run actions while a run is live, in any view`.
- [ ] Step 2: Run `pnpm -C frontend exec vitest run src/features/workflows/workflow-runs-tab.test.tsx`, and see them fail.
- [ ] Step 3: Implement Decisions 9 and 10, porting `runs-pane.tsx`'s rows.
- [ ] Step 4: Run it, then `workflow-run-start.test.tsx` (rung 7's Runs tab cases): pass.
- [ ] Step 5: Commit `NO-TICKET: List a workflow's earlier runs in the dock's Runs tab`.

### Task 4: Running from a viewed run

**Files:**
- Modify: `workflow-node-toolbar.tsx` (draw in a run view, without ⋯), `workflow-bar.tsx` (the split button and the values dialog in a run view), `workflow-run-button.tsx` (the primary part's Run from), `use-start-workflow-run.ts` (back to editing after a 202 from a run view), `workflow-output-pane.tsx` (Decision 13's badge).
- Test: `features/workflows/workflow-run-view-start.test.tsx`.

**Interfaces:**
- `WorkflowRunButton({ runFrom }: { runFrom?: { id: string; from: { runId: string; stepKey: string } } })`: when set, the primary part reads "Run from <id>" and starts `{ from }`.

- [ ] Step 1: Tests (`?run=<r1>`, r1 ended with `raise-loop` passes 1–10; stored v7):
  - `runs from a step of the viewed run` (hover Solve: Run from here sends `from_run_id: r1`, `from_step_key: "raise-loop/10/solve"` with `If-Match` of v7).
  - `runs from the selected step from the bar` (`step=solve`: the primary reads "Run from solve" and sends the same body; with no step it reads "Run").
  - `runs to a step from the viewed run's toolbar` (Run to here sends `up_to`, no `from_*`).
  - `offers no ⋯ menu on a viewed run's step`.
  - `saves the draft's edits before running from a viewed run` (2 edits: `saveWorkflow`, then the run under v8 with `from_run_id: r1`; the banner is gone, the new run is live on the canvas, and "Unsaved" is gone).
  - `asks for inputs over the draft's form` (an input with no default in the draft: Run with other inputs… lists the draft's inputs).
  - `offers no run actions from a viewed live run` (`?run=<r3>` live).
  - `names the viewed run in the Output tab's badge` ("Infeasible · pass 10 of run <shortId(r1)>"; Load reads "Succeeded · run <shortId(r1)>").
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement Decisions 11 and 13.
- [ ] Step 4: Run it, then `workflow-node-toolbar.test.tsx`, `workflow-run-start.test.tsx`, `workflow-run-values.test.tsx` and `workflow-output-pane.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Run from a step of a viewed workflow run`.

### Task 5: A run the server cannot read

**Files:**
- Create: `features/workflows/workflow-run-steps.tsx`.
- Modify: `run-keys.ts`, `run-keys.test.ts` (`splitStepKey`), `workflow-editor-frame.tsx` (the designer notice, the dock's default tab, the Output and Code tabs' content), `use-workflow-runs.ts` (poll the steps and the run while live when `nodes` answers 409).
- Test: `features/workflows/workflow-run-unreadable.test.tsx`.

**Interfaces:**
- `splitStepKey(key: string): { id: string; passes: number[]; isPass: boolean }`: `raise-loop/2/solve` → `{ id: "solve", passes: [2], isPass: false }`; `raise-loop/2` → `{ id: "raise-loop", passes: [2], isPass: true }`; `years/3/inner/2/solve` → `passes: [3, 2]`.
- `WorkflowRunSteps({ detail }: { detail: string })`, reading the context's `steps`.

- [ ] Step 1: Tests. `run-keys.test.ts`: `splits a step key into its id and passes`, `tells a pass's own key apart`. `workflow-run-unreadable.test.tsx` (graph and nodes 409 `workflow-run-unreadable` with `detail` "No installed package announces the step module 'extra.steps'."; steps `load` reused, `raise-loop` running, `raise-loop/2` running, `raise-loop/2/solve` infeasible, `raise-loop/2/raise` running):
  - `says why a run cannot be shown as steps` (the designer: "This run cannot be shown as steps." and the `detail`; the banner still names the run).
  - `lists the run's steps in the dock` (the Output tab: the `detail`, then rows load "—" "Reused from run …", raise-loop "—" Running, solve "2" Infeasible, raise "2" Running; no `raise-loop/2` row).
  - `says the run's code cannot be read` (`?tab=code`).
  - `polls an unreadable live run's steps until it ends` (fake timers; the run turns `succeeded`; the polls stop).
  - `offers no Run to or Run from on an unreadable run` (the menu holds Save and run and Run with other inputs only).
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement Decision 7, porting the prototype's 409 fallback.
- [ ] Step 4: Run both files, and `workflow-run-view.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: List the steps of a workflow run whose graph cannot be read`.

### Task 6: The journey, the spec, catalogues, screenshots and the PR

- [ ] Step 1: Extend `frontend/e2e/workflows.spec.ts` with `views an earlier run and runs from its step`:
  - Arrange: rung 7's `run-demo` (input `base`, Load, Solve), run once through the API and wait for it to end; then change nothing and run again.
  - Act: open the Runs tab, pick the older run, check the banner, hover Solve and Run from here.
  - Assert: the banner is gone, the new run ends, Load's status reads "Reused from run <shortId of the older run>", and the Runs tab lists three runs.

  Run only `pnpm -C frontend exec playwright test e2e/workflows.spec.ts -g "earlier run"` (after `make -C frontend build`).
- [ ] Step 2: The spec copy on this branch: API needs row 40, exactly as the epic branch's spec has it. Run `make -C frontend extract`. Commit the e2e test, the spec and the catalogues with `NO-TICKET: Add the earlier-run journey, and extract the run view messages`.
- [ ] Step 3: Screenshots at 1440×900, light and dark, design beside build:

  | Mockup | State | Build capture |
  |---|---|---|
  | 15 | The Runs tab: actions and Earlier runs, the shown row marked | Decision 8's "Cancelled · 4s" named |
  | 15 | No runs yet; loading; failed with Try again | — |
  | 16 | Viewing a run: the banner, the run's inputs, statuses, a card, pass circles 6–10, the Output tab, Run from solve | Decision 12's hidden pill named |
  | 14 | The graph-unreadable list | Decision 7's correction named |

  Then the **undrawn states**, each beside the screen whose pattern it borrows and captioned with its Decision:
  - a run not found (6, beside rung 6's version not found)
  - "Could not load this run." (6)
  - "Show older runs" (9, beside mockup 15)
  - the Runs tab in a version view (10)
  - the viewed run's toolbar without ⋯ (11, beside mockup 04)
  - an older run viewed while a newer one is live (3, beside mockup 16)

  Run the backend with `HOME=<scratch> backend/.venv/bin/tz-ps-http --root <worktree>/.context/tz_ps_conductor`, where `<scratch>/tz-ps-conductor/config.json` holds `{"http_server": {"host": "127.0.0.1", "port": <api port>}}`. Run Vite with `VITE_API_PROXY_TARGET=http://127.0.0.1:<api port> pnpm exec vite dev --host 127.0.0.1 --port <port>` in `frontend/`. Before capturing, set `localStorage["conductor.welcome-seen"] = "true"` and reload. Real runs give the list and the view. Draw the live, failed, not-found and unreadable states with `page.route` on `**/workflow-runs**`. Reuse the capture scripts (`shoot-4c.cjs`, `render-mockups.mjs`) in `/private/tmp/claude-501/-Users-jamesdunkerley-repos-tz-ps-conductor/24b66f6c-34be-4e4d-a668-53f9a9c3079b/scratchpad`. Commit the PNGs to `pr-assets` under `pr-<n>/` and embed them in the PR description.
- [ ] Step 4: Push. Open a draft PR against 8's branch, titled `NO-TICKET: Workflow editor rung 9: the Runs tab and viewing a run`. Its body lists:
  - Decisions 1–15, for the owner to check, calling out those that depart from the spec's or the mockups' letter:
    - Run from in a run view saves the draft's edits first (11)
    - the fallback leads with the server's sentence, not mockup 14's (7)
    - the problems pill stays hidden in a run view (12)
    - "Cancelled · to raise-loop/2" has no source (8)
  - The undrawn states of Step 3.
  - API needs row 40.
  - That no backend change was needed.

  CI runs `make -C frontend check`.
- [ ] Step 5: `git status --short` is empty, and `git log --oneline -1` is the last commit.
