# Search ⌘K: find any network or project from anywhere

The design of epic #1588.

## Problem Statement

In the redesigned Conductor, someone who knows the name of a network or project has no quick way to reach it. They click through Home, Projects or Networks and a project's list, and on a server with hundreds of networks that is slow. The design prototype draws a ⌘K search palette for this.

## Solution

A Search pill at the right of the top bar, and ⌘K (Ctrl+K on Windows and Linux) from any page, open the palette. Before you type, it offers the networks you opened last, the current project's networks, the projects updated last, and Home, Projects, Networks, New project and New network. Typing asks the server for every network and project whose name contains what you typed, in any case; inside a project, its own matches come first under their own heading. Each group fills in as soon as its own answer arrives. Enter takes you there, and a network always opens on its Overview.

## Design changes

Where Conductor departs from the prototype's palette (`src/features/palette/CommandPalette.tsx` in the design prototype):

1. **Two network groups inside a project** (D). The prototype shows one "Networks" group with the current project's sorted first. Conductor shows "In <project>", then "Other projects". Why: the server answers a page of matches, so in one list other projects' matches could push the local ones out; the heading says which is which.
2. **Recent means opened by you** (A). The prototype's Recent is the 3 networks updated last, by anyone. Conductor's is the 3 this person opened, kept in this browser and dropped once they no longer exist. Why: Home already lists the networks updated last by anyone; Recent is your own trail.
3. **A network does not match on its project's name** (C). Why: the shipped `search` matches a network's own name; the project still shows under Projects.
4. **A network opens on its Overview.** The prototype keeps the current tab. Why: a version, component type or chart in one network may not exist in another.
5. **Only a searched row can show a live run** (C). The prototype's dot reads the runs list. Conductor's reads `unfinished_run_status ?? status` on a `NetworkSummary`, with no runs read and no polling, so a server search row pulses while a solve is queued or running. A Recent row (from `get_network`) or an "In <project>" row (from `list_networks`) is a `Network`, which carries `status` but not `unfinished_run_status`, so it shows the Last solve only.
6. **New network opens the blank dialog** (B). The prototype's "New network in
   <project>" creates a network at once and opens it. Conductor's opens
   `useNewNetwork`'s blank dialog with the project filled in, and outside a project reads "New network" with no project. Why: the dialog names the network and checks the name, as Home and the project page do.
7. **Invalid shows the failed colour** (C). The prototype draws nothing for a network that failed its checks before solving. Why: like a failed solve, it needs fixing first, and `LastSolve` already colours it so.
8. **No Documentation entry.** Why: there is no docs URL yet; the help menu disables its own Documentation item for the same reason. It is added when there is one.
9. **"In <project>" before you type too** (B). The prototype heads them "Networks" with no query. Why: the local group keeps one name whether or not you have typed.
10. **No Recent group until there is a recent network.** The prototype always has three. Why: an empty heading says nothing.
11. **Loading, one group at a time** (L1 to L4). The prototype filters in memory and draws no wait. Conductor's groups each wait for their own request: placeholder rows on the first query, earlier rows kept while refining, a spinner in the box once a request has been pending 150 ms. Why: the two requests answer at different times, and an empty list while loading would flash "No results found."
12. **A failed search says so** (F). "Search failed. Keep typing to retry." replaces the group whose request failed. Why: "No results found." would say something false.
13. **Projects are the ones updated last** (A). The prototype lists its first 4 in fixture order. Why: the same order as Home's Projects.
14. **Networks in Navigate** (A). The prototype has no Networks page. Conductor's Navigate is Home, Projects, Networks, New project, New network, the workspace tabs first. The prototype's parked Runs and Compare entries stay out.

## What makes it hard

