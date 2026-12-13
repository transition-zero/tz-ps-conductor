# Workflow editor in the frontend

## Intent

A workflow editor prototype was built on `poc/workflow-editor-api`, `poc/workflow-editor-ui`
and `poc/workflow-editor-functions`, branched from main on 2026-11-24. Since then the
frontend has moved: frontend-next became `frontend/` (#2684), and the app gained a shared
shell, panels, run controls, grids and dialogs. Most of the workflow API has also landed
on main.

This work rebuilds the editor on current main so that every workflow screen is made of
the parts the rest of the app uses, and so that it carries only the API that main still
lacks. It keeps every feature of the prototype.

## Goals

- Workflows are listed on the project page and open in an editor.
- The editor does everything the prototype does on `poc/workflow-editor-functions`:
  - inputs
  - adding, removing and moving steps
  - loops, for-each and conditions
  - functions and call nodes
  - check as you type, with each refusal shown on its step and field
  - save, undo, versions, history and restore
  - copy and rename
  - run the whole workflow, up to a step, or from a step of an earlier run
  - node statuses, step previews and the pass scrubber
  - the run's output, step by step
  - the generated code
- The four API pieces that main lacks are built, in rungs below the UI.

## Non-goals

- New workflow features beyond the prototype.
- Deleting a workflow or a workflow run. Neither the prototype nor main's API has either;
  both are recorded in the API needs log.
- Saving a step's network output (`:save-step-output`, `saved-versions`). Main has the
  API, but the prototype has no screen for it. It is recorded as a later possibility.
- Porting the prototype's demo scaffolding (mock service worker demo, `try-workflows`,
  seed script). A later part may add a seed for trying the editor against a real server.

## Anti-goals

- A screen, control, colour, status word or time format that only the workflow pages use
  where main already has one. Looking like the prototype is not the aim. Looking like the
  rest of the app is.
- A frontend name for a solve option or a step that the server already labels.
- Copying prototype files across and restyling them. Logic may be reused where it fits;
  components are written against main's.

## Constraints

- `frontend/CLAUDE.md` applies throughout. In particular:
  - Lingui for every string.
  - TanStack Form for every form.
  - Only tests import MSW.
  - A new token only for a themed or cross-feature value.
  - A state the design does not draw stops the work.
- The repo's `CLAUDE.md` applies to the backend rungs. The capability rule applies:
  the frontend learns whether workflows are available from `GET /api/capabilities`
  (`workflow_runs` exists on main). That capability reports whether the server installs
  a workflow engine, which also serves the step catalog and check, so it gates the whole
  feature; see Unavailable below.
