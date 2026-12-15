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
   Known risk: the desktop app falls back to another port when its own is taken, which
   changes the page's origin, so the browser's drafts and the dock width are not found
   until it runs on its own port again.

## Claude's calls, ruled by the owner on 2026-12-15

The owner approved each call as built, except where its rung's list states a ruling.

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

  A list, a mapping, a model or a value shown as JSON stays a chip on the canvas, and
  edits in the Step tab.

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
  server's `detail` in the same places. Check and save both refuse a reserved or malformed
  name.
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
  changes asks first. Discard asks first once a draft has edits (rung 4). A draft that
  was never saved offers Discard on its bar, which returns to the project: a design
  change from mockup 03, which shows only **Unsaved** there.
  When moving or dropping a project's drafts fails, as when the browser is full, they
  stay under the old name, and a new project given that name would show them. A later
  rung that creates projects should clear them.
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

- **Rung 4 calls** (ruled by the owner on 2026-12-15; approved as built):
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
  - The Code tab's sample for `raise-gas` is the server's own check answer, not
    mockup 08's text: it calls `update_component` with keyword arguments, so the raise
    call marks seven lines, not three.
  - Icons draw in `text-background` on their tone, so the glyph keeps its contrast on
    dark mode's lighter tones.
  - The out-of-date code under a refusal is the whole module, faded, with the selected
    lines still marked; mockup 08 crops it to the refused step.
  - A failed check shows the failure alone, as mockup 08 draws it, not above the last
    code.
  - The dock's default tab is Code for an unreadable workflow. A tab click that picks
    the default writes no `tab` param, so the URL stays clean for either default.
  - 4a shows no scope, value types or "reads <kind>" mismatch chip; 4b adds them with
    the reference menu.
  - An unset value with no default shows nothing on the rail, and an empty dashed chip
    only in a frame header.
  - The Step tab capitalises a parameter's name ("Component type"), and a field's
    default is its placeholder, so an unset parameter reads as empty.

- **Rungs 1 to 3 calls** (their PR bodies carry notes, not a calls list; ruled by the owner on 2026-12-15;
  approved as built):
  - A step whose annotation cannot be resolved keeps the whole step unreadable, never a
    500; a mapping's value type is left for later.
  - `is_editable` is false only when a **parameter** has a type the editor has no
    control for.
  - A refusal inside a finished-when test is placed on its loop with no parameter, at
    the test's own location when the replay refuses it; one the builder raises when the
    loop joins its workflow has the loop's location.
  - `EmptyLoopItemsError` is not placed: it fires only at run time.
  - A clash with the workflow's own name is placed on `name`; a module-name clash from
    an import or `abs` is placed on the nested step that introduced it; a loop's
    pass-type import on that loop.
  - The Last run column maps the run statuses `not_converged` and `stopped` to "Not
    converged" and "Stopped". A failed run shows no reason, as `WorkflowRun` carries none.

- **Rung 4b calls** (ruled by the owner on 2026-12-15; approved as built except where stated):
  - The network choice and the attribute choice are a searchable list in a popover
    (`ui/popover` + `ui/command`, one `WorkflowPicker` shared with the reference menu),
    not `ui/combobox`: a chip in a sentence cannot hold its input group. The Step tab's
    Attribute is a `ui/select`.
  - Undo and Redo show their words beside the icon, as mockup 04 draws them; the
    tooltips carry the shortcuts.
  - A change's amount on the canvas has the link icon, as any fixed value does.
  - A new change's attribute is the first input field no change uses, else `p_nom`,
    `p_nom_2`… when the fields are unknown.
  - Each change in the Step tab has a ✕ beside Attribute; mockup 04 draws none.
  - On the canvas, a list, mapping, model or JSON value stays a read-only chip; it
    edits in the Step tab.
  - A bound change in the Step tab uses the canvas chip pair (operation and amount); no
    design covers it.
  - An explicit null shows "none" as the field's placeholder in the Step tab, so the
    field stays editable. A text value with a line break edits in a `Textarea`.
  - Component type and Components are text fields, not a `Select`: the catalog types
    them as strings.
  - **Ruled:** the Step tab writes to the draft without TanStack Form, an exception to
    Decision 13 that the owner approved. It is recorded in `frontend/CLAUDE.md`.
  - **Ruled:** blank text is unset. An empty text default has no control of its own; this
    is documented.