- **Two requests, two answer times, one list.** Networks and Projects are separate requests after one debounce. Each group must show placeholders, its rows, nothing, or a failure on its own, while ↑/↓ moves across all of them, Enter never fires on a placeholder, and "No results found." shows only when every request has answered empty and no Navigate entry matches.
- **Two row shapes.** Search rows are `NetworkSummary`; Recent and "In <project>" rows are `Network`. One row component takes both, and only the summary's `unfinished_run_status` can make the dot pulse (Design changes, 5).
- **The current project's matches can fill the server's page.** "Other projects" asks for `8 + local matches` (at most 200) so that, after dropping the current project's networks, 8 can remain; a network in both lists shows once, under "In <project>".
- **Case folding is not quite one rule.** `list_projects` matches with Python's `casefold()` (`strasse` finds "Straße"); `list_all_networks` and the client lowercase one character at a time (it does not). ASCII names behave the same everywhere. Accepted as shipped; see Notes for later.
- **The top bar folds by CSS, not by measuring.** The project crumb folds with a container query (`@max-2xl:hidden` in `crumbs.tsx`, under the `@container` in `top-bar.tsx`). The pill's two steps are container breakpoints that must order against that fold.
- **⌘K must fire inside a text field, and Esc must close only the palette.** No key library is installed. The history page closes itself on any Escape that is not `defaultPrevented` (`history-page.tsx`), so the palette's Esc must be handled before it reaches that listener. ⌘K must not open a palette over another dialog.
- **Recent can point at a network that is gone.** It is stored in the browser, so a delete or rename from any client leaves a stale entry; each open checks the entries with `get_network` and drops any that answer 404. Storage can also throw (private window, blocked site data).

## User Stories

1. As a modeller, I want ⌘K (Ctrl+K on Windows and Linux) to open search from any page, even while my cursor is in a text field, so that I can always jump without the mouse.
2. As a modeller, I want a Search pill in the top bar showing the shortcut, so that I can find search and learn its key.
3. As a modeller, I want the search box focused when the palette opens, so that I can type at once.
4. As a modeller, I want to see the networks I opened most recently before I type, so that returning to my work is one keystroke.
5. As a modeller, I want a network I deleted or renamed to drop out of Recent, so that Recent never offers a dead link.
6. As a modeller inside a project, I want that project's networks, last updated first, before I type, so that its siblings are close at hand.
7. As a modeller, I want the projects updated last listed before I type, so that I can switch project quickly.
8. As a modeller with hundreds of networks, I want to find any network in any project by part of its name, whatever its case, so that I need not remember where it lives.
9. As a modeller inside a project, I want its matching networks shown first under their own heading and other projects' matches after, so that I see what is local.
10. As a modeller, I want each network row to show its project and its Last solve as a dot, and a solve in progress when search reports one, so that I can tell same-named networks apart and see their state.
11. As a modeller, I want to find a project by part of its name, so that I can open it.
12. As a modeller, I want Home, Projects, Networks, New project and New network as entries, so that the palette also navigates and creates.
13. As a modeller, I want each group to fill in as soon as its own answer arrives, and results to stay on screen while the next ones load, so that the list neither waits on the slowest request nor flickers as I type.
14. As a modeller, I want ↑/↓ to move, Enter to open and Esc to close, with hints in the footer, so that the palette is keyboard-complete.
15. As a modeller, I want choosing a network to open its Overview, so that I always land on a page that exists.
16. As a modeller, I want "No results found." when nothing matches, so that I know the search ran.
17. As a modeller, I want to be told when a search fails, so that I do not read an empty group as no matches.
18. As a modeller on a narrow window, I want the Search pill to narrow and then become an icon, so that the top bar still fits.
19. As a modeller, I want Esc to close only the palette, and ⌘K to do nothing while another dialog is open, so that search never disturbs the page or dialog beneath it.

## Implementation Decisions

**API.** None. The palette uses the shipped `search` on `list_all_networks` and `list_projects`, `NetworkSummary.status` and `unfinished_run_status`. No contract change, no SDK regeneration.

**Primitives and packages**

