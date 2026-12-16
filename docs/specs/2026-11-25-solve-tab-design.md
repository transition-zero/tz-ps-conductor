# Solve tab

## Goal and scope

In `frontend-next/`, a network's **Solve** page (`/projects/$project/networks/$name/solve`) stops being a placeholder. A modeller sets up a solve, starts it, watches it, and reads how it ended:

- a **Solver panel** on the left: the method, the solver, the algorithm and the Advanced options, then Solve, drawn in the field pattern of #2521 (the name in the input's border, the option's key and an ⓘ that opens its help on click);
- a **Run panel** on the right for the live run, or else the latest: its status, method and options, the outcome (objective, solve time, the version it wrote), a timeline (Submitted, Started, Finished), and the **solver log**, live while the run is, with a level filter, search, copy and download;
- a **failure card** under it when the run failed, with the reason and the error text;
- the page **with a draft open**, where Solve saves first;
- the **outcome everywhere else**: the header pill's words, a toast when a run lands, and where View results goes.

What the page does is `frontend/`'s run page and Run dialog (`frontend/src/features/runs/run-page.tsx`, `run-log.tsx`, `solver-output.tsx`, `frontend/src/features/networks/run-network.tsx`). How it looks is the design's.

The design is the design prototype (tag `handover-2026-11-05`, settings `design-settings/latest.json`), its Solve page (`/n/:network/solve`, `src/App.tsx:42`):

- `src/pages/net/SolvePage.tsx`: the page (`:201-225`), the Solver panel (`:209-218`), the Run panel (`RunPanel`, `:334-445`), its timeline (`RunSteps`, `:291-332`), the log toolbar and box (`:414-442`), the failure card (`FailureCard`, `:447-463`), and "No runs yet" (`:222`);
- `src/features/solve/SolveOptionsForm.tsx`, `solveOptions.ts`: the form, in the Tabs density (`sb:solve-options-layout` = `tabs`, `src/lib/style-lab.ts:1828`, D651): Solver and Method on top, the Advanced inset with its HiGHS / PyPSA switch (`:113-169`);
- `src/features/solve/SolveDialog.tsx`: the header's Solve dialog, which goes to the Solve page after it starts a run (`:68-77`);
- `src/features/solve/CancelRun.tsx`: Cancel solve and its dialog (`:41-79`);
- `src/shell/NetworkLayout.tsx:429-490`: the live chip and the last-run pill, both of which open the Solve page, and Save and solve in the Solve slot;
- `src/shell/DraftUi.tsx:131-279`: `useSolveGate` and the Save and solve sheet;
- `src/shell/LogsSheet.tsx`: the solver log as a bottom sheet, opened from the last-run pill (`sb:logs-sheet` = on, `style-lab.ts:1222`).

**Not the design here** (prototype-only, off in `src/features/solve/studioOnly.ts:7-31`): the four stage tiles (Building model, Solving, Writing results), the infeasibility explainer, load shedding and Relax CO₂ cap, CO₂ per run, the cost split, invented log lines, the model-size estimate, and the run history table (`SHOW_SOLVE_RUN_HISTORY=false`, D670: "remove the run history. We don't need that."). `?stub-changes=` and the long demo log are test tools.

`frontend-next/` already has: the Solve dialog and its form (`features/runs/solve-dialog.tsx`, `solve-form.tsx`, `solve-advanced.tsx`, `option-rows.tsx`), with its idempotency, If-Match, repeat guard and refusals; `RunControls` (`features/runs/run-controls.tsx:33-136`) with the pill, Solve, Cancel solve and Save and solve; `cancel-solve.tsx`; `latestRunQueryOptions` and `networkRunsQueryOptions` (`features/runs/utils.ts:42-59,273-411`); `placeLink`'s `solve` (`features/shell/place-link.ts:4,25-28`); and the placeholder route (`routes/_shell/projects/$project/networks/$name/solve.tsx:1-8`).

**From #2521 (#2518, the component panel's design, approved 25 Nov):** `FieldHelp` (`features/forms/field-help.tsx`), the ⓘ that opens a field's help card on click; `FloatingField`, moved to `features/forms/floating-field.tsx`, with the name in the outline's top-left and an `end` slot at its top-right; "default …" placeholders; and the footer (outlined Cancel, `lg` buttons). #2521 left the run dialog and the save-version dialog on the hover `HelpTooltip` (`features/runs/help-tooltip.tsx`) and asked whether they should move to the click card (its Needs decision 1). This epic settles that for every solve form (decision 20).

