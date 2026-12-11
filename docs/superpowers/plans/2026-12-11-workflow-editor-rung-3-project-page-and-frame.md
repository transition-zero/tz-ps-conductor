# Workflow editor, rung 3: workflows on the project page, and the editor's frame — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A project lists its workflows, a new one can be started, and opening one shows the editor's frame: crumbs, the bar, an empty designer and the dock.

**Architecture:** A browser draft store (ported subset of the prototype's `use-workflow-draft.ts`) holds unsaved workflows. The project page gains a Workflows section copied from the networks grid; a New workflow dialog is mounted once in `_shell.tsx`. A new route `/projects/$project/workflows/$workflow` renders the frame, with the dock tab, selected step, and viewed run or version in search params.

**Tech Stack:** React, TanStack Router + Query + Form, zustand (`persist`), Lingui, Tailwind, `ui/` (shadcn/base-ui), vitest + testing-library + MSW, generated `@tz-ps-conductor/sdk`.

**Spec:** `docs/specs/2026-12-11-workflow-editor-design.md` — Decided 1–2, 6; Proposed: Crumb, List, New workflow, Routes, Unavailable, Draft; Rungs item 3; Mockups 01, 02, 03, 10.

**Source to port:** `origin/poc/workflow-editor-functions:frontend-next/src/features/workflows/` — `use-workflow-draft.ts`, `names.ts`, `new-workflow-dialog.tsx` (logic only; markup is rebuilt on `main`'s parts).

## Global Constraints

- `frontend/CLAUDE.md` throughout: one exported component per file named for it; values in `constants.ts`, helpers in `utils.ts`, each hook in its own `use-*.ts`; Lingui for every string (`make -C frontend extract`); TanStack Form for every form; tests with `renderWithRouter` + `server.use(<SDK msw handler>)`, never asserting a faker value; only tests import MSW.
- No new tokens; no unneeded UI text (owner rule): no help lines or descriptions of the obvious.
- A UI PR carries design-vs-build screenshots, light and dark, 1440×900, on the `pr-assets` branch (one folder per PR), embedded in the PR description.
- Branch `feature/no-ticket-workflow-editor-rung-3-project-page`, off rung 2's branch.
- Commit prefix `NO-TICKET:`; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Done means `make -C frontend check` passes (lint incl. `lingui check sync`, typecheck, test, build, mocks-check). Run it once at the end; targeted `vitest` runs before that, at most 4 workers.

## Decisions taken for this rung (Claude's calls)

1. The Workflows section has its own URL params, `wsearch` and `wsort`, with `WORKFLOWS_SORTS` (`name`, `-name`, `updated`, `-updated`; default `-updated`), added to `validateProjectSearch`.
2. The section shows whether or not the project has networks: under the networks grid, or under the start cards.
3. `SearchBox` gains `kind: "workflows"` (label "Search workflows").
4. The draft store ports only what rung 3 uses: `drafts`, `open`, `reset`, `discard`, `buildDraftKey`, and the `edits` count; localStorage key `conductor.workflow-drafts`, `partialize` as the prototype. Rung 4 adds `edit`, `undo`, `redo`, `rebase`, `markSaved`.
5. A new workflow's name follows the prototype's `WORKFLOW_NAME = /^[a-z][a-z0-9-]*$/`; it is suggested as `new-workflow`, `new-workflow-2`, …; it is taken when a stored workflow or a local draft in the project has it, or it is `new` (reserved).
6. Editor search params: `tab` (`output` | `step` | `code` | `runs`, default `output`), `step`, `run`, `version`; a plain `validateSearch` function like `validateProjectSearch`.
7. `WorkspaceTabs` hide when the `workflow` param is set (`shell-frame.tsx:19`). `TopBar` shows `ProjectCrumb` with its trailing slash and a new `WorkflowCrumb` (in `crumbs.tsx`, beside `NetworkCrumb`, using the private `Switcher`) listing the project's stored workflows and local drafts, footer "New workflow". The version badge waits for rung 6.
8. Opening a name: a local draft with no stored version opens from the draft; otherwise `getWorkflow` — 404 → "No workflow named X" / "It may have been renamed." / **Back to <project>**; failure → `ReadFailed`; pending → the skeleton of mockup 10.
9. `workflow_runs` unavailable: the section and the route show `EmptyState` "Workflows are not available here" with the capability's `detail`; no New workflow. A pending or failed capabilities read counts as available (`keeps-history.ts` precedent).
10. The dock: `ResizablePanelGroup` horizontal as `grid-beside-panel.tsx`, its own persisted width (`conductor:workflow-dock-width`, default 400px, min 280px). Each tab shows its empty state in rung 3: Output "Select a step to see what it gave in the run.", Step "Select a step.", Code the skeleton until rung 4, Runs "No runs yet" (copy from mockups 15/04).
11. The bar in rung 3 holds only the draft badge (`Unsaved` / `Unsaved · N changes` with Discard for a draft) and the ⋯ placeholder is left out; Save, Run, the problems pill and Collapse all arrive with the rungs that make them work (4, 7, 5). No dead buttons.
12. `test/server.ts` gains a default `getListWorkflowsMockHandler(() => ({ items: [] }))`.

## Review Focus

1. A project with workflows known only from runs (`version: null`): they are not listed. (Task 2, `hides workflows only a run names`.)
2. A draft whose name is later taken by someone else's save: the Unsaved row still lists it and opening it does not overwrite the stored one. (Task 2, `lists an unsaved draft beside a stored workflow of the same name`; Task 4, `opens the stored workflow when no local draft is newer`.)
3. A name with odd characters in the URL (`raise%20gas`, `..`): not found, never a crash. (Task 4, `answers not found for a name no workflow can have`.)
4. Two projects with a draft of the same name: each project lists only its own. (Task 1, `keeps drafts apart by project`.)
5. Electron: the dock width and drafts survive a window reload. (Task 1, `keeps a draft across a reload`; Task 4, `keeps the dock width`.)

---

### Task 1: The browser draft store

**Files:** Create `frontend/src/features/workflows/use-workflow-drafts.ts`, `frontend/src/features/workflows/constants.ts`, `frontend/src/features/workflows/utils.ts` (`buildDraftKey`, `isWorkflowName`, `suggestWorkflowName`); Test `frontend/src/features/workflows/use-workflow-drafts.test.ts`.

**Interfaces:**
- Produces: `useWorkflowDrafts` (zustand + `persist`, key `conductor.workflow-drafts`) with `drafts: Record<string, WorkflowDraft>`, `open(key, form, baseVersionId?)`, `reset(key, form, baseVersionId?)`, `discard(key)`; `WorkflowDraft = { form: WorkflowForm; baseVersionId?: string; edits: number }`; `buildDraftKey(project, name) => \`${project}/${name}\``; `listProjectDrafts(drafts, project) => { name: string; draft: WorkflowDraft }[]`; `WORKFLOW_NAME`; `isWorkflowName(name)`; `suggestWorkflowName(taken: Set<string>) => string`.

- [ ] Step 1: Tests: `creates an empty draft with no version`, `keeps drafts apart by project`, `discards a draft`, `keeps a draft across a reload` (rehydrate from localStorage), `suggests new-workflow, then new-workflow-2`, `refuses new and names outside the rule`. Reset the store between tests with the repo's `test/zustand.ts` helper.
- [ ] Step 2: Run, fail. `pnpm -C frontend vitest run src/features/workflows/use-workflow-drafts.test.ts`.
- [ ] Step 3: Implement from the prototype (subset per Decision 4).
- [ ] Step 4: Run, pass. Step 5: commit `NO-TICKET: Keep unsaved workflows in the browser`.

### Task 2: The Workflows section

**Files:** Create `frontend/src/features/workflows/workflows-section.tsx`, `workflows-table.tsx` (copy of `features/networks/networks-table.tsx`'s shape); Modify `features/projects/project-page.tsx` (render the section, Decision 2), `features/projects/utils.ts:58-66` (`wsearch`, `wsort`), `components/search-box.tsx:13,40` (`"workflows"`), `test/server.ts` (Decision 12); Test `frontend/src/routes/_shell/projects/$project/-index.test.tsx` (extend).

**Interfaces:**
- Consumes: `getListWorkflowsQueryOptions(project)` (`generated/workflow-runs`), Task 1's `useWorkflowDrafts`, `listProjectDrafts`; `RunStatusDot`, `RunStatusLabel`, `useRelativeTime`, `EmptyState`, `DataGrid`, `toGridSort`/`fromGridSort`.
- Produces: `WorkflowsSection({ project })`.

- [ ] Step 1: Tests (in the project page test file): `lists stored workflows with their last run and update time` (assert names and the status words from `RunStatusLabel`, not faker values: give the handler fixed rows), `hides workflows only a run names`, `lists an unsaved draft first, marked Unsaved`, `lists an unsaved draft beside a stored workflow of the same name`, `sorts by name and keeps the sort in the URL` (`wsort`), `filters by the search box` (`wsearch`), `shows No workflows yet with New workflow when there are none`, `shows the failed read with Try again`, `shows the unavailable state with the capability's detail`, `shows the section when the project has no networks`.
- [ ] Step 2: Run, fail. Step 3: Implement; the section header is an `h2` "Workflows" with `SearchBox kind="workflows"` and an outline **New workflow** button (opens Task 3's store); the Unsaved row's ⋯ offers Open and Discard. Step 4: Run, pass. Step 5: commit `NO-TICKET: List a project's workflows on its page`.

### Task 3: New workflow dialog

**Files:** Create `frontend/src/features/workflows/use-new-workflow.ts` (`create<{ project?: string; open(project): void; close(): void }>`), `new-workflow-dialog.tsx` (copy `features/projects/new-project-dialog.tsx`'s structure); Modify `routes/_shell.tsx:22-50` (mount it); Test `frontend/src/features/workflows/new-workflow-dialog.test.tsx`.

**Interfaces:** Consumes Task 1; `getListWorkflowsQueryOptions`. Produces `useNewWorkflow`, `NewWorkflowDialog`.

- [ ] Step 1: Tests: `suggests the next free name`, `refuses a name a stored workflow or a draft has` ("This project already has a workflow named X."), `refuses a name outside the rule` (message from `isWorkflowName`), `creates a draft and opens the editor` (assert the draft exists and the location is `/projects/Demo/workflows/<name>`).
- [ ] Step 2: Run, fail. Step 3: Implement with TanStack Form, `FloatingField`, `nextNewName`-style seeding via `suggestWorkflowName`. Step 4: Run, pass. Step 5: commit `NO-TICKET: Start a new workflow from a dialog`.

### Task 4: The editor route and frame

**Files:** Create `frontend/src/routes/_shell/projects/$project/workflows/$workflow.tsx`; `features/workflows/workflow-editor-frame.tsx`, `workflow-bar.tsx`, `workflow-dock.tsx`, `use-workflow-dock-width.ts`, `validate-editor-search` in `utils.ts`; Modify `features/shell/shell-frame.tsx:19`, `features/shell/top-bar.tsx:19-52`, `features/shell/crumbs.tsx` (add `WorkflowCrumb`); regenerate `routeTree.gen.ts` (`make -C frontend routes`); Test `frontend/src/routes/_shell/projects/$project/workflows/-$workflow.test.tsx`.

**Interfaces:** Consumes Task 1; `getGetWorkflowQueryOptions(project, name)`, `getGetCapabilitiesQueryOptions`, `isApiNotFound`, `ReadFailed`, `ResizablePanelGroup`/`ResizablePanel`/`ResizableHandle`, `Tabs`. Produces the route, `WorkflowCrumb({ project, name })`, `EditorSearch = { tab: DockTab; step?: string; run?: string; version?: string }`, `DockTab`.

- [ ] Step 1: Tests: `opens a new draft with Unsaved on the bar and no workspace tabs`, `opens a stored workflow` (crumb shows its name), `opens the stored workflow when no local draft is newer`, `answers not found for an unknown name with Back to Demo`, `answers not found for a name no workflow can have`, `shows the failed read with Try again`, `shows the unavailable state`, `switches dock tabs and keeps the tab in the URL`, `keeps the dock width` (persisted value applied on mount), `lists the project's workflows in the crumb switcher`.
- [ ] Step 2: Run, fail. Step 3: Implement. The route loads with `beforeLoad` + `queryAgainIfCancelled` (skipped when a local draft with no version exists), `throw notFound()` on 404, `pendingComponent` the skeleton. Step 4: Run, pass. Step 5: commit `NO-TICKET: Open a workflow in the editor's frame`.

### Task 5: Check, screenshots, PR body

- [ ] Step 1: `make -C frontend extract`, then `make -C frontend check`; passes.
- [ ] Step 2: Screenshots, light and dark, 1440×900, design (from `docs/specs/2026-12-11-workflow-editor-mockups/` 01, 02, 03, 10) beside build: project page with workflows and an Unsaved row; empty section; New workflow dialog; a new workflow's frame; not found; unavailable. Run the app with `make dev` (Vite with `--host 127.0.0.1`) or the frontend test server as the repo's screenshot script does. Commit them to `pr-assets` under `pr-<number>/` and embed in the PR description.
- [ ] Step 3: `git status --short` empty; `git log --oneline -1` is the last commit.