- **Rung 4c calls** (ruled by the owner on 2026-12-15; approved as built except where stated):
  - The save problems and the saved version number live in one in-memory store, since
    the bar and the frame both call `useSaveWorkflow` and only the bar's mutation runs.
    "Saving…" is `useIsMutating` on a key of project and name.
  - The newer-version banner hides while a save of the workflow is in flight, so it does
    not flash between the cache update and `markSaved`.
  - A Save-target problem is placed on `as_new_version_of`, and the sentence's Save-as
    chip marks a problem on either target.
  - "at position N" at a character that starts no word marks that one character, as the
    expression check marks an operator alone.
  - The Step tab marks a field with its message under it. **Ruled:** the control also
    carries `aria-invalid` and `aria-describedby` its message, and the expression
    field's label is linked to its control. A change's fieldset is `aria-describedby`
    its message. A problem whose parameter has no field shows under the step's heading.
  - The leave dialog's singular reads "Your 1 change stays in this browser, and the
    workflow opens with it next time."
  - The problems pill's list carries **Show the step** for a placed problem; mockup 07
    draws only an unplaced one.

- **Rung 5a calls** (ruled by the owner on 2026-12-15; approved as built except where stated):
  - **Ruled:** a keyboard move crosses block edges. ⌥↑ / ⌥↓ and the menu's Move up /
    Move down step into and out of frames, reaching every gap a drop can, with the same
    refusals that keep a read.
  - In an empty workflow, Load's group moves to the top with Load first in it.
  - The ↑↓ / Enter / Esc hints sit at the foot of the picker's right pane, as mockup 06
    draws them.
  - What a step takes is judged by the check's `isFitting`, not by equal kinds, so an
    integer fits a number and an unknown type fits anything.
  - At the start of an If's branch the step below is pinned to what flows into the If; at
    the start of a loop or for-each body, to `$loop_input`.
  - A Solve gets `on_infeasible: "continue"` only when its block is a loop's own body,
    not a branch inside it.
  - Delete also answers the Delete key. The menu's Delete is disabled while the catalog
    loads.
  - A drop on either gap beside the node's own place changes nothing. The dragged node
    dims to 40% under the overlay, which has no drop animation.
  - Move up and Move down, and ⌥↑ and ⌥↓, cross a block's edges, one gap at a time in
    the order the canvas draws the gaps, with Then before Otherwise. Each goes through the
    drop's path, its refusals and its announcement.
  - Drag announcements are in Lingui; dnd-kit's own read out the gap's JSON id.
  - A frame's toolbar sits at the end of its header, after its id, and shows on the
    header's hover, the frame's focus, its selection or an open menu. The fold chevron
    sits in the frame card, left of its icon. A folded frame shows "N steps" in place of
    its id.
  - The frames around `?step` unfold when the selection moves into them, not on every
    render.
  - A refused rename keeps the editor open on what was typed.
  - "Gives" is coloured with the `text-type-*` / `text-brand` tokens behind the icons,
    with no new token.
  - The picker's rows hide cmdk's ↵ mark, which mockup 06 does not draw.
  - A new Save's target is prefilled only when it is certain: the input of the Load its
    source traces back to through `$output` references and by-position reads. Otherwise
    it is unset, so a Save never defaults to overwriting the baseline.
  - A step added before a frame keeps the frame reading what it read. A for each with no
    `start` is pinned to `start: {$output: <node above>}`. A loop until or an If has
    nothing the form can pin, so the step is not added and a toast says why. A duplicate
    is held to the same rule.
  - The (+) between nodes is no tab stop inside the steps tree; the ⋯ menu's "Add a step
    after" opens the picker at that gap. The end (+) of an empty block stays a tab stop.
  - A rename to an id a `$output` still names is refused, since taking it would quietly
    reconnect the readers of a deleted step.
  - A move or delete that would leave a loop's stop test reading a step it no longer can
    is refused, with a toast naming the loop, since this rung cannot edit a stop test. A
    test already broken does not block.
  - A catalog that fails to load shows "Could not read the steps." with Try again in the
    picker's list; loading keeps "Loading steps…".

