# UI toolkit for the Composer redesign

Epic: transition-zero/tz-ps-composer#1461. Every decision below is **Decided**, by the owner, in the [decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6629437746) of 4 Nov 2026. The earlier draft's options are kept under each so the road not taken is on record.

## Goal and scope

A UI toolkit, `@transitionzero/ui`, that holds the design system (tokens, theme, type,
icons) and the data-agnostic components of the Composer redesign, with a Storybook that
documents and tests every component. The redesigned screens are built from this one
toolkit, and a later TZ product can take it without taking Composer.

It is built from scratch with the shadcn CLI on Base UI from one Create preset, not from
today's `src/ui`, which is throwaway. It lives in this repository as a folder with a
package's import path, so that making it a package later is a `package.json`, not a
rewrite.

The sources:

- the screens, [PyPSA Studio · screens, "All screens · 2 Nov 2026 (light)"](https://www.figma.com/design/eUM3nQdKeODTuinOLM0Dup/PyPSA-Studio-%C2%B7-screens?node-id=246-2):
  119 frames at 1440×900, light only, captured from a prototype's code rather than drawn
  from a Figma component library. The redesign in Figma is the source of truth.
- the tokens and components, [TransitionZero · design tokens](https://www.figma.com/design/fczVGqWd1gfkIitBNLXsTw/TransitionZero-%C2%B7-design-tokens?node-id=5-2):
  a Tokens page (colour in light and dark modes, radius, spacing, size, type) and a
  Components page with ten rows. The tokens are the reference for values; the names are
  shadcn's.
- the owner's earlier concept, the Notion page "UI Toolkit" (12 Feb 2026), a reference
  only: it predates Base UI in shadcn and the Figma redesign.

In scope:

- the folder, its alias, its boundary layer, and the lint that keeps Composer on the
  design system;
- the Create preset, the tokens of the Figma file as the one theme in light and dark, with
  Figtree and Lucide;
- the components listed under "What the toolkit holds", each from the CLI where the
  registry has it, hand-written beside it where not, each with a story;
- the icon set: Lucide re-exported, plus the brand marks and the PyPSA component glyphs in
  Lucide's shape;
- the data grid, moved in as a thin wrapper of AG Grid Community, and a bare chart on AG
  Charts Community;
- Storybook, phase 1: stories as the tests, automated accessibility checks, a theme
  switch, a tokens page, a CI job and a published build the designer signs off in.

Out of scope, and where it goes:

- the redesigned screens themselves (Home, Projects, Overview, Map, Components,
  Visualisation, Solve, Search, dialogs). Each is its own epic, started once the components
  it needs are `stable`. The toolkit holds the shapes those screens are made of.
- today's `src/ui` and today's screens. They are not restyled and not re-pointed; each old
  screen goes when its redesign lands, and `src/ui` is deleted with the last one.
- the map canvas, the version graph, the constraints card, the spark and bar cells of the
  grid, the run status to tone map: Composer vocabulary, so `src/features`.
- replacing the uplot `LineChart`: it stays in Composer until the series screens are
  redesigned, and that epic builds on the toolkit's `Chart`.
- publishing to npm, a public repository, LICENSE and CONTRIBUTING, changesets: the owner's
  later call. Decision 10 keeps the shape ready for it.
- visual regression testing with Chromatic or the like.
- removing Tailwind's default scales from the build, and the desktop settings window's
  hand-copied tokens: see "What this epic leaves to later".

## Why this is not trivial

- **Today's `src/ui` is a poor man's UI and is not the starting point.** It is shadcn CLI
  output on Base UI (`components.json:3` `base-nova`, `@base-ui/react` 1.9.0 at
  `frontend/package.json:37`) restyled by hand, with DM Sans (`src/ui/styles.css:4`) and
  Phosphor (`components.json:13`), 41 components, and eight hand-written pieces. It stays
  untouched and is deleted at the end, so the toolkit and the old layer coexist for the life
  of the redesign, and the lint must tell them apart by directory.
- **Two token vocabularies, one of them the prototype's.** `src/ui/styles.css:8-54` speaks
  shadcn plus ad hoc extras. The Figma Tokens page speaks the prototype's: surfaces
  `canvas / panel / raised / hover / press`, text `fg / fg-2 / muted / faint`,
  `accent-soft / accent-line`, status `pos / neg / warn / info`, series `s1 … s5`. Its note
  says it was "generated from PyPSA Studio's code … The code is the source of truth". That
  code is the prototype's. The values carry over; the names do not.
- **The accent changes hue between modes, by design.** Light accent `#3568d6`, dark accent
  the TZ amber `#ffb405`, the dark primary button amber on near-black. Every story shows
  both modes side by side.
- **Figtree and Lucide against DM Sans and Phosphor.** `biome.json:46-52` bans Lucide
  today; the toolkit needs it and bans Phosphor instead, by directory, until the old code
  is gone.
- **The redesign has shapes shadcn does not.** Notched field labels with an alias at the
  right, a number field with a unit suffix, a segmented control, a split button, a stepper
  in two forms, a timeline, stat tiles, a definition list, a command palette with grouped
  results and a keyboard-hint footer, a bottom sheet, a floating toolbar, an inspector
  panel, a log viewer. Each is hand-written beside the CLI output, in shadcn's shape.
- **The boundary checker hard-codes the old layer.** `ui` is one of six layers
  (`scripts/check-boundaries.ts:6`), checked one level deep (`:45`, `:135-141`,
  `:279-289`), with the `shadcn/tailwind.css` invariant (`:228-236`). The toolkit is a
  seventh layer with the same self-only rule, and the shadcn invariant moves to its CSS.
- **The grid wrapper already has the right shape and moves whole.** `src/lib/data-grid`
  wraps AG Grid Community 36 with its own features (cell range, clipboard, paste, editors,
  right-click menu), an `edition.ts` and `registerGridModules` for the enterprise swap, and
  the licence from `import.meta.env`. `frontend/CLAUDE.md:279-300` holds its edition rules,
  which move with it. The alias means the call sites change their import path only.
- **The lint exists but is nursery.** Biome 2.6.3 ships `noTailwindArbitraryValue`,
  `noTailwindRawColors` and `noTailwindRestyledComponents`, verified here on a scratch
  file in `src/features` (nine diagnostics, none under a `src/ui-toolkit` override).
  `noTailwindRawColors` needs the project scanner. A Biome bump can change their wording.
- **Storybook must not reach users or the app's Vite config.** The app's
  `vite.config.ts` carries the router plugin and route generation; Storybook gets its own.
  Stories are reached from no `index.html` import, so `dist` never holds them, but
  `tsconfig.json` `include` (`**/*.tsx`) type-checks them, which is wanted.
- **The shadcn CLI and a scoped alias.** The CLI resolves `components.json` aliases
  through tsconfig `paths`; `@transitionzero/ui/*` is a scoped path it has not been run
  with here. Rung 1 verifies it before anything else.

## Decisions

### 1. Where the toolkit lives — **Decided**

- **Option A: a folder, `frontend/src/ui-toolkit`, with a package's import path.**
  `tsconfig.json` maps `@transitionzero/ui/*` to it, so every consumer writes
  `import { Button } from "@transitionzero/ui/button"` from day one. The boundary checker
  gets a `ui-toolkit` layer that imports only itself and its npm dependencies.
  `components.json` repoints its aliases at the folder, so `pnpm dlx shadcn@latest add`
  writes there and the old `src/ui` loses CLI support, which is fine. Porting later is a
  `package.json` in the folder and the alias removed; no import rewrite.
- **Option B: a workspace package at `frontend/packages/ui` now.** A real package boundary,
  its own `package.json`, `tsconfig.json` and Vitest project, at the cost of a second
  configuration set before anything consumes it from outside.
- **Option C: a pnpm workspace at the repository root.** Joins the desktop's lockfile,
  changes the `Dockerfile` and four workflows for nothing the toolkit needs.

**Decided:** A, by @Adam-Mould ([decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6629437746), item 1).
YAGNI: a standalone package is a nice-to-have; the alias keeps it a two-way door.

**Verified in sub-issue 1.** With `@transitionzero/ui/*` in `tsconfig.json` `paths` and
the aliases in `components.json`, `pnpm dlx shadcn@latest add dialog` wrote
`src/ui-toolkit/components/dialog.tsx` with no hand step; Vite's `resolve.tsconfigPaths`
and Vitest resolve the alias from the same entry. `init --preset` itself does not run
cleanly in this repository: it prompts, defaults to `app/globals.css`, and would
otherwise take the old `src/ui/styles.css` for the project's stylesheet. It was run in a
scratch Vite project holding only `package.json`, `tsconfig.json` and an empty
`src/ui-toolkit/styles.css`, and its three outputs (`components.json`, `styles.css`,
`lib/utils.ts`) were copied in; it had set the `ui` alias to `components/ui`, which is
set back to `components`, flat, as the old config had it. `add` runs in place.
`frontend/components.json` is the toolkit's, so the old `src/ui` has no CLI support from
this rung on, as this decision accepts, and its files stay untouched.

### 2. Built from scratch on one Create preset — **Decided**

- **Option A: start from today's `src/ui` and restyle.** Cheapest in files moved; carries
  the old hand edits, DM Sans and Phosphor forward.
- **Option B: `pnpm dlx shadcn@latest init --preset <code>` into the folder, every
  component added by the CLI against that preset.** The preset, from the Create builder's
  options: base `base` (Base UI); base colour `stone` (the Figma light surfaces are
  Tailwind stone to the hex: `#f5f5f4`, `#1c1917`, `#e7e5e4`); theme and chart colour
  `blue`; font `figtree`, heading `inherit`; icons `lucide`; radius `small`, then
  `--radius: 0.5rem` for the Figma control radius of 8; menu colour `default`, menu accent
  `subtle`; `rtl` on. The style is `vega` unless the owner and the designer pick another on
  the Create page; the preset code is recorded in the spec and the toolkit's `CLAUDE.md`.

**Decided:** B, by @Adam-Mould ([decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6629437746), item 2).

**The preset is `b1Z5tl0eu`**, <https://ui.shadcn.com/create?preset=b1Z5tl0eu>: style
`vega`, base colour `stone`, theme `blue`, chart `blue`, font `figtree`, heading
`inherit`, icons `lucide`, radius `small`, menu colour `default`, menu accent `subtle`.
The code carries neither the base nor RTL, so `init` takes `--base base --rtl`.
**The style stays `vega`,** confirmed by @Adam-Mould in the review of #1472: the
redesign's spacing reads as `vega` rather than `nova`.

### 3. The token vocabulary and the hand-edit zone — **Decided**

- **Option A: shadcn's names as the preset writes them,** the Figma Tokens page the
  reference for values. The only hand-edited file is `styles.css`: light and dark blocks
  replaced with the Figma hexes (surfaces, borders, text, accent, status, series, button
  primary), plus elevation, motion, focus ring, z-index and breakpoints as tokens where the
  screens imply them, shadcn's defaults wherever the Figma is silent, and the size tokens
  (control 40 and 26, row 52, header 64, top bar 48, tab row 46). Component files stay CLI output except
  where the design needs a variant the CLI lacks, each marked by a header comment. A test
  asserts the light and dark blocks declare the same variable set.
- **Option B: the prototype's names.** The code matches the Figma file word for word;
  every later `shadcn add` needs a hand pass.
- **Option C: shadcn's names plus a named extension set.** Nothing in the design lost;
  one more mapping table to keep.

**Decided:** A, by @Adam-Mould ([decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6629437746), item 3).

**Revised** by @Adam-Mould in the review of #1472: every component is the toolkit's own
once `add` writes it, and most will carry edits for the design. `styles.css` holds the
tokens; it is not the only hand-edited file. No component carries a header comment
about its edits or its origin. The rule instead is that `add --overwrite` never runs
on an existing component, in the toolkit's `CLAUDE.md`.
shadcn's CSS-variable system is what every engineer knows, and the CLI keeps working.

#### The mapping

shadcn's `--accent` is the hover surface of a menu item, so the Figma accent, the brand
blue that turns amber in dark mode (decision 12), takes the name `--brand`; the other
names with no shadcn slot follow shadcn's spelling. `src/ui-toolkit/styles.test.ts`
holds this table and fails on a value that leaves `styles.css`.

| Figma token | CSS variable | Light | Dark |
| --- | --- | --- | --- |
| surface/canvas | `--background` | `#f5f5f4` | `#121212` |
| surface/panel | `--card`, `--popover`, `--sidebar` | `#ffffff` | `#1c1c1c` |
| surface/raised | `--muted` | `#fafaf9` | `#262626` |
| surface/hover | `--accent`, `--sidebar-accent` | `#f0efed` | `#2a2a2a` |
| surface/press | `--secondary` | `#e7e5e4` | `#333333` |
| border/line | `--border`, `--sidebar-border` | `#e7e5e4` | `#2e2e2e` |
| border/line-strong | `--border-strong`, `--input` | `#d6d3d1` | `#444444` |
| text/fg | `--foreground`, `--card-foreground`, `--popover-foreground`, `--secondary-foreground`, `--accent-foreground`, `--sidebar-foreground`, `--sidebar-accent-foreground` | `#1c1917` | `#f7f7f7` |
| text/fg-2 | `--foreground-secondary` | `#44403c` | `#d0d0d0` |
| text/muted | `--muted-foreground` | `#5c5752` | `#b6b6b6` |
| text/faint | `--foreground-faint` | `#706b68` | `#a5a5a5` |
| accent/accent | `--brand`, `--ring`, `--sidebar-ring` | `#3568d6` | `#ffb405` |
| accent/accent-hi | `--brand-hover` | `#2c57b6` | `#ffc53d` |
| accent/accent-fg | `--brand-foreground` | `#ffffff` | `#1a1306` |
| accent/accent-soft | `--brand-soft` | `#3568d6` at 9% | `#ffb405` at 14% |
| accent/accent-line | `--brand-line` | `#3568d6` at 38% | `#ffb405` at 45% |
| status/pos | `--success` | `#038c08` | `#2fb67c` |
| status/neg | `--destructive` | `#c33717` | `#f25757` |
| status/warn | `--warning` | `#b8860b` | `#fe8348` |
| status/info | `--info` | `#4f74b8` | `#8fb0e8` |
| series/s1 … s5 | `--chart-1` … `--chart-5` | `#1f283d`, `#3d5a8c`, `#5f82bf`, `#8fadde`, `#2f9aa6` | `#a9bde3`, `#7d9ad3`, `#5a79b8`, `#c5d5f0`, `#4fb6c0` |
| button/primary-bg | `--primary`, `--sidebar-primary` | `#020d55` | `#ffb405` |
| button/primary-bg-hover | `--primary-hover` | `#020a40` | `#ffc53d` |
| button/primary-fg | `--primary-foreground`, `--sidebar-primary-foreground` | `#ffffff` | `#1a1306` |

The same in both modes, in `@theme` so Tailwind exposes them as utilities (`h-control`,
`rounded-panel`):

| Figma token | CSS variable | Value |
| --- | --- | --- |
| radius/control · 8 | `--radius` (shadcn's `--radius-sm … 4xl` derive from it) | `0.5rem` |
| radius/panel · 14 | `--radius-panel` | `0.875rem` |
| the map toolbar · 12 | `--radius-toolbar` | `0.75rem` |
| radius/float · 20 | `--radius-float` | `1.25rem` |
| radius/badge · 9999 | `--radius-badge` | `9999px` |
| size/control-height · 40 | `--spacing-control` | `2.5rem` |
| the 26px control of the Button row | `--spacing-control-sm` | `1.625rem` |
| size/row-height · 52 | `--spacing-row` | `3.25rem` |
| size/header-height · 64 | `--spacing-header` | `4rem` |
| size/shell-top · 48 | `--spacing-shell-top` | `3rem` |
| the tab row · 46 | `--spacing-tab-row` | `2.875rem` |
| spacing 4 … 48 | Tailwind's spacing scale, undeclared | `1 … 12` |
| type · Figtree | `--font-sans` | `"Figtree Variable", sans-serif` |
| Shadow/float | `--shadow-float` | `0 0 0 1px rgb(0 0 0 / 6%), 0 12px 32px -8px rgb(20 20 40 / 18%)` |
| the pressed segment of the segmented `ToggleGroup` | `--shadow-segment` | `0 1px 1px rgb(0 0 0 / 6%), 0 2px 4px rgb(0 0 0 / 7%)` |

The Figma has no panel shadow, and is silent on motion, layering and breakpoints, so
these are shadcn's and Tailwind's defaults given a name: `--shadow-panel` (Tailwind's
`sm`), `--ease-standard`, `--transition-duration-fast` (120ms) and
`--transition-duration-base` (200ms), `--z-index-overlay` (shadcn's `z-50`), each in the
namespace Tailwind reads, so `duration-fast` and `z-overlay` exist; breakpoints stay
Tailwind's.
The focus ring is `--ring`.

### 4. Typeface and icons — **Decided**

- **Option A: Figtree and Lucide, as the Figma says.** `@transitionzero/ui/icons` is
  `export * from "lucide-react"` plus the brand marks and the PyPSA component glyphs (Bus,
  Line, Link, Transformer, Generator, Load, Storage unit, Store, Global constraint) with the
  exact `LucideProps` surface (`size`, `color`, `strokeWidth`, `className`, square
  viewBox), built so a call site cannot tell them from a Lucide icon. `lucide-react` is
  imported only inside the toolkit. Tree-shaking is unaffected: Lucide is side-effect-free
  ESM.
- **Option B: keep DM Sans and Phosphor,** and the designer updates the Figma.
- **Option C: Figtree and Phosphor.**

**Decided:** A, by @Adam-Mould ([decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6629437746), item 4).

### 5. Component API and forms — **Decided**

- **Option A: shadcn's conventions verbatim.** Compound parts (`Dialog`, `DialogTrigger`,
  `DialogContent`), Base UI's `render` prop, `cva` variants, `data-slot`, `className`
  merged with `cn`, one kebab-case file per component, flat directory, subpath exports per
  component. `Field` shows an error as shadcn does: red border and text below. The toolkit
  ships no form library; the TanStack Form binding (`useAppForm`, `withForm`) stays in
  `src/features/forms`. Two control sizes, `sm` (26px) and `md` (40px); the `lg`, `xl` and
  `icon-*` variants are dropped rather than left unstyled, and may return as needed.
- **Option B: an API of the toolkit's own.** Familiar to nobody.

**Decided:** A, by @Adam-Mould ([decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6629437746), item 5).

### 6. What the toolkit holds: shapes, the grid and the chart — **Decided**

- **Option A: strict atoms.** The ten rows of the Figma Components page plus what shadcn
  provides; the stepper, timeline and the rest are built per screen.
- **Option B: data-agnostic shapes, the grid as a thin wrapper, a bare chart.** Everything
  a screen is made of whose name is generic, whose props are labels, values, tones and
  callbacks, and whose story needs no Composer fixture. `@transitionzero/ui/data-grid` is
  Composer's wrapper moved in: AG Grid Community, our theme built from the tokens through
  AG's theming API, our features on top; column and grid options pass through as AG Grid's
  own types; the app registers enterprise modules and the licence through the wrapper's
  `register` call, so the toolkit depends on `ag-grid-community` only. The accepted
  consequence: a later engine swap rewrites call sites' column options, not only the
  wrapper. The edition-neutral rule stays. `@transitionzero/ui/chart` is a dumb component on
  `ag-charts-community` and `ag-charts-react`: `options` in, themed from the tokens and
  the `ThemeProvider`, `data-slot="chart"`, no lazy load, no in-view gate.
- **Option C: B with a public API of the toolkit's own over the engines.** Swappable
  engines at the price of a second type system for columns and series.

**Decided:** B, by @Adam-Mould ([decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6629437746), item 6).

**Revised** by @Adam-Mould in decisions [13](#13-how-the-grid-moves-into-the-toolkit--decided)
and [14](#14-how-the-grid-reaches-ag-grid-enterprise--decided): the toolkit's grid is a
copy of Composer's, rebuilt on the toolkit's components, tokens and toast, beside the old
one rather than in its place, and it reaches the enterprise modules through its own
`edition.ts`, which a licensed build replaces, not through the app's `register` call.

### 7. Enforcement — **Decided**

- **Option A: imports and Tailwind classes, by directory.** `noRestrictedImports` makes
  `@base-ui/react`, `cmdk`, `sonner`, `react-resizable-panels`, `ag-grid-*`,
  `ag-charts-*` and `lucide-react` toolkit-only, with the old `src/ui` exempt until it is
  deleted; `@radix-ui` stays banned everywhere. Biome's `noTailwindArbitraryValue`
  (`rounded-[3px]`), `noTailwindRawColors` (`bg-stone-100`) and
  `noTailwindRestyledComponents` (colour, typography, spacing, shape, effects or motion
  utilities on a capitalised component) are errors outside the toolkit; an exception goes
  in the last rule's `allow` with an `advice` string, which is the review record. Start
  strict; loosen if it bites.
- **Option B: review rules only.** Agents and people override the design system one class
  at a time.
- **Option C: a repo script in the `check-boundaries` pattern.** Needed only if Biome had
  no rule; it has three.

**Decided:** A, by @Adam-Mould ([decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6629437746), item 7).

**Revised** by @Adam-Mould in the review of #1472:

- **No `sonner`.** The toolkit's toast is shadcn's Base UI `toast`, so the toast is on
  the same primitive library as everything else. `sonner` is confined to the old code:
  `src/ui` and the files that call it today, listed in `scripts/check-boundaries.ts`.
  The toolkit may not import it either.
- **The old files that break the Tailwind rules are listed by name** in `biome.json`'s
  last override, so a new file anywhere fails. The list and the `sonner` list only
  shrink; a file leaves each list when its screen is redesigned.

### 8. Storybook, phase 1 — **Decided**

- **Option A: stories are the tests.** Storybook 10 on `@storybook/react-vite` in
  `frontend/.storybook` with its own Vite config, stories from `src/ui-toolkit/**` only.
  `@storybook/addon-vitest` runs every story as a Vitest test in browser mode on
  Playwright's Chromium, as a second Vitest project beside the jsdom one;
  `@storybook/addon-a11y` fails CI on an axe violation; `play` functions cover keyboard
  paths of menus, dialogs, the segmented control and the palette. A theme toolbar renders
  each story light and dark. A tokens page shows every variable with its value in both
  modes. The build publishes to the Pages site under `/storybook/`. No Chromatic. No check
  that `dist` is free of Storybook: the config keeps it out.
- **Option B: stories and the a11y add-on, no runner.** A story can rot silently.
- **Option C: A plus visual regression.** Deferred.

**Decided:** A, by @Adam-Mould ([decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6629437746), item 8).

### 9. When a component is stable — **Decided**

- **Option A: the designer signs off in the published Storybook;** the story carries a
  `draft`, `review` or `stable` tag; a screen uses only `stable` components. Enforced by
  review, not tooling.
- **Option B: no gate.** The screens epics discover the gaps.

**Decided:** A, by @Adam-Mould ([decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6629437746), item 9).

**Revised** by @Adam-Mould in the review of #1477: while the designer is on leave, the
owner signs components off, from a local Storybook (`make -C frontend storybook`). The
Pages publish stays as built: it runs with the app's deploy, on a release or by hand, and
deploys nothing until `PAGES_API_BASE_URL` is set. A colour that fails contrast, such
as the destructive button's in light mode, keeps its story's a11y check at `todo` until
it passes, so that component cannot reach `stable` before then.

### 10. Distribution and theming for a second product — **Decided**

- **Option A: nothing published; the registry route kept alive.** `registry.json` lists
  the items from the first component, and CI runs `shadcn build` into an ignored directory
  so the shadcn registry form never rots. npm stays possible by the `package.json` of
  decision 1. One theme ships; a consumer rebrands by overriding CSS variables, not by a
  theme API.
- **Option B: an npm package now.** Picks the distribution model before a second consumer
  exists.

**Decided:** A, by @Adam-Mould ([decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6629437746), item 10).

**Revised** by @Adam-Mould in the review of #1512, 5 Nov 2026: no `registry.json` and no
`shadcn build`. Nothing publishes a shadcn registry, and an npm package would not use one;
a later npm package comes from the folder's own `package.json`.

### 11. How Composer adopts it — **Decided**

- **Option A: the toolkit feeds the redesigned screens only.** Old `src/ui` and old screens
  stay as they are; each is replaced by its redesign; `src/ui` is deleted with the last.
  No import ratchet. A screen epic starts when every component it needs is `stable`: Home
  and Projects after the layout rung; the Components page after the engines rung.
- **Option B: swap toolkit atoms into old screens as they land.** Two looks in one app,
  two Buttons for months.

**Decided:** A, by @Adam-Mould ([decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6629437746), item 11).

### 12. The amber dark accent — **Decided**

- **Option A: as designed.** The Figma colours are correct in both modes; stories show
  both side by side.
- **Option B: one accent hue in both modes.**

**Decided:** A, by @Adam-Mould ([decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6629437746), item 3).

### 13. How the grid moves into the toolkit — **Decided**

Raised by rung 9 (#1471). Decision 6 says the grid is "Composer's current wrapper moved in", and its call sites change their import path. Decision 11 says the old screens stay as they are. The grid cannot satisfy both. `src/lib/data-grid` imports the old `src/ui` `Button`, `Input`, `DropdownMenu` and `ContextMenu`, three `src/lib` helpers (`save-file`, `formula-guard`, `format-number`), `sonner` and Phosphor. The app loads only `src/ui/styles.css`, so none of the toolkit's tokens exist there. It also mounts only sonner's `Toaster`.

- **Option A: the old app adopts the toolkit grid whole.** The app loads the toolkit's tokens, scoped so they do not restyle the old screens, and mounts the toolkit's toaster beside sonner's. One grid, but the old screens' grids take the toolkit's look and menus before their screens are redesigned, and the scoping is new work.
- **Option B: two grids for the life of the redesign.** `src/lib/data-grid` stays as it is for the old screens, frozen to bug fixes, and is deleted with `src/ui`. The toolkit gets a copy built on its own atoms, tokens and toast. Redesigned screens use the toolkit's. This follows the `src/ui` and toolkit split, but a grid bug may need fixing twice until the old one goes.
- **Option C: move it whole, with theme fallbacks** such as `var(--brand, var(--primary))`. The old screens get the toolkit's menus and buttons inside their grids, which is decision 11's rejected "two looks".

**Decided:** B, by @Adam-Mould ([decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6643122167)).

### 14. How the grid reaches AG Grid Enterprise — **Decided**

Raised by rung 9 (#1471). Decision 6 says the app registers the enterprise modules and licence. Nothing in the app imports `ag-grid-enterprise` today: the enterprise seam is `src/lib/data-grid/edition.ts`, a file a licensed build replaces. The `grid-import` rule forbids `ag-grid-*` outside the toolkit.

- **Option A: keep the seam as it is.** `edition.ts` moves into the toolkit, a licensed build replaces it there, and `grid-import` stays strict. Decision 6's wording changes to match.
- **Option B: the app passes the modules and key into `register`.** One app file is excepted from `grid-import`, so it can import `ag-grid-enterprise`.

**Decided:** A, by @Adam-Mould ([decision record](https://github.com/transition-zero/tz-ps-composer/issues/1461#issuecomment-6643122167)).

## What the toolkit holds

Names are the toolkit's, not the prototype's. Each row is one file and one story. "CLI"
means `pnpm dlx shadcn@latest add` against the preset, untouched; "CLI + variant" means
CLI output edited for a variant the design needs; "hand-written" means a
file beside the CLI output in shadcn's shape; "moved" means Composer's existing code moved
in. The screens were read by eye across eighteen frames covering every row of the "All
screens" page, and by counting layer names across all 119 (`Table Cell` 9,825, `Button`
1,228, `IconButton` 448, `Checkbox` 387, `StatusDot` 215, `Popover` 165, `Kbd` 120,
`Badge` 96, `Segmented` 72, `Tooltip` 71, `Dialog` 38, `Stat` 30).

**Foundations**

| Piece | How | From the design |
| --- | --- | --- |
| Tokens and theme (`styles.css`), light and dark | preset, then hand-edited | Tokens page: colour; radius `control 8 / panel 14 / toolbar 12 / float 20 / badge 9999`; spacing `4 … 48`; sizes `control 40 / row 52 / header 64 / shell-top 48 / tab-row 46` |
| Typography (`Display`, `Title`, `Base`, `Label`, `Small`; `Eyebrow`, `Caption`) | hand-written | Type row; `Eyebrow` ×36, `Caption` ×8 |
| `ThemeProvider`, `ThemeToggle` | hand-written | the sun icon in every top bar |
| `icons`: Lucide re-export, brand marks, component glyphs | hand-written | Icons row; the rail glyphs (hexagon bus, dash line, arrow link, …) |

**Actions**

| Piece | How | From the design |
| --- | --- | --- |
| `Button`: primary / secondary / ghost / destructive × sm / md, leading icon, loading | CLI + variant | Button row; "Solving…" |
| `IconButton`: sm / md | hand-written | IconButton row; `⋯` row actions |
| `SplitButton` | hand-written | New network ▾, Save and solve ▾, Add ▾ |
| `ToggleGroup` as a segmented control | CLI + variant | Map / Split, Pre-solve / Post-solve, All / Info / Warn / Error |
| `Tabs`: underline, optional leading icon | CLI + variant | Tabs row; the network tab row |
| `Link` with trailing arrow | hand-written | "Open map →", "View all →" |
| `Kbd` | CLI | ⌘K, Esc, ↵, ↑↓ |

**Fields**

| Piece | How | From the design |
| --- | --- | --- |
| `Field`: label notched into the border, alias at the right, info tooltip, required mark, help text, shadcn's error | CLI + variant | Input row; the inspector |
| `Input`, `Textarea` | CLI | |
| `NumberField` with a unit suffix | CLI (`InputGroup`) + variant | "1,200 MW", "Build year · year" |
| `Select` | CLI | Select row |
| `Checkbox`: unchecked / checked / mixed | CLI | Checkbox row |
| `Switch` | CLI | "Active", "Pass names to solver" |
| `RadioGroup` | CLI | |
| `SearchInput` | hand-written | "Search, e.g. p_nom_max", "Filter rows", "Search log" |
| `FileDropZone` | hand-written | "Drop a .nc file here · Choose file" |
| `EditableText` | hand-written | the title rename |

**Status and feedback**

| Piece | How | From the design |
| --- | --- | --- |
| `Badge`: tone × dot | CLI + variant | Badge row, as tones not statuses |
| `StatusDot` | hand-written | ×215 |
| `Chip` | hand-written | "HiGHS", "Solved just now", "current" |
| `StatTile`, `StatGroup` | hand-written | Objective / CO₂ / Renewable share row |
| `PercentRing` | hand-written | ×103 |
| `Spinner`, `Skeleton`, `Alert`, `Toast` (Base UI) | CLI | |
| `EmptyState` | CLI (`Empty`) | "No runs yet · Configure the solver and press Solve." |

**Overlays and menus**

| Piece | How | From the design |
| --- | --- | --- |
| `DropdownMenu`, `ContextMenu` | CLI | Menu row; the Network ⋯ menu |
| `Popover`, `Tooltip`, `HoverCard` | CLI | |
| `Dialog`: 560 wide | CLI + variant | Dialog row; every dialog frame |
| `AlertDialog` | CLI | "Delete GB zonal · 2019?" |
| `Sheet`: right and bottom | CLI | Quick look; Solver logs |
| `Command`: input, groups, item with trailing meta and dot, empty, footer of `Kbd` hints | CLI + variant | Search ⌘K |
| `CrumbPicker` | hand-written | the project, network and version menus |

**Layout and navigation**

| Piece | How | From the design |
| --- | --- | --- |
| `AppShell`: top bar 48, a 46px tab row with the 40px tabs on its bottom edge, content | hand-written | every frame |
| `Breadcrumb` | CLI | |
| `NavList`: collapsible section, item with glyph, label and count; collapsed rail | CLI (`Sidebar`) + variant | the Components rail |
| `PageHeader`, `PageSection`, `SectionLabel`, `PageBody` | hand-written | "Home", "Recent runs", "Projects · View all" |
| `Card` | CLI | project and run cards |
| `Table`: header cell kinds, row states, row actions slot, grouped header band | CLI + variant | Table row; the networks table |
| `DefinitionList` | hand-written | Project / Version / Snapshots rows |
| `Inspector` | hand-written | "North wind · Generator" |
| `Toolbar` | hand-written | the map toolbar and zoom controls |
| `Resizable`, `ScrollArea`, `Separator`, `Collapsible` | CLI | |
| `CheckTree` | hand-written | |

**Progress**

| Piece | How | From the design |
| --- | --- | --- |
| `Stepper`: numbered with a progress rule; boxed with a status per step | hand-written | 1 File · 2 Columns · 3 Review; Submitted · Started · Running · Finished |
| `Timeline` | hand-written | the version history |
| `LogLines` | hand-written | the run panel and the solver logs sheet |

**Engines**

| Piece | How | From the design |
| --- | --- | --- |
| `data-grid`: AG Grid Community, our theme, cell range, clipboard, editors, menu, `register` | copied and rebuilt | every grid |
| `chart`: AG Charts Community, `options` in, themed | hand-written | one story, a line and a bar series |

Stays in Composer: the network canvas and map, `VersionGraph`, `ConstraintsCard`,
`SparkCell`, `InCellBar`, the run status to tone map, `projectLabel`, the uplot
`LineChart` until the series screens are redesigned, and every picker that reads a query.

## Changes by package

- `frontend/src/ui-toolkit` (new): `CLAUDE.md` (the preset code, the rule that `add
  --overwrite` never runs on an existing component, one story per component, no import from outside the folder, the `stable`
  tag, the engines' pass-through rule), `styles.css`, `components/*`, `hooks/*`, `lib/*`,
  `icons/*`, `data-grid/*`, `chart/*`, `*.stories.tsx` beside each file.
- `frontend/tsconfig.json`: `@transitionzero/ui/*` in `paths`. `frontend/components.json`:
  rewritten by `init --preset`, aliases at the folder.
- `frontend/scripts/check-boundaries.ts` and its test: the `ui-toolkit` layer, self-only;
  the `shadcn/tailwind.css` invariant on the toolkit's CSS; `ag-grid-*` and `ag-charts-*`
  confined to `ui-toolkit`; `uplot` still to `lib/chart`.
- `frontend/biome.json`: `noRestrictedImports` by directory (decision 7); the three
  Tailwind rules as errors with the toolkit override; the `tailwind` config block.
- `frontend/.storybook/`: `main.ts`, `preview.tsx` (theme toolbar; Storybook 10's Vitest plugin applies it, so there is no `vitest.setup.ts`), its
  own `vite.config.ts`. `frontend/vite.config.ts`: Vitest `projects` `unit`,
  `storybook-light` and `storybook-dark`. `frontend/package.json`: Storybook, the add-ons, `@fontsource-variable/figtree`,
  `lucide-react`, `ag-charts-community`, `ag-charts-react`.
- `frontend/Makefile`: `storybook`, `storybook-build`; `test` runs both projects.
- `frontend/CLAUDE.md`: the `ui-toolkit` row in the layer table, the import and Tailwind
  rules, the grid section moved to the toolkit's `CLAUDE.md`.
- `.github/workflows/frontend.yml`: the Storybook test step with Chromium;
  `deploy-pages.yml`: the Storybook build under `/storybook/`.
- `.gitignore`: `storybook-static/`.
- `docs/specs/2026-11-04-ui-toolkit-design.md`: this design, in sub-issue 1.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The toolkit imports nothing outside its folder and its npm dependencies | the `ui-toolkit` rule in `check-boundaries.test.ts`, with a fixture that imports `#/features` and one that imports `#/ui` |
| The engines and primitives are toolkit-only; the Tailwind overrides are errors outside it | `biome check` on fixtures in a test: `@base-ui/react` and `rounded-[3px]` under `src/features` fail, the same under `src/ui-toolkit` pass |
| Every component has a story, and every story renders without an accessibility violation in light and dark | the Storybook Vitest project under both themes; the a11y add-on fails the run on a violation; a test lists the component files and fails on one without a story |
| The tokens match the Figma Tokens page | the tokens story, signed off by the designer; a unit test that light and dark declare the same variable set |
| Keyboard paths of menus, dialogs, the segmented control and the palette work | `play` functions: open with the keyboard, move, choose, escape |
| The glyphs are Lucide icons at the call site | a type test that each glyph accepts `LucideProps`; a story rendering them beside Lucide icons at 16px |
| The grid moved without a behaviour change | its existing tests pass from the new path; `gridEdition()`-conditional tests unchanged |
| The old UI is untouched | `src/ui` has no diff in any rung; the visual baselines are unchanged |

## What this epic leaves to later

- **Removing Tailwind's default scales from the build.** `@theme { --color-*: initial; }`
  and the same for `--radius-*`, `--text-*` and `--shadow-*` would delete the raw classes
  outright, stronger than the lint. It is one CSS build for the whole app, so it waits for
  `src/ui` to be deleted. Rung 1 adds it to `styles.css` commented out, with one TODO line
  naming that condition; `white`, `black` and `transparent` are re-declared when it is
  enabled, since the CLI output uses them.
- **The desktop settings window** hand-copies a subset of the old tokens
  (`desktop/src/settings-window/settings.css:1-20`); it takes the toolkit's when its page
  is redesigned.
- **The uplot `LineChart`** goes with the series screens, built on the toolkit's `Chart`.
- **Publishing:** a `package.json` in the folder, npm, the public repository, LICENSE,
  CONTRIBUTING, changesets.
- **The toolkit's tests import the app's `src/test/render`,** as `frontend/CLAUDE.md`
  requires. The toolkit takes a render helper of its own when it becomes a package.
- **Deleting `src/lib/data-grid` with `src/ui`.** The old screens' grid stays, frozen to
  bug fixes, until the last of them is redesigned (decision 13).
- **The epic skill** sizes sub-issues but not epics; this one was sized by hand (`size:XL`).
