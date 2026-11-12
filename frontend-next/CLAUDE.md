# Frontend next

Composer's React SPA. The root `CLAUDE.md` covers pre-commit, secrets, specs and
comments; `frontend-sdk/CLAUDE.md` the SDK; `.github/CLAUDE.md` CI.

**Done = `make -C frontend-next check` is green** (lint, typecheck, test, build).

**Lint first.** A rule Biome, `tsc` or a test can enforce lives in `biome.json` or
`lint/*.grit`, with a case in `scripts/biome-lint.test.ts`, never here. Fix the finding;
a `biome-ignore` states its reason.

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
  not draw (loading, empty, error, refusal, an option), something it shows the API
  cannot do, or behaviour `frontend/` has that it drops or changes. Draw a decided one
  in the design's own patterns. **An undecided one stops the work:** raise it on the epic.
- Text the design does not show is British English.

## Until `frontend/` is removed

- **`frontend/` is the reference implementation** for how code is built and what a
  feature can do: routes, state, fetching, forms, validation, errors, tests, every
  option and state the API offers. Port a piece as-is where it fits, or read it and
  rebuild. Never take how it looks.
- The desktop app, the image, the wheel and releases build from `frontend/`, not here.

## Code

- **Router-only, not TanStack Start.** Start's add-ons (server functions, adapters, auth)
  do not apply.
- Configure every tool as its official quick start does: no custom wrappers, tuned
  defaults or global handlers unless something concrete demands it.
- Add a package only when the platform or an installed one cannot do it in a few lines;
  say why in the PR. Dependabot does not watch this tree: upgrade by hand.
- **Layers:** `routes -> features -> { components -> ui, sdk }`, each enforced in
  `biome.json`. A new directory under `src/` is not a layer until it has an override.
- **A ban that holds everywhere is a plugin in `lint/`,** not a `noRestrictedImports`
  entry: an override replaces the top-level list, so the entry would need a copy in
  every override. `noRestrictedImports` holds only a layer's own bans. Biome bans no
  package that is not installed; a package that must not be used somewhere brings its
  ban.
- `src/ui` is a package in waiting: keep it extractable by `git mv` with `src/hooks`,
  `src/lib/utils.ts` and `src/styles.css`.
- **A file under `src/features` exports one thing, named for the file:**
  `project-card.tsx` exports `ProjectCard`. A helper only it uses stays unexported; one
  another file needs gets its own file. Exceptions: shadcn-style parts prefixed with the
  file's name (`HomeSection`, `HomeSectionTitle`), and a constant or query options the
  export is built on, when its route needs them too.
- **A piece used a second time moves to `src/components`.**
- A form's state is TanStack Form's (`@tanstack/react-form`).

## Data and routes

- **A route and its component read a query through one query-options call,** the SDK's
  or a feature's wrapper that fixes its parameters, so both use the same query key and
  the component reads what the route loaded.
- **`beforeLoad` awaits `ensureQueryData` for what the page cannot render without,** and
  holds any redirect that depends on data. `loader` starts the rest with
  `void queryClient.prefetchQuery(...)`.
- **A write invalidates what it changed where it lands** (`onSuccess`, a poll that sees
  a run settle) with `invalidatePath(queryClient, "/projects")` from
  `@/lib/query-client`, or the SDK's `get…QueryKey`. No per-resource invalidation files.
- **An API 404 is `isApiNotFound` from `@/lib/errors`:**
  `if (isApiNotFound(error)) throw notFound(); throw error;`. The router's `isNotFound`
  tests its own not-found. `_shell`'s one `notFoundComponent` draws it, and an
  unmatched URL reaches it through `_shell/$`.
- A route file is wiring; its components come from `src/features`. Every page sits
  under the pathless `_shell.tsx`, in `src/routes/_shell/`.
- **A URL has one segment per tab:** `/projects/$project/networks/$name` is Overview,
  then `map`, `components[/$type]`, `visualisation`, `versions` (History), `solve`. An
  earlier version is `versions/$version/<tab>` with its `version_id`. Names are unique
  only within a project, so no URL names a network without it.
- **`VITE_BASE_PATH` is Vite's `base`,** read back as `import.meta.env.BASE_URL` and
  stripped before a route sees `location`. A test of a URL under it reads
  `router.history.location`; `router.state.location` never carries it.

## UI

- Add components with `pnpm dlx shadcn@latest add <component>`; they land flat in
  `src/ui/`. One composed from them goes flat in `src/components/`.
- **The first epic to need a shadcn primitive adds it, restyled to the tokens, as a PR
  to `main` with nothing else in it.** Another epic waits for that PR or merges it in,
  and never adds its own copy.
- **`src/styles.css` stays lean:** shadcn's variables, plus a token only for a themed
  value or one used across features. A one-off takes the nearest Tailwind step
  (`text-xl`, `top-23.5`), and an arbitrary value only when none fits. Corners step
  off `--radius`.
- **A button takes the nearest of our four sizes, not the design's pixel height:** 24px
  is `xs`, 26–28px `sm`, 30–32px `default`, 36–40px `lg`. Add no size variant.
- **Content that scrolls inside a container goes in `ScrollArea`** from
  `@/ui/scroll-area`. A strip that hides its scrollbar takes `scroll-fade-x` or `-y`.
  Never put a fade on an element with a shadow: its mask clips it.
- An icon's hover animation goes in `src/ui/icons.css`, under
  `prefers-reduced-motion: no-preference`.
- **`DataGrid<TRow>` in `src/components/data-grid/` wraps AG Grid,** ported from
  `frontend/` with its names, and is the one nested directory in `src/components`. Its
  modules are registered once by `registerGridModules()`; add a module to `edition.ts`
  and its text to `locale-text.ts`.

## Text

The spec is `docs/specs/2026-11-06-frontend-next-i18n-design.md`.

- **Every user-facing string goes through Lingui:** `` t`Run solve` `` from `useLingui()`
  in `@lingui/react/macro`; `plural` for a count. `<Trans>` only where the message holds
  markup, behind a `biome-ignore` for `noJsxLiterals`.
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

- `make -C frontend-next install`, then `dev` (:5173), `lint`, `typecheck`, `test`,
  `build` or `check`. `vite dev` and `vite build` regenerate the route tree; `make routes`
  when neither has run.
- **The TanStack devtools are opt-in:** `VITE_TANSTACK_DEVTOOLS=true` in `.env.local`.
  Never `@tanstack/devtools-vite`: its dev server takes unauthenticated install commands.
- The pre-commit hook runs `biome check --write` through `pnpm exec`: `pnpm install` first.
- Node is `engines.node` (`>=24`) here and `lts/*` in CI.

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