- **No UI rung starts before the mockups are approved.** The mockup set,
  [Workflow editor mockups](https://claude.ai/artifact/Ejw3nXJzjNxWEQrTETzneE), draws every
  screen in light and dark, and every state in "States to draw" below. Each UI rung
  names the mockups it builds, and its PR carries light and dark screenshots of them.
- The API contract `contracts/openapi/core-api.yaml` is the published contract.
  `frontend-sdk` is regenerated from it, never edited.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| A | Port the prototype into `frontend/src`, then replace each hand-built part with main's | Fast to a working screen, but it keeps the prototype's structure, which is what clashes. Each fix-up becomes a partial rewrite, and leftover styling slips through. |
| **B** | **Mock up the screens on main's parts, build the API first, and write the UI fresh, reusing the prototype's non-visual logic where it fits** | **Chosen by the owner.** The look comes from main, not from fix-ups. Each API rung can be reviewed and merged alone. |
| C | API only now, UI later | Lowest risk, but no editor for a long time. |

## Decided

1. **Where workflows live (owner):** a second section, **Workflows**, on the project
   page, under the networks grid. It has a **New workflow** button. There is no new tab
   row and no workspace tab.
2. **Editor frame and designer (owner, revised 2026-12-11).** The designer is the
   prototype's, put in `main`'s frame. The first mockups drew it as boxes with a form in a
   floating panel; the owner found that a long way from the prototype and chose to keep
   the prototype's designer and its dock.
   - **Top bar.** Crumbs read `Demo ▾ / raise-gas ▾ v7 ▾`. The version badge opens the
     history, as a network's does.
   - **Bar.** Under the top bar, in the slot a network's tab row takes: the draft
     controls (`Unsaved · N changes`, Undo, Redo, Discard) on the left; Collapse all, the
     problems pill (`✓ No problems` or `! N problems`), **Save version**, **Run ▾** and ⋯
     on the right.
   - **Designer.** The prototype's canvas: steps on a rail, each a sentence whose values
     are edited in place; loops, for-each and conditions as frames with their condition in
     the header and pass circles; a step's output under it; Inputs and Functions strips
     at the top.
   - **Dock.** A resizable panel on the right with **Output · Step · Code · Runs**, as in
     the prototype, built on `ui/resizable` and `ui/tabs`.
   - **Code.** The Code tab highlights Python (owner).
3. **Scope (owner):** everything the prototype does, listed in Goals.
4. **API (owner):** build the four missing API pieces in this epic, and keep a log of
   what the UI needs. The log is the API needs section below.
5. **Approach (owner):** B.
6. **Draft (owner):** the draft lives in each person's browser until they save, as in
   the prototype. Two people may edit at once; whoever saves second gets the
   newer-version banner. There is no server-side draft, editor lock or "someone else is
   editing" state, unlike a network.

## Proposed: Claude's calls, for the owner to check

- **Crumb.** A `WorkflowCrumb` is built on the `Switcher` pattern in
  `features/shell/crumbs.tsx`. It lists the project's workflows, with "New workflow" in
  its footer. The page is found by route params, never by matching the path.
- **List.** The Workflows section is a `DataGrid` with these columns:
  - Name
  - Last run, `RunStatusLabel` with a dot
  - Updated

  No API field names the network a workflow reads, so there is no Reads column.

  It has its own `SearchBox`, sort in the URL, and `EmptyState` when the project has no
  workflows. It reads `GET /projects/{p}/workflows`, main's list, and shows only stored
  workflows. Rows that only a run names are left out. A new workflow not yet saved in
  this browser is listed first, marked **Unsaved**, so a refreshed or abandoned one can
  be reopened or discarded.
- **New workflow.** The dialog asks for a name, creates the draft in the browser and
  opens the editor, as the prototype does. Nothing is stored until **Save version**,
  which creates it (`POST …/workflows`). Before that, the Runs tab and the version list
  show their empty states, and Run saves first as it always does.
- **Routes.** One route, `/projects/$project/workflows/$workflow`. Search params name the
  dock tab, the selected step, and a run or an old version being viewed, so each view has
  a URL.
- **Unavailable.** When `workflow_runs` is unavailable, the Workflows section and the
  editor route show `EmptyState` with the capability's `detail`, and offer no New
  workflow or Run.
- **Step look.** A step is a pill on the rail: a round icon in its kind's colour, the
  step's name in bold, its sentence of values, its id in monospace and its status dot.
  The kind colours are `main`'s component-type tokens (`--type-store` for load,
  `--type-link` for solve, `--brand` for change, `--type-storage-unit` for save,
  `--type-node` for flow, `--type-generator` for calculate, `--info` for a function).
  The canvas background, the dots and the rail use existing tokens. **No new tokens.**
  If a flow colour turns out to be needed, it comes back to the owner first.
- **Values in place.** Each value in a step's sentence is a chip that edits in place:
  - a popover with `ui/input` for text and numbers
  - `ui/combobox` and `ui/select` for choices
  - main's `features/expressions` editor for expressions and conditions
  - the prototype's reference menu (pick an input or an earlier step's output, filtered
    by type), on `ui/command`

  A reference reads in brand blue and a condition in success green, as in the prototype.
  The prototype's `value-control` rules decide which control a parameter type gets.
  They are reused as a pure function. Its markup is not reused.
