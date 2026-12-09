# Frontend

Conductor's React SPA. The root `CLAUDE.md` covers pre-commit, secrets, specs and
comments; `frontend-sdk/CLAUDE.md` the SDK; `.github/CLAUDE.md` CI.

**Done = `make -C frontend check` is green** (lint, typecheck, test, build,
mocks-check).

**Lint first.** A rule Biome, `tsc` or a test can enforce lives in `biome.json` or
`lint/*.grit`, with a case in `scripts/biome-lint.test.ts`, never here. Fix the finding.
**An exception to a rule (a `biome-ignore`, a rule turned off or narrowed) needs a
person's approval first,** and states its reason.

## The design

- **The design decides what the user sees and does,** exactly as it renders: layout,
  spacing, type, colour, motion, copy, the control for each choice, how a flow moves.
- The epic names where the design runs and which files draw each screen. Its `D123:`
  comments carry the design team's reasoning.
- Read its source for exact values; port none of it. Rebuild with this tree's
  primitives, tokens, Lingui and layers.
- The design is the default in its `src/lib/style-lab.ts`. An alternative, an option
  marked archived or "Was:", and a fallback branch are not the design.
- **A discrepancy is decided in the epic, never in the build:** a state the design does
  not draw (loading, empty, error, refusal, an option), or something it shows the API
  cannot do. Draw a decided one
  in the design's own patterns. **An undecided one stops the work:** raise it on the epic.
- Text the design does not show is British English.

## Code

- **Router-only, not TanStack Start.** Start's add-ons (server functions, adapters, auth)
  do not apply.
- Configure every tool as its official quick start does: no custom wrappers, tuned
  defaults or global handlers unless something concrete demands it.
- Add a package only when the platform or an installed one cannot do it in a few lines;
  say why in the PR.
- **A new directory under `src/` is not a layer until it has an override in `biome.json`.**
- **A ban that holds everywhere is a plugin in `lint/`,** not a `noRestrictedImports`
  entry: an override replaces the top-level list, so the entry would need a copy in
  every override. `noRestrictedImports` holds only a layer's own bans. Biome bans no
  package that is not installed; a package that must not be used somewhere brings its
  ban.
- `src/ui` is a package in waiting: keep it extractable by `git mv` with `src/hooks`,
  `src/lib/utils.ts` and `src/styles.css`.
- **A component file under `src/features` exports its component, named for the file:**
  `project-card.tsx` exports `ProjectCard`, plus shadcn-style parts prefixed with its
  name (`HomeSection`, `HomeSectionTitle`), the types its props use, and query options
  its route needs too. A value another file needs goes in the feature's `constants.ts`,
  a helper in its `utils.ts`, or in modules named by concern (`network.ts`,
  `selection.ts`) once one file no longer holds them well; those hold many exports. A
  hook keeps its own `use-*.ts`.
- **An exported helper gets TSDoc:** first line a concise summary, then an @example
  where useful, only when the name and signature don't already say it.
- A form's state is TanStack Form's (`@tanstack/react-form`).
- **An overlay opened from more than one place is mounted once in `_shell.tsx` and
  opened through a Zustand store in its feature** (`use-make-copy.ts`). One opened from
  one place keeps local state. A store holds which overlay is open and with what;
  server data stays in TanStack Query.
  A drawer that belongs to one card may open from several controls on that card, and
  stays card-owned.

## Data and routes

- **A route and its component read a query through one query-options call,** the SDK's
  or a feature's wrapper that fixes its parameters, so both use the same query key and
  the component reads what the route loaded.
- **A route hook reads through `queryAgainIfCancelled(queryClient, { ...options,
  staleTime: "static" })` from `@/lib/query-client`.** `beforeLoad` reads what the page
  cannot render without, and holds any redirect that depends on data. The rest loads in
  `loader`, with a `pendingComponent` drawn while it does. Use a bare
  `queryClient.query` only where the hook swallows the failure, as inside
  `Promise.allSettled`.
- **A write invalidates what it changed where it lands** (`onSuccess`, a poll that sees
  a run settle) with the SDK's `get…QueryKey`. No per-resource invalidation files.
- **A desktop-bridge call (`window.desktop`) goes through TanStack Query, not an
  effect.** A read is a `useQuery` under a `["desktop", <group>]` key, with `skipToken`
  when the bridge is absent; a write is a `useMutation` under the same key, and
  `useIsMutating` on it is the busy state. A write whose `onSettled` returns the
  invalidation stays pending until the re-read lands.
  The exception is a fire-and-forget write whose result the page ignores, such as the
  welcome's `dismiss` and `cancelGurobi`: it calls the bridge directly, since a mutation
  would count it in `useIsMutating` and make the page look busy.
- **A write on a network runs through `holdHandover` or `holdNetwork`, or `holdProject`
  for a whole project, from `@/features/drafts/draft-lock`,** and a surface that edits
  a network reads `useDraftAccess` (`useDraftAccessOf` off its pages) and offers no edit
  in a reader. Nothing else stops a write sent from a reader.
- **An API 404 is `isApiNotFound` from `@/lib/errors`:**
  `if (isApiNotFound(error)) throw notFound(); throw error;`. The router's `isNotFound`
  tests its own not-found. `_shell`'s one `notFoundComponent` draws it, and an
  unmatched URL reaches it through `_shell/$`.
