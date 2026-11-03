# A new theme and app shell from the Figma redesign

## Goal and scope

Give Composer the theme and the shell drawn in the PyPSA Studio Figma redesign
([file](https://www.figma.com/design/eUM3nQdKeODTuinOLM0Dup/PyPSA-Studio-%C2%B7-screens?node-id=36-2)),
in light and dark, by restyling what exists rather than rewriting it. The Orval SDK, the
route tree under `frontend/src/routes`, most of `src/ui/components` and the layer rules
in `frontend/CLAUDE.md` stay.

In scope:

1. **Tokens.** Colour, type, spacing and radius for light and dark, replacing those in
   `frontend/src/ui/styles.css`. Dark uses TZ yellow as its accent; light uses navy.
2. **Restyle `src/ui/components`** to those tokens.
3. **The new shell,** replacing `src/features/shell` and `src/ui/components/app-shell.tsx`:
   - a 48px top bar: home mark, project / network / version crumb pickers, help, theme
     toggle and a ⌘K search trigger (Figma `TopBar`, 35:7), all but ⌘K in this epic (decision 11);
   - inside a network, a 46px tab bar: Overview · Map · Components · Visualisation ·
     Validate · Results · History, with network details, a "…" menu, run status and
     Solve on the right (Figma `NetworkHeader`, 35:85). While a solve runs, status reads
     "Running · 1s" and Solve becomes **Cancel solve** (69:2). While a draft is open, the
     version crumb reads "v2 · Draft · 1 change" and the right side becomes Undo,
     **Discard** and a split **Save and solve** button whose menu holds Save version ⌘S
     and Save and solve (99:2);
   - outside a network, the same bar holds the global nav: Home · Projects · Runs ·
     Compare, and the top bar shows the product name beside the mark (122:2). Only
     Projects ships here (decision 7).
4. **Wire the existing routes** under `src/routes/_shell` into those tabs.

Out of scope, each its own epic running in parallel: the **Map** tab and the Overview
mini map; the **Validate** tab.

Later work, listed here so it is not lost:

- the Solve page body (Figma 36:5: solver form, run steps, streaming log, run history);
- the Runs page body (122:2), which can use the existing `GET /runs`
  (`contracts/openapi/core-api.yaml:4823`, `list_runs`);
- the Overview page body (36:2: component counts, details list, installed capacity);
- the Settings grids body (36:6: Components with a type rail and a side form);
- the Visualisation tab, which has no page and no Figma screen of its own;
- the global Home and Compare pages, and the network Results tab (decision 8);
- the ⌘K palette, once its open state is designed (decision 11);
- the ⓘ network details popover, in #1374 (decision 4).

### Mockups

Stills of the Figma frames. Every frame exists in light and dark; the node id is in brackets.

![Overview, light (35:2): the top bar, the network tabs, and Succeeded with Solve](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1369/overview-light.png?raw=true)

![Overview, dark (37:2): the same, with TZ yellow as the accent](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1369/overview-dark.png?raw=true)

![A draft, light (99:2): "v2 · Draft · 1 change", Discard and the Save and solve menu](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1369/solve-save-menu-light.png?raw=true)

![A solve running, light (69:2): "Running · 1s" and Cancel solve in the header](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1369/solve-running-light.png?raw=true)

![Outside a network, light (122:2): the global nav Home · Projects · Runs · Compare](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1369/runs-light.png?raw=true)

![Components, dark (55:2): the network tabs over a grid page](https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/issue-1369/grids-dark.png?raw=true)

The floating "Design options" button on every Figma frame (e.g. 35:684) is a prototype
control, not part of the design.

## Why this is not trivial

- **The Figma file defines no variables.** `get_variable_defs` returns `{}` for every
  screen checked (35:2, 37:2, 47:2). The tokens have to be read off raw values, so the
  token names are ours, not the designer's. What the frames use:
  - **Font:** Figtree (Regular, Medium 500/550, Light for the `/` crumb separator), 14px
    body at 20.3px line height, 16.5px crumbs. Today's is DM Sans, bundled from
    `@fontsource-variable/dm-sans` (`frontend/package.json:37`, `src/ui/styles.css:4`,
    `:105`).
  - **Light:** Tailwind's stone scale (`#1c1917` text, `#44403c` muted, `#d6d3d1`
    separators, `#e7e5e4` borders), white bars on a stone-100 page. Primary button navy
    `#000a52`; active tab underline and text links blue `#3366d4`; success `#008a05`.
  - **Dark:** neutral greys, not stone (`#1c1c1c` bars, `#2e2e2e` borders, `#f7f7f7`
    text, `#d0d0d0` muted). Primary button, tab underline and links are TZ yellow
    `#ffb405` (already `--tz-yellow`, `src/ui/styles.css:54`) with `#1a1306` text;
    success `#2fb67c`.
  - **Radius:** 8px buttons, 10px search field, cards about 12px; today `--radius` is
    0.45rem (`src/ui/styles.css:43`).
  - Light needs two accents (navy for the primary action, blue for selection and links)
    where dark has one. shadcn's `primary`/`accent` pair does not split that way today
    (`src/ui/styles.css:15`, `:21`).
- **The token plumbing is already there,** which keeps item 1 a restyle. Tailwind v4
  with shadcn variables in `:root` and `.dark` (`src/ui/styles.css:8-100`) mapped through
  `@theme inline` (`:103-149`); a `ThemeProvider` with light, dark and system
  (`src/ui/components/theme-provider.tsx:59-108`); a pre-paint script in `index.html`
  (`:11-24`, pinned by `src/index-html.test.ts`). Colour use in TSX is clean: no hex or
  `oklch()` outside `styles.css`; the only palette classes are `bg-black/10` overlays
  (`dialog.tsx:33`, `sheet.tsx:30`, `alert-dialog.tsx:31`) and the stone page
  backgrounds in `styles.css:161`, `:165-167`. AG Grid (`src/lib/data-grid/theme.ts:4-45`)
  and uPlot (`src/lib/chart/line-chart.tsx:99-101`) read the variables, so they follow.
- **The current shell is a left rail, and the Figma has none.** `AppShell` is a
  resizable rail (`src/ui/components/app-shell.tsx:99-128`) that holds the Explorer tree
  (`src/features/shell/shell-layout.tsx:25-30`, `src/features/explorer/explorer.tsx:63`,
  `:67`), with a ⌘B toggle (`src/ui/components/sidebar.tsx:102`). Today the Explorer is
  how a user moves between networks and runs one (`explorer/network-node.tsx:158`).
- **The breadcrumbs already carry most of the pickers.** `ShellBreadcrumbs` renders a
  section picker, `ProjectPicker`, `NetworkPicker`, versions and `TypePicker`
  (`src/features/shell/shell-breadcrumbs.tsx:51-205`) on the shared `CrumbPicker`. The
  new top bar keeps these and drops the type crumb into the Components tab.
- **Run status, Cancel and the draft exist, in other places.** `RunTrigger` already has
  Run…, Save and run…, Running… and `CancelRunButton`
  (`src/features/networks/run-trigger.tsx:37-93`); `LatestRunPill` and a "Network
  actions" menu sit in the network page header (`networks/network-buttons.tsx:66-93`);
  `DraftBar` has Discard and Save version… (`components/draft-bar.tsx:91-142`). The new
  header moves them into the shell and renames Run to Solve.
- **Several tabs and nav items have no page.** Map, Validate, Visualisation have no
  route. Results exists only as a tab of the run page, `/runs/$id?tab=`
  (`features/runs/run-page.tsx:235-238`), not under the network. History is the versions
  page. There is no Runs list, and Home is a redirect to `/projects`
  (`src/routes/index.tsx:5`). Compare exists only per network (`.../versions/compare.tsx`).
- **No ⌘K palette and no help menu exist.** `command.tsx` is used only inside pickers; the
  only help-like control is `FeedbackButton`, which opens GitHub issues
  (`features/feedback/feedback-link.ts:1`). The Figma draws the trigger and the button,
  but no open state for either.
- **Every visual baseline moves.** 12 `expectScreen` calls make 24 PNGs in
  `frontend/e2e/__snapshots__/`, regenerated only in the pinned Playwright image
  (`frontend/CLAUDE.md:356-358`). Seven e2e specs find the rail by
  `getByRole("navigation", { name: "Projects" })`, and `shell.spec.ts:57-165` uses
  Hide/Show sidebar and the section picker.

## Decisions

Each was answered by @Adam-Mould ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1369#issuecomment-6579630275)).

### 1. Tabs with no page yet (Map, Validate, Visualisation) — **Decided**

- **Option A: hide each until its epic ships.** The bar shows only what works. Each
  later epic adds its tab, so the tab list is data the shell reads, not markup. The bar
  looks different from the Figma until all three ship.
- **Option B: show each with a stub page** ("Coming soon" in an `Empty`). The bar matches
  the Figma now and the routes exist for the Map and Validate epics to fill. Users click
  into dead ends.
- **Option C: show them disabled,** with a tooltip. Matches the Figma's layout without a
  route; a disabled tab is still a dead end, and needs a state the Figma does not draw.

**Recommendation:** A. Map and Validate are being designed now, so their tabs arrive soon;
Visualisation has no screen at all.

**Decided:** hide each until its epic ships. The tab list is data the shell reads, so the Map (#1371) and Validate (#1370) epics each add their own tab. By @Adam-Mould ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1369#issuecomment-6579630275)).

### 2. The Frameworks section — **Decided**

The Figma's nav has no Frameworks. Today it is a section beside Projects, with its own
Explorer tree and routes under `_shell/frameworks`.

- **Option A: drop it from the nav, keep the routes.** Reachable by URL and from wherever
  a framework is named (a network's details). Nothing to design; it is effectively hidden.
- **Option B: move it** into the global nav as a fifth item, or into the help/"…" menu.
  Keeps it findable; departs from the Figma.
- **Option C: keep it** as today's section picker in the top bar. Least change; the top
  bar no longer matches the Figma.

**Recommendation:** B, as a fifth global nav item, until the owner says who uses it.

**Decided:** keep the routes under `_shell/frameworks`, reachable only by typing the URL. No nav entry; the in-app links to it go too: the network header's framework link (`features/networks/network-buttons.tsx:59`) and the component grid's type-reference link (`features/components/component-type-grid-page.tsx:394`). Product is unsure whether Frameworks stays. `section.ts` and `section-switcher.tsx` are removed. By @Adam-Mould ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1369#issuecomment-6579630275)).

### 3. "PyPSA Studio": a rename? — **Decided**

The Figma *file* is titled "PyPSA Studio", but its Runs screen shows "Composer" beside the
mark (122:13). The name is in `index.html:10`, `features/shell/shell-layout.tsx:20`,
`features/updates/update-banner.tsx:42`, and in the desktop app as
`PRODUCT_NAME = "TZ Power System Composer"` (`desktop/src/main.ts:39`); `desktop/CLAUDE.md`
warns that changing `productName` loses every user's preferences.

- **Option A: no rename; keep "Composer".** Matches the frames.
- **Option B: rename the web UI strings in this epic,** leaving the desktop product name.
- **Option C: rename everywhere, as its own epic,** with a migration for desktop
  preferences.

**Recommendation:** A. The frames say Composer; a rename belongs to its own epic.

**Decided:** no rename; the product stays "Composer", as the frames show (122:13). By @Adam-Mould ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1369#issuecomment-6579630275)).

### 4. Is the Overview page in this epic? — **Decided**

- **Option A: its own epic.** This epic only moves today's `NetworkPage` under the
  Overview tab and moves its header buttons into the shell.
- **Option B: this epic.** The Overview body (36:2) shares the card and details-list
  styling with the shell's popovers, so some of it falls out of the token work, but it
  also has the mini map, owned by the Map epic.

**Recommendation:** A. Its mini map ties it to the Map epic.

**Decided:** no, it is #1374. #1374 also builds the ⓘ network details popover (41:2), which repeats the Overview's details column; this epic ships no ⓘ button until then. By @Adam-Mould ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1369#issuecomment-6579630275)).

### 5. Can the token change land ahead of the shell? — **Decided**

- **Option A: yes, tokens and restyled components first** (sub-issue 1), on today's
  rail shell. It ships a mixed look for a while (new colours and font on the old layout),
  and moves the 24 baselines once for colour and again for the shell.
- **Option B: no, one release.** Tokens and shell merge to `main` together (stacked PRs
  merged in one go). One visual jump and fewer baseline churns; a bigger, later landing.

**Recommendation:** A. The token change is independent and reviewable alone.

**Decided:** no. Separate PRs for review, stacked, and merged to `main` together with the shell, so users see one visual change. How this squares with the repo's stack rules: each rung still passes CI on its own, regenerating the visual baselines its own change moves (`.github/workflows/e2e.yml:100` runs them on every PR); and once every rung has an approval, a CodeRabbit review, green CI and no open threads, the rungs merge bottom-up on the same day, as the root `CLAUDE.md` orders, instead of each as soon as it is ready. By @Adam-Mould ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1369#issuecomment-6579630275)).

### 6. Tokens from raw values, or wait for Figma variables? — **Decided**

The file has no variables (see above), so whatever names we give the tokens are a
convention.

- **Option A: derive them now,** mapping onto shadcn's names (`primary` = navy / yellow,
  a new `link` or `selection` token for light's `#3366d4`), and record the mapping in the
  spec.
- **Option B: ask the designer to publish variables first,** then read them with
  `get_variable_defs`. Names match the design tool; the epic waits.

**Recommendation:** A, with the mapping table in the spec for the designer to check.

**Decided:** derive them now from the frames' raw values, mapped onto shadcn's names (`primary` = navy / yellow, plus a token for light's `#3366d4` selection and link blue). The mapping table goes in the spec. By @Adam-Mould ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1369#issuecomment-6579630275)).

### 7. Global nav pages with no page today — **Decided**

Home is a redirect to `/projects`, there is no Runs list, and Compare is per network.

- **Option A: wire what exists, hide the rest.** Projects → `/projects`; Home, Runs and
  Compare hidden until their bodies are built.
- **Option B: wire all four,** with Home = today's projects grid, Runs a plain list on
  `GET /runs` styled with existing pieces, and Compare a network picker into the existing
  compare page. More scope; matches the Figma.
- **Option C: stubs,** as in decision 1 B.

**Recommendation:** A, and take Runs and Compare as later epics. Whichever is chosen, it
should match decision 1.

**Decided:** show Projects only. Home, Runs and Compare stay hidden until their pages exist (Runs: #1373). By @Adam-Mould ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1369#issuecomment-6579630275)).

### 8. Where do Solve, Results and History point? — **Decided**

Today a run is a dialog ("Run…") and a run page at top-level `/runs/$id`. The Figma has a
Solve screen with no tab selected, and a Results tab under the network.

- **Option A: Solve opens today's run dialog;** Results goes to the latest run's
  `/runs/$id?tab=results`; History goes to `.../versions`. No new route; leaving the
  network tab bar for the run page.
- **Option B: add network-scoped routes** (`.../networks/$name/solve`, `/results`) that
  render the existing run page. The tab bar stays; it changes the route tree, which the
  brief asks to keep.

**Recommendation:** A, leaving network-scoped routes to the Solve page epic.

**Decided:** the Results tab is hidden until #1373 builds a network-scoped results page. Solve opens the dialog #1373 owns (91:2); History goes to `.../versions`. By @Adam-Mould ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1369#issuecomment-6579630275)).

### 9. The left rail and the Explorer tree — **Decided**

The Figma has no rail. The Explorer is today's way to browse networks and to run one per
row.

- **Option A: remove the rail.** Browsing moves to the crumb pickers and the Projects
  page; per-row run goes. Matches the Figma.
- **Option B: keep the Explorer as a collapsible panel** opened from the mark. Keeps
  today's workflow; the Figma does not draw it.

**Recommendation:** A. The pickers already list projects and networks.

**Decided:** remove the rail and the Explorer. Browsing moves to the crumb pickers and the Projects page; per-row run goes. By @Adam-Mould ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1369#issuecomment-6579630275)).

### 10. Font — **Decided**

The frames use Figtree. Today DM Sans is bundled from Fontsource, which works offline in
the desktop app.

- **Option A: `@fontsource-variable/figtree`,** bundled as DM Sans is now.
- **Option B: keep DM Sans,** and accept the difference from the Figma.

**Recommendation:** A. Same mechanism, no network fetch.

**Decided:** Figtree, bundled from `@fontsource-variable/figtree` as DM Sans is now. By @Adam-Mould ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1369#issuecomment-6579630275)).

### 11. ⌘K search and the help button — **Decided**

The Figma draws the "Search ⌘K" trigger and a "Help and feedback" button, but no open
state for either.

- **Option A: this epic ships the trigger with a palette over what the pickers already
  load** (projects, networks, tabs), on the existing `command.tsx`; help opens today's
  feedback link. Contents are our design, not the Figma's.
- **Option B: draw the trigger only when its epic ships;** help is today's
  `FeedbackButton` restyled.
- **Option C: ask the designer for the open states first.**

**Recommendation:** C for the palette, B meanwhile. Building an undesigned palette
decides its scope by accident.

**Decided:** the help button opens today's feedback link (`features/feedback/feedback-link.ts:1`), restyled. No search trigger until the palette's open state is designed. By @Adam-Mould ([comment](https://github.com/transition-zero/tz-ps-composer/issues/1369#issuecomment-6579630275)).

## Changes by package

- `frontend/src/ui/styles.css`: new `:root` / `.dark` values, Figtree, radius scale, the page background as a token instead of `stone-*`.
- `frontend/package.json`: `@fontsource-variable/figtree` replaces `@fontsource-variable/dm-sans`.
- `frontend/src/ui/components/*`: restyle to the tokens (button, tabs, badge, card, popover, dropdown-menu, select, input, dialog, sheet, status). `app-shell.tsx` becomes a top bar + second bar layout with no rail; `sidebar.tsx` goes if nothing else uses it.
- `frontend/src/features/shell/*`: `ShellLayout` builds the bars; `ShellBreadcrumbs` keeps `ProjectPicker`, `NetworkPicker` and the version picker; `section.ts` and `section-switcher.tsx` go; the network tabs and the global nav are each a list of `{label, icon, to}`, holding today Overview · Components · History and Projects.
- `frontend/src/features/networks/`: `RunTrigger`, `LatestRunPill` and the draft actions move from the page header into the shell's right slot, renamed Solve / Cancel solve / Save and solve; the framework link goes.
- `frontend/src/features/components/component-type-grid-page.tsx`: the type-reference link goes.
- `frontend/src/features/explorer/`: removed.
- `frontend/e2e/`: selectors for the rail and section picker; all 24 baselines.
- `docs/specs/2026-11-02-theme-and-shell-design.md`: the spec, with the token mapping.
- No backend or contract change.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| Light and dark tokens match the Figma frames | Visual baselines at 1440×860, light and dark, regenerated in the pinned image |
| Theme toggle switches and persists | `src/theme.test.tsx`, `theme-toggle` unit test |
| Network tabs show Overview, Components and History only, link to their routes and mark the active one | Unit test of the tab bar with the router; e2e `shell.spec.ts` |
| Solve, Running · Ns + Cancel solve, Succeeded/Failed show from the latest run | Unit test with MSW run states; e2e `networks.spec.ts` |
| A draft shows "vN · Draft · K changes", Discard and Save and solve | Unit test with a draft; e2e journey |
| Project, network and version pickers switch context | Existing picker tests, moved |
| Global nav shows Projects only, outside a network and not inside | Unit test of `ShellLayout` on both route kinds |
| Frameworks pages load by URL and nothing in the app links to them | Route test; unit tests of the network header and the component grid |
| `pnpm check:boundaries` passes | `make lint` |

## Token mapping

The values come from the variables the designer published in the Figma file
(https://www.figma.com/design/fczVGqWd1gfkIitBNLXsTw), Light and Dark modes. The tokens
keep shadcn's names in `frontend/src/ui/styles.css`; a variable shadcn has no name for
gets a shadcn-style one. `theme.test.ts` pins every row that names a token. A variable
with no consumer yet has no token.

| Figma variable | Token | Light | Dark |
| --- | --- | --- | --- |
| `surface/canvas` | `content` | `#f5f5f4` | `#121212` |
| `surface/panel` | `background`, `card`, `popover`, `sidebar` | `#ffffff` | `#1c1c1c` |
| `surface/raised` | `muted`, `secondary` | `#fafaf9` | `#262626` |
| `surface/hover` | `accent` (shadcn's hover fill: menu and select items) | `#f0efed` | `#2a2a2a` |
| `surface/press` | no token: no consumer yet | `#e7e5e4` | `#333333` |
| `border/line` | `border`, `sidebar-border` | `#e7e5e4` | `#2e2e2e` |
| `border/line-strong` | `input` | `#d6d3d1` | `#444444` |
| `text/fg` | `foreground` and every `*-foreground` on a surface (`card`, `popover`, `secondary`, `accent`) | `#1c1917` | `#f7f7f7` |
| `text/fg-2` | `subtle-foreground` (ghost button, unselected tab, field label) | `#44403c` | `#d0d0d0` |
| `text/muted` | `muted-foreground` | `#5c5752` | `#b6b6b6` |
| `text/faint` | `faint-foreground` (placeholders, disabled primary button) | `#706b68` | `#a5a5a5` |
| `accent/accent` | `link` (links, checked boxes, selection) | `#3568d6` | `#ffb405` (`--tz-yellow`) |
| `accent/accent-hi` | `link-hover`; `ring` (the focus stroke) | `#2c57b6` | `#ffc53d` |
| `accent/accent-fg` | `link-foreground` (a checked box's mark) | `#ffffff` | `#1a1306` |
| `accent/accent-soft` | `grid-range` | `#3568d6` at 9% (`#3568d617`) | `#ffb405` at 14% (`#ffb40524`) |
| `accent/accent-line` | no token: no consumer yet | `#3568d6` at 38% (`#3568d661`) | `#ffb405` at 45% (`#ffb40573`) |
| `status/pos` | `success` | `#038c08` | `#2fb67c` |
| `status/neg` | `destructive` | `#c33717` | `#f25757` |
| `status/warn` | `warning-accent`; in dark also `warning` | `#b8860b` | `#fe8348` |
| `status/info` | no token: no consumer yet | `#4f74b8` | `#8fb0e8` |
| `series/s1` … `series/s5` | `chart-series-1` … `chart-series-5`, and `chart-1` … `chart-5` through them | `#1f283d`, `#3d5a8c`, `#5f82bf`, `#8fadde`, `#2f9aa6` | `#a9bde3`, `#7d9ad3`, `#5a79b8`, `#c5d5f0`, `#4fb6c0` |
| `button/primary-bg` | `primary` | `#020d55` | `#ffb405` (`--tz-yellow`) |
| `button/primary-fg` | `primary-foreground` | `#ffffff` | `#1a1306` |
| `button/primary-bg-hover` | `primary-hover` | `#020a40` | `#ffc53d` |
| `text/fg` at 45% | `overlay` (the dim behind a dialog or sheet) | `#1c191773` | `#f7f7f773` |
| `radius/control` | `radius-md` (buttons, menu items) | 8px | 8px |
| `radius/panel` | `radius-xl` | 14px | 14px |
| `radius/float` | `radius-2xl` (dialogs) | 20px | 20px |
| `radius/badge` | `rounded-4xl` on a badge, `rounded-full` on a status pill: fully round at their heights | 9999 | 9999 |
| `size/control-height` | `h-10` on the default button | 40px | 40px |
| `size/row-height`, `header-height`, `cell-padding-x`, `page-padding-x`, `shell-top`, `page-gutter` | no token: no consumer yet | 52, 64, 16, 40, 48, 24px | as light |
| type: Figtree; display 28, title 22, base 14, small 13, label 14; weights 400–700 | `font-sans` is Figtree; no size tokens: no consumer yet | | |

Light's `warning` is `#7f5d07`, not `status/warn`: warning text sits on
`bg-warning-accent/10`, where `#b8860b` reaches 2.9:1 and `#7f5d07` 5.5:1.
`chart-series-6` … `chart-series-8` keep their earlier values: the file has five series.
Fields stay at `radius-lg` (10px), as the Figma field draws them.