- **Dock: Step.** The selected step's name, id, package step and description, then every
  parameter as a field (`features/forms`, `ui/` controls), including the ones the
  sentence leaves out, and **Delete step**. For a function: its name, parameters, return,
  the call steps that use it, and **Delete function**, refused while a call uses it.
- **Adding a step.** A **(+)** on the rail, between two steps or at the end of a frame,
  opens the prototype's two-pane step picker on `ui/command` in a popover: a searchable
  list grouped as the catalog groups it, each with its icon, and on the right the
  highlighted step's description, package and version, what it takes and what it gives.
  A step the editor cannot add appears folded away, with its reason given once.
- **Step actions.** Hovering or selecting a step shows its toolbar: **Run to here**,
  **Run from here**, **Output**, and ⋯ (`ui/dropdown-menu`) with move up, move down,
  duplicate and delete. Keyboard shortcuts are listed in the existing `HelpMenu`; there is
  no separate shortcuts popover.
- **Inputs and Functions.** Inputs are a strip at the top of the canvas: each input's
  name, its value or default, and **+ Add input**; the types come from
  `GET /workflow-variable-types`. Functions are a second strip: each function with its
  number of uses, and **+ New function**. A call step folds open to show the function's
  steps, as in the prototype.
- **Check as you type.** A debounced `POST …/workflows:check` returns either the
  generated code or one refusal, never both. A refusal with a `step_id` is drawn on that
  step, and on the chip of its `parameter` when it has one. A refusal with only a
  `location` inside a function is drawn on that function's frame. Any other refusal is
  listed under the problems pill. Save stays enabled. A save the server refuses shows the
  server's `detail` in the same places.
- **Run ▾.** The button is split, like Save and solve. Running saves the draft first,
  as the prototype's "Save and run" does. The menu, and the top of the dock's Runs tab,
  hold:
  - "Save and run"
  - "Run to <selected step>"
  - "Run from <selected step>", which reuses the run shown on the canvas for the steps
    above it, as the prototype does. To start from an older run, open it from the Runs
    tab first.
  - "Run with other inputs…"

  When the workflow has inputs with no value, a TanStack Form dialog asks for them. A
  refused start shows the server's `detail`. The prototype's rules decide which steps,
  passes and loops are targets.
- **One live run.** While a run of the workflow is live, Save and Run give way to the
  run's status and **Cancel run**, as `RunControls` does for a solve. A refused start is
  told apart by its problem `type`, not its status: a 409 can mean another live run, a
  source run that has not ended, or a reused idempotency key. Another live run shows a
  toast, "A run of this workflow is in progress"; every other refusal shows the server's
  `detail`.
- **Live follow.** While a run is live the canvas follows the running step, as the
  prototype does, until the user selects another.
- **Someone saved a newer version.** A 412 on save or run shows a warning banner under
  the bar: "This workflow changed since you opened it." It offers **Reload**, which drops
  the draft for the newer version, and **Keep my changes**, which rebases the draft onto
  it, as the prototype does. The banner follows `ReaderBanner`'s look.
- **Outputs.** A step's output shows under it on the canvas as a small card (its pass
  path, key values, and a Tables menu), and in full in the dock's **Output** tab, both
  from `GET /workflow-runs/{id}/preview`. A loop's header carries its pass circles; the
  Output tab has its own to show another pass. There is no Log tab: workflow runs have no
  log endpoint, and the prototype has none (API needs row 13). The preview's 409, 410 and
  422 answers each show the server's `detail` in the Output tab.
- **Node statuses.** Main's `run-status-dot` and `use-run-status-labels` are extended
  with the workflow-only states: infeasible, not converged, stopped, reused and skipped.
  The words are capitalised, as main's are.
- **Dock: Runs.** The run actions above, then **Earlier runs**: each with its status
  dot, id, version, status words with `Elapsed`, and when it started. `WorkflowRun` does
  not name a run it started from, so the list does not say (API needs row 14).