- **Rung 5b calls** (ruled by the owner on 2026-12-15; approved as built except where stated):
  - **Ruled:** one stop test per loop, causes joined with **or** inside it. There is no
    "+ or" chip and no second test: the server's check takes exactly one
    `set_finished_when` per loop body and refuses a body that has two, and that guard
    stays. A loop holding several tests (only a draft can) shows each further one as an
    "or" line, editable, with ✕.
  - A test is re-placed only when it is edited, and never moved up: an edit moves it down
    to right after the last body node it reads, only when that node runs after it.
  - A loop test's menus offer every node of the loop body; the gone mark uses the same
    scope.
  - A frame value that changes a type is guarded and refused with a toast when it breaks
    a frame the check kept; a condition is not.
  - A bare read of a number shows the operator select as a dashed "compare".
  - A comparison starts with an empty right operand, not the prototype's 0; it is written
    without a right side so the check reports it until it is set. The right operand edits
    as the left's own type, and its menu offers only reads the check compares with the
    left. A fixed network is offered on the right only where replay rebuilds it. An
    equality with a whole number refuses a decimal rather than truncating it.
  - "a pass before" is offered only when the left side reads a step's output.
  - Control names: "Test of <id>", "Condition of <id>", "Most passes of <id>", "What <id>
    does at its limit", "What <id> gives", "Items of <id>", "Start of <id>", "Remove the
    start of <id>"; the pass number reads "The pass number" in the menu's This loop group.
  - A join's ✕ on each part and its "+ and" / "+ or" are always shown; the single test's
    "not" and "+ and" show on hover and focus.
  - An explicit `null` a loop gives reads "none"; a loop with no test shows a dashed
    "choose". A loop whose only test is empty counts as a loop with no test.
  - The Flow rows read "Loop until…", "For each…" and "If…", with mockup 06's ellipsis.
    Flow comes after every catalog group, Other included.
  - The Step tab's fields are the header's chips inside a dock-styled box. Starting from
    is always shown; its menu's "Use what flows in" clears it. A gone read keeps 4b's
    inline "· needs a source" and adds "needs a source" under the field.
  - A condition the control cannot build (`$abs`, `$subtract`, `$divide`, a join inside a
    join) shows as read-only text with ✕, which clears it to `null`; the design does not
    draw this.

