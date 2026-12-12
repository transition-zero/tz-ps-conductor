# Workflow editor, rung 4c: saving and checking — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** **Save version** stores the draft: it creates a new workflow, or saves a stored one with `If-Match`. A refused save shows the server's `detail` and places its errors. A stale save shows the newer-version banner, with **Reload** and **Keep my changes**. The check that runs as you type places each refusal on its step, its chip and its expression span, and lists every problem under the problems pill. Leaving the editor with unsaved changes asks first.

**Architecture:** The draft store gets `markSaved` and `rebase`. A pure `problems.ts` turns a check refusal, a save's 422 errors and the client's own Save-target check into `WorkflowProblem`s, each placed on a step, a parameter and a span where one can be found. `useWorkflowProblems` joins them for the frame, which provides them to the canvas, the Step tab, the Code tab and the bar through `WorkflowProblemsProvider`. `useSaveWorkflow` owns the mutation. The newer-version banner is derived, not flagged: it shows while the `stored` slot's `baseVersionId` differs from the stored workflow the query holds, so a 412 only re-reads the workflow.

**Tech Stack:** React, TanStack Router (`useBlocker`) + Query (`useMutation`), zustand, Lingui, Tailwind, `ui/`, `features/expressions` (`ExpressionText` underlines, `ExpressionEditor` `check`), `features/drafts/use-save-shortcut.ts`, vitest + testing-library + MSW, Playwright, generated `@tz-ps-conductor/sdk`.

**Spec:** `docs/specs/2026-12-11-workflow-editor-design.md`. This plan covers:
- Decided 2 (the bar) and 6 (two people may edit at once).
- Proposed: Check as you type, Someone saved a newer version, Draft ("Leaving with unsaved changes asks first"), Dock: Code.
- "Rung 4 calls": the version title, and the 450 ms check pause.
- Rungs item 4 (4c).
- API needs rows 19 and 20, both corrected by this plan, and row 29, added by it.
- Mockups 07 (Refusals), 08 (Code), 09 (SaveConflict) and 10 (EditorStates, unchanged here).

**Base:** rung 4b, branch `feature/no-ticket-workflow-editor-rung-4b-editing` (worktree `.claude/worktrees/wf-rung-4b`, head b79f91fa5). Create the new branch `feature/no-ticket-workflow-editor-rung-4c-save-and-check` from it, and open the PR against it. When 4b's branch moves, merge it in; never rebase.

**Source to port (logic only):** `origin/poc/workflow-editor-functions:frontend-next/src/features/workflows/` (worktree `.claude/worktrees/try-2407-stats-with-mcp`):
- `refusals.ts`: `readRefusedParameter`, `readRefusalSpan`, `readLocatedStep`.
- `use-run-actions.ts`: the `save` mutation, its edits-in-flight rule, and its cache updates.
- `workflow-editor.tsx`: `ConflictBand`, and the older-base check on open.

Port them with `WorkflowRefusal` renamed to `PlacedError`, and with no function or `toWireForm` code.

## Global Constraints