- **Viewing a run.** Picking an earlier run shows its statuses and outputs on the
  canvas, read-only, with a banner: "Viewing run … · started … · version …", and **Back to
  editing**. Run from a step there starts against the current saved version, reusing the
  viewed run. When the graph answers 409, the dock lists the steps from
  `GET /workflow-runs/{id}/steps` instead, with the server's `detail`.
- **Dock: Code.** The generated code, read-only, with Python highlighting mapped onto
  `main`'s `--syntax-function/keyword/string/number` (comments in the faint foreground);
  no new syntax tokens. The selected step's line is marked. While the draft is refused,
  the tab shows the last code check returned, marked out of date, with the refusal above
  it. While a check is pending it keeps the last code; if check fails, it shows the error
  with a retry.
- **History.** The version badge opens a `Switcher` of the workflow's versions (number,
  when, who; a restored one names its source). Opening an old version shows it on the
  canvas read-only, with the same banner as a run, **Back to editing** and **Restore
  this version** (`RestoreVersion`'s pattern).
- **Menu.** The ⋯ on the bar and on each grid row offers:
  - **Rename**, which is `features/forms/rename-dialog` with a new `kind`, and saves
    under the new name.
  - **Make a copy**, which sends `If-Match`.

  Both dialogs are mounted once in `_shell.tsx` through stores, as network copy is.
- **Layout.** The canvas is laid out top to bottom by the prototype's layout logic,
  reused (`layout.ts`, `place.ts`). Pan and zoom are kept as they are in the prototype.
- **Draft.** The prototype's draft store, its edit and undo model, and its staleness
  rules (`use-workflow-draft`, `use-editor-store`, `stale.ts`) are reused as logic. The
  badge reads **Unsaved · N changes**, not "Draft", so it is not read as a network's
  shared draft. It keeps the look of `draft-header-controls`. Leaving with unsaved
  changes asks first.
- **Prototype interactions kept.** Drag to reorder steps; fold and unfold a frame and
  Collapse all; function signature and result editing, and a guard on deleting a
  function a call still uses. Each is an acceptance item of the rung that owns it.

## States to draw

The mockups draw each of these, in light and dark:

- Project page: Workflows section loading, failed, empty, with an Unsaved row, and
  unavailable.
- Editor: loading, failed to load, not found, unavailable.
- Designer: empty new workflow; a step selected; a refusal on a step, on a function and
  unplaced; check pending; the step picker, including folded-away steps.
- Save: saving, refused, and the newer-version banner.
- Run: the values dialog; starting; live with follow; cancel requested; each finished
  status; a refused start.
- Output: loading, each preview refusal, the pass circles.
- Viewing a run, and an old version: the read-only banner, and the graph-unreadable
  fallback.
- The dock's Runs and Code tabs and the version list: empty, loading, failed, and Code
  out of date.
- Rename and Make a copy: pending and refused.

## Mockups

Drawn with main's tokens from `frontend/src/styles.css`. The live canvas, with a dark
switch on every board, is
[Workflow editor mockups](https://claude.ai/artifact/Ejw3nXJzjNxWEQrTETzneE). Sample
names, values, code and server sentences are placeholders.

### Workflows on the project page

![The project page with its Workflows section](2026-12-11-workflow-editor-mockups/01-project-page.png)

![The Workflows section loading, failed, empty, unavailable and with no match](2026-12-11-workflow-editor-mockups/02-project-section-states.png)

![The New workflow dialog, and a new workflow before its first save](2026-12-11-workflow-editor-mockups/03-new-workflow.png)

### The designer

![The designer: a step selected, its hover toolbar, and the dock's Step tab](2026-12-11-workflow-editor-mockups/04-steps-step-selected.png)

![The same, dark](2026-12-11-workflow-editor-mockups/05-steps-step-selected-dark.png)

![The step picker from (+), a step's ⋯ menu, dragging and a folded frame](2026-12-11-workflow-editor-mockups/06-adding-a-step.png)

![Refusals on a step's value, on a function and under the problems pill; check pending and failed](2026-12-11-workflow-editor-mockups/07-refusals-and-check.png)

### Code, save and editor states

![The dock's Code tab with Python highlighting; out of date, loading and failed](2026-12-11-workflow-editor-mockups/08-code-tab.png)

![The newer-version banner; saving, saved, refused and leaving](2026-12-11-workflow-editor-mockups/09-save-and-newer-version.png)

![The editor loading, failed, not found and unavailable](2026-12-11-workflow-editor-mockups/10-editor-states.png)

### Running

![Run ▾ with Solve selected, and the inputs dialog](2026-12-11-workflow-editor-mockups/11-run-menu-and-inputs.png)

![A live run: statuses, a loop on its third pass, an output under its step, the dock's Output tab](2026-12-11-workflow-editor-mockups/12-live-run.png)

![The same, dark](2026-12-11-workflow-editor-mockups/13-live-run-dark.png)

![Every step status, cancel requested, refused starts, a graph not ready yet, output states](2026-12-11-workflow-editor-mockups/14-run-and-preview-states.png)

### Runs, viewing a run, History

![The dock's Runs tab and its states](2026-12-11-workflow-editor-mockups/15-runs-tab.png)

![Viewing a run read-only](2026-12-11-workflow-editor-mockups/16-viewing-a-run.png)

![The version badge's history, an old version and restore](2026-12-11-workflow-editor-mockups/17-history.png)

### Functions and the menu

![The Functions strip, a call step folded open, and the function in the dock with its delete guard](2026-12-11-workflow-editor-mockups/18-functions.png)

![The workflow menu, Rename and Make a copy](2026-12-11-workflow-editor-mockups/19-rename-and-copy.png)

- **Rung 4 calls** (made while the owner was away, for the owner to check):
  - Rung 4 is split into 4a, 4b and 4c (see Rungs).
  - A stored workflow and an unsaved draft of the same name each get their own draft
    slot, so neither overwrites the other.
  - Undo and redo history is kept in memory only. The browser copy of the draft is
    written at most once per burst of edits, not on every keystroke.
  - A step's icon colour uses main's component-type tokens. The catalog has only the
    groups `Storage`, `Model` and `Calculate`, so the step name decides first: load
    `--type-store`, solve `--type-link`, save `--type-storage-unit`; then the group:
    `Model` `--brand`, `Calculate` `--type-generator`; frames `--type-node`; functions
    `--info`; anything else faint.
  - The canvas's dotted background is a `canvas-dots` utility built from
    `--border-strong`, with no new token.
  - Python in the Code tab uses main's `--syntax-*` tokens: keywords and strings keep
    their own tokens, function and type names use `syntax-function`, numbers use
    `syntax-number`, attributes are plain text and comments are faint.
  - An expression completes against the network the workflow's Load step names, when
    it names one. Otherwise it is highlighted without completions (API needs row 21).
  - A new workflow's version title is its name; a save keeps the stored title (row 22).
  - 4a draws loops, for-each and conditions as plain, read-only frames; folding and
    editing them stays in rung 5.
  - A workflow the server cannot read opens read-only, showing its reason and its
    stored code.
  - The check runs 450 ms after the last edit, as in the prototype.

## API needs log

The log records every API need the UI finds. A rung that finds a new one adds a row
here, in the same pull request.

| # | Need | On main | Source to port | Rung |
|---|---|---|---|---|
| 1 | Step catalog with typed parameters and output (`GET /workflow-steps`) | Missing; `StepRegistry.list_steps()` is internal only | `tz_ps_workflow/_step_types.py` on `poc/workflow-editor-api`; issue #1986 | 1 |
| 2 | Variable types (`GET /workflow-variable-types`) | Missing | Draft PR #2199 (issue #2191) | 1 |
| 3 | Check without saving (`POST /projects/{p}/workflows:check`): generated code, and a refusal with `step_id` and `parameter` | Missing | Draft PRs #2197 (issue #1993) and #2018 (issue #1988); bug #2233 | 2 |
| 4 | Save's 422 places its refusal on a step and parameter, as check does | Missing; save gives only a form `location` | Same as 3 | 2 |
| 5 | Functions and call nodes in the form, fluent API, generator, parser, engine and contract | Missing | `poc/workflow-editor-functions`; issue #3296 | 11 |
| 6 | List stored workflows | Covered: `GET /projects/{p}/workflows` | — (do not port `stored-workflows`) | — |
| 7 | Copy sends `If-Match` | Covered; the UI must send it | — | 10 |
| 8 | Preview's refusals: 404 `step-preview-not-found` (the step did not run, failed, or its preview was not written), 409 `workflow-run-unreadable`, 410 `step-output-expired` and 422 `validation-failed` (a malformed key). A step that has not finished is told by its status before any read, and every output has a preview | Covered; the UI must handle them | — | 8 |
| 9 | Delete a workflow | Missing | None | later |
| 10 | Delete a workflow run | Missing | Draft PRs #2016, #2011 | later |
| 11 | Save a step's network output | Covered (`:save-step-output`, `saved-versions`) | — | later |
| 12 | A rename moves the version history; whether the workflow's runs follow it is not stated. The menu rung checks, and if they stay under the old name, adds the fix here | Checked by 10: missing. A run keeps the `workflow_name` it started under, so after a rename the runs list, `latest_run` and saved step outputs stay under the old name, and the one-live-run guard (an index on project and name) no longer holds a live run against the new name. Fix: a save that moves a workflow also moves the runs of its versions and their saved outputs | None | 10 (backend task) |
| 19 | A workflow refusal carries `position` and `end`, from check and from save, so an expression's refusal is underlined without parsing "at position N" from the message | Missing; check's `PlacedError` has neither, and a save's `invalid-workflow` errors carry them only in the schema (only `invalid-constraints` and `invalid-derived-values` set them) | None | later; 4c reads the message meanwhile |
| 20 | The 412 a stale save answers names the newer version, for "Someone saved version N" | Missing as a field: the `detail` names the newer version id in prose only; 4c re-reads `GET …/workflows/{name}` for its number | None | later |
| 21 | Expression completions from a framework alone, for a workflow with no fixed network | Missing; offers need a network | None | later |
| 22 | An optional version title on save | Missing; `title` is required | None | later |
| 23 | A control for `attribute_changes` parameters | The catalog lists the kind; the prototype had no control | — | 4b |
| 24 | `GET /workflow-variable-types` gives an Enum type's allowed values, so an input of that type picks its default from a list | Missing; a type has only `name` and `label`, so the editor takes the default as text | None | later |
| 25 | The step catalog marks a variadic parameter (`*values`), so the editor writes its values under the parameter name in `keywords`, not as `input` | Missing; the catalog lists it as an ordinary positional parameter | None | later |
| 26 | The step catalog names a model parameter's class, so the reference menu can tell two model types apart as the check does | Missing; a model type carries only its fields | None | later |
| 27 | The step catalog gives a mapping parameter's value type, so a `dict[str, str]` row typed `2030` is written as text | Missing; a mapping carries no value type | None | later |
| 28 | The step catalog carries a display label for each step parameter, so a parameter's name can be translated; today the client humanises the Python identifier | Missing; parameters carry only their name | None | later |
| 29 | Check and save refuse a Save step that names neither or both of `as_new_version_of` and `as_new_network`, as a run does | Missing; only `validate_save_target`, at run time | None | later; 4c checks it in the client |
| 30 | The step catalog says why a step is not editable (which parameter has no control), so the step picker can give each folded-away step its own reason | Missing; `is_editable` is a bare flag | None | later; 5a gives one reason for them all |
| 31 | The step catalog names the Python function a step imports, so the editor can refuse a step id or workflow name an import would clash with (adding Load to a workflow named `load`) | Missing; a step carries only its registered name | None | later |
| 32 | A refusal on an attribute change says whether it concerns the attribute or the amount, so the editor marks the right control | Missing; the refusal names only the parameter | None | later |
| 34 | Who saved a workflow version, for "by Priya" in the version list and the read-only banner | Missing in practice: `StoredWorkflowVersion.author` is always null until the service has log-in | None | later; 6 shows the author only when it is set |
| 35 | A copy's first version names the version number it was copied from, so the version list reads "copy of raise-gas v3" | Missing: `copied_from` carries the source's `version_id` only, and reading its number needs the source's version list | None | later; 6 reads "copy of raise-gas" |
| 36 | A node of `GET /workflow-runs/{id}/nodes` carries its `started_at`, `finished_at` and `reused_from_run_id`, so one poll gives a step's status words ("Succeeded · 2s", "Reused from run 3f9a2c") | Missing: a `WorkflowRunNode` has only its status and `detail`; the times and the source run are on `GET …/steps`, matched by step key | None | later; 7 polls both |
| 38 | A preview of a loop's output, the value a `loop_until` or `for_each` gives, at its loop key | Missing: the engine writes a preview for a step only, so a loop's key answers 404 | None | later; 8 shows a loop's status and passes, and points to its steps |
| 39 | A preview names each field of a model's value with a display label, so `is_feasible` can be translated; today the client reads the Python name with `_` as a space | Missing: `StepPreview.value` carries field names only | None | later |
| 40 | A run names the key it ran to (`up_to`) and the key it started from (`from_step_key`, beside row 14's `from_run_id`), so a row of Earlier runs reads "Cancelled · to raise-loop/2" as mockup 15 draws it | Missing: `WorkflowRun` carries neither; only the start's body names them | None | later; 9 shows the run's `note` for a failed or stopped run, and its elapsed time otherwise |
| 41 | A copy from a document (`StoredWorkflowCopy` taking a `workflow` form), so Make a copy can carry the draft's unsaved changes, or copy an unsaved draft | Missing: a copy takes a stored version only | None | later; 10 copies the stored version and leaves the changes with the original |
| 42 | A rename that writes no version and needs no document (`POST …/workflows/{name}:rename`, as `WorkflowWarehouse.rename` does), so a rename adds no version to the history and a workflow whose code no longer reads back can still be renamed | Missing over HTTP: a rename is a save whose document names the new workflow, so it writes a version and needs the form | None | later; 10 renames by save and refuses an unreadable workflow with its reason |
| 43 | Each function's signature, its parameters and the type its result gives in the step catalog's vocabulary, so a call step offers fitting reads and the reference menu filters a call's output by type | Missing: the form names each parameter's type by name only, and no answer gives a function's result type | None (the prototype worked the result type out in the client) | 11 (Decision 16: `WorkflowCheck.functions`) |
| 44 | The types a function parameter takes, with the server's labels, as `GET /workflow-variable-types` gives a variable's | Missing: a parameter also takes `Network`, which no read lists | None | 11 (Decision 17: `GET /workflow-parameter-types`) |
| 45 | A function's steps checked against the framework of each call's input, so a change the call's network cannot take is refused at check, not at run | Missing: a function's body is checked by syntax alone wherever a check needs a framework | None | later |
| 46 | Each function's signature beside a refusal, so a call of a function added or edited since the last clean check still offers fitting reads and types its output | Missing: `WorkflowCheck.functions` is null whenever `code` is null, so any refusal anywhere hides every signature | None | later; 12 keeps the last signatures answered, and types a function they lack from its form, its result unknown |
| 47 | The names a function parameter may not take (the generated module's other names: step outputs, imports, functions, `run_function`, a loop body's names), so the dock refuses one as it is typed | Missing: only check and save refuse them, as `ReservedNameError` at `functions.<i>` | None | later; 12 checks the name's pattern and duplicates, and places the server's refusal on the field |
| 13 | A workflow run's log (`GET /workflow-runs/{id}/log`), for a Log tab in the dock | Missing; only solves have `GET /runs/{id}/log` | None | later |
| 14 | A run names the run it started from (`from_run_id` on `WorkflowRun`), for a "from run" column | Missing; only step records carry `reused_from_run_id` | None | later |
| 15 | Whether authoring needs its own capability, apart from `workflow_runs` | Not needed while the engine serves the catalog and check | — | later |

## Rungs

Each rung is one PR, stacked in order. Each API rung sits below the first UI rung that
needs it, so the functions backend comes just before the functions UI. A UI rung may be
built on an open API rung below it.

1. **Step catalog and variable types (backend).** Port the step type introspection.
   Widen `WorkflowStepDescription` with:
   - `name`
   - `package`
   - `is_editable`
   - `parameters`
   - `output`

   Add `GET /workflow-steps` and `GET /workflow-variable-types`. Update the contract and
   regenerate the SDK.
2. **Check, and placed refusals (backend).** Add `POST /projects/{p}/workflows:check`.
   Give the refusal from both check and save a `step_id` and a `parameter`.
3. **Workflows on the project page.** The Workflows section with its Unsaved rows, the
   New workflow dialog, `WorkflowCrumb`, the route, the unavailable state, and the
   editor's empty frame: the bar and the dock.
4. **The designer**, in three pull requests:
   - **4a, read-only.** The rail, step pills with their icons, and layout; loops,
     for-each and conditions as plain frames; the Inputs strip; selecting a step, and the
     dock's Step tab, read-only; the dock's Code tab with Python highlighting; an
     unreadable workflow.
   - **4b, editing.** Values edited in place, the reference menu and mapping rows; the
     Step tab's fields and Delete step; adding and editing inputs (API needs row 16); the
     draft with undo, redo and discard.
   - **4c, saving and checking.** Save version, a refused save, and the newer-version
     banner; check as you type, with placed refusals and the problems pill; leaving with
     unsaved changes.
5. **Building a workflow**, in two pull requests:
   - **5a, adding and arranging.** (+) and the two-pane step picker, with folded-away
     steps; the hover toolbar and ⋯ menu, without the run actions: move up and down,
     duplicate and delete; drag to reorder; folding frames and Collapse all; the chip a
     step shows when it reads by position a value it does not take; renaming a step's id.
   - **5b, loops, for each and conditions.** Adding them from the picker's Flow group;
     their header values edited in place, with conditions built from reads, comparisons,
     not, and and or; their fields in the Step tab, marking reads that are gone, and
     their Delete.
6. **Read-only views and History.** The read-only view and its banner, the version
   badge's history, viewing an old version, and restore. The run views in rung 9 reuse this.
7. **Start and cancel a run.**
   - Run ▾, the values dialog, and the hover toolbar's run actions
   - Cancel run, and refused starts told apart by problem `type`
   - node statuses and live follow
8. **Outputs.** Outputs under their steps, the dock's Output tab, the pass circles, and
   the preview's refusals.
9. **Runs.** The dock's Runs tab, viewing a run with the graph-unreadable fallback, and running
   from a step of a viewed run.
10. **The menu.** Rename and Make a copy, from the bar and the grid rows. Checks API
    needs row 12.
11. **Functions and call nodes (backend).** Port the functions work from
    `poc/workflow-editor-functions` onto main's workflow library and contract: the form,
    fluent API, generator, parser and engine. Only what main lacks; its workflow store
    and migrations are already on main.
12. **Functions in the editor.** The Functions strip, call steps that fold open, the
    function in the dock's Step tab, signature and result editing, and the delete guard.

The end-to-end journeys (create, edit, save, run, history) are added in the rung that
completes each journey: Playwright on a real backend, as the other journeys are.

## Left to the builder

- The dock's default and minimum widths, and whether it remembers its width.
- The debounce interval for check as you type.
- Component and file names, within `frontend/CLAUDE.md`.
- Which of the prototype's tests, rewritten at the component boundary, are worth keeping.