- **Rung 6 calls** (ruled by the owner on 2026-12-15; approved as built):
  - A read-only view gives the viewed version's form, not `form: null`, so each frame
    header keeps its scope and variables. `isReadOnly` gates the leaf controls instead.
  - The Step tab in a read-only view draws each parameter as a read-only text field.
  - The read-only canvas shows no problems: the draft's check describes the draft.
  - The latest row says where it was restored from: "Latest · from v1".
  - A row shows "<time> · <author>" when the author is set.
  - While the viewed version is unread, failed or not found, the badge reads "V…" with
    the lock, and the banner reads "Viewing version…" with only Back to editing.
  - Back to editing pushes a history entry, so the browser's Back returns to the
    version; a restore replaces it.
  - A restore that cannot drop the unsaved edits in this browser says "Could not discard
    the workflow in this browser." and carries on. One whose edits the browser will not
    store restores nothing and says so.
  - The restore dialog cannot be closed while the restore is in flight, and keeps the
    version it was asked for while the user views another.
  - The read-only canvas keeps each gap's rail but no (+).
  - The head cache keeps the newer workflow by one rule: an answer whose request began
    before the held version landed is kept out when the held number is higher; any later
    answer is taken. Server `created_at` is not used, since the server clock is not
    monotonic.
  - A version that cannot be read shows "Earlier version" on the chip and the canvas's
    failed-read notice in the Code tab too.
  - An old version's folds are kept in memory only.
  - **Ruled:** another window's newer draft is overwritten by this window's unwritten
    edits on flush (the drafts store's rule from 4a); last-unwritten-writer wins across
    windows.

- **Rung 7 calls** (ruled by the owner on 2026-12-15; the plan's 21 Decisions are built as written
  unless stated). Kept as built: Save version beside a live run, Stopped amber, Cancel
  run confirms.
  - The run the canvas shows is the newest run, live or ended, matched to the draft by
    step id. A node's key is each loop or for-each around it with its newest pass, then
    its id; a condition adds nothing and has no key.
  - Run targets are steps, loops and for-each frames, not conditions.
  - The Run ▾ menu is `min-w-80` and widens, so a long "Run from …" line stays on one
    line.
  - Polls: runs at 5 s, nodes and steps at 1 s, invalidations on the end; the end also
    re-reads the steps so the last step's finished time lands.
  - Stopped is amber everywhere, the project page's Last run too (departs from rung 3's
    grey).
  - Only a step takes the running ring; a running loop's frame keeps its plain border, as
    mockup 12 draws it.
  - Save version stays beside a live run while the draft holds edits (departs from the
    spec's "Save and Run give way"), and is hidden while it holds none.
  - Cancel run confirms first; the dialog closes once the cancel is accepted and is bound
    to the run it was opened for. The ending toast reads "<name>: <status>", with `note`.
  - Refused starts are told apart by `type`. A stale start with no edits meets a 412:
    the workflow is read again and the editor shows the newer version, and the toast
    says "Could not start the run" with the server's detail.
  - An unanswered start keeps its `Idempotency-Key`.
  - The values dialog leaves a field at its default, or emptied when it has one, out of
    `values`, so the server applies the default. A refused Run from opens it with each
    field at the value the earlier run gave it, read from the run's graph through the
    input's type now, and sends only the fields changed. A field whose earlier value the
    type now refuses starts at its default and is always sent. If the graph read fails,
    every field is sent. The network list is the project's networks of the input's
    framework, plus the earlier run's network and the default.
  - While the runs are first read the Runs tab reads "No runs yet"; the skeleton comes
    with rung 9's list.
  - Live follow: a running step the draft no longer holds leaves the selection as it is.
  - An unreadable workflow offers Save and run and Run with other inputs; Run to and Run
    from are left out of the menu, not drawn disabled.
  - The run journey loads then saves as a new network rather than solving, since an e2e
    network holds no components.
  - A start does nothing while a save or another start of the workflow is in flight.
  - The values dialog's errors and kept keys live in a zustand store, since the start
    runs from the bar, every node and the Runs tab, and the dialog is mounted once.
  - Status words are text, so the tooltip and the node's accessible name share them.

- **Rung 8 calls** (ruled by the owner on 2026-12-15; the plan's 16 Decisions are built as written
  unless stated):
  - One shown pass for each loop, shared by the header, the canvas, the cards and the
    tab (departs from mockup 12, which fills pass 3 in the header while the tab shows
    pass 2). Run to here and Run from here, on the toolbar and in Run ▾, follow the shown
    pass too. Where the draft holds the step in another loop than the run's version did,
    Run to here sends the draft's own place and says which beside the button.
  - A read preview is never evicted from the cache, and a refused one (4xx) is never read
    again; a failure that is not a refusal offers Try again.
  - The card under a step is a region named "Output of <id>". Output's pressed state is
    whether the card shows, and pressing it sets the opposite.
  - A preview's id reads `shortId` (8 characters, the whole on hover), not mockup 12's 10.
    A list's whole numbers are not grouped, so years read 2030.
  - Output on the toolbar is hidden, not disabled, while no run is shown at all. A
    disabled Output stays focusable, so "No output in this run" shows on hover and focus.
  - The Output tab's badge leaves out the node's `detail`, which rung 7's words carry.
  - With no output to show: `not_converged`, `stopped`, or a step the run has no record
    of reads "<Label> has no output in this run."; an earlier version and no selection
    are plain sentences; "This workflow has not run yet." borrows the Runs tab's dashed
    box; the first read shows skeletons. This moves mockup 14's "not finished" sentence
    to the client.
  - Only the server's four refusals (`step-preview-not-found`, `workflow-run-unreadable`,
    `step-output-expired`, `validation-failed`) read as a refusal, with its `detail`;
    any other problem reads "Could not load the output." with Try again. This corrects
    mockup 14 and API needs row 8.
  - Out of date: a moved node is out of date with everything after it, and an edit,
    addition, removal or move inside a loop puts the outermost loop around it out of
    date, with its whole body and everything after, since each pass runs the body again.
    A step's status and preview are found where the version the run ran held it, so a
    step moved across a loop's edge keeps its output, while Run to here sends its place
    in the draft. A removal or move is seen wherever it sat.
  - The picked passes, open cards and open table reset when the editor unmounts.
  - The tab draws its pass rows over a notice of no output too.
  - A loop the run never reached draws no pass circles.
  - A table cell that holds a list or a mapping reads as compact JSON.
  - The journey is its own, beside rung 7's: it seeds a bus, a generator and a load and
    runs Load then Solve.
  - **Ruled:** Run to and Run from a picked earlier pass send that pass's key; a run
    from an earlier pass stays, and the one shared pass stays. The saved-network link
    opens the version the run saved, not the network's head.