- shadcn `command` (cmdk) by the CLI, restyled to the tokens, alone in a PR to `main` (frontend-next/CLAUDE.md, UI: the first epic to need a primitive adds it). cmdk runs with `shouldFilter={false}`. Why, over cmdk's own filter: only the server holds every name.
- `@tanstack/react-hotkeys` at `^` its current 0.x minor, added in the palette's PR with the reason in its description: it binds `Mod+K` with `ignoreInputs: false`, so it opens from a text field, and `formatForDisplay` writes ⌘K or Ctrl+K. Why, over a hand-written `keydown`: #1571 decision 9 settled the library, and later epics bind `Mod+Z` and `Mod+S` through it. It is 0.x, so `^` pins the minor; upgrade by hand (frontend-next is not watched by Dependabot).
- Placeholders are `Skeleton` (`src/ui/skeleton.tsx`); the spinner is the `Loader2Icon` with `animate-spin` that `import-network-dialog.tsx` uses. Nothing new.

**Where it lives**

- The palette in `src/features/palette/`. The pill and the hotkey in one component in the top bar that holds the open state. Why, over a Zustand store mounted in `_shell.tsx`: the overlay rule in frontend-next/CLAUDE.md is for an overlay opened from more than one place, and both triggers live in this one component.
- `LastSolveDot` lifted out of `src/features/networks/last-solve.tsx` into `src/features/networks/last-solve-dot.tsx`, with the colour map (`RUN_STATUS_DOT` plus `invalid` destructive and `infeasible` warning); `LastSolve` uses it. It takes the status to show and does no fetching or polling.
- The project page's name filter (`name.toLowerCase().includes(q)` in `project-page.tsx`) moves into one helper in `src/features/networks/utils.ts`, used by the project page and the palette.

