# Workflow editor, rung 6: read-only views and History — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The version badge `V7 ▾` in the top bar opens the workflow's versions. Picking an older one shows it on the canvas and in the dock, read-only, under a banner: "Viewing version 6", when it was saved, **Back to editing** and **Restore this version…**. Restore confirms, then stores that version's code as a new version and returns to editing it. The read-only view is one mode of the editor, which rung 9's run view reuses.

**Architecture:** A `useWorkflowView` hook reads the route's `version` search param into a view: editing, or a version with its `StoredWorkflow` read by `GET …/workflows/{name}?version=`. `useWorkflowEditing` gains `isReadOnly`. In a read-only view it gives `form: null` and an `edit` that does nothing, so every control that already draws 4a's read-only chip for a null form does so. The few that do not are gated on `isReadOnly`. The frame hands the viewed form to the canvas and the Step tab, and the viewed `code` to the Code tab. The draft is not touched. A `WorkflowReadOnlyBanner` holds the shared strip and **Back to editing**. The version banner and the restore dialog are built on it. `WorkflowVersionBadge` sits in `features/shell/crumbs.tsx` on its private `Switcher`, beside the network's `VersionBadge`.

**Tech Stack:** React, TanStack Router (search params) + Query, zustand, Lingui, Tailwind, `ui/dialog`, `ui/skeleton`, `ui/button`, `lib/relative-time`, vitest + testing-library + MSW, Playwright, generated `@tz-ps-conductor/sdk`.