**Out of scope:**
- **A runs list and run comparison** (`frontend/src/features/runs/runs-page.tsx`, `run-comparison.tsx`): the design removed run history (D670). A later epic, with Visualisation's results.
- **The infeasibility explainer and load shedding:** the API gives no structured cause (decision 15).
- **Workflow runs:** a network solve is not one (`docs/specs/2026-11-04-watch-a-workflow-run-design.md:625-655`), and a run names no workflow run yet (#1978).
- **Save as new network** from a run (`frontend/src/features/runs/run-page.tsx:296-306`): Make a copy does that job in `frontend-next/`.

## Screenshots

From the design prototype, 1440×900, settings applied (network `gb-zonal-2019`).

| Design | |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/design/solve-light.png?raw=true" alt="Design: Solve, the latest run" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/design/solve-dark.png?raw=true" alt="Design: the same, dark" width="420"> |
| The Solver panel; the Run panel with View results, the three-step timeline, the level filter, search and the log. | The same, dark. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/design/advanced.png?raw=true" alt="Design: Advanced open" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/design/running.png?raw=true" alt="Design: a run in flight" width="420"> |
| Advanced open: the HiGHS / PyPSA switch, 120px controls, + Add option. | Running · 1s: Cancel solve in the slot and the card, the Running step, Streaming, "Solving…". |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/design/queued.png?raw=true" alt="Design: queued" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/design/cancel-dialog.png?raw=true" alt="Design: Cancel solve" width="420"> |
| Queued, just after Solve. | Cancel solve: the fact box, Cancel solve and Keep solving. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/design/cancelled.png?raw=true" alt="Design: cancelled" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/design/no-runs.png?raw=true" alt="Design: no runs" width="420"> |
| Cancelled: the log cut where it stopped, no action. | No runs yet. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/design/dialog.png?raw=true" alt="Design: the Solve dialog" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/design/draft.png?raw=true" alt="Design: a draft" width="420"> |
| The header's Solve dialog, 440px. | A draft: Save and solve in the slot; the page's button still reads Solve. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/design/draft-save-sheet.png?raw=true" alt="Design: Save and solve" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/design/logs-sheet.png?raw=true" alt="Design: the logs sheet" width="420"> |
| The page's Solve with a draft: Save and solve, with the solve options again. | The last-run pill opens the solver log as a bottom sheet, with Solve settings →. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/design/earlier-version.png?raw=true" alt="Design: an earlier version" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/design/log-search.png?raw=true" alt="Design: log search" width="420"> |
| V5 · Read-only: the same page, live, showing v6's run (undesigned, decision 17). | Searching the log. |

Mockups, drawn in `frontend-next/`'s tokens with this epic's **recommendations** applied. They show what each state holds; where their look differs from the design, the design wins. Each has a dark twin (`-dark.png`).

| Mockups | |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/main-light.png?raw=true" alt="Mockup: succeeded" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/advanced-light.png?raw=true" alt="Mockup: Advanced" width="420"> |
| Method on top (decision 4); the outcome row: objective, solve time, solved v6, results in v7 (decision 9); copy and download in the log toolbar (decision 12). | Advanced with two options set; their chips in the Run header. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/help-light.png?raw=true" alt="Mockup: an option's help" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/help-dark.png?raw=true" alt="Mockup: the same, dark" width="420"> |
| #2521's pattern: the name in the border, the option's key and ⓘ at the top right; the ⓘ opens the help card on click (decision 20). | The same, dark. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/running-dark.png?raw=true" alt="Mockup: running, dark" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/queued-light.png?raw=true" alt="Mockup: queued" width="420"> |
| A restart marker (attempt 2), and Jump to latest once scrolled up (decision 12). | Queued: "Waiting for the solver to start." |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/failed-light.png?raw=true" alt="Mockup: failed" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/pf-light.png?raw=true" alt="Mockup: power flow" width="420"> |
| Failed · infeasible: the card's title from `failure_reason`, the run's `error` as received (decision 14). | Power flow, partly converged: the snapshot strip, "None for this method" (decision 10). |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/fix-light.png?raw=true" alt="Mockup: fix capacities" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/calliope-light.png?raw=true" alt="Mockup: Calliope" width="420"> |
| Fix optimal capacities: Open v8 → in View results' place (decision 11). | Calliope: Plan, its backend, one Advanced group (decision 5). |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/draft-light.png?raw=true" alt="Mockup: a draft" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/draftsave-light.png?raw=true" alt="Mockup: Save and solve" width="420"> |
| A draft: the page's button reads Save and solve, with a line saying what happens (decision 7). | Save and solve carries the page's options as a summary (decision 7). |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/stale-light.png?raw=true" alt="Mockup: a draft behind the latest version" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/older-light.png?raw=true" alt="Mockup: an earlier run" width="420"> |
| A draft behind the latest version: Save and solve blocked until Move changes or Discard. | `?run=`: an earlier run, with Show the latest run (decision 2). |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/landing-light.png?raw=true" alt="Mockup: landing toasts" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/sheet-light.png?raw=true" alt="Mockup: logs sheet" width="420"> |
| A run lands while on another tab: a toast with Open (decision 13). | The logs sheet over Components (decision 16). |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/norun-light.png?raw=true" alt="Mockup: no runs" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/loading-light.png?raw=true" alt="Mockup: loading" width="420"> |
| No runs yet; the pill reads Not run. | Loading (decision 18). |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/readfailed-light.png?raw=true" alt="Mockup: log read failed" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-solve-tab/mockups/dialog-light.png?raw=true" alt="Mockup: the Solve dialog" width="420"> |
| The log could not be read, with Try again. | The header's dialog in #2521's field pattern, with an outlined Cancel (decision 20). |

## Why this is not trivial

- **The prototype predates run methods.** Its form has Solver and Method, where Method is HiGHS's algorithm (`solveOptions.ts:56`); the backend now has run methods (optimise, power flow, fix capacities, fix dispatch; Calliope plan, fix capacities, operate) and calls HiGHS's option `algorithm` (`docs/specs/2026-11-09-run-methods-design.md:10-18,242`; `backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/solve_options.py:7-18`). `frontend-next/`'s dialog already puts Method on top (`solve-form.tsx`). A method with no objective, or one that writes inputs, has no View results (`frontend/src/features/runs/latest-run.tsx:95-120`).
- **The API has no option groups.** `SolveOption` carries `name, label, value_type, default, description, allowed_values, minimum, allowed_keys, applies_when` (`contracts/openapi/core-api.yaml:2695-2738`); the prototype's HiGHS / PyPSA switch is hard-coded (`solveOptions.ts:61-75`, `highsOnly`).
- **The form fetches PyPSA's methods for every network.** `solve-form.tsx:107-109` passes `"PyPSA"` to `getListFrameworkMethodsQueryOptions`; `frontend/` passes `network.framework` (`run-network.tsx:167-169`). A Calliope network is offered the wrong methods today.
- **The log is cursor polling with attempts.** `GET /runs/{id}/log?after&limit` (`core-api.yaml:8248-8286`) has no stream; the page polls every 2 s until `complete`, drops lines from an earlier attempt when `attempt` changes, and the server keeps the first 1,000 and last 9,000 lines with a marker (`docs/specs/2026-10-09-live-solver-log-design.md:151-190`; `frontend/src/features/runs/solver-output.tsx:30-98`). The prototype's log is synthetic, and its levels are read from the text (D669, `SolvePage.tsx:57-63`).
- **`/solve` names no run.** The design always shows the live or newest run (`SolvePage.tsx:178`, D664). Home's run cards open the network (`features/home/recent-runs.tsx:24-108`), and History lists runs (`docs/specs/2026-11-19-network-history-design.md:75,82`); neither can point at one run.
- **The outcome's words are thin.** `RunStatusLabel` says Queued, Running, Succeeded, Failed, Cancelled (`features/runs/run-status-label.tsx:24-37`); `frontend/` adds the objective, the failure reason and "partly converged" (`frontend/src/features/runs/run-status.tsx:47-70`), and announces a landing with a toast (`latest-run.tsx:182-217`). `frontend-next/` only invalidates (`features/runs/utils.ts:28-40`).
- **Cancel solve would open from three places.** It is mounted locally in `run-controls.tsx:121-133` and `network-menu.tsx:243-251`; the Run card adds a third, so it moves to `_shell.tsx` behind a store (`frontend-next/CLAUDE.md`, overlays).
- **Plain Solve stays put; Save and solve goes to `/solve`** (`features/drafts/save-version-dialog.tsx:829-837` against `solve-form.tsx:219-232`). The design goes to `/solve` from both (`SolveDialog.tsx:76`, `DraftUi.tsx:410`).
- **A lost response.** The plain dialog says nothing was solved after a lost response that did start a run (#2453); Save and solve recovers (`solve-form.tsx:247-261`). The Solve page's button reuses the same post.
- **The form's help is hover-only today.** `SolveOptionField` puts `HelpTooltip` in the top fields' border and beside each Advanced row's label (`features/runs/solve-option-field.tsx:62-90` on #2521's branch), and the dialog's "why disabled" note (`applies_when`) is written for hover. #2521's tests and the component panel use `FieldHelp`; the solve form's tests still hover.
- **No `tabs`, `alert` or `progress` in `src/ui`;** the first rung to need one adds it.

## Decisions

### 1. Solve in the tab row — **Decided**

The design lists no Solve tab: Overview, Map, Components, Visualisation, History (`NetworkLayout.tsx:288-302`), and the page is reached from the live chip, the last-run pill, Solve and Last solve. The crumb reads "Solve". `frontend-next/` matches (`features/shell/network-tabs.tsx:28-36`).

- **Option A: no tab, as the design.** The crumb names the page; no tab is marked while on it.
- **Option B: a Solve tab** at the end of the row. Easier to find; the design does not draw it.

**Recommendation:** A.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 2. Which run the page shows — **Decided**

- **Option A: the live run, or the newest; nothing else** (the design, D664). Home's cards and History's run rows open `/solve`, which may show another run.
- **Option B: A, plus `?run=<id>`** to show one run. A note above the Run card, "An earlier run, of v4. The latest run is of v6.", with Show the latest run (mockup `older`). Home's cards, History's run rows and the landing toast link with it. No list on the page.
- **Option C: a run page of its own,** `/runs/$id`, as `frontend/` has.

**Recommendation:** B. It keeps one page, as the design does, and gives every link a target. A `?run=` of another network is `notFound()`.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 3. Run history on the page — **Decided**

- **Option A: none, as the design** (D670). `frontend/`'s runs list and Compare go to a later epic.
- **Option B: the prototype's hidden table** (`SolvePage.tsx:228-258`) under the Run card.

**Recommendation:** A.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 4. The Solver panel's fields — **Decided**

The design draws Solver, then Method (HiGHS's algorithm), then Advanced. The API has run methods and calls the algorithm `algorithm`.

- **Option A: Method (the run method), Solver, Algorithm, then Advanced,** as `frontend-next/`'s dialog lays them out today. A method's own options replace Solver and Algorithm when it has none of them (power flow: x_tol, use seed, distribute slack). A method the version cannot run is disabled with the API's reason (`frontend/src/features/runs/run-method-field.tsx`).
- **Option B: the design's two fields,** with Method renamed Algorithm and the run method under Advanced.

**Recommendation:** A. The panel and the dialog share one form, in the design's Tabs density.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 5. Advanced groups — **Decided**

The design's Advanced inset switches between HiGHS and PyPSA options. The API has no group.

- **Option A: add `group` to `SolveOption`** (a slug and a label) in both frameworks' registries, as decision 3 of #2396 did for type sections. Rung 1 is the backend change. One group draws no switch (Calliope, power flow).
- **Option B: derive the group from `applies_when`:** an option that applies only to one solver is that solver's; the rest are the framework's. No backend change; it breaks when an option depends on something else.
- **Option C: no switch;** one list under Advanced.

**Recommendation:** A.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 6. Solve on the page — **Decided**

- **Option A: start the run at once,** with no confirmation: the options are on screen. The page keeps the dialog's safeguards: If-Match on the version shown, the Idempotency-Key, the repeat guard as a line under the button ("Run 4f2a9c1e already solved v6 with these options."), refusals on their fields (Advanced opens on one), and #2453's recovery.
- **Option B: open the Solve dialog** prefilled from the page.

**Recommendation:** A, as the design (`SolvePage.tsx:188-198`). The button reads "Solving…" and is disabled while a run is live (`:215-217`), and becomes secondary when View results is the page's primary (D671).

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 7. Solve with a draft open — **Decided**

The design's page button keeps the label "Solve" and opens the Save and solve sheet, which repeats the whole options form (`DraftUi.tsx:209-267`). `frontend-next/` already has Save version and Save and solve (#2396, decision 9).

- **Option A: the button reads Save and solve,** with the line "Your 3 changes are saved as v7 first, then v7 is solved."; the dialog shows the page's options as a summary, "Change them there" (mockups `draft`, `draftsave`). A draft behind the latest version blocks it, as the header does.
- **Option B: as the design:** "Solve" opens the dialog with the full form again, prefilled from the page.

**Recommendation:** A: one place edits the options, and the label matches the header's.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 8. Prefill — **Decided**

The design fills the form once, from the shown run (`SolvePage.tsx:180-181`); the dialog opens on the last run's method and options (D655, `solve-form.tsx:262-273`).

- **Option A: fill from the latest run when the page opens,** and keep the user's edits after that, even when a newer run lands.
- **Option B: follow the latest run** until the user edits a field.

**Recommendation:** A.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 9. The outcome on the Run card — **Decided**

The design's card shows no objective, solve time or output version; only its hidden history did (`SolvePage.tsx:249-253`). `frontend/`'s run page shows all three (`frontend/src/features/runs/run-cards.tsx:54-189`).

- **Option A: an outcome row under the header:** Objective (the design's `formatObjective`, "3.93 × 10⁶", the full value on hover), Solve time, Solved vN, Results in vN+1 → (mockup `main`).
- **Option B: as the design:** none of it.

**Recommendation:** A. It is what a modeller looks for first, and the design's own note says the objective stays on the Solve page (`NetworksTable.tsx:83-84`).

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 10. Power flow that did not converge — **Decided**

A `pf-not-converged` warning is a success with a warning (`run-methods-design.md:33-34`). `frontend/` draws a strip of up to 96 cells across the snapshots from the written version's `metadata.pf_not_converged`, and the largest error where converged (`frontend/src/features/runs/power-flow-convergence.tsx:90-131`). The design draws neither.

- **Option A: port the strip** as a warning note in the Run card (mockup `pf`); the status reads "Succeeded · partly converged".
- **Option B: the warning's `detail` as a line,** no strip.

**Recommendation:** A.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 11. Where View results goes — **Decided**

The design goes to Visualisation's Post-solve view (`SolvePage.tsx:222`, D930). Visualisation is still being built (#2454).

- **Option A: Visualisation, `?view=post`,** once #2454 lands; until then Components with Results on (#2396, decision 13).
- **Option B: Components with Results on,** always.

A method that writes inputs (fix capacities, fix dispatch) has no results: its card reads **Open vN →**, to that version's Overview (mockup `fix`). Power flow has results.

**Recommendation:** A.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 12. The solver log — **Decided**

The design draws the level filter (read from each line's text, D669), Streaming, search, "Waiting for output…", "No lines match", and a time column in seconds since the start. `frontend/` adds what the API needs and the design does not draw (`solver-output.tsx:30-283`).

- **Option A: the design, plus `frontend/`'s behaviour drawn in its patterns:** poll every 2 s until `complete`; only the latest attempt, with a marker line "Run restarted on a new worker (attempt 2)"; at most 2,000 lines shown, with "Earlier lines are hidden. Download the log to read all of it."; Copy and Download as icon buttons in the toolbar (the logs sheet's Download icon); stick to the bottom while live, and Jump to latest once scrolled up; Conductor's own lines in italics; the time column counts from `started_at`. "Could not read the solver's output." with Try again.
- **Option B: the design only,** without Copy, Download and Jump to latest.

**Recommendation:** A.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 13. The outcome in the header, and a landing toast — **Decided**

- **Option A: `frontend/`'s words in the pill:** "Succeeded · 3.93 × 10⁶", "Succeeded · partly converged", "Failed · infeasible" (the design's `runState`, with every `failure_reason` as `frontend/`'s `failureWords`), "Not run". **A toast when a run lands** while the user is not on the Solve page: "Solve finished · objective 3.93 × 10⁶", "Solve failed · infeasible", "Solve cancelled.", each with Open (mockup `landing`).
- **Option B: the pill as today, no toast.**

**Recommendation:** A. "Solve", not "Run", to match Cancel solve (D650).

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 14. A failed run — **Decided**

The design's card reads "Infeasible" or "The run failed", with hard-coded text (`SolvePage.tsx:447-463`).

- **Option A: the title from `failure_reason`** (12 values, `core-api.yaml:3236-3251`), a line of what it means, and the run's `error` as received, in a copyable block (mockup `failed`). View log scrolls to the log.
- **Option B: as the design,** with the error text in place of the hard-coded line.

**Recommendation:** A.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 15. Why it is infeasible — **Decided**

The design's explainer is off (`studioOnly.ts:17-18`). The API gives `failure_reason` and the `error` text; `compute_infeasibilities` writes constraint labels to the log only (`backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/solve_options.py:215-219`).

- **Option A: out.** The failure card and the log are the answer for now.
- **Option B: a contract change** giving the infeasible constraints, and a card that lists them. Its own epic.

**Recommendation:** A, with B noted for later.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 16. The logs sheet — **Decided**

In the design, the last-run pill opens the log as a bottom sheet over any tab (`sb:logs-sheet` = on; `NetworkLayout.tsx:454`; `LogsSheet.tsx`), with Solve settings → to the page. Today the pill links to `/solve`.

- **Option A: the sheet, as its own late rung,** reusing the page's log. The live chip still opens the page (D671).
- **Option B: the pill opens the Solve page,** as today; no sheet.

**Recommendation:** A.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 17. An earlier version — **Decided**

The design mounts the same page under `/v/:v/solve` with no read-only handling: its Solve solves the current version (`App.tsx:59-61`; `runs.ts:49`).

- **Option A: no `versions/$version/solve` route,** as today: `placeLink` sends a read-only version to Overview (`place-link.ts:25-28`), and Restore holds the slot.
- **Option B: a read-only Solve page** showing that version's runs.

**Recommendation:** A.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 18. States the design does not draw — **Decided**

- **Loading:** the panels' titles draw; skeleton fields, steps and log lines (mockup `loading`).
- **No runs:** the design's "No runs yet" / "Configure the solver and press Solve."; the pill reads Not run.
- **Queued:** "Waiting for the solver to start."; a run that never started reads "Did not start" (`frontend/src/features/runs/run-log.tsx:59-147`).
- **Run read failed:** `frontend-next/`'s read-failed pattern in the card, with Try again.
- **A status that could not be refreshed:** "The status could not be refreshed. It shows the last answer." (`frontend/src/features/runs/run-page.tsx:309-311`).
- **Results replaced** (storage with no history): "A later edit replaced this version." in the outcome row (`frontend/src/features/runs/solved.ts:22-32`).

**Recommendation:** as described.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 19. Prototype settings against the code — **Decided**

`sb:presolve-report` is On but draws nothing (`DraftUi.tsx:185,227-230`); the logs sheet's about text promises Open run and Jump to latest, which it lacks; the layout row's text says "Method first (default)" where the default is `tabs`. `frontend-next/CLAUDE.md` says the defaults are the design.

**Recommendation:** the code is the design: no presolve check, and Jump to latest comes from decision 12, not from the sheet's text.

**Decided:** as recommended. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

### 20. Field help and labels in the solve forms (from #2521) — **Decided**

#2521 gives the component panel and grid headers one help pattern: the name in the outline's border, the attribute key and an ⓘ at the top right, a card that opens on click and stays open, and "default …" placeholders. It leaves the solve forms on the hover tooltip (its Needs decision 1). The design's Tabs density draws the Advanced rows as a label, an ⓘ and a 120px control (`SolveOptionsForm.tsx:126-141`, D460), not as bordered fields.

- **Option A: #2521's pattern everywhere a solve option is set** (the Solve page, the header's dialog, Save and solve): Method, Solver and Algorithm as bordered fields with their option key (`method`, `solver`, `algorithm`) and `FieldHelp` at the top right; the Advanced rows keep the design's label and 120px control, with `FieldHelp` beside the label; placeholders read "default 0.0001"; an option disabled by `applies_when` says why under its control, not in a tooltip. `HelpTooltip` is deleted. The dialogs take #2521's footer (mockups `help`, `dialog`).
- **Option B: A, with the Advanced rows as bordered fields too.** One pattern in every form; the inset grows to about twice its height, against the design.
- **Option C: keep the hover tooltip in the solve forms.** Help then opens two ways in the app.

**Recommendation:** A. It settles #2521's Needs decision 1 the same way for every form, and keeps the design's compact inset.

**Decided:** as recommended. The solve forms take #2521's pattern, which settles its Needs decision 1. By @jdunkerley (https://github.com/transition-zero/tz-ps-conductor/issues/2519#issuecomment-7162789419).

## Changes by package

- `backend/libs/tz_ps_models`, `tz_ps_pypsa`, `tz_ps_calliope`: `SolveOption.group` (decision 5), carried through `tz_ps_http`.
- `contracts/openapi`: the new field. `frontend-sdk`: regenerated.
- `frontend-next/src/routes/_shell/projects/$project/networks/$name/solve.tsx`: the page, `?run=` (decision 2), the loader.
- `frontend-next/src/features/solve/` (new): the page, the Solver panel, the Run card, the outcome row, the timeline, the failure card, the power-flow strip, the solver log, the logs sheet.
- `frontend-next/src/features/runs/`: the form shared by the page and the dialog (method on top, groups, the framework from the network, #2521's `FloatingField` and `FieldHelp`, `HelpTooltip` removed); the dialog goes to `/solve`; #2453's recovery; the status words; the landing toast; Cancel solve behind a store, mounted in `_shell.tsx`.
- `frontend-next/src/features/drafts/save-version-dialog.tsx`: Save and solve takes the page's options as a summary (decision 7).
- `frontend-next/src/features/home/recent-runs.tsx`, History's run rows: link with `?run=`.
- `frontend-next/src/ui/`: shadcn `tabs` or `toggle-group` for the level filter, `alert`, as each rung first needs them.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Every solve option of both frameworks names its group | backend: `GET /frameworks/{f}/solve-options` and `/methods` return `group` for each option |
| A Calliope network is offered Calliope's methods | render the page for a Calliope network with MSW; the Method list is Plan, Fix optimal capacities, Operate |
| Advanced switches group, and one group draws no switch | open Advanced; switch to PyPSA; a Calliope network shows no switch |
| Solve on the page starts a run on the shown version | MSW asserts `If-Match` and the body; the card goes to Queued |
| A repeat run is refused inline | seed a run with the same options; Solve is disabled with the line |
| A lost response finds the run it started (#2453) | MSW drops the first response; the card shows the new run |
| The dialog's Solve lands on `/solve` | start from the header on Components; assert the URL |
| The log polls until complete, and shows only the latest attempt | MSW serves pages with `next_after` and a new `attempt`; assert the lines and the marker |
| Filter, search, copy and download work on the log | filter Error; search; Download writes every page |
| The outcome row shows objective, solve time and versions | a succeeded run; assert the row and the links |
| A method with no objective, or one that writes inputs | a `pf` run reads "None for this method"; a fix run offers Open vN |
| Power flow that did not converge draws the strip | a run with `pf-not-converged` and version metadata; assert the cells |
| A failed run names its reason and shows its error | a run with `failure_reason: infeasible`; assert the title and the block |
| `?run=` shows that run, and Show the latest run clears it | render with `?run=`; click; assert the URL |
| With a draft, Solve saves first with the page's options | open a draft; Save and solve; MSW asserts the batch, then the run's options |
| A run that lands off the page toasts, with Open | poll queued → succeeded on Components; assert the toast and its link |
| The pill opens the logs sheet | click the pill; the sheet shows the run's log; Solve settings → opens the page |
| An option's help opens on click, and is reached with Tab and Enter | click and key the ⓘ beside Algorithm and an Advanced row; the card shows the label, key and description; nothing else opens |
| An option `applies_when` disables says why under it | choose a solver it does not apply to; assert the line |
| Cancel solve opens from the slot, the menu and the card | each opens the one dialog; MSW asserts one cancel |
