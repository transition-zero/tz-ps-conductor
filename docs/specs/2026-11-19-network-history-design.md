# Network History: see every version of a network and compare any two

Epic: #2316. Its `## Decisions` section holds the settled decisions this design cites.

## Goal and scope

In `frontend-next/`, a network's **History** tab (`/projects/$project/networks/$name/versions`) stops being a placeholder. A modeller sees every version of the network and compares any two of them:

- a **Version history** panel on the left: one row per version, with its run status, number, title and date; click two rows to pick Base (A) and Compare (B);
- a **Compare versions** table on the right: every difference between the two, grouped by component type, then by attribute, then by component, with Base, Compare and a Delta;
- **Swap**, and a **stepper** that moves Compare to a newer or older version;
- the **ways in** that the Overview epic (#2236) held back until a compare page existed: the Overview card's Changes button, Compare versions in the ⋯ menu, and Changes on a version switcher row.

The design is the design prototype (tag `handover-2026-11-05`, settings `design-settings/latest.json`). What renders on its History tab (`/n/:id/scenarios`):

- `src/pages/net/ScenariosPage.tsx:25-27` renders `LineagePage`, because `sb:lineage-look` defaults to `graph` (`src/lib/style-lab.ts:1052`);
- `src/pages/net/LineagePage.tsx:43` returns `CompareVersionsView`, because `HISTORY_CANVAS=false` and `HISTORY_IS_COMPARE=true` (`src/pages/net/history/flags.ts:5,13`);
- `src/pages/net/history/CompareVersionsView.tsx:234-240` draws `ProjectTile` (the left panel) and `CompareThree` (the table), with the layout defaulting to `project` and the change style to `delta` (`flags.ts:16-17`; a URL parameter can override them, `CompareVersionsView.tsx:130-147`), two columns (`THREE_COLUMNS=false`, D1221) and only the Compare column stepping (D1254);
- `src/pages/net/history/ProjectTile.tsx`: the panel, its This network / All networks toggle and footer;
- `src/pages/net/overview/VersionGraph.tsx` in `rowsOnly` mode: the rows, the rail, the A/B tokens (D1256, D1258, D1261);
- `src/pages/net/history/CompareThree.tsx`: the table, its header, stepper, swap, groups, Delta and empty states;
- `src/pages/net/history/versionDiff.ts` and `canvas/diff.ts`: what is compared and how a change is counted.

**Not the design** (parked, archived or "Was:"): `HistoryList` and its RestoreDialog (D1218, `LineagePage.tsx:44,187-230`), the canvas and train-tracks map (`flags.ts:3-5`), the stress test (D1220), `ScenariosTable`, `VersionListView`, `CompareTwoView` and `CompareVersions` (`OLD_TWO_COLUMN=false`), `SidePicker` (the table is read-only here), the `SAVED_LINE` under-column lines, the Highlight and Plain change styles (`TopBar.tsx:1164`).

Read it for behaviour; nothing is ported from it. `frontend/src/features/versions/` is the reference implementation:

- `versions-page.tsx`: the list, its status pills, current badge, branch lines and per-row actions;
- `compare-page.tsx` and `compare-sections.tsx`: the compare, its sections, units, swap, Restore and Save as;
- `history.ts` and `history-gutter.tsx`: branch lanes and overtaken runs;
- `restore-dialog.tsx`, `version-summary.tsx`, and `frontend/src/features/capabilities/history-note.tsx`.

`frontend-next/` already has, from #2236: `features/networks/version-history.tsx` (`Rail`, `VersionRow`, `CopiedFromLine`), `features/shell/restore-version.tsx`, `features/shell/network-tabs.tsx` (the History tab hides without `network_history`), `features/shell/crumbs.tsx` (the version switcher and Open history), and a placeholder at `routes/_shell/projects/$project/networks/$name/versions/index.tsx`.

**Out of scope:**
- **Comparing across networks** (the design's All networks): a follow-up epic with a new endpoint (decision 2).
- **Drafts:** no draft row and no "Compare · Draft" until drafts exist; the panel leaves a slot for one (decision 3).
- **Copies:** no list of a network's copies.
- **Paging** the version list (#655).
- **Editing** a version's title or message.
- **Export CSV folder and View as Python,** which the design's ⋯ menu offers. The ⋯ menu keeps what `frontend-next/` has today, plus Compare versions (decision 14).

## Why this is not trivial

- **Version numbers are not unique.** `version_number` counts depth, so a person's save and a run's results on the same parent share a number (`docs/specs/2026-10-27-network-history-lanes-design.md`, decision 7). The design picks and steps by vN; picks, the URL and the stepper must use the version id.
- **The API and the design pivot differently.** `compare_network_versions` groups each type by component, then field; the design groups by attribute, then component. The pivot and the change count (`CompareThree.tsx:115`) are client work.
- **The API compares more than the design draws.** Description, series, custom constraints, derived values and weightings come back in the compare. A table that leaves them out says "No differences" when only a series changed.
- **The design's scope toggle and draft row have no API.** Compare takes two versions of one network, and there are no server drafts.
- **The Components tab is still a placeholder,** so "Open table →" and the value links land on Coming soon.

## Behaviour the decisions leave to settle

From the review on 2026-11-19. Each rule below follows from a Decided answer; the four real choices it raised are decisions 15–18, also Decided.

### Picks and the pair

Everything is keyed on `version_id`. "Parent" is `parent_version_id`; "Current" is the network's `version_id`.

| Case | Base (A) | Compare (B) |
| --- | --- | --- |
| No `from`, `to` or `version` in the URL | Current's parent | Current |
| Current has no parent (one version) | – | – (the one-version state) |
| `?version=X`, X has a parent | X's parent | X |
| `?version=X`, X is the first version | – | X ("Pick one more") |
| `?version=X`, X not in the list | the default pair | |
| `from` and `to` both in the list | `from` | `to` |
| only one of `from`/`to` in the list | that one, on its own side | – |
| `from` = `to` | that version | – (treated as one pick) |

- **Precedence:** `from`/`to` over `version`, `version` over the default. When `from` or `to` is given and neither names a version in the list, the default pair applies, not `version`. On arrival the route turns `version` and the default into `from`/`to` with a replace navigation, so a reload keeps the pair.
- **Clicking:** the first pick fills Base, the next fills Compare. A third pick replaces the one picked longest ago, whichever side it is on, Swap included. Clicking a pick removes it, and its side stays empty.
- **Cleared is not fresh:** once a pick changes, the URL always carries `from` and `to`, empty when unpicked, so a cleared page stays cleared on reload; only a URL with none of the three gets the default.
- **The accent line** joins A and B along a lane only when both sit on the same lane with nothing between them on another lane; otherwise only the two tokens show.
- **The draft slot** (decision 3) is an insertion point above the newest row; it takes no space until drafts exist.

### From History to a version, and back to Current

- **The path:** pick two versions → click a version name beside Base or Compare ("GB zonal **v4**") → that version's page, read-only → **Restore this version…** in the tab bar → Overview at the new Current, as today.
- **The version name is the link,** drawn in the link colour like Open table →, with an underline on hover and focus. It opens that version's Overview (`versions/$version`), or the network's Overview when the version is Current. Its accessible name holds its visible text: "Open GB zonal v4".
- **Rows only pick;** nothing else on History opens a version, and History has no Restore.
- The other ways to a version stay as they are: an Overview card row and the version switcher.
- **On History the tab bar shows Solve:** History is a route on the network, and `?version=` only seeds the picks.
- Restore itself is unchanged: today's tab-bar dialog, its 409/412 handling and where it lands. The review found that its `If-Match` follows a live query while the dialog is open; that is a note for whoever next changes `restore-version.tsx`, not part of this epic.

### Refresh

| Event | What is refreshed | History |
| --- | --- | --- |
| A solve settles (`refreshAfterRun`) | projects and all networks; the `/projects` path prefix already covers the open network and its versions list, so nothing is added | unchanged |
| A restore lands (from a version's page) | the network's path (already in `restore-version.tsx`) | unchanged |

- **Explicit picks never move** when the list refreshes. **The default pair is written to the URL on arrival,** so it does not move either; a new Current shows as a new top row with the Current ring.
- Run dots, "overtaken" and the Current ring are worked out from the refreshed list on every render.
- **A compare of two version ids never changes,** so its query is `staleTime: "static"`.

### What counts as a change

- **Equality is the API's,** never a comparison of display strings: each section's `changed` flag and its `added`/`removed`/`changed` collections. "No differences" shows only when every section is unchanged, **from rung 3 on**; until rung 4 draws them, rung 3 lists the other changed sections by name ("Also changed: time axis, series").
- **Time axis:** when it changed and some summary differs, Snapshots, Start and End are all drawn (decision 10A), the equal ones muted as context and not counted. With the same count, start and end but `changed`: one row, "Labels differ", as `frontend/` says (`compare-sections.tsx:283-315`). No snapshots reads "None".
- **Weightings with the same summary but `changed`:** "Values differ".
- **Derived values** show name, expression and unit rows; a unit-only change is a change (decision 10's "no units" is about values, not this field).
- **"N changes" in the header** = one per changed component per attribute, plus one per added and one per removed component, plus one per changed row in the other sections (the header count equals the changed rows drawn). This differs from the prototype, which counts per attribute (`CompareThree.tsx:115`), and from the API's `summary`, which counts components. Mockups 1 and 6 use it.

### Errors and states

| Case | Shows |
| --- | --- |
| The versions list 404s (project or network gone) | the shell's Not found (`useNetworkVersions` already throws `notFound()`) |
| The capability says no history | `beforeLoad` redirects to Overview |
| An unknown `version`, `from` or `to` | the table above; no message |
| The compare read 404s `version-not-found` (a version vanished after the list loaded) | "One of these versions no longer exists." with Pick again, which clears both picks and refreshes the list |
| Any other failed read | the detail and Try again, in the panel or the table that failed |
| Loading | skeleton rows in the panel; the table keeps its header and waits |

### Ways in

| Trigger | Opens | Shown | Back |
| --- | --- | --- | --- |
| Overview card row: Changes | its parent → that version | on hover and on focus within the row; not on Current, not on a version whose parent is not listed | ← × and Esc go back to the page it was opened from |
| ⋯ Compare versions | Current's parent → Current | when Current's parent is listed | as the Overview card |
| Version switcher row: Changes | its parent → that version (decision 17) | as the Overview card, and while the row's menu item is highlighted | as the Overview card |
| Open history (card, switcher) | as now, with `?version=` on an earlier version | as now | the History tab, no ← or × |

- **Changes is a link styled as a button,** because it navigates. On the Overview card Tab reaches it; in the switcher, a menu, the arrow keys do. Its accessible name holds the version's number and title.
- **← × and Esc go back through history** to the page the way in was opened from, for every way in. Esc closes a dialog first, and does nothing when a control has already handled it.
- **A way in starts the pair afresh:** the pick order (which pick is replaced next) belongs to one History entry and does not carry into a pair a way in opens.

### Links out

| Group | Open table → | A value |
| --- | --- | --- |
| A component type, Carriers | the Components tab at that type, at Compare's version (the version route when Compare is not Current) | the same, with `?only=<name>`, at its own column's version |
| Global constraints | the Components tab at `GlobalConstraint` | as above |
| Custom constraints, series, time axis, weightings, description, derived values | none until those pages exist in `frontend-next/` | none |

### The design, corrected

- The layout and change style are **defaults**, `project` and `delta`; a `layout` or `change` URL parameter overrides them in the prototype (`CompareVersionsView.tsx:130-147`). We build the defaults only.
- **The Delta column has no heading** (`CompareThree.tsx:42`); only the values show.
- The prototype's **Constraints** group is PyPSA's global constraints; the API's **custom constraints** are a separate section (decision 9).
- The prototype's Time axis group carries one scalar Weighting row (`canvas/diff.ts:11-22`); the API's weightings are a section of their own, drawn per decision 9.

## Changes by package

- `frontend-next/src/routes/_shell/projects/$project/networks/$name/versions/index.tsx`: the History page; `validateSearch` for `from`, `to` (version ids) and `version`; `beforeLoad` redirects without history and writes the arrival pair to the URL.
- `frontend-next/src/features/history/`: the panel, the lanes, the compare table, the pivot from the API's shape, the change count, the stepper. It sits inside the existing `src/features` layer, so it needs no `biome.json` override.
- `frontend-next/src/features/networks/version-history.tsx`: `Rail` and `VersionRow` gain a pick mode and A/B tokens, shared with the Overview card; the card gains Changes.
- `frontend-next/src/features/shell/network-menu.tsx`, `crumbs.tsx`: Compare versions, and Changes on switcher rows.
- `docs/specs/2026-11-19-network-history-design.md`: the spec.
- No backend, contract or SDK change.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Every row of the pair table resolves as written, including the first version, an unknown id, `from` = `to` and precedence | route tests on the History route |
| Two picks put their ids in the URL; a third replaces the one picked longest ago, after a Swap too; a click removes a pick; a cleared page stays cleared on reload | page test on the History route |
| Two versions with the same number sit on their own lanes and are picked by id | page test with sibling v6s |
| A run off the current line is "overtaken"; an overtaken run newer than Current is reachable by the stepper (decision 15) | page test against a recorded version list |
| A solve that authors a version adds the row and keeps explicit picks | page test: settle a run, assert the new row and unchanged `from`/`to` |
| The table pivots to type → attribute → component, with Delta and added/removed rows, and counts per the formula | page test against a recorded compare response |
| "No differences" only when every section is unchanged; labels-only and values-only changes read "Labels differ" / "Values differ"; a unit-only derived value change counts | page tests against recorded responses |
| Each error and state in the table renders as written | page tests, one per row |
| A version name beside Base or Compare opens that version's page (the network's Overview for Current); History has no Restore | page test on the History route |
| Each way in opens its pair, is reachable by Tab, and returns where the table says | Overview card, ⋯ menu and switcher tests |
| The page matches the design | the frontend-next design-match screenshots in each PR |