**Spec:** `docs/specs/2026-12-11-workflow-editor-design.md`. This plan covers:
- Decided 2 (the top bar's version badge).
- Proposed: History. Also the read-only banner from "Viewing a run", shared here and reused by rung 9.
- States to draw: "Viewing … an old version: the read-only banner", and "the version list: empty, loading, failed".
- Rungs item 6.
- API needs rows 34 and 35, which this plan adds.
- Mockups 17 (History) and 16 (ViewingRun: where the banner sits, and its look).

**Base:** rung 5b, branch `feature/no-ticket-workflow-editor-rung-5b-frames` (worktree `.claude/worktrees/wf-rung-5b`, head 40b8f83be). Create `feature/no-ticket-workflow-editor-rung-6-history` from its head in a new worktree `.claude/worktrees/wf-rung-6`. Install it as the root `CLAUDE.md` says for a worktree. Open the PR against 5b's branch. When 5b's branch moves, merge it in; never rebase. Never use `git stash`.

**Backend:** none. Main serves everything this rung reads and writes:
- `GET /projects/{p}/workflows/{name}/versions` (`listWorkflowVersions`): every version, oldest first, with `version_number`, `created_at`, `author`, `restored_from` and `copied_from`.
- `GET /projects/{p}/workflows/{name}?version=<id>` (`getWorkflow(project, name, { version })`): a version's `code`, `workflow` and `unreadable_reason`. It answers 404 `version-not-found` for an unknown id.
- `POST …/versions/{version_id}:restore` (`restoreWorkflowVersion`) with a required `If-Match`. It answers 200 with the new `StoredWorkflow`, or 412 `precondition-failed`.

**Source to port (logic only):** the prototype's `workflow-history.tsx` (worktree `.claude/worktrees/try-2407-stats-with-mcp`, `frontend-next/src/features/workflows/`): its restore mutation and cache updates. The prototype had no read-only view of a version. The look comes from main: `VersionBadge` and `VersionItem` in `features/shell/crumbs.tsx`, `RestoreVersion` in `features/shell/restore-version.tsx`, and `RestoreVersionDialog` in `features/networks/restore-version-dialog.tsx`. Reuse their look and copy, not their stores.

## Global Constraints

- Root and `frontend/CLAUDE.md` apply throughout:
  - Comments default to none.
  - One exported component per file, named for it. `crumbs.tsx` already holds every crumb on its private `Switcher`, so the badge joins them there.
  - Values go in `constants.ts`, and each hook in its own `use-*.ts`.
  - Lingui for every string (`make -C frontend extract`).
  - Show the server's `detail` as received.
  - Use British English for text no mockup shows.
- Add no npm dependency and no colour token. The banner uses `bg-brand-soft` and `border-brand-line`, which `run-timeline` already uses.
- Test at a public boundary: `renderWithRouter` + `server.use(<SDK msw handler>)` on the editor's route. Commit no pure unit tests in this rung. Use bare `// Arrange` / `// Act` / `// Assert`.
- Builders run targeted tests only (`pnpm -C frontend exec vitest run <file>`, at most 4 workers, one suite at a time). CI checks the rest.
- Commit prefix `NO-TICKET:`; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. After each commit, `git status --short` is empty and `git log --oneline -1` is that commit.
- Out of 6, with no dead control for any of it: Run ▾ and the run actions (rung 7), outputs (8), the Runs tab, viewing a run and its graph fallback (9), Rename and Make a copy (10), and functions (11–12). The banner takes rung 9's run as a later caller only. This rung builds no `run` branch.

## Decisions taken for this rung (Claude's calls, for the owner to check)

1. **The badge** (Decided 2; mockups 16 and 17). `WorkflowVersionBadge` follows the WorkflowCrumb in the top bar, and has `VersionBadge`'s look: `bg-foreground/5`, `ms-1.5 h-7`, and a chevron.
   - It reads `V7` from the stored workflow's `version_number`. That is main's capital V on the chip; the rows read `v7`.
   - While a version is viewed, it shows `LockIcon` and that version's number, with the label "V6, read-only, open versions". Otherwise the label is "V7, open versions".
   - It is not drawn for an unsaved new workflow (`opens === "draft"`), as mockup 03 shows. It is not drawn either where `workflow_runs` is unavailable, or before the stored workflow is read.
   - The bar's unsaved state stays in the bar (4c), so the chip never takes the warning tint.
2. **The version list** (mockup 17) is a `Switcher` with the search "Find a version".
   - The rows are every version, newest first, in a scroll area. A workflow keeps every version, so the list is not cut to the last 8 as a network's is.
   - Each row shows `v6` in the number slot, a note, and the time from `useRelativeTime` at the end. The notes are:
     - **Latest** on the current version.
     - **from v3** on a version whose `restored_from` names a version in the list.
     - **copy of <workflow>** on a version whose `copied_from` is set.
     - nothing on any other version.
   - There is no title column: every version's title is the workflow's name (row 22).
   - The search matches `v<number>` and the note.
   - The latest row links to the editor without `version`. It carries `CheckIcon` while editing, as the network's does. Every other row links with `version=<id>`, and the viewed one carries "viewing".
   - Each link keeps the `tab` and `step` search params.
   - **Loading:** two `Skeleton` rows. **Failed:** "Could not load the versions." and **Try again**, which refetches. Both are as mockup 17 draws them.
   - The Switcher draws no footer; Make a copy comes in rung 10. `Switcher` is changed to draw its separator only when `footer` is not empty.
3. **Who saved a version is not shown.** `author` is always null until the service has log-in (contract), so "· you" and "by Priya" in mockup 17 have no source. A row or banner shows the author only when it is set. This is logged as API needs row 34.
4. **Mockup 17's footer**, "Not saved yet: a new workflow has no versions.", has no place: a new workflow draws no badge (Decision 1). It is not built, and is recorded as a gap.
5. **What makes the editor read-only.** The route's `version` search param, which `validateEditorSearch` already reads, names a version id. `useWorkflowView` reads it as a version view, except in these cases, which it reads as editing:
   - The editor opens the draft slot.
   - The id is the stored workflow's current `version_id`.

   In either case, `EditorBody` replaces the URL without `version`. The viewed version is read with `getGetWorkflowQueryOptions(project, name, { version })` and `staleTime: "static"`, since a stored version never changes.
6. **The read-only view** (mockup 16's pattern, mockup 17's canvas). `useWorkflowEditing()` gives `form: null`, a no-op `edit` and `isReadOnly: true`. As a result:
   - The canvas draws the viewed form with 4a's read-only chips, as an unreadable stored workflow's sentences were drawn before 4b.
   - None of these show: the (+) gaps, the hover toolbar's ⋯ menu, drag, the node shortcuts (Delete, move, duplicate), **+ Add input**, the condition chips "+ and", "+ or" and "not", renaming a node id, and **Delete step** / **Delete loop** in the Step tab.
   - Selecting a step, folding frames and **Collapse all** still work. They change the view, not the workflow.
   - The draft is untouched, so **Back to editing** returns to it as it was.
7. **The bar while read-only.**
   - It keeps the Unsaved · N changes badge, because those edits still exist and are where Back to editing goes.
   - It hides Undo, Redo, Discard, **Save version** and the problems pill, and turns off ⌘Z, ⇧⌘Z and ⌘S.
   - The newer-version banner is hidden, since it speaks of the draft.
8. **The dock while read-only.**
   - The Step tab shows the viewed form's node, read-only. A `step` search param that names no node of the viewed form selects nothing.
   - The Code tab shows the version's stored `code`, through a second `useWorkflowCheck(project, null, viewed)`, which never sends a check. It is not marked as a draft. The selected step's line is marked when the version holds that step.
   - The draft's check keeps running beneath, so returning to editing does not wait for it.
9. **The banner** (mockups 16 and 17). `WorkflowReadOnlyBanner` sits under the bar, where the newer-version banner sits.
   - It is a full-width strip: `border-b border-brand-line bg-brand-soft px-3.5 py-2 text-sm`, with `role="status"`.
   - Its parts are a heading in medium weight, then the detail in secondary text, then the actions at the end. **Back to editing** (`outline`) is always the first action, and drops `version` and `run` from the search.
   - For a version, the heading is "Viewing version 6" and the detail is "Saved <relative time>", plus " by <author>" when `author` is set.
10. **An old version that will not show** (undrawn; the patterns of 4a and mockup 10).
    - **Unreadable** (`workflow: null`): the designer shows 4a's notice, "This workflow cannot be shown as steps.", with its `unreadable_reason`. The dock opens on Code, and Restore stays offered, since a restore copies code on the server.
    - **Loading:** the designer shows a `Skeleton` canvas, and the banner reads "Viewing version…" with no detail and no Restore.
    - **404 `version-not-found`:** the designer shows `WorkflowEditorNotice` "This version is not in the workflow's history." The banner keeps only Back to editing.
    - **Any other failure:** the notice reads "Could not load this version.", with **Try again**.
11. **Restore** (mockup 17; `RestoreVersion`'s pattern).
    - The banner's primary button is main's "Restore this version…" with `RotateCcwIcon`, not the mockup's bare "Restore this version", because main already has this control.
    - It opens `WorkflowRestoreDialog`, held in the banner's local state. There is one origin, so no store is needed. The dialog has:
      - Title: "Restore version 6?"
      - Description: "It is saved as version 8. Every earlier version stays in the history." Here 8 is the current `version_number` + 1. This is the mockup's sentence, made true for any gap.
      - When the stored slot holds edits, a second line in `text-warning-text`, "Your 3 unsaved changes are discarded." (`plural`). This state is undrawn.
      - **Cancel** and **Restore** (`RotateCcwIcon`).
    - **Restore** sends `restoreWorkflowVersion(project, name, versionId, {}, { headers: { "If-Match": "\"<current version_id>\"" } })`. It is disabled while the stored workflow is unread, while a save of this workflow is in flight (`saveMutationKey`), and while the restore itself is in flight.
    - **On success**, in order:
      1. `setQueryData(getGetWorkflowQueryKey(project, name), restored)`.
      2. Invalidate `getListWorkflowVersionsQueryKey(project, name)` and `getListWorkflowsQueryKey(project)`.
      3. Discard the stored slot.
      4. `useWorkflowSaved.getState().setNumber(project, name, restored.version.version_number)`, so the bar reads "v8 Saved".
      5. Navigate without `version`, with `replace`.
      6. Show the toast "Saved v8", with the description "<name> is back to how version 6 was." (main's restore toast).
    - **On 412:** re-read the workflow (`fetchQuery`, `staleTime: 0`) and invalidate the versions. The dialog stays open with main's alert: "Someone saved a newer version since you opened this. The versions are refreshed; restore again to write on top of it."
    - **Any other refusal:** the alert shows the server's `detail`, or "Could not restore the version. Try again." when there is none.
12. **The history journey** completes here, so its Playwright test is added (spec: "end-to-end journeys … in the rung that completes each journey").

## Review Focus

1. **Viewing an old version while the draft holds edits.** No key, chip or drag in the read-only view changes the draft. Back to editing shows the draft with the same N changes, and ⌘Z there still undoes the last edit. Task 2: `keeps the draft untouched while a version is viewed`.
2. **A `version` that names the current version, or a version on a new workflow.** The editor edits, with no banner, and the URL loses `version`. Task 1: `edits when the version named is the current one`.
3. **Restore after someone else saved.** The 412 refreshes the versions, the dialog's "saved as version N" moves on by one, and a second Restore succeeds. Task 4: `refreshes the versions when someone saved since, and restores on the second try`.
4. **A step selected in the editor that the old version lacks.** The Step tab shows its empty state, the Code tab marks no line, and Back to editing selects it again. Task 2: `selects nothing in a version that lacks the selected step`.
5. **An unknown version id from a stale link.** The editor shows the not-found notice, with Back to editing. Task 2: `shows a version that is not in the history as not found`.

---

### Task 1: The read-only view mode

**Files:**
- Create: `features/workflows/use-workflow-view.ts`.
- Modify:
  - `use-workflow-editing.ts`: `isReadOnly`, a null form and a no-op `edit` in a read-only view.
  - `workflow-editor-frame.tsx`:
    - Give the viewed form to `WorkflowCanvas` and `WorkflowStepPane`.
    - Give the viewed check to `WorkflowCodePane`.
    - Hide the newer-version banner.
    - Replace a `version` the view ignores.
  - `workflow-bar.tsx` (Decision 7).
  - Every editing control Decision 6 lists that does not already hide for a null form: `workflow-add-gap.tsx`, `workflow-node-toolbar.tsx`, `use-workflow-node-drag.ts`, `use-workflow-node-shortcuts.ts`, `workflow-node-id.tsx`, `workflow-step-pane.tsx`, `workflow-frame-pane.tsx`, `workflow-condition-control.tsx`, `workflow-frame-header.tsx`, `workflow-inputs.tsx`, `use-workflow-history-shortcuts.ts`. Find them all by grepping for `edit(`, `useWorkflowNodeActions` and `useWorkflowPicker`.
- Test: `features/workflows/workflow-read-only.test.tsx`.

**Interfaces:**
- Produces:
  - `type WorkflowView = { kind: "editing" } | { kind: "version"; versionId: string; stored: StoredWorkflow | undefined; isNotFound: boolean; isError: boolean; retry: () => void }`. Rung 9 adds `{ kind: "run" … }`.
  - `useWorkflowView(): WorkflowView`.
  - `WorkflowEditing.isReadOnly: boolean`.

- [ ] Step 1: Tests (stored `raise-gas` at v2, version list v1–v2, `?version=<v1 id>` answering v1's form):
  - `draws an old version's steps read-only` (v1's step pills show; no "Add a step" button, no ⋯ menu, no "+ Add input"; a value chip is text, not a button).
  - `shows an old version's code in the Code tab` (`?tab=code`: v1's stored `code`; no "out of date" mark; no check request sent).
  - `hides the draft controls and Save version while a version is viewed` (a stored slot with 2 edits: "Unsaved · 2 changes" shows; Undo, Discard, Save version and the problems pill do not).
  - `edits when the version named is the current one` (`?version=<v2 id>`: chips are buttons, and the router's search loses `version`).
  - `selects and folds in an old version` (click a step: `step` is set, and the Step tab shows it read-only with no Delete step; Collapse all folds the loop).
- [ ] Step 2: Run `pnpm -C frontend exec vitest run src/features/workflows/workflow-read-only.test.tsx`, and see them fail.
- [ ] Step 3: Implement Decisions 5–8.
- [ ] Step 4: Run it, then 4c's `workflow-save.test.tsx`, 5a's `workflow-node-toolbar.test.tsx` and 4b's `workflow-inputs.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Show a workflow read-only while an old version is viewed`.

### Task 2: The read-only banner

**Files:**
- Create: `features/workflows/workflow-read-only-banner.tsx` and `workflow-version-banner.tsx`.
- Modify: `workflow-editor-frame.tsx` (the banner, and Decision 10's designer states).
- Test: `workflow-read-only.test.tsx` (extend).

**Interfaces:**
- Consumes: `useWorkflowView` (Task 1).
- Produces:
  - `WorkflowReadOnlyBanner({ heading, detail, children }: { heading: ReactNode; detail?: ReactNode; children?: ReactNode })`. It draws Back to editing before `children`.
  - `WorkflowVersionBanner({ view }: { view: Extract<WorkflowView, { kind: "version" }> })`. It leaves a `restore` slot that Task 4 fills.

- [ ] Step 1: Tests:
  - `names the version viewed and when it was saved` ("Viewing version 1", "Saved 2h ago"; no "by").
  - `names who saved a version when the server says` (`author: "Priya"`: "by Priya").
  - `goes back to editing` (Back to editing: no banner, chips editable, `version` gone, `tab` and `step` kept).
  - `keeps the draft untouched while a version is viewed` (2 edits; view v1; press Delete on a selected step and ⌘Z; Back to editing: still "Unsaved · 2 changes", the step is there, ⌘Z undoes one).
  - `selects nothing in a version that lacks the selected step` (`step=raise` absent from v1: the Step tab's empty state; no marked code line; after Back to editing, `raise` is selected).
  - `shows a version that is not in the history as not found` (404 `version-not-found`: "This version is not in the workflow's history."; Back to editing shown; no Restore).
  - `shows an old version that cannot be read as steps` (`workflow: null`: 4a's notice with its reason; the dock on Code).
  - `offers to try again when a version will not load` (500, then 200: Try again draws the steps).
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement Decisions 9 and 10.
- [ ] Step 4: Run: pass.
- [ ] Step 5: Commit `NO-TICKET: Name the version viewed in a banner, with Back to editing`.

### Task 3: The version badge and its list

**Files:**
- Modify: `features/shell/crumbs.tsx` (`WorkflowVersionBadge` and a private `WorkflowVersionList`; `Switcher`'s separator), `features/shell/top-bar.tsx`.
- Test: `features/workflows/workflow-history.test.tsx`.

**Interfaces:**
- Produces: `WorkflowVersionBadge({ project, name }: { project: string; name: string })`.
- Consumes: `getListWorkflowVersionsQueryOptions(project, name)`, and `useWorkflowView` for the viewed version.

- [ ] Step 1: Tests (versions v1, v2, v3 with `restored_from` v1's id, and v4 current; `author` null throughout):
  - `opens the versions from the badge, newest first` ("V4, open versions": rows v4 Latest, v3 from v1, v2, v1, each with its time).
  - `names a copy's source` (v1 `copied_from: { workflow: "base-gas", … }`: "copy of base-gas").
  - `finds a version` ("Find a version" "from": only v3).
  - `opens an old version from the list` (v2: the banner reads "Viewing version 2"; the badge reads "V2, read-only, open versions" with the lock; v2's row reads "viewing").
  - `returns to editing from the latest row` (Latest: no banner).
  - `shows the versions loading, and failing with Try again` (a held response: two skeletons; a 500: "Could not load the versions." then Try again lists them).
  - `draws no badge for a new workflow` (`?draft=true`: no "open versions" button).
- [ ] Step 2: Run `pnpm -C frontend exec vitest run src/features/workflows/workflow-history.test.tsx`, and see them fail.
- [ ] Step 3: Implement Decisions 1–4.
- [ ] Step 4: Run it, then `features/shell/top-bar.test.tsx` and `features/shell/versions.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Open a workflow's versions from its version badge`.

### Task 4: Restore this version

**Files:**
- Create: `features/workflows/workflow-restore-dialog.tsx` and `use-restore-workflow.ts`.
- Modify: `workflow-version-banner.tsx` (the button and the dialog).
- Test: `features/workflows/workflow-restore.test.tsx`.

**Interfaces:**
- `useRestoreWorkflow(project: string, name: string): { restore: (versionId: string) => Promise<StoredWorkflow | undefined>; problem: string | undefined; isRestoring: boolean }`. It resolves undefined when nothing was written.
- `WorkflowRestoreDialog({ open, onOpenChange, version }: { open: boolean; onOpenChange: (open: boolean) => void; version: StoredWorkflow })`.

- [ ] Step 1: Tests (current v7; viewing v6):
  - `restores a version as a new one` (Restore this version… → "Restore version 6?", "It is saved as version 8. Every earlier version stays in the history." → Restore: the request carries `If-Match: "<v7 id>"`; the toast "Saved v8"; no banner; the bar reads "v8 Saved"; the badge reads "V8"; the canvas shows v6's steps, editable).
  - `warns that unsaved changes are discarded, and discards them` (3 edits: "Your 3 unsaved changes are discarded."; after Restore, no Unsaved badge).
  - `refreshes the versions when someone saved since, and restores on the second try` (412 with v8 now current: the alert; the description reads "saved as version 9"; the second Restore sends `If-Match` of v8 and succeeds).
  - `shows the server's refusal` (422 with `detail`: the alert reads it; the dialog stays open).
  - `cancels without writing` (Cancel: no request; the banner stays).
  - `restores an old version that cannot be read as steps` (`workflow: null`: Restore is offered and writes).
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement Decision 11, porting the prototype's restore cache updates.
- [ ] Step 4: Run it, and `workflow-read-only.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Restore an old version of a workflow as a new one`.

### Task 5: The journey, catalogues, screenshots and the PR

- [ ] Step 1: Extend `frontend/e2e/workflows.spec.ts` with `views an old version and restores it`:
  - Arrange: create a project through `request`, then a workflow `history-demo` with an input `a` saved as v1. Rename the input to `b` and save as v2.
  - Act: open the badge, pick v1, check the banner and the read-only input `a`, then Restore this version… and Restore.
  - Assert: the badge reads V3, the input strip shows `a` and is editable, and the list shows "v3 from v1".

  Run only `pnpm -C frontend exec playwright test e2e/workflows.spec.ts` (after `make -C frontend build`).
- [ ] Step 2: Run `make -C frontend extract`. Commit the e2e test and the catalogues with `NO-TICKET: Add the history journey, and extract the history messages`.
- [ ] Step 3: Screenshots at 1440×900, light and dark, design beside build:
  - **Mockup 17:** the badge's list open; an old version viewed with its banner; the restore dialog; the list loading and failed.
  - **Mockup 16's banner placement:** the version banner under the bar, beside mockup 16.
  - **Undrawn states,** each beside the screen whose pattern it borrows and captioned with its Decision:
    - the restore dialog with unsaved changes (11)
    - its 412 alert (11)
    - a version not found (10)
    - an unreadable old version (10)
    - the bar while read-only with Unsaved · N changes (7)

  Run the backend with `HOME=<scratch> backend/.venv/bin/tz-ps-http --root <worktree>/.context/tz_ps_conductor`, where `<scratch>/tz-ps-conductor/config.json` holds `{"http_server": {"host": "127.0.0.1", "port": <api port>}}`. Run Vite with `VITE_API_PROXY_TARGET=http://127.0.0.1:<api port> pnpm exec vite dev --host 127.0.0.1 --port <port>` in `frontend/`. Before capturing, set `localStorage["conductor.welcome-seen"] = "true"` and reload. Save several versions through the UI or `PUT` with `If-Match` so the list has a restored row. Reuse the capture scripts (`shoot-4c.cjs`, `render-mockups.mjs`) in `/private/tmp/claude-501/-Users-jamesdunkerley-repos-tz-ps-conductor/24b66f6c-34be-4e4d-a668-53f9a9c3079b/scratchpad`. Commit the PNGs to `pr-assets` under `pr-<n>/` and embed them in the PR description.
- [ ] Step 4: Push. Open a draft PR against 5b's branch, titled `NO-TICKET: Workflow editor rung 6: read-only views and history`. Its body lists:
  - Decisions 1–12, for the owner to check.
  - The gaps: Decision 4's footer, the undrawn states in Decisions 10 and 11, and the missing "who" (row 34).
  - That no backend change was needed.

  CI runs `make -C frontend check`.
- [ ] Step 5: `git status --short` is empty, and `git log --oneline -1` is the last commit.