- **Rung 9 calls** (ruled by the owner on 2026-12-15; approved as built; the plan's 15 Decisions are built as
  written unless stated):
  - A viewed run is drawn with its own graph (`getWorkflowRunGraph`), not the stored
    version its `workflow_version_id` names.
  - `run=<id>` makes the editor a run view, read-only by rung 6's rules. `run` and
    `version` never stand together. A run of another workflow is not found.
  - In a run view `shown` is the viewed run and `live` the workflow's live run; the
    context's `form` and `ran` are the graph's form, and `stale` is empty. Live follow
    stays off.
  - The Inputs strip shows the run's input values from `graph.values`; a network reads
    "<project> / <name>" with its pinned version left out.
  - A run that will not show reads "Viewing a run" (not found or failed), or "Could not
    load this run." with Try again; the Code tab shows the same notice.
  - The graph-unreadable fallback leads with the server's `detail`, not mockup 14's "The
    run's graph is written when the run ends". The Code tab says "The run's code cannot
    be read."
  - A run's status words are dot, word, then elapsed time, or the `note` for a failed or
    stopped run. A cancelled run reads "Cancelled · 3s", since a run does not name its
    `up_to` (API needs row 40).
  - The shown row in Earlier runs carries `aria-current="page"`.
  - The Runs tab's loading and failed states replace the whole tab.
  - Run from a viewed run saves the draft's edits first, then runs under the new version,
    through rung 7's start path; "the current saved version" is read as "not the viewed
    run's version". After the 202 the editor goes back to editing.
  - In a run view the problems pill and Save version stay hidden (rung 6's Decision 7),
    where mockup 16 draws "No problems". The badge reads the current version without a
    lock.
  - The Output tab's badge reads "… · pass <n> of run <id>", or "… · run <id>" for a node
    in no loop.
  - The Code tab shows the graph's code and never checks.
  - Older runs are forgotten when the Runs tab unmounts, so it reopens collapsed.
  - A late refusal of a start's inputs, once its run is no longer shown, toasts "Could
    not start the run" with the server's detail and does not open the values dialog.
  - A run with no stored version offers no Run from; the bar's primary falls back to Run,
    and the toolbar's and Runs tab's Run from are disabled with a tooltip saying why.
  - The journey is its own: it seeds a bus, a generator and a load, runs twice, opens the
    older run, runs from Solve, and checks Load reads "Reused from run <older>".

- **Rung 10 calls** (ruled by the owner on 2026-12-15; Decision 1 the owner ruled A on 2026-12-14; the plan's
  18 Decisions are built as written unless stated):
  - **A renamed workflow's runs are the runs of its versions** (Decision 1, A): a rename
    writes no run, a run reads under the workflow's current name through its
    `workflow_version_id`, and the one-live-run guard keys on the workflow's first
    version, which no rename changes. It adds a migration on both databases and reaches
    past the frontend, in its own commits.
  - A rename saves the stored head with `workflow.name` set to the new name, that
    version's title and description, and `If-Match` of its version. A rename therefore
    adds a version, since main has no rename that writes none (row 42).
  - The draft moves with the workflow under the drafts lock. A leftover `stored` slot
    under the new name that belongs to no version of the renamed workflow is replaced; one
    that does is another window's edits, is kept, and the changes stay under the old name
    behind the leave guard. A destination slot this tab has edited but not yet written
    counts as taken. An unsaved draft whose new name another window took is not renamed.
  - Folds move with the workflow; a version's or a run's folds are dropped. The
    session-only stores keyed by the old name are dropped, and the bar does not say
    "Saved v8" after a rename.
  - The caches move: the new name's runs page is filled from the old one, and the cached
    runs of the workflow's versions take the new name in place.
  - The URL follows with `replace`, without the leave guard only when the changes moved,
    or there were none. The editor stays mounted, so the run it shows keeps its picked
    passes and open outputs.
  - Other windows follow. The message carries `isDraft`, so an editor on the unsaved
    draft of that name does not follow a stored workflow's rename. A window holding edits
    for the old name not yet written does not follow, and says "‹old› was renamed to
    ‹new› in another window. Copy what you need from the changes made here, then discard
    them." Every window hears a stored rename through `WorkflowRenameListener` in
    `_shell.tsx`.
  - An unsaved draft offers Rename (in this browser) and no Make a copy.
  - A name that holds a stored workflow's changes in this browser counts as taken, for a
    copy (its suggestion too) and for a rename. Under the field go the client's check, the
    server's `workflow-exists`, and `invalid-workflow` or `validation-failed`. A 412
    reads the head again and says "Someone saved a newer version since you opened this.
    Rename again to rename it."
  - An unreadable workflow: Rename refuses with the stored `unreadable_reason` and sends
    nothing. Make a copy is sent, and the server's `workflow-unreadable` detail shows
    above the field.
  - One write at a time: Rename… is disabled while a save, restore, start or rename is in
    flight, and the rename's mutation covers the whole hand-over, so Save, Run, Discard
    and Restore stay off until the editor has left the old name. The grid row's Rename…
    and the banner's Restore this version… read the same guard.
  - After Make a copy the drafts are flushed and the copy opens without the leave guard.
    The original's changes stay in this browser.
  - "Renaming…" shows on a project's and a network's rename too.
  - The menu is on the bar in every view. A version view copies the viewed version; a run
    view copies the current one. Its items carry icons, where mockup 19 draws none.
  - Words: "Workflow renamed" and "Copy saved".
  - **Ruled:** the live-run index keys on `workflow_first_version_id` alone, not the
    project, and a rename adds a version. A project directory copied by hand therefore
    shares live runs with the original; adding `project` would let a run live across a
    project rename sit beside a second start of its workflow.

- **Rung 11 calls** (ruled by the owner on 2026-12-15). The eight conventions below are approved as built, as the
  plan recommends, with the alternative beside each. `ANY_FRAMEWORK` is accepted for now.
  - A function's identity in the form is its `name` (`{name, parameters, steps,
    result}`), and a call names it with `function: <name>`; the code uses the Python
    name. *Alternative:* keep the prototype's `id` beside `name`.
  - `functions` is optional and left out when the workflow defines none, in requests and
    responses, so no existing document changes. *Alternative:* always send `[]`.
  - A function's steps read a parameter as `{"$param": <name>}`, never `$var`; the
    replay refuses `$var` inside a function and `$param` outside one, placed at the
    value. *Alternative:* the prototype's, where both read as `Var`.
  - A call adds one level to a step key, `<call key>/<step id>`, with no pass number. A
    part after an id is a pass when it is a number, otherwise a step of the call's
    function; safe because no step id starts with a digit. *Alternative:* a marker of its
    own, such as `head:first-add`.
  - A step inside a function or a loop body may not take the id `recorded` or `output`
    (`ReservedNameError`, placed on the step), since a call's own objects, or a pass's,
    live under those names beside its steps. The same id at the top level is still
    accepted. A loop's own objects sit beside the pass numbers, which no step id equals,
    so a loop needs no more.
  - Check gives each function's signature: `WorkflowCheck.functions`, null exactly when
    `code` is null, each item `{name, parameters, output}`, every parameter but a
    `Network` first read as `is_keyword_only`. *Alternative:* the client works out result
    types itself.
  - `GET /api/workflow-parameter-types` lists `Network`, `str`, `int`, `float` and `bool`
    with the server's labels and leaves `NetworkRef` out. *Alternative:* a frontend
    constant, which the anti-goal "a frontend name for what the server labels" rules out.
    Both of these are in one commit that can be reverted if the owner picks the
    alternative.
  - A workflow whose form defines or calls a function opens read-only in the editor until
    rung 12, with a notice, since the canvas does not draw a call and an edit at the last
    gap would land before a hidden call. *Alternative:* keep it editable with calls
    hidden.
  - Scope is the prototype's backend and contract, and nothing of its frontend.
  - The call node is `{kind: "call", id, function, input?, arguments?}`.
  - The replay sorts functions depth first in the form's order and refuses a cycle at
    `functions.<i>` as "calls itself". It records each function's parameter types as it
    replays it, callees first, so a bad type is refused at its own function.
  - A call has its own node, then come the steps of its function for that call. A reused
    call shows its steps as reused, and a call in a branch not taken shows them as
    skipped. Pass statuses list the passes of a loop inside a call at the call, in graph
    order. A call writes the preview of its result at its own key.
  - Run to and run from inside a call are as written; a changed function is not refused
    on reuse.
  - A function's network parameter has the framework `ANY_FRAMEWORK`, so the framework
    checks skip it: an expression argument is checked for syntax only, `Undeclared
    FrameworkError` never fires there, a call passing networks of two frameworks is not
    refused, and `list_network_frameworks` answers `*` for a function's step calls (API
    needs row 45).
  - A refusal of a call's argument is placed on the call node (`steps.<i>`) with the
    argument's name as `parameter`; for `input`, on the function's first parameter where
    that takes a network, and none otherwise.
  - A function named as the workflow is refused at `functions.<i>.name`, and so is a
    rename to a function's name.
  - The step catalog lists no function. One live run and rename are unchanged.
  - A division by zero inside a function names "the call 'head'", or "the pass 'grow/2'"
    when the innermost level is a pass.
  - `Workflow.list_function_signatures()` is named for the backend's verb table;
    `WorkflowFunctionSignature` sits in `workflow_forms.py` beside
    `WorkflowStepDescription`.
  - A call to a function whose first parameter is not a `Network` refuses an `input` at
    `steps.<i>.input`. A parameter may not take a name the generated module gives to
    something else (a step's output, an import, a function, `run_function`, a loop body's
    name), refused as `ReservedNameError` at `functions.<i>`.
  - A call that gives its network parameter by name in `arguments` reads back with it
    moved to `input`; a form that gives it in both is refused at `steps.<i>.input`.

- **Rung 12 calls** (ruled by the owner on 2026-12-15; approved as built except where stated). These build on rung
  11's conventions; use paths and I-2 are kept.
  - `?step=` holds a use path: the ids of the calls around a node, then its own id
    (`top-up/add-gas-change`), which is the step key with the pass numbers taken out. A
    top-level node's path is its id, so every existing URL still works. *Alternatives:*
    `?step=<id>&use=<call path>`, or the full step key.
  - Selecting a function is `?function=<name>`; selecting a function clears `step`, and
    selecting a step clears `function`. *Alternative:* `?step=@add-gas`.
  - The signature is edited in the dock only (mockup 18); the frame and call headers are
    read only. The Name, a parameter's name and its default commit on blur or Enter, each
    one undo step. The client refuses in place a malformed or taken name and names what
    holds it; every other refusal is the server's, drawn on its field.
  - + Add a parameter adds `value` typed `float`, before the first parameter with a
    default. Type offers what `GET /workflow-parameter-types` lists. A rename rewrites
    each `$param`, the result and every call's argument as one undo step. Remove is
    refused while a step, a loop's stop test or the result reads the parameter. Retyping
    the first parameter away from `Network` drops each call's network, by `input` or by
    name. A retype keeps the default only where the new type can hold it. A default left
    unchanged commits nothing, so a stored empty text default stays; a text default keeps
    its spaces, a number default is trimmed.
  - A call's signature comes from the last check that answered `functions`, used only
    while the function's form and the form of each function it calls are unchanged since;
    otherwise its parameter types, defaults and positional binding come from the form and
    its output is unknown until the next check (API needs row 46).
  - Inside a function the reference menu offers its parameters under "Parameters" in
    place of the inputs; no `$var` is read there.
  - An open call reads "calls add-gas(net, mw: Number) → Network", with the server's
    parameter-type labels.
  - Editing inside a call edits the function. A drag never crosses a function's edge, and
    inside function F the picker offers no function that calls F.
  - `nodePlaceOf` walks each call on the path; Run ▾ reads "Run from top-up-loop/2/top-up
    › add-gas-change".
  - The read-only state of rung 11 is removed, and in a version or run view every field in
    the dock is disabled. A call there has **View function**, not Edit function.
  - `withFunctions` drops the key when the list empties, so undoing the only function
    edit gives back the stored form byte for byte. A new function is added at the end.
  - The function's own frame is drawn under the strip when `?function=` names it, when
    `?step=` is the bare id of one of its steps, or when a refusal is placed on the
    function itself (mockup 07).
  - The picker's Functions group is last before Flow, as the plan says, although mockup 06
    draws it after Flow.
  - A call in the dock's Step tab shows the function's name, the id, the signature line, a
    field for each parameter, Edit function and Delete step.
  - A new function is named `function`, then `function-2`…; it takes `net: Network` when a
    network flows in (the next free name where the generated module claims `net`) and
    gives `net` back. A call added under a node that gives a model with a `Network` field
    (such as a Solve) reads that field (`solve.network`), as an added step does; so does a
    step added after a call (`solved.network`).
  - **Make a function and Inline this use** are offered only where the result is sure to
    read and give the same values (owner, in review), and are refused
    elsewhere:
    - Make a function is not offered where the node is a call or inside a function, or a
      step the catalog does not list; where it reads by position what flows in and that
      is not a network; where a loop's test reads it through `$previous`; where a value
      it reads can be no function parameter (a network input, a model), has an unknown
      type, or may be null.
    - Inline this use is refused, with a toast naming why, where the call ends an If
      branch or a loop body and the result is not exactly the last step's output; where a
      loop or for each in the body reads a parameter the call gives a read; where the
      call's network is given by name and the copy's first node cannot read it; where a
      plain value would land in a position that takes only a reference; where a copied
      node's generated name would clash; or where the node after the call reads it by
      position and no value can name that read.
    - The copy takes the call's place in one edit under fresh ids. The node after the
      call, where it read by position, gets an explicit input of what the call gave.
    - One helper, `readsCallByPosition`, decides whether a call reads by position, for
      delete, insert, inline and Make a function; a call that gives its first `Network` by
      name reads nothing by position.
    - Make a function's name and parameters avoid every name the generated module claims
      and every function's parameter names, so a Solve becomes `solve-2`; in a workflow
      named `net` the network is `net_2`. A moved node holding an id a function body
      reserves takes the next free id.
    - Inside a function's body the item reads **Inline this call**, since it changes every
      use of the function.
  - A refusal at `functions.<i>…` is placed against the form that was sent. It opens the
    function's frame and marks its chip in the strip; the dock marks Name, the
    parameter's row or Returns, and Problems offers **Show the function**.
  - A call's output card reads the preview at the call's own key; `hasOutput` counts
    `not_converged` for a call.
  - Editing a function marks every call of it out of date, and everything after each
    call. Selecting a function while a run is followed stops the follow.
  - Calls start folded; folds are keyed by path, and a call's entry is `open:<path>`.
    Collapse all also folds the frames inside each function's own frame.
  - Used by names the function that holds a call: `outer › outer-add`.
  - A call keeps reading its network when a step goes in above it whose output is not a
    network, and a duplicated call reads what flows into the original. At the start of a
    function's body, what flows in is the function's first `Network` parameter.
  - Load is not offered in a function's body: "Load the network in the workflow and pass
    it in as a Network parameter."
  - A shut call, and its function's chip in the Functions strip, show a problem mark
    when a refusal sits on the function or on a node of it, or of a function a call
    inside it names. Opening the call shows the refusal on the node.
  - **Ruled:** no control for an empty text default; blank is unset (as in 4b).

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
| 12 | A rename moves the version history; whether the workflow's runs follow it is not stated. The menu rung checks, and if they stay under the old name, adds the fix here | Checked by 10: missing. A run keeps the `workflow_name` it started under, so after a rename the runs list, `latest_run` and saved step outputs stay under the old name, and the one-live-run guard (an index on project and name) no longer holds a live run against the new name. Fixed by 10 (owner, 2026-12-14: option A): a run of a stored workflow's version, and its saved outputs, read under the name that workflow has now, and the guard keys on the workflow's first version; a rename writes no run | None | 10 (backend task) |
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
| 33 | The step catalog marks whether a step keeps a record of each pass, so the editor offers "a pass before" only for recorded steps | Missing; a step's `Recovery` is internal, and check refuses a pass before of a RECOMPUTE step | None | later; 5b offers it for every step of the loop's own body |
| 34 | Who saved a workflow version, for "by Priya" in the version list and the read-only banner | Missing in practice: `StoredWorkflowVersion.author` is always null until the service has log-in | None | later; 6 shows the author only when it is set |
| 35 | A copy's first version names the version number it was copied from, so the version list reads "copy of raise-gas v3" | Missing: `copied_from` carries the source's `version_id` only, and reading its number needs the source's version list | None | later; 6 reads "copy of raise-gas" |
| 36 | A node of `GET /workflow-runs/{id}/nodes` carries its `started_at`, `finished_at` and `reused_from_run_id`, so one poll gives a step's status words ("Succeeded · 2s", "Reused from run 3f9a2c") | Missing: a `WorkflowRunNode` has only its status and `detail`; the times and the source run are on `GET …/steps`, matched by step key | None | later; 7 polls both |
| 37 | A run accepts an Enum input given as its member name or value in JSON, so a start or a Run from can set one | Missing: the override path checks strictly and demands the Enum member itself, which JSON cannot carry; every string spelling is refused, on a fresh start as on a Run from, so an Enum input cannot be overridden | None | later; 7 starts an Enum input at the earlier run's value only by omitting it, and a refused one cannot be recovered |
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
| 16 | `GET /workflow-variable-types` names the network type `NetworkRef`, as the POC does, but a stored form writes a network variable as `Annotated[NetworkRef, OfFramework("<framework>")]` and the parser refuses a bare `NetworkRef`; the editor must build the framework form for it | Covered by the catalog; the editor maps it | — | 4b |
| 17 | `add_step` validates an expression parameter but not a nullable one: `_find_marker` reads only a top-level `Annotated`, so a `None` value needs a rule | Not validated; the catalog describes such a parameter as a nullable expression | — | later |
| 18 | A workflow `title` or `description` holding text UTF-8 cannot encode answers 500 on create, save, copy and restore, because it fails before anything is written; validate both before writing, in a layer this epic's rungs do not reach | Missing | None | later |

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
