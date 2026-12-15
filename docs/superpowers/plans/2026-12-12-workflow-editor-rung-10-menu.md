# Workflow editor, rung 10: the menu, Rename and Make a copy — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The bar's ⋯ and each row of the project page's Workflows grid offer **Rename…** and **Make a copy…**. Rename moves the workflow, its history, its runs, its unsaved changes and its folds to the new name, and the editor follows it. Make a copy stores a version of the workflow as the first version of a new one, sending `If-Match`, and opens the copy. Both dialogs are mounted once in `_shell.tsx` and opened through stores.

**Architecture:** A rename is main's save with a document that names the new workflow (`PUT …/workflows/{old}` with `workflow.name` = new), as the contract says. The backend's save that moves a workflow now also moves its runs and their saved outputs (API needs row 12; Task 1). In the frontend, `useWorkflowRename` writes the rename, then hands each name-keyed piece of state to the new name: the browser draft (`useWorkflowDrafts.moveWorkflow`), the folds (`useWorkflowFolds.moveFolds`), the head cache, the runs queries and the URL; the session-only stores drop the old name. `WorkflowRenameDialog` is `features/forms/rename-dialog` with `kind: "workflow"`. `WorkflowMakeCopyDialog` sends `copyWorkflow` with `If-Match`. `WorkflowMenu` is the bar's ⋯; the grid's `ActionsCell` gains the same items. A `BroadcastChannel` tells the editors of the old name in other tabs and windows to follow.

**Tech Stack:** React, TanStack Router + Query + Form, zustand, Lingui, Tailwind, `ui/dropdown-menu`, `ui/dialog`, `ui/input`, `features/forms/floating-field`, `lib/follow-rename`, vitest + testing-library + MSW, Playwright, generated `@tz-ps-conductor/sdk`. Backend: Python, SQLAlchemy statements shared by the PostgreSQL and SQLite run stores, pytest-bdd.

**Spec:** `docs/specs/2026-12-11-workflow-editor-design.md`. This plan covers:
- Goals: "copy and rename".
- Proposed: Menu (Rename with `rename-dialog` and a new `kind`; Make a copy sends `If-Match`; both mounted once in `_shell.tsx` through stores); Draft ("Leaving with unsaved changes asks first", which a rename must not trip).
- States to draw: "Rename and Make a copy: pending and refused".
- Rungs item 10; API needs rows 7 and 12, and rows 41 and 42, which this plan adds.
- Mockups 19 (the workflow menu, Rename, Rename pending and refused, Make a copy) and 01 (the ⋯ on each grid row).

