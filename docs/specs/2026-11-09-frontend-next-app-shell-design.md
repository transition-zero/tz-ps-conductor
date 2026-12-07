# Frontend next: the app shell and header

Epic #1571.

## Problem Statement

The redesigned app has no frame yet. There is no top bar, so nobody can tell which project, network or version they are in, move to another network, switch between a network's pages, or see whether a solve is running. Every later feature of the redesign needs somewhere to sit, and today there is nowhere.

## Solution

The redesign gets its frame. A top bar shows where you are, project then network then version, and each of those opens a menu to move elsewhere. Inside a network a second row holds its tabs (Overview, Map, Components, Visualisation, History), its ⋯ menu, and its run state: the last run's outcome, or a live "Running · 2m 1s" with Cancel solve. Opening an earlier version shows the same tabs read-only, and Restore saves it as a new version. Help and feedback and the theme menu sit at the right. The buttons for editing a network (Undo, Discard, saving) come later, with the first feature that lets someone edit one.

## Screenshots

From the design prototype (its `src/shell/`), 1440×900 unless cropped. The page bodies belong to later epics; here every tab is a placeholder.

| Light | Dark |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/network-light.png?raw=true" alt="A network's Overview inside the shell, light" width="420"> | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/network-dark.png?raw=true" alt="The same, dark" width="420"> |
| A network whose last run succeeded. Not built here: the ⓘ (#1684 (Quick look: see a network's facts without opening it)), the Undo arrow (E3a, the epic that first creates a draft, not yet filed) and the Search pill (#1588 (Search ⌘K: find any network or project from anywhere)). | The same, dark. |

| State | |
| --- | --- |
| A. Outside a network: logo, the Home and Projects workspace tabs | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/home-topbar.png?raw=true" alt="Top bar on Home with workspace tabs" width="640"> |
| B. Network row, last run succeeded, with Solve | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/row-last-run.png?raw=true" alt="Network row with Succeeded pill and Solve" width="640"> |
| C. A run queued: the pill and Cancel solve replace Solve | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/row-queued.png?raw=true" alt="Network row with Queued pill" width="640"> |
| D. A run running, with its elapsed time | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/row-running.png?raw=true" alt="Network row with Running · 2m 1s" width="640"> |
| E. Cancel solve | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/cancel-solve.png?raw=true" alt="Cancel solve dialog" width="420"> |
| F. Project switcher | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/project-switcher.png?raw=true" alt="Project switcher open" width="420"> |
| G. Network switcher | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/network-switcher.png?raw=true" alt="Network switcher open" width="420"> |
| H. Version menu on the current version | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/version-menu.png?raw=true" alt="Version menu with current and recent versions" width="420"> |
| I. Read-only version: badge, ⋯ and Restore this version… | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/read-only-row.png?raw=true" alt="Read-only v1 row" width="640"> |
| J. Version menu while viewing v1. Composer has no draft block (Design change 6). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/read-only-version-menu.png?raw=true" alt="Version menu while viewing v1" width="420"> |
| K. Restore. Composer's copy says it saves a new version (Design change 1). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/restore-dialog.png?raw=true" alt="Restore v1 dialog" width="420"> |
| L. The ⋯ menu. Composer drops Export CSV folder and View as Python, and disables Move to project… and Export netCDF (Design change 2). (Export now works: see `2026-11-28-network-export-in-frontend-design.md`.) (Move to project… is now hidden, not disabled, until #1145 lands.) | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/network-menu.png?raw=true" alt="Network ⋯ menu" width="420"> |
| M. Help and feedback. Composer disables Documentation (Design change 3). | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/help-menu.png?raw=true" alt="Help and feedback menu" width="420"> |
| N. Send feedback | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/feedback-form.png?raw=true" alt="Send feedback form" width="420"> |
| O. 1024 px: everything still fits | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/narrow-1024.png?raw=true" alt="Top bar at 1024 px" width="640"> |
| P. 720 px: the project crumb folds to its folder icon; the version badge stays whole | <img src="https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/epic-app-shell/narrow-720.png?raw=true" alt="Top bar at 720 px" width="640"> |
| Q. The server keeps no history: no History tab, no version list, no Restore. The prototype draws nothing (Design change 4); the sub-issue's PR shows it. As row B, without the History tab. | |

## Design changes

1. **Restore saves at once.** The prototype says "v1 becomes a new draft. v5 stays in History." and toasts "v1 restored / It is now your draft…". Composer's `restore_network_version` writes a new version straight away, as `frontend/src/features/versions/restore-dialog.tsx` does, so the dialog reads "v1 is saved as a new version on top of v5. v5 stays in History.", and success toasts "v1 restored as v6" and opens the network's current Overview. Row K.
2. **The ⋯ menu.** Export CSV folder and View as Python are removed from the product. Move to project… (#1145 (Move a network to another project, keeping its history and runs)) and Export netCDF (no endpoint) are drawn disabled, as #1672 (Home: see your latest projects, networks and runs) draws a control that is not built yet. Make a copy… is disabled for now (Design change 7). Row L. (Export now works: see `2026-11-28-network-export-in-frontend-design.md`.) (Move to project… is now hidden, not disabled, until #1145 lands.)
3. **Documentation** in the help menu is disabled until there are docs, rather than a dead link. Row M.
4. **A server that keeps no history** (`network_history` unavailable) hides the History tab, the version list in the badge menu, and Restore; the badge shows the version number only. The prototype assumes history is always on. Logged in the design drift table. Row Q.
5. **The theme menu is the one #1562 (frontend-next: tokens and theme) shipped,** `src/components/theme-toggle.tsx`. Its "System" follows the OS; the prototype's falls back to light (the prototype's `src/lib/theme.ts`). The screenshots show its sun button at the top right.
6. **No draft block in the version menu.** The prototype's menu shows the draft ("Draft · 1 unsaved change · on v5", Show 1 change, Discard) above Current version; Composer leaves it to E3a, which first creates a draft. Row J.
7. **Make a copy… is disabled until #1679 lands.** The version badge's menu and the ⋯ menu draw it disabled, as Move to project… is; #1679 (Rename, copy and delete networks and projects from Home) owns the copy dialog and `useMakeCopy`, and turns the item on in both menus. Rows H and L.

## What makes it hard

- **Every icon goes through one file, and Biome's bans do not inherit.** `frontend-next/src/components/theme-toggle.tsx` and `frontend-next/src/ui/toast.tsx` import `lucide-react` directly today. A ban on `lucide-react` outside `src/ui/icons.tsx` must go in the top-level `noRestrictedImports` list and in every override, including the `*.msw` / `*.faker` twins, because an override replaces the list (`frontend-next/CLAUDE.md`, `frontend-next/biome.json`).
- **The prototype's tab icons are not Lucide components.** The prototype's `src/shell/TabIcons.tsx` redraws Lucide shapes split into parts (`.ati-needle`, `.ati-col` …) that its `src/styles.css` animates on hover under `prefers-reduced-motion: no-preference`; History spins the hands of a stock `lucide-history`. No prototype file may be lifted (`frontend-next/CLAUDE.md`), so each icon is redrawn with `createLucideIcon`, whose child nodes keep `className` but not `class`.
- **`crumb-fit` is a stepped layout algorithm, and two of its steps belong to Search.** The prototype's `src/shell/crumb-fit.ts` steps up in a layout effect with a `ResizeObserver`: 1, the project becomes its folder icon and crumbs after the version truncate; 2, crumbs between the version and the last fold to "…"; 3, the Search pill narrows; 4, the network name shortens; 5, Search becomes an icon. Steps 3 and 5 are #1588's (Search ⌘K).
- **A landed run moves the current version.** A finished run writes the network's new current version (`frontend/src/features/networks/latest-run.tsx`, `invalidateLanded`), so the badge, the version list and the switcher go stale the moment the live pill stops.
- **`keepsHistory` counts an unknown capability as available.** `frontend/src/features/capabilities/capabilities.ts` treats anything but an explicit `false` as available, so History shows while the read is pending or failed.

## User Stories

1. As a modeller, I want every page of the app inside one frame with a top bar, so that I always know where I am.
2. As a modeller, I want to see the project, network and version I am in as crumbs, so that I know what I am looking at.
3. As a modeller outside a network, I want Home and Projects tabs under the top bar, so that I can move between the two workspaces.
4. As a modeller, I want the project crumb to list my projects, so that I can switch project from anywhere.
5. As a modeller, I want the network crumb to list the networks in this project, filterable by name, so that I can jump to a sibling network.
6. As a modeller, I want "All networks in this project" in the network switcher, so that I can reach the project page.
7. As a modeller inside a network, I want tabs for Overview, Map, Components, Visualisation and History, so that I can move around one network.
8. As a modeller, I want each tab's icon to animate on hover, unless I have asked my system for reduced motion.
9. As a modeller on a narrow window, I want the crumbs to give way in a fixed order and never hide the version, so that the top bar still fits.
10. As a modeller, I want the version badge to open the network's versions, current first, filterable, so that I can open an earlier one.
11. As a modeller, I want an earlier version to open on the same tabs, marked "🔒 V1 · Read-only", so that I can look without changing anything.
12. As a modeller viewing an earlier version, I want "Restore this version…", so that I can make it the current version again, keeping History.
13. As a modeller, I want Restore to tell me when someone saved a newer version meanwhile, and refresh, so that I never write over their work unseen.
14. As a modeller on a server that keeps no history, I want no History tab, version list or Restore, so that I am not shown what cannot work.
15. As a modeller, I want the last run's outcome beside Solve, so that I know whether this network solved.
16. As a modeller, I want a queued solve marked "Queued" and a running one shown with its elapsed time, so that I know it is still going.
17. As a modeller, I want to cancel a queued or running solve from the network row, after confirming, so that I can stop a solve I started by mistake.
18. As a modeller, I want Make a copy… in the network's ⋯ menu (disabled until #1679 (Rename, copy and delete networks and projects from Home) lands), and Move to project… and Export netCDF shown disabled. (Export now works: see `2026-11-28-network-export-in-frontend-design.md`.) (Move to project… is now hidden, not disabled, until #1145 lands.)
19. As a modeller, I want help and feedback in the top bar, which opens a prefilled GitHub issue and can mention the page I am on, so that reporting a problem is quick.
20. As a modeller, I want the theme menu in the top bar, so that I can pick light, dark or system.
21. As a modeller, I want a URL that is not a network or version to show Not found inside the frame.
22. As a modeller, I want to start a solve from the network row, choosing its method and options, so that I can solve without leaving the network.

## Implementation Decisions

### `frontend-next/src/routes`

- **URLs are Composer's, one segment per tab:** `/projects/$project/networks/$name` is Overview; then `map`, `components` and `components/$type`, `visualisation`, `versions` (History), `solve`. A read-only version is `versions/$version/<tab>` (`$version` is the `version_id`) and mounts the same tab components, Overview at `versions/$version`. The rule goes in `frontend-next/CLAUDE.md`. Why, over the prototype's `/n/:network`: network names are unique only within a project.
- **This epic owns the layouts:** `src/routes/_shell.tsx` (the top bar), `src/routes/_shell/projects/$project/networks/$name.tsx` (the network row) and `src/routes/_shell/projects/$project/networks/$name/versions/$version.tsx` (read-only). Other epics add leaves only. Home (`_shell/index.tsx`) and `projects/$project` are #1672's (Home); this epic adds the `/projects` leaf placeholder ("Coming soon"). Every tab and Solve is a placeholder leaf: its tab's name as a heading and "Coming soon".
- **Not found:** one `notFoundComponent` on `_shell`, which draws the frame around it; the network and version layouts' `beforeLoad` throw `notFound()` when `get_network` or `get_network_version` answers 404, and an unmatched URL reaches it through the `_shell/$` splat.
- **Loading:** a route loads its own data with the SDK's query options, and no load functions sit between. `beforeLoad` awaits `ensureQueryData` for what the route cannot render without and maps a 404 in place (`if (isApiNotFound(error)) throw notFound(); throw error;`, `isApiNotFound` from `src/lib/errors.ts`); a redirect that depends on data goes there too. `loader` starts what the page will want with `void prefetchQuery`. A component reads with `useSuspenseQuery` or `useQuery` and the same options at the call site. Why, over load functions in `src/features`: a layer every route would copy, and the caller no longer sees what suspends.

### `frontend-next/src/ui`

- **`src/ui/icons.tsx` is the only importer of `lucide-react`.** It re-exports all of `lucide-react` and adds the custom icons, built with `createLucideIcon` and named `Custom*` since several redraw a Lucide shape of the same name: `CustomGauge` (Overview: the needle swings, 0.9 s ease-in-out), `CustomMap` (Map: the sheet and two folds move, 1 s ease-in-out), `CustomTable` (Components: columns slide across, then rows down, 0.7 s ease-in-out, rows 0.08 s later), `CustomResults` (Visualisation: three columns bob, 0.9 s ease-in-out, 0.06 s apart), `CustomHome` (Home: its four squares each move one place clockwise, 0.55 s `cubic-bezier(0.45, 0, 0.25, 1)`) and `CustomFolder` (Projects: tilts, 0.5 s ease-in-out). History is the stock `History` icon, whose third path (the hands) spins once anticlockwise, 1.6 s `cubic-bezier(0.4, 0, 0.2, 1)`. Each animation runs once per hover. Animated parts carry `className` on their iconNode element. The animations go in `src/ui/icons.css`, imported by `src/styles.css`, under `prefers-reduced-motion: no-preference`. Biome's `noRestrictedImports` bans `lucide-react` everywhere but `src/ui/icons.tsx`, in the top level, every override and every `*.msw` / `*.faker` twin. `theme-toggle.tsx` and `toast.tsx` move onto it. Why, over direct imports: one place to swap or audit icons.
- **New shadcn primitives (Base UI):** `dropdown-menu` and `dialog`. Whichever of this epic and #1679 (Rename, copy and delete networks and projects from Home) needs one first adds it alone as a PR to `main`, as `frontend-next/CLAUDE.md` asks; the other merges it in. `popover`, `tooltip`, `toast` and `button` are on `main`.
- Dark-token fixes ride with the sub-issue whose screenshot shows them.

### `frontend-next/src/features/shell` (new)

- **Top bar:** logo (links to `/`); outside a network, Home (`/`) and Projects (`/projects`) tabs; inside one, crumbs project / network / version badge. Help and feedback, then the theme menu, at the right.
- **Switchers:** projects from `list_projects`; networks from `list_networks(project)`, filtered client-side by a case-insensitive substring of the name; "All networks in this project" links to `/projects/$project`.
- **`crumb-fit`:** levels 0, 1 and 4 here, numbered as the prototype's so later epics slot in. 1: the project crumb becomes its folder icon (name in a tooltip). 4: the network name truncates. The version badge never truncates. A `ResizeObserver` and a layout effect step up until the row fits; navigation resets it to 0. #1588 (Search ⌘K) adds levels 3 and 5; the first epic with crumbs after the version adds level 2 and level 1's truncation of them.
- **Version badge:** "V5" on the current version, "🔒 V1 · Read-only" on an earlier one. Its menu: a "Filter versions" field (client-side, case-insensitive on `v{n} {title}`), Current version, Recent (the 8 newest others from `list_network_versions`, newest first), separator, Open History (to `versions`), Make a copy… (disabled until #1679 (Rename, copy and delete networks and projects from Home) wires it to `useMakeCopy`; Design change 7).
- **Read-only comes from the URL.** The network's own URL is the only address of its current version, which is edited there, so a `versions/$version` URL is always an earlier version: its layout's `beforeLoad` fetches the network fresh (a landed run moves the current version), redirects the current `version_id` to the same tab without the version segment, and throws `notFound()` for an unknown one. `useReadOnlyVersion()` (in `src/features/shell`) reads `useParams({ strict: false }).version` and the `get_network_version` query the layout's `beforeLoad` fetched, and returns `{version_id, version_number}` or `null`. The row then shows ⋯ and a primary "Restore this version…" and no run pills. Why, over a React context set by the layout: the context would copy what the URL already holds, and the redirect is needed either way.
- **Restore:** a dialog, "Restore v{n}?", body per Design change 1, Cancel and Restore. `restore_network_version` with `If-Match` the current `version_id` and title `Restore v{n}: <its title>` (`Restore v{n}` when untitled), as `frontend/` sends. Success invalidates the network's queries, toasts "v{n} restored as v{new}" and navigates to `/projects/$project/networks/$name`. A 412 or `version-conflict` refreshes the network and versions and keeps the dialog open with the alert "Someone saved a newer version since you opened this. The versions are refreshed; restore again to write on top of it." Local state (one opener).
- **History capability:** read from `GET /api/capabilities` only. When `network_history.is_available` is `false`, the History tab, the version list (the badge menu keeps Make a copy…) and Restore are hidden. Pending or failed counts as available.
- **⋯ menu:** Make a copy… (disabled, as in the badge's menu), Move to project… (disabled), separator, Export netCDF (disabled). (Export now works: see `2026-11-28-network-export-in-frontend-design.md`.) (Move to project… is now hidden, not disabled, until #1145 lands.)
- **Help and feedback:** a lifebuoy button opens a menu: Documentation (disabled), separator, Report a bug, Suggest an idea, Send feedback. Each swaps the popover for its form: a title with a back arrow, 👍/👎 (Send feedback only), a text area ("What's working, or what isn't?"), "Mention the page you're on · <tab>" ticked by default (sends the route pattern, never names or IDs), Cancel and "Open on GitHub", disabled while empty. It opens a prefilled issue from `frontend/src/features/feedback/feedback-link.ts`, ported, and toasts "Bug report opened on GitHub", "Idea opened on GitHub" or "Feedback opened on GitHub".
- Every string goes through Lingui.

### `frontend-next/src/features/runs`

- **Latest run:** `latestRunQueryOptions` ported from `frontend/src/features/networks/latest-run.tsx`: `list_runs` with `project`, `network` and `limit` 1, refetched every `RUN_POLL_MS` (5,000 ms) while the run is `queued` or `running`, else not. When it lands, the read invalidates every query under `getListProjectsQueryKey()`, so the network and its versions are read again. Why, over `Network.status`: it has no queued or running state.
- **Pills:** none with no run. `queued`: "Queued". `running`: "Running · {elapsed}", counted from `started_at` and ticking each second, written `42s`, `2m 1s`, `1h 5m`. Done: "Succeeded", "Failed" or "Cancelled", from `status`. Each links to `solve`.
- **Solve** opens the Solve dialog, hidden while a run is queued or running (owner; the Solve page stays a placeholder). The dialog is the design's (D442) with `frontend/`'s method, options, labels and help: Method, then that method's options from `list_framework_methods`. A method with six options or fewer shows them all; a larger one keeps Solver and Algorithm on top and the rest under Advanced, in the API's order with Solver options last. An option whose `applies_when` is unmet is disabled and says why. Only options changed from their default are sent, with `If-Match` on the version shown and an `Idempotency-Key` kept for a retry after no answer. It opens on the last run's method and options (D655); a started run shows "Queued".
- **Cancel solve:** shown while queued or running, replacing Solve. A dialog titled "Cancel solve" with a fact box ("<network> · v{n}" and the pill's words), danger "Cancel solve" and autofocused "Keep solving". `cancel_run`, then refetch the latest run. Toasts: 202 "Solve cancelled."; 409 `run-finished` "The solve had finished, so it was not cancelled."; 409 `run-writing-results` "The solve is writing its results, so it was not cancelled."; any other problem shows its `detail`; a failure that is no problem, "Could not cancel the solve. Try again.". Ported from `frontend/src/features/runs/cancel-run.tsx`, in the prototype's words. Local state.

### Docs

- `docs/specs/2026-11-09-frontend-next-app-shell-design.md`, from this body. `frontend-next/CLAUDE.md` gains the URL rule and the icons rule.

## Testing Decisions

- **Route tests** (Vitest, the router, MSW handlers from `@tz-ps-composer/sdk`): every URL in Implementation renders inside the shell, and `versions/$version/<tab>` is read-only. Hardest cases: a `version_id` that 404s shows Not found, not a blank read-only page; the current version's `version_id` redirects and is not read-only.
- **Lint test** (`scripts/biome-lint.test.ts`): `lucide-react` imported from a feature file and from a `*.test.tsx` file fails; from `src/ui/icons.tsx` passes. Hardest case: a file under an override (`src/features`) still fails, proving the ban is in every override.
- **Component tests** with MSW: the switchers' lists and filter; `crumb-fit` steps in order as a container narrows and resets on navigation (hardest: the version badge never truncates); the badge's two states; Restore's 200 and 412; the History capability `false` hides three things and pending hides none; the ⋯ and help menus' disabled items; the feedback link's body with and without the page. Run pills with fake timers: polls at 5 s while running and stops when it lands (hardest: a run that goes queued → running → succeeded makes exactly three list requests and then invalidates the network); Cancel solve's four outcomes.
- **Playwright** (`frontend-next/e2e`, which runs against a real backend on a git warehouse): each sub-issue adds its journey, with data made through the API in the test's setup. No screenshot baselines: each PR shows light and dark screenshots at 1440×900 in its body instead. A run state the backend cannot make on demand (queued, running) is answered by `page.route` on the runs list. Reduced motion: an icon does not animate under `reducedMotion: "reduce"`.
- Prior art: `src/components/theme.test.tsx`, `scripts/biome-lint.test.ts`, `src/routes/_shell/-index.test.tsx`, `e2e/smoke.spec.ts`; `frontend/`'s `latest-run`, `cancel-run` and `restore-dialog` tests.

## Out of Scope

- The draft controls: Undo and `Mod+Z`, `Mod+S`, Discard, Save Version and Save and solve (two buttons, not the prototype's split button), their dialogs, the badge's draft and Draft behind states, the version menu's draft block, the Move your changes dialog for a draft behind the latest version (Composer's per-field rebase in the prototype's dialog), and the read-only refusal toast. E3a (the epic that first creates a draft, not yet filed) owns them; their designs are logged in the drift table.
- `@tanstack/react-hotkeys`: the first epic to bind a key (E3a or #1588 (Search ⌘K)) adds it, with `ignoreInputs: true` for `Mod+Z`/`Mod+S` and `formatForDisplay` for hints.
- The ⓘ network details: #1684 (Quick look).
- The Search pill and palette and `crumb-fit` levels 3 and 5: #1588 (Search ⌘K).
- `crumb-fit` level 2 (crumbs after the version fold to "…") and their truncation: no page here has crumbs after the version, so the first epic that adds them builds it.
- Home and the project page: #1672 (Home).
- Turning on Make a copy… in the badge's menu and the ⋯ menu: #1679 (Rename, copy and delete networks and projects from Home), which builds the copy dialog and `useMakeCopy`.
- Move to project: #1145 (Move a network to another project). Export netCDF: no endpoint yet. Compare versions and Review changes: E8 (comparing versions, not yet filed). Full view: E3a. (Export now works: see `2026-11-28-network-export-in-frontend-design.md`.)
- Export CSV folder and View as Python: removed from the product. The prototype's Design options panel, Quick navigation peek and Ctrl+Alt+D hotkey: prototype tooling.
- A pre-paint theme script and a new theme menu: #1562 (tokens and theme) shipped both.
- A prototype-against-frontend-next screenshot script: the PR rule already asks for light and dark screenshots.
- Network summaries in the switcher: `list_networks` answers whole bodies, but a project holds a handful; move to `GET /networks` from #1673 (List networks and projects by when they were last updated) once #1588 (Search ⌘K) gives it a `project` filter.

## Sub-issues

| # | Sub-issue | Size | Blocked by |
| --- | --- | --- | --- |
| 1 | #1716 Open a network's tabs inside the shell | M | none |
| 2 | #1718 The top bar shows where you are and moves you elsewhere | M | #1716 |
| 3 | #1719 Open an earlier version read-only and restore it | M | #1718 |
| 4 | #1720 See a network's run live and cancel it | M | #1719 |

## Further Notes

- The sub-issues build in order, 1 to 4: 4 needs 2's `dropdown-menu` and 3's `dialog`.
- Modules both apps need are ported or rewritten into `frontend-next` in their own PRs, never imported across; `frontend-sdk/` is the one shared package, and stays so until the flip (#1556 (Replace frontend/ with frontend-next/)).
- The prototype's `D` comments quote people; none are carried into code, since the repository will be public.
- The design changes here, and E3a's two save buttons, ⋯ removals and Move changes design, are logged in the "Composer Design Drift" table for review.