**Look.** The prototype's: a 720px palette at 14vh (`max-width: calc(100vw - 32px)`), `rounded-2xl` (the `--radius` step nearest the prototype's 20px), the box and rows `rounded-xl` (nearest its 12px); a 48px search box on the background fill with a 20px search icon and an Esc hint; group headings 13px semibold; 40px rows with a 17px icon, label, dot, muted project, and ↵ on the selected row on the accent fill; the list in `ScrollArea`, at most `min(520px, 62vh)`; a footer of ↑↓ navigate, ↵ open, esc close. "No results found." centred. Plain icons, not tiles (the prototype's own default). No match highlighting. Every string through Lingui.

**Top bar.** The pill at the far right, after help and theme: 200px with "Search" and its ⌘K hint; 140px without the hint below a 48rem bar; a 32px icon named "Search" below 32rem; 32px tall, as the icon buttons beside it. Container queries on the top bar, as the crumbs fold.

**Keys**

- `Mod+K` opens the palette from anywhere, focusing the box; with the palette open it closes it. While another dialog is open it does nothing, so dialogs never stack.
- ↑/↓ move across every group and wrap; the selection returns to the first row when the rows change; Enter opens the selected row and closes the palette; Enter on a placeholder does nothing.
- Esc closes the palette and nothing else: on the history page, the page stays open.

**With no query**

- **Recent** (up to 3): `{project, name}` in `localStorage` under `conductor:palette-recent`, most recent first, written when `src/routes/_shell/projects/$project/networks/$name.tsx` mounts. A storage that throws reads as empty. On each open, `get_network` for each; any that answers 404 is dropped from the group and from storage. No group while empty.
- **In <project>** (inside a project or network): up to 4 of the cached `list_networks(project)` (the query the project page and the network switcher read), last updated first, without the recent ones.
- **Projects**: `recentProjectsQueryOptions()` from Home (`sort=-last_updated_at`, `limit=6`), the first 4.
- **Navigate**: Home `/`, Projects `/projects`, Networks `/networks`, New project (`useNewProject`), New network (`useNewNetwork.open("blank", project)`; labelled "New network in <project>" inside a project).

**With a query**

- One 150 ms debounce over the trimmed query feeds both requests; each keeps the previous search's rows while it loads only when one query begins with the other (refining, or deleting back), so a new search, as after clearing the box, starts empty.
- Outside a project: **Networks** from `list_all_networks?search=<q>&sort=-updated_at&limit=8`.
- Inside one: **In <project>** from the cached `list_networks(project)` through the shared filter, last updated first, up to 8, shown on the first keystroke; then **Other projects** from `list_all_networks?search=<q>&sort=-updated_at&limit=<8 + local matches, at most 200>` with the current project's networks dropped, up to 8; those dropped that the cached list lacks join "In <project>".
- **Projects** from `list_projects?search=<q>&sort=-last_updated_at&limit=8`.
- **Navigate** entries whose label contains the query, filtered on the client.
- Groups in that order. A group with no rows after its answer is not shown.

**Loading and failure**

- A non-blank query replaces the groups shown before typing at once.
- A group with no rows yet is hidden until its load has lasted 150 ms (for a server group, counted from when its request is sent); answered groups, local groups and Navigate show meanwhile. Then it shows its heading in the faint colour over placeholder rows (4 for Networks, Other projects and In <project>, 2 for Projects while typing; before typing, one per Recent entry and 4 for In <project> and Projects). Once placeholders show, a group that answers while another still loads swaps its placeholders for its rows at once; only the last groups to answer keep theirs at least 300 ms.
- A group with earlier rows keeps them until the new answer swaps them all at once. Inside a project, "In <project>" with no matches waits like a server group while the project's networks are being refetched.
- A spinner replaces the search icon while any request is pending, after 150 ms.
- The status region says "Loading…" while placeholders show before typing, or while the spinner shows.
- A failed request replaces only its group with "Search failed. Keep typing to retry."; the next keystroke retries. Other groups are unaffected. "In <project>" with no cached networks whose list fails says "Couldn't load this project's networks." instead.
- "No results found." shows only when every request has answered, none has failed, and no group has rows.

**Rows**

- Network: network icon, name, `LastSolveDot`, muted project name. The dot shows `unfinished_run_status ?? status` for a `NetworkSummary` and `status` for a `Network`: `succeeded` success, `failed` and `invalid` destructive, `infeasible` warning, `queued` and `running` warning and pulsing, `not_run` none. Enter opens `/projects/$project/networks/$name` (Overview).
- Project: folder icon and name only. `_unassigned` shows under its own name, as everywhere in frontend-next. Enter opens `/projects/$project`.

## Testing Decisions

A test drives the public boundary and asserts what a user sees, never internals.

1. **Component tests of the palette in the shell**, with the router and the SDK's MSW handlers, in `src/features/palette/`. Hardest cases: inside a project, a network that both the project's list and the server's page hold shows once, under "In <project>"; with Projects answered and Networks delayed, Projects' rows show while Networks shows placeholders, and Enter does nothing until a real row is selected. Prior art: `src/features/shell/top-bar.test.tsx`.
2. **E2E:** one Playwright journey, `frontend-next/e2e/search.spec.ts`, against a real backend; each sub-issue adds its own step. Hardest case: ⌘K from a text field on a network's Map tab, then Enter on another project's network lands on its Overview. Prior art: `e2e/top-bar.spec.ts`, which already steps the top bar through widths.
3. **Screenshots:** frontend-next keeps no screenshot baselines, so each PR embeds light and dark screenshots at 1440×900 of the states it adds (frontend-next/CLAUDE.md, Pull requests).
4. **The shared pieces keep their own tests green:** the project page's search tests cover the moved name filter; `LastSolve`'s callers cover the lifted dot.

## Out of Scope

- Any backend or contract change.
- The Runs and Compare entries: parked in the prototype itself.
- A Documentation entry, until there is a docs URL.
- Searching components, versions or runs: a later search epic.
- Fuzzy or ranked matching, and highlighting the matched text: a substring is what the prototype does.
- A `project` filter on `GET /networks`: a project's networks come in one page, as #1741 decided.
- A live (polled) dot, and a live dot on Recent and "In <project>" rows.
- Import and copy from the palette: New network opens the blank dialog only.
- The prototype's studio-shell rail search button: the studio shell is not in frontend-next.

## Notes for later

- **Case folding differs outside ASCII** between `list_projects` (`casefold()`) and `list_all_networks` and the client (one character at a time). Record against the next work that reaches the HTTP search; no change here.
- **`Network` has no `unfinished_run_status`.** If Recent or "In <project>" should ever pulse, the field would need adding to `Network`, or those rows read from summaries.