- Root and `frontend/CLAUDE.md` apply throughout:
  - Comments default to none.
  - One exported component per file, named for it. Values go in `constants.ts`, and each hook in its own `use-*.ts`.
  - Lingui for every string (`make -C frontend extract`).
  - Show text the backend writes (`detail`, a refusal's `message`) as received.
  - Use British English for text no mockup shows.
- Add no npm dependency and no colour token. Problems use `destructive` and success uses `success`; both are existing tokens.
- Test at a public boundary: `renderWithRouter` + `server.use(<SDK msw handler>)`, and never assert a faker value. Commit pure unit tests only for `problems.ts`. Use bare `// Arrange` / `// Act` / `// Assert`.
- Builders run targeted tests only (`pnpm -C frontend exec vitest run <file>`, at most 4 workers, one suite at a time), never the full suite. CI checks the rest.
- Commit prefix `NO-TICKET:`; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. After each commit, `git status --short` is empty and `git log --oneline -1` is that commit.
- Out of 4c, with no dead control for any of it:
  - Run ▾, the hover toolbar, the step picker, drag, folding, Collapse all and editing frame headers (rungs 5 and 7). The mockups' Run button is not drawn here.
  - History and read-only views (rung 6).
  - Rename (rung 10).
  - Function refusals (rung 12). Mockup 07's function frame is built there, on this rung's `WorkflowProblem`.
- Constants: `CHECK_PAUSE_MS = 450` is unchanged.

## Decisions taken for this rung (Claude's calls, for the owner to check)

1. **What Save sends.**
   - A `draft` slot is created with `createWorkflow(project, { title: form.name, workflow: form })`.
   - A `stored` slot is saved with `saveWorkflow(project, name, { title: stored.version.title, description: stored.version.description ?? "", workflow: form }, { headers: { "If-Match": "\"<baseVersionId>\"" } })`, following the spec's call and row 22.
   - Save always sends the form as it stands, not the last form the check passed.
   - **Save version** is enabled while there is something to save: a `draft` slot, or a `stored` slot with `edits > 0`. Problems do not disable it (spec: "Save stays enabled").
   - ⌘S / Ctrl+S saves, through `useSaveShortcut` from `features/drafts`. Its tooltip shows the shortcut in `Kbd`, as Undo's does.
2. **Saving** (mockup 09): the button reads "Saving…" and is disabled. Undo, Redo and Discard are disabled too, so the sent form cannot be discarded from under the save. Edits to values stay allowed.
3. **Edits made while a save is in flight** (the prototype's rule): the store compares the form as it stands with the sent JSON.
   - If they are the same, the slot is dropped.
   - If not, the current form stays as a `stored` slot on the new version, with `edits = max(1, edits − edits when sent)`.
4. **The undo history ends at a save.** A save clears the slot's history, and the `draft` slot's history on a create. 4b drops a `stored` slot whose `edits` reach 0. Undoing past the save would therefore hide the newer version under the saved one, so Undo goes back no further than the save.
5. **Saved** (mockup 09): after a save, the bar shows the version badge (`v8`, `Badge` as the crumb's) and "Saved" in place of the Unsaved badge, until the next edit. The version number is held in memory by project and name, so it survives the remount a create causes, and is cleared when the editor frame unmounts. No toast.
6. **After a create**, these happen in order:
   1. `setQueryData(getGetWorkflowQueryKey(project, saved.name), saved)`.
   2. Invalidate `getListWorkflowsQueryKey(project)` and `getListWorkflowVersionsQueryKey(project, saved.name)`.
   3. `markSaved`.
   4. `navigate({ search: (prev) => ({ ...prev, draft: undefined }), replace: true })`, so the route opens the stored workflow.

   A save of a stored workflow updates the same caches, and does not navigate.
7. **A refused save** (mockup 09): a toast "Could not save the workflow", with the problem's `detail` as its description. With no answer, the description is "The server did not answer. Your changes are kept in this browser."
   - A 422 `invalid-workflow` also keeps its `errors` as save problems, placed as the check's are (Decision 10).
   - They are kept for the form they were answered for, and dropped once the form changes.
   - A save problem whose message, `step_id` and `parameter` match the check's refusal is shown once.
8. **A create that answers 409 `workflow-exists`** (undrawn: someone else saved a workflow of this name since the draft was made): the refused-save toast with the server's `detail`, and the draft stays. Renaming the draft belongs to rung 10's menu. This is recorded as a gap.
9. **The newer-version banner** (mockup 09). It shows while `opens === "stored"`, the `stored` slot exists, and its `baseVersionId` is not the version id of the stored workflow in the query cache. That covers both a 412 on save and opening edits made on an older version (4b's Decision 2).
   - On a 412, `useSaveWorkflow` re-reads the workflow with `fetchQuery({ ...getGetWorkflowQueryOptions(project, name), staleTime: 0 })`, which raises the banner. It shows no toast.
   - If the re-read fails, the refused-save toast shows the 412's `detail`.
   - The banner reads "This workflow changed since you opened it." in medium weight, then "Someone saved version N." in secondary text, where N is the stored `version_number`. API needs row 20: the 412 names the newer version only as an id, inside `detail`.
   - **Reload** discards the `stored` slot, which then shows the newer stored form.
   - **Keep my changes** is the primary button. It runs `rebase` onto the newer version id, so the next save writes the draft over it.
   - The banner sits between the bar and the panels. It has `role="alert"` and `ReaderBanner`'s look, in the warning tint.
   - A 428 never happens, since Save always sends `If-Match`. If one does, it is a refused save (Decision 7).
10. **Placing a problem** (spec: Check as you type; notes (a) and (d)):
    - **Step:** the refusal's `step_id`. Without one, it is the innermost node with an id on the refusal's `location` (`readLocatedStep`). A step the form no longer holds leaves the problem unplaced.
    - **Parameter:** the refusal's `parameter`, else the one a "missing a required argument: 'x'" message quotes.
    - **Span**, for an expression parameter only: `position`/`end` when the error carries them (save errors on other problem types do; workflow refusals do not yet, row 19). Otherwise "at position N" in the message, from N to the end of the word there. Otherwise none, and the whole chip is marked.
    - Positions count code points, as the expression check's do; `ExpressionText` gets UTF-16 offsets.
11. **How a placed problem is drawn** (mockup 07):
    - **Step pill:** `ring-1 ring-destructive` with `border-destructive`, and the message under the pill in `text-xs text-destructive`, inside the rail (as mockup 07's "Amount needs a number.").
    - **Chip of its parameter:** `border-destructive text-destructive`.
    - **Expression chip with a span:** a wavy destructive underline on the span, through `ExpressionText`'s `underlines`. When the chip's popover opens `ExpressionEditor`, it gets `check={{ problems: [{ severity: "error", message, position, end }] }}`.
    - **Frame (loop, for each, condition) named by the problem:** its border turns destructive, and the message sits under its header. This is undrawn and borrows mockup 07's function frame.
    - **Step tab:** the field of the parameter gets `aria-invalid` and the message under it. A problem with no parameter shows its message under the step's header. This is undrawn and borrows the form-field error look `features/forms` uses.
    - A step shows only its own problems, never its children's.
12. **The problems pill** (mockups 07 and 09), right of the bar and before Save version:
    - With no answer yet and no failure, it reads "Checking…" with a pulsing warning dot.
    - When the check failed, it is replaced by "Could not check the workflow." and **Try again** (`check.retry`).
    - Otherwise it reads "✓ No problems" (`bg-success/10 text-success`), or "! N problems" (plural, `bg-destructive/10 text-destructive`).
    - N counts every problem: the check's refusal, the save problems not already shown, and the client's own.
    - "! N problems" opens a `Popover` listing each problem's message. A placed one carries **Show the step**.
    - There is no pill for a workflow the server cannot read.
    - "Checking…" shows only while no answer for the form as it stands is held. The last answer stays until then.
13. **Show the step** (note (a)), from the pill's list and from the Code tab's refusal: it sets `?step` to the placed step (Decision 10, so a refusal with only a `location` works too). The canvas then scrolls that node into view. The canvas does this whenever `?step` names a node, with `scrollIntoView({ block: "nearest", inline: "nearest" })`, so a step already in view does not move. Each pill and frame carries `data-workflow-node={id}`.
14. **The client's Save-target check** (note (b); row 29). A `workflow.save` step whose keywords name neither `as_new_version_of` nor `as_new_network` is a problem: "Choose the network this step saves to." A step that names both is "Save to a new version or a new network, not both." The problem is placed on the step, and on the parameter the sentence shows. It counts in the pill. It never stops a save. The server checks this only at run time (`validate_save_target`), which row 29 records.
15. **An input whose default is an explicit null** (note (c)). The contract says `default` is "Absent when the variable has no default", so `default: null` is a default of None:
    - It reads `none` as a value chip, not the dashed "no default" placeholder.
    - It counts as defaulted for ordering (`hasDefault(variable) = Object.hasOwn(variable, "default")`).
    - For `NetworkRef` and `bool` inputs it shows the ✕ ("No default for x"), which removes the key.
    - Text and number inputs clear it as they clear any default: by emptying the popover.
16. **Leaving with unsaved changes** (mockup 09).
    - `useBlocker` with `withResolver: true` blocks when the `draft` or `stored` slot has `edits > 0` and the next pathname differs from the current one. Search-param changes never block.
    - A new workflow with no edits does not ask, since the project page lists it as Unsaved.
    - `enableBeforeUnload` is false: the draft is written on `pagehide` (4b), so closing the tab loses nothing.
    - The dialog (`ui/dialog`, as `WorkflowDiscardDialog`) has the title "Leave without saving?" and the body "Your N changes stay in this browser, and the workflow opens with them next time." (plural). The buttons are **Stay** and **Leave** (primary).
    - **Leave** awaits `flush()`, then `proceed()`.
17. **End-to-end:** with 4c the create, edit and save journey completes for inputs (steps are added in rung 5). `frontend/e2e/workflows.spec.ts` covers it against the real backend.

## Review Focus

1. **An edit typed during the 300 ms a save is in flight.** It survives as a change on the new version, and no write drops it. Task 1 `keeps an edit made while the save was in flight` and Task 3 `keeps an edit typed while saving`.
2. **Two tabs: one saves, the other then saves.** The second gets the banner naming the first's version. Keep my changes, then Save, writes version N+1 with the second tab's form. Task 4 `keeps my changes and saves over the newer version`.
3. **A refusal whose step was deleted since the check answered.** There is no crash, and it is listed unplaced under the pill. Task 2 `leaves a problem unplaced when its step is gone`, and Task 6 `lists a refusal whose step is gone under the pill`.
4. **The check answers for an older form after an edit.** Its refusal is not drawn on the new form, and the pill reads "Checking…". Task 5 `checks again after an edit, and shows Checking meanwhile`.
5. **Leaving with ⌘S pending, or with edits still unwritten.** Leave flushes before navigating, so reopening shows the edits. Task 7 `keeps the changes when leaving`.

---

### Task 1: The store saves and rebases a draft

**Files:** Modify `features/workflows/use-workflow-drafts.ts`. Test `use-workflow-drafts.test.ts` (extend).

**Interfaces:** Produces these store actions:
- `markSaved(project: string, name: string, slot: DraftSlot, sent: { text: string; edits: number }, versionId: string): Promise<void>`. It flushes first, runs under the lock, and follows Decisions 3 and 4. A create drops the `draft` slot, and puts any edits made in flight into `stored` under `name`.
- `rebase(project: string, name: string, versionId: string): void`. It sets the `stored` slot's `baseVersionId`, marks the slot unwritten, and schedules the write. It does nothing when there is no `stored` slot.

Add each contract to the interface's comments, as 4b's are.

- [ ] Step 1: Tests:
  - `drops the slot once its form is saved` (both slots; history gone; storage holds neither).
  - `keeps an edit made while the save was in flight` (sent with 2 edits, 3 now: a `stored` slot with `baseVersionId` the new id and `edits` 1).
  - `moves a new workflow's edits made while creating it to the stored slot` (`draft` gone).
  - `clears the undo history at a save`.
  - `rebases the stored slot onto a newer version` (`baseVersionId` changes, `edits` and form kept, written once after the pause).
- [ ] Step 2: Run `pnpm -C frontend exec vitest run src/features/workflows/use-workflow-drafts.test.ts`: the new tests fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run again: pass.
- [ ] Step 5: Commit `NO-TICKET: Mark a workflow draft saved, or rebase it onto a newer version`.

### Task 2: Problems, placed

**Files:** Create `features/workflows/problems.ts`, and `use-save-target-problems.ts` (the Lingui messages of Decision 14). Modify `utils.ts` (`hasDefault`). Test `problems.test.ts`.

**Interfaces:**
- `WorkflowProblem { message: string; stepId?: string; parameter?: string; position?: number; end?: number; source: "check" | "save" | "client" }`.
- `PlaceableError = PlacedError & { position?: number; end?: number }`; a save's `ErrorErrorsItem` fits it.
- `placeProblem(error: PlaceableError, form: WorkflowForm, source: "check" | "save"): WorkflowProblem` (Decision 10).
- `problemSpan(problem: WorkflowProblem, text: string): { start: number; end: number } | undefined`. It returns UTF-16 offsets into `text`: from `position`/`end`, else from "at position N" (code points) to the end of the word there.
- `findSaveTargetProblems(form: WorkflowForm): { stepId: string; parameter: string; kind: "none" | "both" }[]`.
- `joinProblems(check: WorkflowProblem | undefined, save: readonly WorkflowProblem[], client: readonly WorkflowProblem[]): WorkflowProblem[]`. It orders them check, save, client, and drops a save problem equal to the check's by message, `stepId` and `parameter`.
- `problemsOf(problems, id: string): WorkflowProblem[]`, which matches on `stepId` only.
- `useSaveTargetProblems(form: WorkflowForm | null): WorkflowProblem[]`.

- [ ] Step 1: Tests in `problems.test.ts` (fixtures `RAISE_GAS` from `test/workflows.ts`):
  - `places a refusal on its step and parameter`.
  - `finds the step from the location when the refusal names none` (`location: "steps.1.body.0.keywords.p_nom"` → `raise`).
  - `takes the parameter a missing-argument message quotes`.
  - `leaves a problem unplaced when its step is gone`.
  - `spans an expression from the position the error gives`.
  - `spans an expression from "at position N" in the message, to the end of the word` (`"sum(Generatr.p)"`, position 4 → 4–12).
  - `counts the position in code points` (text `"é😀 + Gen"`, position 4 → UTF-16 5).
  - `spans nothing when neither gives a position`.
  - `finds a Save step that saves to no network, and one that saves to both`.
  - `shows a save problem the check also found once`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement, porting `refusals.ts`.
- [ ] Step 4: Run: pass.
- [ ] Step 5: Commit `NO-TICKET: Place a workflow's refusals on their step, parameter and span`.

### Task 3: Save version

**Files:** Create `features/workflows/use-save-workflow.ts` and `use-workflow-saved.ts` (Decision 5's in-memory store). Modify `workflow-bar.tsx` (Save version, the Saved state, ⌘S; Undo, Redo and Discard disabled while saving) and `test/workflows.ts` (`storedWorkflow` takes an optional version number), and the test's own create and save handlers answering `storedWorkflow("raise-gas", form, n + 1)`. Test `features/workflows/workflow-save.test.tsx`.

**Interfaces:** `useSaveWorkflow(): { save: () => void; isSaving: boolean; saveProblems: WorkflowProblem[] }`. It reads the route as `useWorkflowEditing` does. Save problems are kept by `historyKey`, beside the form text they were answered for.

- [ ] Step 1: Tests:
  - `creates a new workflow on Save version and opens it as stored` (`?draft=true`). The POST body has `title` `raise-gas` and the form. After it, no Unsaved badge, "v1" and "Saved" show, `draft` is gone from the URL, and the project's `draft` slot is gone.
  - `saves a stored workflow's changes with the version it was read at`. The PUT carries `If-Match: "<v7 id>"` and the stored title. After it, "v8 Saved", and Save version is disabled.
  - `disables Save version with nothing to save`.
  - `saves with ⌘S, but not while a popover is open`.
  - `shows Saving… and holds Undo and Discard while saving` (a handler that waits on a promise).
  - `keeps an edit typed while saving` ("Unsaved · 1 change" after the answer).
  - `says why a save was refused, and places its errors`. A 422 `invalid-workflow` with one error on `raise`/`p_nom` gives the toast "Could not save the workflow" with the detail, and the Change pill and its chip marked.
  - `drops a refused save's errors after the next edit`.
  - `says when the server did not answer` (`HttpResponse.error()`).
  - `keeps a new workflow whose name was taken since` (409 `workflow-exists`: the toast with the detail, and the draft still open).
  - `clears Saved on the next edit`.
- [ ] Step 2: Run the file, and see it fail.
- [ ] Step 3: Implement (Decisions 1–8). Placing the errors on the canvas waits for Task 6. Until then, the last test asserts the toast only, and Task 6 adds the marks.
- [ ] Step 4: Run the file, and 4b's `workflow-bar.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Save a workflow version from the bar`.

### Task 4: The newer-version banner

**Files:** Create `features/workflows/workflow-newer-version-banner.tsx`. Modify `use-save-workflow.ts` (412 → re-read) and `workflow-editor-frame.tsx` (mount it between the bar and the panels). Test `features/workflows/workflow-newer-version-banner.test.tsx`.

**Interfaces:** `WorkflowNewerVersionBanner({ project, workflow }: { project: string; workflow: string })` reads the `stored` slot and the stored query itself.

- [ ] Step 1: Tests:
  - `shows the banner when a save finds a newer version`. The PUT answers 412; the GET then answers version 8. The banner reads "This workflow changed since you opened it." and "Someone saved version 8.", and there is no toast.
  - `shows the banner on opening changes made on an older version` (a `stored` slot with `baseVersionId` v7, while the GET answers v8).
  - `reloads the newer version, dropping my changes` (Reload: the canvas shows v8's value, with no Unsaved badge and no banner).
  - `keeps my changes and saves over the newer version` (Keep my changes: the banner goes, the count stays, and Save sends `If-Match` v8).
  - `says why when the newer version cannot be read` (412, then the GET 500s: the toast carries the 412's detail).
  - `shows no banner for a new workflow`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement (Decision 9).
- [ ] Step 4: Run: pass.
- [ ] Step 5: Commit `NO-TICKET: Show when someone saved a newer version of the workflow, with Reload and Keep my changes`.

### Task 5: The problems pill and the check's states

**Files:** Create `features/workflows/use-workflow-problems.ts`, `workflow-problems-provider.tsx`, `use-step-problems.ts` and `workflow-problems-pill.tsx`. Modify:
- `use-workflow-check.ts`: add `isChecking`, which is true while no answer for the form as it stands is held.
- `workflow-editor-frame.tsx`: wrap the bar, banner and panels in the provider.
- `workflow-bar.tsx`.

Test `features/workflows/workflow-problems-pill.test.tsx`.

**Interfaces:**
- `useWorkflowProblems(form: WorkflowForm | null, check: WorkflowCheckState, saveProblems: readonly WorkflowProblem[]): WorkflowProblem[]`. It places the check's refusal only while `refusal` is for the form as it stands, which 4a's hook already guarantees.
- `WorkflowProblemsProvider({ problems, check, children })`.
- `useWorkflowProblemsContext(): { problems: WorkflowProblem[]; check: WorkflowCheckState }`.
- `useStepProblems(id: string): WorkflowProblem[]`.
- `WorkflowProblemsPill()`.

- [ ] Step 1: Tests:
  - `says No problems when the check passes`.
  - `counts the check's refusal and lists it` ("! 1 problem"; opening it lists the message).
  - `lists a refusal with no place under the pill` (a duplicate-input refusal with `step_id: null` and `location: "variables.1.name"`, as mockup 07 draws it).
  - `counts a Save step that saves to no network` (a client problem: "! 1 problem"; Save version still enabled).
  - `checks again after an edit, and shows Checking meanwhile` (fake timers: "Checking…" until 450 ms after the edit and the answer).
  - `says when the check could not be made, and tries again` (500, then 200: "Could not check the workflow.", Try again, "✓ No problems").
  - `shows no pill for a workflow the server cannot read`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement (Decisions 12 and 14).
- [ ] Step 4: Run this file and 4a's `workflow-code-pane.test.tsx`: pass.
- [ ] Step 5: Commit `NO-TICKET: Count and list a workflow's problems in the bar`.

### Task 6: Refusals placed on the canvas and in the dock

**Files:** Modify:
- `workflow-step-pill.tsx` and `workflow-frame.tsx`: the ring, the message, and `data-workflow-node`.
- `workflow-step-sentence.tsx`, `workflow-value-control.tsx` and `workflow-expression-value.tsx`: the chip mark, the span, and the editor's `check`.
- `workflow-step-field.tsx` and `workflow-step-pane.tsx`: field errors.
- `workflow-canvas.tsx`: scroll to `?step`.
- `workflow-code-pane.tsx`: Show the step from the placed problem.
- `workflow-problems-pill.tsx`: Show the step.

Test `features/workflows/workflow-placed-problems.test.tsx`. Extend `workflow-save.test.tsx`'s refused-save test with the marks.

**Interfaces:** Consumes Tasks 2 and 5. `WorkflowStepPill` and `WorkflowFrame` read `useStepProblems(node.id)`. The sentence passes `problem?: WorkflowProblem` to the chip of its parameter.

- [ ] Step 1: Tests:
  - `marks the refused step and the chip of its parameter` (mockup 07: the Change pill has the message under it, and the Amount chip has `aria-invalid`).
  - `underlines the refused span of an expression` (a Calculate step's expression with a message "… at position 4: …": the underlined text is `Generatr`).
  - `marks the whole expression when the refusal gives no position`.
  - `marks a loop that a refusal names`.
  - `marks the refused field in the Step tab` (`?tab=step&step=raise`: the field's message under it).
  - `shows the step a refusal names from the pill, and scrolls to it` (`Element.prototype.scrollIntoView` spied: `?step=raise`, called on the `raise` node).
  - `shows the step from the Code tab when the refusal names only a location` (`step_id: null` and a location in `raise`: `?step=raise`).
  - `lists a refusal whose step is gone under the pill` (the refusal names `gone`: no pill marked, and the list has it without Show the step).
  - `marks a Save step that saves to no network` (after "Save as" is switched with no network picked).
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement (Decisions 10, 11 and 13).
- [ ] Step 4: Run this file, `workflow-save.test.tsx`, and 4b's `workflow-canvas`, `workflow-step-pane` and `workflow-value-control` tests: pass.
- [ ] Step 5: Commit `NO-TICKET: Draw a workflow's refusals on their step, chip and field`.

### Task 7: Leaving with unsaved changes

**Files:** Create `features/workflows/workflow-leave-dialog.tsx` and `use-workflow-leave-guard.ts`. Modify `workflow-editor-frame.tsx`. Test `features/workflows/workflow-leave.test.tsx`.

**Interfaces:** `useWorkflowLeaveGuard(project: string, workflow: string, slot: DraftSlot): { isAsking: boolean; edits: number; stay: () => void; leave: () => Promise<void> }`. `WorkflowLeaveDialog({ open, edits, onStay, onLeave })`.

- [ ] Step 1: Tests:
  - `asks before leaving with unsaved changes, and stays on Stay` (navigate to `/projects/Demo`: the dialog shows "Your 2 changes stay in this browser…", and Stay keeps the route).
  - `keeps the changes when leaving` (Leave: the route is `/projects/Demo`, and storage holds the edits).
  - `does not ask when only the step or tab changes`.
  - `does not ask with nothing changed, or for a new workflow with no changes`.
  - `does not ask after a save`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement (Decision 16).
- [ ] Step 4: Run: pass.
- [ ] Step 5: Commit `NO-TICKET: Ask before leaving a workflow with unsaved changes`.

### Task 8: An input whose default is None

**Files:** Modify `features/workflows/workflow-inputs.tsx` and `workflow-add-input.tsx`, so both use `hasDefault`. Test `workflow-inputs.test.tsx` (extend).

- [ ] Step 1: Tests:
  - `shows an input whose default is None as none, with a ✕` (a `bool` input with `default: null`: the chip reads `none` and is not dashed; ✕ removes the key).
  - `adds an input with no default before an input whose default is None`.
- [ ] Step 2: Run, and see them fail.
- [ ] Step 3: Implement (Decision 15).
- [ ] Step 4: Run: pass.
- [ ] Step 5: Commit `NO-TICKET: Tell an input whose default is None from one with no default`.

### Task 9: The journey, the spec, catalogues, screenshots and the PR

- [ ] Step 1: Write `frontend/e2e/workflows.spec.ts`, test `creates a workflow, adds an input and saves it, then finds it saved`:
  - Arrange: create a project through `request`.
  - Act: New workflow `raise-gas`, then + Add input → Number, then Save version.
  - Assert: "Saved" shows, the URL has no `draft`, and after a reload the input is there with no Unsaved badge.

  Run only `pnpm -C frontend exec playwright test e2e/workflows.spec.ts` (after `make -C frontend build`). If the e2e backend reports `workflow_runs` unavailable, stop and report it; do not skip the test.
- [ ] Step 2: The spec copy on this branch: replace API needs rows 19 and 20, and add row 29, exactly as the epic branch's spec has them (committed with this plan).
- [ ] Step 3: Run `make -C frontend extract`. Commit the e2e test, the spec and the catalogues with `NO-TICKET: Add the save journey, and extract the saving and checking messages`.
- [ ] Step 4: Screenshots at 1440×900, light and dark, design beside build:
  - **Mockup 07:** a refusal on Change's Amount; the pill's list with the duplicate-input refusal; Checking…; check failed.
  - **Mockup 09:** the banner; Saving…; v8 Saved; the refused-save toast; the Leave dialog.
  - **Mockup 08:** the Code tab with a refusal.
  - **Undrawn states,** each beside the screen whose pattern it borrows and captioned with its Decision: a refused loop frame (11), a refused Step-tab field (11), an underlined expression span (11), a Save step with no network (14), an input with a None default (15), and the 409 `workflow-exists` toast (8).

  Run the backend with `HOME=<scratch> backend/.venv/bin/tz-ps-http --root <worktree>/.context/tz_ps_conductor`. `<scratch>/tz-ps-conductor/config.json` holds `{"http_server": {"host": "127.0.0.1", "port": <api port>}}`. Run Vite with `VITE_API_PROXY_TARGET=http://127.0.0.1:<api port> pnpm exec vite dev --host 127.0.0.1 --port <port>` in `frontend/`. Before capturing, set `localStorage["conductor.welcome-seen"] = "true"` and reload. For the banner, save the workflow from a second tab. For a refusal the backend will not give on demand, use `page.route` on `**/workflows:check`. Commit the PNGs to `pr-assets` under `pr-<n>/` and embed them in the PR description.
- [ ] Step 5: Push. Open a draft PR against 4b's branch, titled `NO-TICKET: Workflow editor rung 4c: saving and checking`. Its body lists Decisions 1–17 for the owner to check, and API needs rows 19, 20 and 29. CI runs `make -C frontend check`.
- [ ] Step 6: `git status --short` is empty, and `git log --oneline -1` is the last commit.