**Base:** rung 9, branch `feature/no-ticket-workflow-editor-rung-9-runs-tab` (worktree `.claude/worktrees/wf-rung-9`, PR #3465, head c4f33bff7 or later). Create `feature/no-ticket-workflow-editor-rung-10-menu` from its head in a new worktree `.claude/worktrees/wf-rung-10`. Install it as the root `CLAUDE.md` says for a worktree (`uv sync --all-packages --all-extras` in `backend/`, then `make -C <dir> install` for `frontend-sdk`, `frontend` and `desktop`). Open the PR against 9's branch. When 9's branch moves, merge it in; never rebase. Never use `git stash`.

**Backend:** one change (Task 1, Decision 1). What main serves:
- Rename: `PUT /projects/{p}/workflows/{name}` (`saveWorkflow`), body `{ title, description, workflow }` whose `workflow.name` is the new name, `If-Match` the version the editor read. The move takes the whole version history, keeps every version id, and adds the new version on top; the old name then answers 404. 409 `workflow-exists`, 412 `precondition-failed`, 422 `invalid-workflow` or `validation-failed`. Main has no rename that writes no version and needs no document (row 42).
- Copy: `POST /projects/{p}/workflows/{name}:copy` (`copyWorkflow`), body `{ name, version_id?, title? }`, header `If-Match` required when `version_id` is left out (row 7). 201 with the copy's first version; 404, 409 `workflow-exists` or `workflow-unreadable`, 412, 422, 428. Same project only.
- **Row 12, checked:** a rename leaves the runs under the old name. `workflow_runs.workflow_name` is written at the start and never changed, so `GET /projects/{p}/workflow-runs?workflow=<new>` lists none of them, `GET /projects/{p}/workflows` lists the old name as a workflow only a run names and gives the renamed one no `latest_run`, the saved step outputs stay under the old name, and the one-live-run guard (the unique index `ux_workflow_runs_live_workflow` on `(project, workflow_name)`) no longer holds a live run against the new name. Run from a step is unaffected: `_validate_same_workflow` matches by version id.

**Source to port (logic only):** `origin/poc/workflow-editor-functions:frontend-next/src/features/workflows/workflow-menu.tsx` (the rename as a save with the new name and the stored title; the copy). Its draft handling (it discards the draft) and its markup are not ported. The look comes from mockup 19 and main: `features/forms/rename-dialog.tsx`, `features/shell/network-menu.tsx` (trigger and items), `features/networks/use-make-copy.ts` and `use-rename-network.ts` (the stores), `features/projects/use-rename-project.ts` and `lib/follow-rename.ts` (following a rename), `features/drafts/move-on-rename.ts` (the toasts when a draft stays), rung 6's `use-restore-workflow.ts` (flush, the slot as found, `If-Match` from the cache, the 412 re-read).

## Global Constraints

- Root and `frontend/CLAUDE.md` apply throughout:
  - Comments default to none.
  - One exported component per file, named for it. Values go in `constants.ts`, and each hook in its own `use-*.ts`.
  - An overlay opened from more than one place is mounted once in `_shell.tsx` and opened through a Zustand store in its feature.
  - Lingui for every string (`make -C frontend extract`). Numbers through `i18n.number()`.
  - Match a refusal on its problem `type`, and show the server's `detail` as received.
  - A write invalidates what it changed where it lands, with the SDK's `get…QueryKey`.
  - Use British English for text no mockup shows. No help lines or descriptions of the obvious (owner rule): the dialogs hold a title, one Name field, Cancel and the action, as mockup 19 draws.
- Add no npm dependency and no colour token.
- **Never pass `select` to `storedWorkflowQueryOptions`** (rung 8's rule). Write the rename's and the copy's answers into it through `inOrder`.
- **A draft's `form.name` is the name its slot is stored under.** A save sends the draft's form, and a form that names another workflow renames it: a moved draft that kept the old name would rename the workflow back on its next save.
- The capability rule holds: nothing here shows where `workflow_runs` is unavailable.
- Test at a public boundary: `renderWithRouter` + `server.use(<SDK msw handler>)` on the editor's route and the project page. The drafts store keeps its own test file, `use-workflow-drafts.test.ts`. Never assert a faker value. Use bare `// Arrange` / `// Act` / `// Assert`.
- Builders run targeted tests only (`pnpm -C frontend exec vitest run <file>`, at most 4 workers; `backend/.venv/bin/pytest <file> -n 4`), one suite at a time. CI checks the rest.
- Commit prefix `NO-TICKET:`; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. After each commit, `git status --short` is empty and `git log --oneline -1` is that commit.
- Out of 10, with no dead control for any of it: Delete (API needs row 9); copying into another project (the copy endpoint has no project); functions and call steps (rungs 11–12).
- Constants (`constants.ts`): `COPY_SUFFIX = "-copy"`; `WORKFLOW_RENAMES_CHANNEL = "conductor:workflow-renames"`.

## Decisions taken for this rung (Claude's calls, for the owner to check)

1. **A renamed workflow's runs (API needs row 12).** Runs stay under the old name today (Backend above).
   - A. Read runs by identity: a workflow's runs are those whose `workflow_version_id` is one of its versions. The list, `latest_run` and saved outputs follow without a write, but the live-run guard is a unique index on the name, so it needs a migration to key on the workflow, and every read needs the workflow's version ids.
   - **B (recommended). Move them with the workflow.** A save that moves a workflow, and `ProjectWorkflows.rename`, then set `workflow_name` to the new name on each run of the project and old name whose `workflow_version_id` is one of the workflow's versions, and on those runs' saved step outputs, in one transaction of the run store. The index keeps holding a live run against the new name, and no read changes. Runs of no stored version (a notebook's) keep the old name. The workflow store and the run store can be separate stores (a git document store beside SQLite), so the move follows the save and is not one write with it: a move that fails is logged and leaves the runs under the old name, as today; a start in flight across the rename can leave its one run under the old name. The contract's `save_workflow` description says the runs move.
   - C. No backend change. After a rename the Runs tab is empty, Last run reads "Never run", and a run live across the rename does not stop a second one. Row 12 stays "later".
2. **Where Decision 1's change goes.** In this PR, as Task 1, below the UI tasks: it is small, it is what row 12 asks rung 10 to settle, and the frontend's runs-follow tests need it. The alternative is a backend rung 10a below this one. If the owner picks C, Task 1 is dropped and the tests that expect runs to follow (Task 3 `lists the workflow's runs under its new name`, Task 6's journey) are inverted to expect none.
3. **What a rename writes.** The stored head the editor holds (`storedWorkflowQueryOptions`; read with `fetchQuery` first when the cache has none, as from a grid row), with `workflow.name` set to the new name, `title` and `description` of that version (as a save keeps the stored title, rung 4c), and `If-Match` of its `version_id`. The draft's edits are not saved by a rename; they move (Decision 4). The alternative, saving the edits with the rename, makes Rename a second Save version button and refuses a rename while the draft is refused by check. A rename adds a version (vN+1, same title) to the history: main has no rename that writes none (row 42).
4. **The draft moves with it.** `moveWorkflow(project, from, to, "stored", onto)` under the drafts lock, after the server answers:
   - The `stored` slot of `from` becomes the `stored` slot of `to`, its `form.name` set to `to`.
   - Its `baseVersionId` becomes the rename's version when it was the version the rename was made on (`onto = { from: <If-Match>, to: <answer's version_id> }`), as a network draft moves onto its rename's version: the two differ only in the name, so the draft is not stale. A draft on an older version keeps its base, which the move kept valid, and stays stale as it was.
   - Its undo and redo history, `undone` and `revisions` end, as a save ends them: every entry holds the old name.
   - The `draft` slot of `from` (an unsaved new workflow of that name, rung 4) is another workflow and stays.
   - When `to` already holds a `stored` slot (left by an earlier workflow of that name), that slot stays, the moving one stays under `from`, and a warning toast says "<to> already had changes in this browser, so the changes made to <from> were not moved." A refused write says "This browser would not move your changes to <to>." with "They stay in this browser under the old name, <from>." (`move-on-rename.ts`'s words).
5. **Folds and passes.** `moveFolds(project, from, to)` moves the editing folds' key; a version's or a run's folds last only the page and are dropped. Picked passes, open cards and the open table are keyed by run id (`useWorkflowPasses`) and need nothing.
6. **Session-only stores keyed by the old name are dropped:** `useWorkflowSaved`'s `saved`, `refused`, `newer` and `handovers`; `useWorkflowRunStarts`' `asking`; the named-argument memory. The bar does not say "Saved v8" after a rename: the rename saved no edit.
7. **The caches.**
   - The answer is written to `storedWorkflowQueryOptions(project, to)` and to `getGetWorkflowQueryKey(project, to, { version })` for its version.
   - Every query under the old name's workflow path (`removePath` of `getGetWorkflowQueryKey(project, from)[0]`) and `workflowRunsQueryOptions(project, from)`, with the older-runs pages, is removed.
   - `getListWorkflowsQueryKey(project)` has the row renamed in place (its `name` and `version`), then is invalidated, so the grid does not flicker; `getListWorkflowRunsQueryKey(project)` and `getListWorkflowVersionsQueryKey(project, to)` are invalidated.
   - Every cached run of the workflow (`getGetWorkflowRunQueryKey` for each id the old runs pages list) is invalidated: rung 9's run view shows a run whose `name` is not the route's as not found.
8. **The URL follows,** through `useFollowRename` with `replace`, keeping `tab`, `step`, `run`, `version` and `draft`: version and run ids survive a rename. A rename from a grid row stays on the project page. The leave guard does not ask: the draft has moved before the navigation, so the old name holds no edits. The route reads the new name afresh on entering it (`readsAgain`), which the written cache answers.
9. **Other tabs and windows** (two browser tabs, or two Electron windows on one profile).
   - **A (recommended).** The renaming tab posts `{ project, from, to }` on `WORKFLOW_RENAMES_CHANNEL`. An editor showing `from` in another tab follows with `replace`, as this one does, and drops its own session-only state for `from` (Decision 6). Where `BroadcastChannel` is absent, nothing is posted or heard.
   - B. The other editor learns on its next action: a save answers the server's 404 `detail` in its toast, and its next read shows rung 3's "No workflow named … It may have been renamed."
   - Either way, edits another tab had not yet written are written under the old name (the drafts store keeps a tab's unwritten slots), where no row shows them. Recorded, not handled.
10. **An unsaved draft** (never stored). Its row and its bar offer Rename…, which moves the `draft` slot in this browser only (no request), and no Make a copy: there is no stored version to copy, and the copy endpoint takes no document (row 41). Its editor follows with `draft=true` kept.
11. **Names and refusals.**
    - The field is checked before sending with `workflowNameProblem(name, taken)`, where `taken` is the project's stored names and unsaved draft names, less the workflow's own name for Rename; the New workflow dialog's words, which mockup 19 draws: "This project already has a workflow named retire-coal."
    - The server's 409 `workflow-exists` shows its `detail` under the field; 422 likewise.
    - 412 on Rename or on a copy of the current version: the head is read again (`fetchQuery`, `staleTime: 0`) and the dialog says "Someone saved a newer version since you opened this. Rename again to rename it." (copy: "… Make the copy again to copy it."). The draft is then stale and rung 4c's banner shows as usual.
    - Any other refusal shows the server's `detail` above the field, as `make-copy-dialog.tsx` does; no answer says "Could not rename the workflow. Try again." / "Could not make the copy. Try again."
12. **A workflow whose current version does not read back** (`stored.workflow === null`). Rename has no document to send: the dialog refuses with the stored `unreadable_reason` and sends nothing. Make a copy is sent, and its 409 `workflow-unreadable` shows the server's `detail`. Both items stay in the menu: from a grid row the head is unread until the dialog opens.
13. **One write at a time.** While a rename is sent (`renameMutationKey(project, name)`), Save version, Run ▾, Restore this version and Discard are disabled; while a save, a restore, a start or a rename is in flight, the menu's Rename… is disabled. A live run does not disable Rename: with Decision 1 B the run moves and still holds the workflow.
14. **Make a copy.**
    - The source is the current version with `If-Match` of the head the editor holds (read first from a grid row), or, in rung 6's version view, the viewed version as `version_id` with no `If-Match`. A run view copies the current version.
    - The draft's edits stay with the original and are not copied (row 41).
    - `title` is left out: the server titles the copy.
    - The name is suggested as `<name>-copy`, then `<name>-copy-2`, … (`suggestCopyName`), the first one `taken` lacks.
    - On 201 the answer is written to `storedWorkflowQueryOptions(project, copy)`, the list is invalidated, the toast says "Copy saved", and the editor opens the copy (a push), as network copy does.
15. **The dialogs.**
    - Rename: `RenameDialog` with `kind: "workflow"`, title "Rename workflow". `RenameDialog` gains a pending label for every kind, "Renaming…", as mockup 19 draws; a project's rename then shows it too.
    - Make a copy: `WorkflowMakeCopyDialog`, built like `RenameForm` (`FloatingField`, `Input`, Cancel and the action), title "Make a copy of <name>", action "Make a copy", pending "Making a copy…". Main's `MakeCopyDialog` is not reused: its project and version pickers are a network's, and mockup 19 draws neither.
16. **The menu.** `WorkflowMenu` on the bar, right of Run ▾ (or of Cancel run), in every view: editing, a version, a run. Its trigger and items are `NetworkMenu`'s: ghost icon button "Workflow menu", `PencilIcon` "Rename…", `CopyIcon` "Make a copy…". Mockup 19 draws the items without icons; the icons follow the rest of the app, and the PR names the difference. The grid's `ActionsCell` ("Actions for <name>") gives a stored row Rename… and Make a copy…, and an unsaved row Open, Rename… and Discard.
17. **Words.** The rename's toast is "Workflow renamed" (`Network renamed`'s pattern); the copy's "Copy saved".
18. **The journey.** `frontend/e2e/workflows.spec.ts` gains rename and copy, completing "copy and rename".

## Review Focus

1. **Rename with unsaved changes, then Save.** The bar still reads "Unsaved · 2 changes"; Save sends `PUT …/workflows/<new>` with `workflow.name` = new and `If-Match` of the rename's version, answers 200, not 412, and does not rename the workflow back. Task 3: `moves the unsaved changes to the new name`.
2. **Rename while viewing a run of the workflow.** The URL keeps `run`, the banner still names the run, the Runs tab lists every earlier run under the new name, and no "not one of this workflow's runs" notice shows. Task 3: `keeps a viewed run across a rename`.
3. **A run live across the rename.** The bar still shows it live with Cancel run, and a start under the new name is refused while it runs. Task 1: `a live run moved with its workflow still holds it`; Task 3: `keeps a live run on the bar across a rename`.
4. **The same workflow open in two windows.** The other editor follows to the new name with its tab and step; an editor showing another workflow does not move. Task 5: `follows a rename made in another window`, `stays on another workflow`.
5. **An unsaved new workflow and a stored one of the same name** (rung 4's two slots). Renaming the stored one moves only its `stored` slot; the Unsaved row keeps the old name and still opens. Task 2: `moves only the slot it is asked to`; Task 3: `leaves an unsaved draft of the old name where it is`.

---

### Task 1: A rename takes the workflow's runs (backend)

**Files:**
- Modify:
  - `backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/workflow_run_store.py`: `move_workflow` on `WorkflowRunStore` and `AsyncWorkflowRunStore`, with its contract in the docstring.
  - `adapters/outbound/_workflow_run_statements.py`: `build_workflow_move(...)` (the runs `UPDATE` and the saves `UPDATE`).
  - `adapters/outbound/postgresql/workflow_run_store.py`, `adapters/outbound/sqlite/workflow_run_store.py`: run both statements in one transaction.
  - `adapters/outbound/sync_wrappers.py`, `threaded_wrappers.py`, and every test double that implements the protocol (`grep -rn "def list_unowned_runs" backend`).
  - `backend/libs/tz_ps_workflow/src/tz_ps_workflow/_project_workflows.py`: `save` with a `moved_from` other than the new name, and `rename`, call the move after the warehouse write; a failure is logged (`logger.exception`) and the save still answers.
  - `backend/libs/tz_ps_http/src/tz_ps_http/workflow_routes.py`: `save_workflow`'s description; `contracts/openapi/core-api.yaml` `save_workflow` description: "The move also takes the workflow's runs and their saved step outputs to the new name; a run of no stored version keeps the name it ran under." Regenerate as `frontend-sdk/CLAUDE.md` says.
- Test: `backend/libs/tz_ps_datawarehouse/tests/test_workflow_run_store.py` (both adapters, as the file runs them); `backend/tests/features/stored_workflows.feature` with its steps.

**Interfaces:**
- `move_workflow(self, project: str, from_name: str, to_name: str, version_ids: Collection[str]) -> int`: sets `workflow_name = to_name` on each run with `project`, `workflow_name == from_name` and `workflow_version_id in version_ids`, and on those runs' rows of the saved step outputs; answers how many runs moved. An empty `version_ids` moves nothing.

- [ ] Step 1: Tests.
  - Store: `test_a_workflow_move_takes_its_stored_runs_and_their_saves`, `test_a_workflow_move_leaves_a_run_of_no_stored_version` (`workflow_version_id` None), `test_a_workflow_move_leaves_another_projects_runs`, `test_a_live_run_moved_with_its_workflow_still_holds_it` (a second live create under `to_name` raises `WorkflowRunInProgressError`).
  - Feature: `Scenario: A renamed workflow keeps its runs` (run `raise-gas`, save it as `raise-gas-price`: `GET …/workflow-runs?workflow=raise-gas-price` lists the run, `?workflow=raise-gas` lists none, `GET …/workflows` has no `raise-gas` row and gives `raise-gas-price` that `latest_run`).
- [ ] Step 2: Run them, and see them fail.
- [ ] Step 3: Implement Decision 1 B.
- [ ] Step 4: Run them, then `tests/features` for stored workflows and the run starts (`pytest backend/tests/test_features.py -k "stored or run_from" -n 4`): pass. `make -C backend lint typecheck` and the contract check pass.
- [ ] Step 5: Commit `NO-TICKET: Move a workflow's runs with it when it is renamed`.

### Task 2: Moving a draft and its folds

**Files:**
- Modify: `frontend/src/features/workflows/use-workflow-drafts.ts` (`moveWorkflow`), `use-workflow-folds.ts` (`moveFolds`).
- Test: `use-workflow-drafts.test.ts` (extend), `workflow-folds.test.tsx` (extend).

**Interfaces:**
- `moveWorkflow(project: string, from: string, to: string, slot: DraftSlot, onto?: { from: string; to: string }): Promise<"moved" | "kept" | "none">`: Decision 4. Flushes first, then works under the lock from what is stored, like `moveProject`; this tab's unwritten edits to the slot move with it. `"kept"` when `to` already holds `slot`; `"none"` when `from` holds no `slot`. Rejects, changing nothing, when the browser refuses the write.
- `moveFolds(project: string, from: string, to: string): void`.

- [ ] Step 1: Tests. Drafts: `moves a stored workflow's changes to the new name` (form, edits; `form.name` is `to`), `puts the moved changes on the rename's version` (`onto`), `keeps the base of changes made on an older version`, `ends the undo history of moved changes`, `moves only the slot it is asked to` (`draft` and `stored` of one name), `keeps the changes under the old name when the new name holds some` (`"kept"`), `moves this tab's unwritten changes`, `changes nothing when the browser refuses the move`. Folds: `moves a workflow's folds to its new name`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run both files: pass.
- [ ] Step 5: Commit `NO-TICKET: Move a workflow's browser draft and folds to a new name`.

### Task 3: The menu and Rename

**Files:**
- Create: `features/workflows/workflow-menu.tsx`, `use-rename-workflow.ts` (the store), `use-workflow-rename.ts` (the write and the hand-over), `workflow-rename-dialog.tsx`.
- Modify: `features/forms/rename-dialog.tsx` (`kind: "workflow"`, "Renaming…"), `routes/_shell.tsx` (mount `WorkflowRenameDialog`), `workflow-bar.tsx` (the menu; Decision 13's disabling), `workflows-table.tsx` (`ActionsCell`), `use-save-workflow.ts`, `use-restore-workflow.ts`, `use-start-workflow-run.ts` (disabled while renaming), `use-workflow-saved.ts` and `use-workflow-run-starts.ts` (`forgetWorkflow(project, name)` on each), `constants.ts`.
- Test: `features/workflows/workflow-rename.test.tsx`; `routes/_shell/projects/$project/-index.test.tsx` (extend).

**Interfaces:**
- `useRenameWorkflow`: `create<{ target: { project: string; name: string; isDraft: boolean } | null; open(target): void; close(): void }>`.
- `useWorkflowRename(): (target: { project: string; name: string; isDraft: boolean }, to: string) => Promise<string | undefined>`: resolves the refusal to show, or undefined once renamed; Decisions 3–8 and 10–12.
- `renameMutationKey(project: string, name: string): readonly unknown[]`.
- `forgetWorkflow(project: string, name: string): void` on `useWorkflowSaved` and `useWorkflowRunStarts`.
- `WorkflowMenu({ project, name, isDraft, versionId }: { project: string; name: string; isDraft: boolean; versionId?: string })`.

- [ ] Step 1: Tests (stored `raise-gas` v7 titled "Raise gas", runs r2 and r1; stored `retire-coal`):
  - `offers Rename and Make a copy from the bar's menu`.
  - `renames a workflow from the bar and follows it` (`?tab=step&step=solve`: `PUT …/workflows/raise-gas` with `workflow.name` "raise-gas-price", `title` "Raise gas", `If-Match` v7; the URL is `/workflows/raise-gas-price?tab=step&step=solve`, replaced; the crumb reads raise-gas-price; "Workflow renamed").
  - `moves the unsaved changes to the new name` (two edits; the bar reads "Unsaved · 2 changes"; Save sends `PUT …/workflows/raise-gas-price` with `If-Match` v8 and `workflow.name` "raise-gas-price").
  - `keeps the folds of a renamed workflow`.
  - `leaves without asking after a rename` (two edits; no leave dialog).
  - `leaves an unsaved draft of the old name where it is`.
  - `refuses a name the project has` (retire-coal: "This project already has a workflow named retire-coal."; no request) and `refuses a name outside the rule`.
  - `shows the server's refusal of a name` (409 `workflow-exists` detail under the field).
  - `shows Renaming… while it is sent` (held; Save version and Run disabled).
  - `says someone saved a newer version` (412, then the head re-read: Decision 11's sentence).
  - `says why a workflow that cannot be read is not renamed` (`workflow: null`, `unreadable_reason`).
  - `lists the workflow's runs under its new name` (`?tab=runs`: the runs read under raise-gas-price list r2 and r1).
  - `keeps a viewed run across a rename` (`?run=<r1>`: the banner stays).
  - `keeps a live run on the bar across a rename`.
  - `renames an unsaved draft in this browser only` (no request; `?draft=true` kept; the project page lists the Unsaved row under the new name).
  - `says when the changes stay under the old name` (Decision 4's "kept" toast).
  - Project page: `renames a workflow from its row` (stays on the page; the row reads raise-gas-price), `offers Open, Rename and Discard on an unsaved row`.
- [ ] Step 2: Run `pnpm -C frontend exec vitest run src/features/workflows/workflow-rename.test.tsx`, and see them fail.
- [ ] Step 3: Implement Decisions 3–8, 10–13 and 15–17, porting the prototype's save with the new name.
- [ ] Step 4: Run it, `routes/_shell/projects/$project/-index.test.tsx`, `workflow-bar.test.tsx`, `workflow-save.test.tsx`, `workflow-restore.test.tsx`, `workflow-leave.test.tsx` and the project rename's tests (`grep -rl "Rename project" frontend/src --include=*.test.tsx`): pass.
- [ ] Step 5: Commit `NO-TICKET: Rename a workflow from its menu, carrying its draft, folds and runs`.

### Task 4: Make a copy

**Files:**
- Create: `features/workflows/use-make-workflow-copy.ts` (the store), `workflow-make-copy-dialog.tsx`.
- Modify: `routes/_shell.tsx` (mount it), `workflow-menu.tsx` and `workflows-table.tsx` (open it), `utils.ts` (`suggestCopyName`), `constants.ts`.
- Test: `features/workflows/workflow-make-copy.test.tsx`; `utils.test.ts` (extend).

**Interfaces:**
- `useMakeWorkflowCopy`: `create<{ source: { project: string; name: string; versionId?: string } | null; open(source): void; close(): void }>`.
- `suggestCopyName(name: string, taken: ReadonlySet<string>): string`.
- `WorkflowMakeCopyDialog()`.

- [ ] Step 1: Tests. `utils.test.ts`: `suggests a copy's name, then the next free one`. `workflow-make-copy.test.tsx`:
  - `suggests the name of a copy` ("raise-gas-copy"; with it taken, "raise-gas-copy-2").
  - `makes a copy of the current version and opens it` (`POST …/workflows/raise-gas:copy`, body `{ name: "raise-gas-copy" }`, `If-Match` v7; "Copy saved"; the URL is `/workflows/raise-gas-copy`).
  - `copies the version viewed` (`?version=<v6>`: body `version_id` v6, no `If-Match`).
  - `leaves the unsaved changes with the original` (two edits: the copy opens with none; raise-gas still has two).
  - `refuses a taken name`, `shows the server's refusal of a name` (409), `says someone saved a newer version` (412), `shows the server's reason a version cannot be copied` (409 `workflow-unreadable`).
  - `shows Making a copy… while it is sent`.
  - `makes a copy from a row`, and `offers no Make a copy for an unsaved draft`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement Decisions 11, 12, 14 and 15.
- [ ] Step 4: Run it and `workflow-rename.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Make a copy of a workflow from its menu`.

### Task 5: Other windows follow a rename

**Files:**
- Create: `features/workflows/workflow-renames.ts` (`announceWorkflowRenamed`, `subscribeWorkflowRenamed`), `use-follow-workflow-rename.ts`.
- Modify: `use-workflow-rename.ts` (announce), `workflow-editor-frame.tsx` (follow).
- Test: `features/workflows/workflow-rename-follow.test.tsx`, with `test/other-tabs.ts`'s pattern for a second tab's messages.

**Interfaces:**
- `announceWorkflowRenamed(project: string, from: string, to: string): void`.
- `subscribeWorkflowRenamed(listener: (renamed: { project: string; from: string; to: string }) => void): () => void`.
- `useFollowWorkflowRename(project: string, workflow: string): void`.

- [ ] Step 1: Tests: `follows a rename made in another window` (`?tab=code&step=solve` keeps both), `stays on another workflow`, `forgets the old name's save state when it follows`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement Decision 9 A. If the owner picks B, drop this task.
- [ ] Step 4: Run it and `workflow-rename.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Follow a workflow renamed in another window`.

### Task 6: The journey, the spec, catalogues, screenshots and the PR

- [ ] Step 1: Extend `frontend/e2e/workflows.spec.ts` with `renames a workflow and makes a copy`:
  - Arrange: rung 7's `run-demo`, run once through the API and wait for it to end; make one edit in the editor.
  - Act: ⋯ → Rename… to `run-demo-2`; then ⋯ → Make a copy….
  - Assert: the URL names `run-demo-2`; the bar reads "Unsaved · 1 change"; the Runs tab lists the run; Save version answers; the copy opens as `run-demo-2-copy` with version 1 and no unsaved changes; the project page lists both and no `run-demo`.

  Run only `pnpm -C frontend exec playwright test e2e/workflows.spec.ts -g "renames"` (after `make -C frontend build`).
- [ ] Step 2: The spec copy on this branch: API needs rows 12, 41 and 42, exactly as the epic branch's spec has them. Run `make -C frontend extract`. Commit the e2e test, the spec and the catalogues with `NO-TICKET: Add the rename and copy journey, and extract the menu's messages`.
- [ ] Step 3: Screenshots at 1440×900, light and dark, design beside build:

  | Mockup | State | Build capture |
  |---|---|---|
  | 19 | The workflow menu on the bar | Decision 16's icons named |
  | 19 | Rename workflow | — |
  | 19 | Renaming…, and the taken name refused | — |
  | 19 | Make a copy of raise-gas | — |
  | 01 | A stored row's ⋯ open, and an unsaved row's | — |

  Then the **undrawn states**, each beside the screen whose pattern it borrows and captioned with its Decision:
  - Making a copy…, and a copy refused (15, 11, beside mockup 19's Rename pending and refused)
  - the newer-version refusal in the Rename dialog (11, beside mockup 19)
  - an unreadable workflow's Rename refusal (12, beside mockup 19)
  - the "kept" toast (4, beside a network rename's)
  - the menu in a version view and in a run view (16, beside mockups 17 and 16)

  Run the backend with `HOME=<scratch> backend/.venv/bin/tz-ps-http --root <worktree>/.context/tz_ps_conductor`, where `<scratch>/tz-ps-conductor/config.json` holds `{"http_server": {"host": "127.0.0.1", "port": <api port>}}`. Run Vite with `VITE_API_PROXY_TARGET=http://127.0.0.1:<api port> pnpm exec vite dev --host 127.0.0.1 --port <port>` in `frontend/`. Before capturing, set `localStorage["conductor.welcome-seen"] = "true"` and reload. Draw the pending, refused and newer-version states with `page.route` on `**/workflows/**`. Reuse the capture scripts (`shoot-4c.cjs`, `render-mockups.mjs`) in `/private/tmp/claude-501/-Users-jamesdunkerley-repos-tz-ps-conductor/24b66f6c-34be-4e4d-a668-53f9a9c3079b/scratchpad`. Commit the PNGs to `pr-assets` under `pr-<n>/` and embed them in the PR description.
- [ ] Step 4: Push. Open a draft PR against 9's branch, titled `NO-TICKET: Workflow editor rung 10: Rename and Make a copy`. Its body lists:
  - Decisions 1–18, for the owner to check, calling out those that depart from the spec's or the mockups' letter, or reach past the frontend:
    - the backend now moves a renamed workflow's runs (1, 2)
    - a rename writes a version and does not save the draft's edits (3)
    - other windows follow a rename (9)
    - "Renaming…" shows on a project's rename too (15)
    - the menu's items carry icons (16)
  - The undrawn states of Step 3.
  - API needs rows 12 (settled), 41 and 42.

  CI runs `make check`.
- [ ] Step 5: `git status --short` is empty, and `git log --oneline -1` is the last commit.
