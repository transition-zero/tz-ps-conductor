# Userpilot in the frontend

The settled decisions this design numbers ("Decision 1" and so on) are in the `## Decisions` section of [epic #2713](https://github.com/transition-zero/tz-ps-conductor/issues/2713).

Paths are on `main` unless marked **[tag]**, which means `v0.0.1-nightly.20261126`, the last nightly with the old frontend.

## Goal and scope

The desktop app shows Userpilot tips, checklists and surveys, and it sends anonymous usage events. #2684 removed the old frontend, and the web side of the integration went with it. The desktop side is still there: the token stamped into release builds, the first-run notice, the Settings switch, the host block and `window.desktop.productTips` (`desktop/src/product-tips.ts`, `desktop/src/main.ts:205-215`, `desktop/src/preload.cts:26-39`). But nothing in `frontend/` reads the token. Today a release build shows the notice, then never loads Userpilot.

This epic brings the web side into the new frontend, with a **redesigned event list**: one event per user action in the new model, not a port of the old 26.

- **In:**
  - loading the SDK in anonymous mode;
  - reporting each page by its route pattern;
  - the `track` guard and the typed event list;
  - every event below, sent from the new screens;
  - the notice and README text that describe what is sent.
- **Out:**
  - **re-targeting guides in Userpilot** to the new route patterns (done in Userpilot, not in code);
  - **the desktop update banner** (old `frontend/src/features/updates/` **[tag]**), which #2684 also dropped. It is a separate issue.
  - **events for the map, the visualisation tab, the inspector or the command palette.** Page views already cover them; add events later once a survey needs them.

### The event list (Decision 1)

Every value is a number, a lower-case token or a value from a closed list. No names or text, ever.

| Event | Properties | Sent when |
| --- | --- | --- |
| `project_created` | `source`: `dialog` \| `new_network` | a project is created, from its dialog or while creating a network |
| `project_renamed` | — | |
| `projects_deleted` | `count` | single or bulk delete |
| `network_created` | `framework`, `source`: `blank` \| `copy` | |
| `network_imported` | `framework`, `outcome`: `succeeded` \| `failed` \| `cancelled`, `reason?` | one per file, when its import ends |
| `networks_deleted` | `count` | single or bulk |
| `network_edited` | `what`: `time_axis` \| `time_axis_slice` \| `weightings`, `timesteps?` | |
| `version_saved` | `components_added`, `components_edited`, `components_deleted`, `component_types`, `series_changed`, `constraints` (all counts) | once per save that makes a version; never for an empty save |
| `version_save_refused` | `what`: the kinds refused, comma-separated in the order `components`, `series`, `constraints` (such as `components` or `components,constraints`), `reason` | once per refusal (Decision 6) |
| `draft_discarded` | — | |
| `run_started` | `framework`, `saved_first`: `yes` \| `no` | once per run |
| `run_cancelled` | — | |
| `run_ended` | `outcome`, `reason?` | once per run id; also sent, after `run_started`, for a run the submit answers already finished (such as `failed` with `no_solver_found`) |
| `results_exported` | `what`: `grid` \| `grid_selection` \| `constraints` \| `constraint_results` \| `series`, `table?` (the component type lower-cased, or `type.attribute` for `series`; on `grid`, `grid_selection` and `series` only) | any of the six exports (Decision 9) |
| `run_log_downloaded` | — | |
| `versions_compared` | — | each time a pair is shown with its comparison |
| `version_restored` | — | |

`component_types` is the distinct types changed, series included; on a sheet import it is the distinct types of the series changed, and the other counts are 0.

`series_changed` is the server's changed list on the series route and the sheet import, and the series sent on the multipart batch route, which returns no changed list.

Decision 6 is amended: a refusal sends one `version_save_refused` listing every kind it refused, not one event per kind. The SDK sends the first event of a name at once, then holds later ones for a second and drops any further event of that name sent before they go, so one event per kind lost kinds.

The SDK records a page view only when the URL changes, so a page view is one per route pattern: a move between two pages of one pattern, such as from one project to another, sends no new view.

## Why this is not trivial

- **Search text can now carry names, so the start rule must change.** The SDK records the address it starts on. The old rule therefore started it only on a route with no path params, and held a move to a named route until it had started (`frontend/src/features/product-tips/product-tips.tsx` **[tag]**). At the tag, no unnamed route took search text. Now:
  - `/projects` and `/networks` take free `search` text (`frontend/src/routes/_shell/projects/index.tsx:10` → `features/projects/utils.ts:45`; `routes/_shell/networks.tsx:10` → `features/networks/utils.ts:568`);
  - the series page takes `name` and `component` (`features/series/series-set.ts:34-41`);
  - the token can arrive on whatever page is open, when the notice is dismissed (`desktop/src/main.ts:208-213`).
- **One draft save replaces six old events.** Every save goes through one `save()` (`features/drafts/save-version-dialog.tsx:769`), including Save and solve (`:1352`).
  - It writes by the batch or the series route (`:928-933`).
  - "Nothing changed" is reached two ways (`:914-926`, `:943-944`).
  - Refusals come from five places (`:687-709`, `:737`, `:831`, `:848`).
  - A sheet import writes a version with no draft (`features/series/import-sheet-dialog.tsx:607`).
- **Run ends are seen in several places,** none of which owns the moment: `hasSettled` (`features/runs/utils.ts:67`, used at `:108` and `:132`), `home/recent-runs.tsx:37`, and the landing toast. The once-per-run guard `claimAnnouncement` (`runs/utils.ts:52`) is also claimed by cancel (`runs/cancel-solve.tsx:72`). The SDK has no `infeasible` status (`frontend-sdk/src/generated/model/runStatus.ts:60-64`); the old code read it from `failure_reason` (`run-ends.tsx:41` **[tag]**).
- **An import's end is reported in two places:**
  - the tray (`features/networks/import-network-panel.tsx:201-230`);
  - the dialog, when it is open (`:690-707`).

  The tray state outlives a reload (`use-import-tray.ts:83`), and an upload can be refused before an import exists (`use-import-queue.ts:184`, `:208`).
- **Most actions have more than one entry point:**
  - project create: `projects/new-project-dialog.tsx:78`, `networks/use-network-destination.ts:110`;
  - copy: `networks/copy-network-panel.tsx:95`, `networks/make-copy-dialog.tsx:147`;
  - network delete: `networks/delete-networks-bar.tsx:86-91`, `networks/network-menu.tsx:64`, `shell/network-menu.tsx:136`;
  - export: `components/components-page.tsx:879`, `:1343`; `constraints/custom-constraints.tsx:1407` and its Export cells (`exportCells`); `series/series-panel.tsx:696`; `series/series-page-download.tsx:49`.
- **The consent text describes the old events.** The notice says Userpilot receives "which kind of page you are on, and what you do in its tips and surveys" (`desktop/src/main.ts:303`). It does not mention the app's own actions, which the old frontend already sent.
- **No `window.desktop` type exists in the frontend.** The only use is `"desktop" in window` (`features/shell/feedback-form.tsx:37`).

## Changes by package

- **`frontend/src/features/product-tips/`** (new):
  - `userpilot.ts`, the loader, ported;
  - `product-tips.tsx`, with the start rule from Decision 2. Back, Forward or Go to a page with a name or search text while Userpilot is starting turns Userpilot off for the session first, because the window already shows that address; the move then goes ahead;
  - `events.ts`, the Decision 1 list and its closed values;
  - `track.ts`, ported: it sends nothing before start, and drops an event with a property outside its closed list or token shape;
  - the run-end subscriber from Decision 4;
  - `desktop-bridge.ts`.
- **`frontend/src/routes/__root.tsx`**: mount `ProductTips` and the run-end subscriber.
- **`frontend/src/features/{projects,networks,drafts,runs,solve,components,constraints,series,history,shell}/`**: a `track(...)` call at each site listed under "Why this is not trivial".
- **`frontend/src/test/`**: a `startUserpilot()` helper that returns the `track` spy. `setup.ts` clears `window.userpilot` after each test, as the old setup did (`test/setup.ts:102` **[tag]**).
- **`desktop/src/main.ts`, `desktop/README.md`**: the notice and README text from Decision 3. The README's route-pattern paragraph covers the new start rule.
- **`docs/specs/2026-11-28-userpilot-in-frontend-design.md`**: the spec, committed with sub-issue 1.

## Test plan

Each event test:

1. stubs a started Userpilot;
2. renders the screen with `renderWithRouter` (`frontend/src/test/render.tsx:62`);
3. answers the request with MSW;
4. acts as the user does;
5. asserts the `track` spy's calls.

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| With a token on `/`, the SDK loads anonymously with autocapture off, and each move to another pattern reports the route pattern, never the path | `ProductTips` rendered in the router: script added, `reload` called with `/projects/$project` |
| No start on a route with path params or search text; a move to one waits for the start; if the start fails, the move is held until `stop()` succeeds | `ProductTips` with a fake bridge, at `/projects?search=x` and `/projects/a` |
| Back to a page with a name or search text while Userpilot is starting calls `stop()` before the move goes ahead | `ProductTips` on the browser history, going back to `/projects/Iberia%202035` and `/projects?search=Iberia` |
| An event with a property outside its closed list or token shape is dropped | `track` called with a bad value: spy not called |
| Each event in Decision 1 fires once, with its properties, at its action | One test per event, at the screen that owns it |
| An empty draft save sends no `version_saved`; a save that makes a version sends one, with its counts | Save-version dialog tests: an empty draft, and a mixed draft |
| A run seen going from running to finished sends `run_ended` once; a run first seen finished sends nothing | `QueryClient` with run responses, through the subscriber |
| An import that ends while the tray is shown, then a reload, sends `network_imported` once | Import panel test with the tray state persisted |