- **The workflow editor holds its draft in `useWorkflowDraft`, a persisted store, not
  in the query cache.** The cache holds the saved version, which Save sends back as its
  `If-Match`; a draft that read from the cache would lose every edit on a refetch.
- A route file is wiring; its components come from `src/features`. Every page sits
  under the pathless `_shell.tsx`, in `src/routes/_shell/`.
- **A URL has one segment per tab:** `/projects/$project/networks/$name` is Overview,
  then `map`, `components[/$type]`, `statistics`, `visualisation`, `versions` (History),
  `solve`. An earlier version is `versions/$version/<tab>` with its `version_id`. Names
  are unique only within a project, so no URL names a network without it.
- **`VITE_BASE_PATH` is Vite's `base`,** read back as `import.meta.env.BASE_URL` and
  stripped before a route sees `location`. A test of a URL under it reads
  `router.history.location`; `router.state.location` never carries it.

## UI

- Add components with `pnpm dlx shadcn@latest add <component>`; they land flat in
  `src/ui/`. One composed from them goes flat in `src/components/`.
- **The first epic to need a shadcn primitive adds it, restyled to the tokens.** Another
  epic waits for it or merges it in, and never adds its own copy.
- **`src/styles.css` stays lean:** shadcn's variables, plus a token only for a themed
  value or one used across features. A one-off takes the nearest Tailwind step
  (`text-xl`, `top-23.5`); an arbitrary value only inside `src/ui`. Corners step
  off `--radius`.
- **A button takes the nearest of our four sizes, not the design's pixel height:** 24px
  is `xs`, 26–28px `sm`, 30–32px `default`, 36–40px `lg`. Add no size variant.
- **Content that scrolls inside a container goes in `ScrollArea`** from
  `@/ui/scroll-area`. A strip that hides its scrollbar takes `scroll-fade-x` or `-y`.
  Never put a fade on an element with a shadow: its mask clips it.
- An icon's hover animation goes in `src/ui/icons.css`, under
  `prefers-reduced-motion: no-preference`.
- **`DataGrid<TRow>` in `src/components/data-grid/` wraps AG Grid.** Its modules are registered once by
  `registerGridModules()`; add a module to `modules.ts` and its text to
  `locale-text.ts`.
- **`src/components/chart/` is the chart system,** and with `data-grid/` one of the two
  nested directories in `src/components`. Its spec is
  `docs/specs/2026-11-26-chart-system-design.md`.
- **A node kind the contract adds needs a row in `FRAME_ICONS` and in `useFrameWords`**
  of `src/features/workflows/`, or the canvas cannot draw or name it. `DrawnFrameKind`
  in `form.ts` is every kind the canvas draws; `FrameKind` is the smaller set the step
  browser offers.

## Text

The spec is `docs/specs/2026-11-06-frontend-next-i18n-design.md`.

- **Every user-facing string goes through Lingui:** `` t`Run solve` `` from `useLingui()`
  in `@lingui/react/macro`; `plural` for a count whose words inflect, not for an
  abbreviation such as "5m ago". `<Trans>` only where the message holds
  markup, behind a `biome-ignore` for `noJsxLiterals`, which needs no further approval.
- `src/ui` and `src/components` call Lingui themselves rather than take labels as props.
- **The English text is the message's ID.** Write no keys; editing it orphans the
  translations. Add `context` only where a translator needs it.
- Numbers and dates go through `i18n.number()` and `i18n.date()` from `useLingui()`.
- **Text the backend writes, such as a problem's `detail`, is shown as received.**
- `make extract` after a string changes; `lint` fails while the catalogues are stale.

## Testing

- Tests sit beside the code as `*.test.ts(x)` and go through what the user sees,
  rendered with `renderWithRouter` or `renderWithQuery` from `src/test/render.tsx`.
- Override an endpoint with `server.use(...)` and the SDK's generated MSW handlers.
  Never assert on a faker value: it is random.
- `src/test/setup.ts` keeps `server.listen({ onUnhandledFrame: "error" })`, and
  `src/styles.css` keeps `@import "shadcn/tailwind.css"`.

## Commands and gotchas

- `make -C frontend install`, then `dev` (:5173), `lint`, `typecheck`, `test`,
  `build` or `check`. `vite dev` and `vite build` regenerate the route tree; `make routes`
  when neither has run.
- **The TanStack devtools are opt-in:** `VITE_TANSTACK_DEVTOOLS=true` in `.env.local`.
  Never `@tanstack/devtools-vite`: its dev server takes unauthenticated install commands.
- The pre-commit hook runs `biome check --write` through `pnpm exec`: `pnpm install` first.
- **`engines.node` and `devEngines.runtime` in `package.json` stay identical**; pnpm 12
  enforces only the second.
- **Only tests import the SDK's `*.msw` and `*.faker` files.** `make mocks-check` reads
  the last build and fails when it holds MSW or faker code.

## Pull requests

**A PR that changes what the app looks like proves it matches the design before it
leaves draft.** For each state it changes, light and dark at 1440x900:

- a state the design draws: the design and this tree side by side, then every
  difference, each fixed or named as a Design change from the epic;
- an undesigned state: this tree beside the design screen whose pattern it borrows,
  captioned with the epic's decision.

The PR records decisions; it never makes them. These stand in for Playwright baselines.

This repository will be public: no internal links, private repository names or
colleagues' names.
