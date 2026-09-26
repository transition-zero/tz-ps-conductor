# Frontend

A React SPA for Composer. Static build output, meant to reach the browser from the
same origin as the API — in dev through Vite's proxy; serving the built assets from
the API itself is not wired up yet. No authentication, no tenancy, no user concept.

See the root `CLAUDE.md` for what spans both subprojects — CI layout, pre-commit,
secrets, specs, comments.

## Stack

- React 19 + Vite, static SPA. pnpm.
- TanStack Router (file-based, `autoCodeSplitting`), TanStack Query v5, TanStack Form
- Tailwind v4, CSS-first. There is no `tailwind.config`.
- Components from the shadcn CLI, `style: "base-nova"` -> Base UI. Never Radix.
- Phosphor icons. Grids are ag-grid community behind `src/lib/data-grid`. shadcn
  `chart` (Recharts) for charts. Sonner for toasts, next-themes for the `dark` class.
- Plain `fetch` API. No `axios`, no `ky`, no wrapper around it outside `src/sdk/client.ts`.
- Orval for the API client. Biome for lint and format. Vitest + Testing Library + MSW.

**Router-only, not TanStack Start.** Add-ons that assume Start — deployment adapters,
server functions, `db`, auth — do not apply. Adopting Start later is a deliberate
change, not a drop-in.

## Setting things up

Configure every tool as close to its official quick start as possible. No custom wrappers,
no tuned defaults, no global error handlers, no clever abstractions, unless something
concrete demands it. `new QueryClient()` beats a configured singleton.

Four things did demand it, and are not up for casual removal: `src/sdk/client.ts`,
`src/sdk/bundle-spec.ts`, `src/test/render.tsx`, and `src/lib/data-grid`. Each says
why below.
`render.tsx` holds `renderWithQuery` and `renderWithRouter`; changing either is a
decision, not a fix.

**Add a package only when the platform or an existing dependency cannot do the job in
a few lines.** Before `pnpm add`, check the browser and JavaScript built-ins (`Intl`,
`URL`, `fetch`, `structuredClone`, `crypto.randomUUID`), then what is already installed.
A helper of under about twenty lines beats a dependency: formatting `d MMM yyyy` is a
month list, not `date-fns`. When a package is warranted, say in the PR why the
alternatives fall short, pin it exactly, and hold the `latest`-pinned packages at their
locked versions during the add so the lockfile changes only by it.

## Commands

`package.json` states the Node range, `>=22.18 <23 || >=23.6`, twice and on purpose:
`engines.node` is the field every tool and reader knows, and `devEngines.runtime` is the
one pnpm 12 enforces — with `onFail: "error"` it refuses to install or run a script on a
Node outside it, where `engines` alone is ignored for the project itself. The range is
where `node scripts/check-boundaries.ts` runs without a type-stripping flag: Node turned
stripping on by default in 22.18 and again in 23.6, so 23.0 to 23.5 are out. Keep the
two ranges identical. There is no `packageManager` pin: pnpm 12 answers one by writing
its own binaries into the lockfile as a second YAML document, on every run.

`Makefile` wraps the pnpm scripts and mirrors the backend's target names — `make check`
is lint + typecheck + test + build, and lint is Biome plus the boundary check. Run either, from `frontend/`:

```
pnpm dev              # dev server on :3000
pnpm build            # production build to dist/
pnpm test             # vitest, once
pnpm test:watch       # vitest, watching
pnpm test:coverage    # vitest with v8 coverage
pnpm typecheck        # tsc --noEmit
pnpm check:boundaries # layer rules, src/sdk allowlist, src/ui layout, known traps
pnpm check            # biome: lint + format + import order + banned packages
pnpm exec biome check --write   # apply the fixable ones
pnpm generate-api     # regenerate src/sdk/generated from contracts/openapi
pnpm generate-routes  # regenerate routeTree.gen.ts by hand
```

`vite dev` and `vite build` regenerate the route tree themselves, so
`generate-routes` is only for when neither has run. `generate-api` has no such hook.

`make dev` at the repo root runs this dev server and the API together.

## Layout

    src/
      ui/          components/ (flat, CLI-generated), lib/utils.ts, styles.css
      sdk/         client.ts, bundle-spec.ts, spec.ts + generated/
      features/    screens, domain logic, composition
      routes/      file-based routes; routing and wiring only
      lib/         shared app utilities
      test/        test helpers: render, MSW server, setup
    main.tsx, router.tsx, routeTree.gen.ts   app wiring, directly in src/

## Layer rules

    routes -> features -> { ui, sdk }

| Layer          | May import                                   |
| -------------- | -------------------------------------------- |
| `src/ui`       | only `src/ui`                                |
| `src/sdk`      | only `src/sdk`                               |
| `src/lib`      | `src/lib`, `src/ui`, `src/sdk`               |
| `src/features` | `src/features`, `src/lib`, `src/ui`, `src/sdk` |
| `src/routes`   | anything but `src/test`                      |
| `src/*.ts(x)`  | anything but `src/features` and `src/test`   |
| `src/test`     | anything                                     |

- `src/ui` has no data fetching, no domain types, no SDK: no `@tanstack/react-query`,
  no `fetch`, no `XMLHttpRequest`.
- Nothing imports `src/features` except `src/routes` (and tests).
- Only a test file (`*.test.ts(x)`) or `src/test` itself imports `src/test`. A test
  file otherwise obeys its own layer's row: a `src/ui` test may not mock `src/sdk`.
- `src/ui` and `src/sdk` may not import anything outside themselves, including files
  outside `src/`. They are packages in waiting; keep them extractable by `git mv`.
- A new directory under `src/` is not a layer until it is added to
  `scripts/check-boundaries.ts`. Until then the check fails on every file in it.
- Generated files are members of their layer: `src/sdk/generated/**` is `src/sdk`,
  `routeTree.gen.ts` is app wiring.
- `ag-grid-*` and `ag-charts-*` are imported only under `src/lib/data-grid/`, tests
  and stylesheets included. Everything else imports `DataGrid` and its types from there, and tests
  import `gridTestId` from `#/lib/data-grid/testing`.

**`pnpm check:boundaries` enforces these**, as part of `make lint` — so of the root
`make lint` and `make check`, and of the required `lint.yml` job. It reads `import`, `import type`, `export … from`, `import()` (value
and type), `require()`, `import.meta.glob` and `vi.mock`-family paths, resolving relative paths and the
`#/` and `@/` aliases from `tsconfig.json`, and a stylesheet's `@import`s for the grid
rule. Its own tests, in
`scripts/check-boundaries.test.ts`, build a tree per rule and show it failing. Change a
rule there and in this table together.

## The SDK

Generated by Orval from `../contracts/openapi/core-api.yaml` into `src/sdk/generated`,
`mode: "tags-split"` — one module per tag, plus `.msw.ts` handlers and `.faker.ts`
factories. The output is committed, and `frontend.yml` regenerates it and fails on a
diff — so the generator's output and the committed tree must stay byte-identical.
That is why the whitespace fixers in `.pre-commit-config.yaml` skip this directory:
stripping the trailing blank lines orval emits would fail the drift check.

- Never hand-edit `src/sdk/generated/**` or `routeTree.gen.ts`. `frontend.yml`
  regenerates both and fails on a diff. To change the client, change the contract.
- **Never hand-write a request, or restate a type the contract already describes.**
  Add the endpoint to `contracts/openapi/`, run `pnpm generate-api`, use the hook.
- **The hand-written files in `src/sdk` are `client.ts`, `bundle-spec.ts` and `spec.ts`**,
  plus their tests. `check:boundaries` fails on any other file outside
  `src/sdk/generated/`. Adding one is a decision, not a fix: `src/sdk` is meant to stay
  generated.
- `client.ts` is the only hand-written file in `src/sdk` that ships at runtime. It
  exports `customFetch`, the Orval mutator every generated call goes through, so it is
  the one place base URL, headers and error shape are decided. A non-2xx response
  throws `ApiError`; the `ErrorType` alias beside it is the name Orval reads to make
  the generated hooks declare that rather than the response body.
- **Calls are same-origin; the dev server proxies them.** `vite.config.ts` derives the
  proxy prefixes from the contract's path roots via `apiPathRoots` in `spec.ts`.
  Hardcoding that list back in reintroduces a drift that reads as a 404 in dev and
  nowhere else.
- **The app's pages share the API's path prefixes** (`/projects/...`), so the dev
  proxy hands a request that accepts `text/html` to the app (`bypass` in
  `vite.config.ts`). Drop that and a refresh on any project page reaches the API.
- **Orval generates suspense builders** (`override.query.useSuspenseQuery`). Use
  `getXSuspenseQueryOptions` with `useSuspenseQuery` and `ensureQueryData`: the plain
  `getXQueryOptions` admit `skipToken` and do not type-check against
  `useSuspenseQuery`. Both share `getXQueryKey`.
- **`bundle-spec.ts` exists because Orval's external-`$ref` support is broken for this
  contract** — it rewrites `components.gen.yaml`'s root-level `#/Foo` refs to a doubled
  `#/x-ext/<hash>/x-ext/<hash>/Foo` that then fails validation. Deleting the pre-bundle
  step breaks `generate-api`.

## Data loading

Route loaders prefetch; components read from the cache. This is the convention
Scenario Builder's frontend follows on every route, and its rule comes with it:
don't wrap queries in helper hooks.

- A loader calls `context.queryClient.ensureQueryData(getXSuspenseQueryOptions(...))`
  for what the page cannot render without, and
  `void context.queryClient.prefetchQuery(...)` for what it can.
- The component calls `useSuspenseQuery(getXSuspenseQueryOptions(...))` with the same
  arguments and gets a cache hit. A secondary read that must not suspend the page
  uses `useQuery(getXQueryOptions(...))`.
- Never write a hook around a generated builder. A plain function that returns
  query options is fine.
- Mutations use the generated hooks and, on success, invalidate by the generated
  key: `queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() })`.
  The explorer and the pages read the same queries, so one invalidation refreshes
  both.
- A loader turns a 404 into `notFound()`, and the route's `notFoundComponent`
  renders it.
- Every page route under `_shell` sets `pendingComponent`, `errorComponent` and
  `notFoundComponent` from `src/features/shell`. TanStack Router renders a route's
  error or not-found component in place of that route's own component, so set on
  the layout route alone they would replace the rail and header. The splat route
  `_shell/$` only ever throws `notFound()`, so it sets only `notFoundComponent`.
- `_shell` itself sets no `pendingComponent`. Measured on a first load, the router
  showed the layout route's pending component until the page's loader had settled as
  well, so on `_shell` it hid the rail and header for the whole load.
- A form's refusal goes through `mapProblem` in
  `src/features/projects/problem.ts`: to the field its `location` names, else to the
  field its slug from `type` concerns, else to the top of the form. A mutation with
  no form, such as an edit in place or a confirmed delete, toasts the problem
  document's `detail` from `readProblem`.
- Server refusals live in component state beside the TanStack Form, not in its error
  map, and a field's refusal clears when that field is edited.
- A form dialog stays open while it submits: Cancel is disabled and the dialog ignores
  Escape, outside clicks and its close button until the submission settles, including
  the invalidation after it. Otherwise a request finishing after a cancel closes a
  reopened dialog and navigates anyway.

## UI

- Add components with `pnpm dlx shadcn@latest add <component>`. Hand-write one only
  when the registry has no equivalent and the piece is domain-free; it goes flat
  beside the CLI output in `src/ui/components/`. A hand-written file opens with a
  comment saying so, and a CLI file carrying a hand edit opens with a comment naming
  the edit, because `--overwrite` silently discards it.
- `style: "base-nova"` in `components.json` -> Base UI, Phosphor icons. **Never Radix,
  never Lucide.** Biome's `noRestrictedImports` in `biome.json` bans `@radix-ui/*`,
  `radix-ui`, `lucide-react`, `lucide`, `axios`, `ky` and `@tanstack/react-start`
  everywhere Biome lints. That list is the one place the bans live.
- The ban is on imports, not on the lockfile: `cmdk` depends on
  `@radix-ui/react-dialog`, so Radix packages in `pnpm-lock.yaml` are expected.
- Flat directory. Not atomic design. `src/ui` holds `styles.css` and the CLI's alias
  directories, `components/`, `hooks/` and `lib/`, each flat. `check:boundaries` fails on
  a nested directory or a file anywhere else in `src/ui`.
- Five CLI files (`breadcrumb`, `field`, `input-group`, `label`, `sidebar`) trip
  Biome's recommended rules; the `overrides` entry in `biome.json` turns those rules
  off for those files only. A newly added component that trips a rule joins that
  list; its bans still apply. `scroll-area` arrives with an unused React import that
  `tsc` refuses; delete it.
- No domain types in `src/ui`. If a component needs to know about a `Network`, a `Run`
  or a `Component`, it belongs in `src/features`. The check enforces this through the
  import ban on `src/sdk`; it does not police identifiers by name.

## Copy

- Sentence case for buttons, headings, menu items and dialog titles: "New project",
  "Delete project", "Go to Projects" (Projects is the page's name).
- British spelling.
- Dates as `d MMM yyyy` ("26 Sep 2026"), through `formatDate` in
  `src/lib/format-date.ts`. `Intl`'s `en-GB` short month is "Sept", so do not swap it in.
- Toasts are one short sentence with a full stop: "Created Iberia 2035.",
  "Deleted Sandbox.".
- The reserved project is `_unassigned` on the wire and `<No Project>` on screen.
  Never show the token. `projectLabel` in `src/features/projects/reserved-project.ts`
  is the one place it is translated, and the API sends no flag, so
  `isReservedProject` is the one place it is recognised.

## Devtools

The TanStack devtools are not rendered. The packages stay installed, so enabling them
locally is a paste into `src/main.tsx`, beside `<RouterProvider>`, and never committed:

```tsx
import { TanStackDevtools } from "@tanstack/react-devtools";
import { ReactQueryDevtoolsPanel } from "@tanstack/react-query-devtools";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";

<TanStackDevtools
	config={{ position: "bottom-right" }}
	plugins={[
		{ name: "TanStack Router", render: <TanStackRouterDevtoolsPanel router={router} /> },
		{ name: "TanStack Query", render: <ReactQueryDevtoolsPanel /> },
	]}
/>
```

`main.tsx`, not `__root.tsx`: rendered inside the route tree they throw on unmount
under jsdom, which fails every `renderWithRouter` test.

## Testing

- Vitest + Testing Library + the generated MSW handlers and faker factories.
- Tests sit next to the code they cover, as `*.test.tsx`.
- **Render through `renderWithQuery` or `renderWithRouter` from `src/test/render.tsx`**,
  not Testing Library's bare `render`. Both supply a per-test `QueryClient` with
  retries off, so a test fails on an error response instead of stalling behind
  retries. `renderWithRouter({ initialLocation })` renders the app's own route tree,
  loaders and layout included; use it for anything a route renders.
- A test router comes from the app's `getRouter` with a memory history, never from
  its own `createRouter` call, so the router options tests run under cannot drift
  from the app's.
- `src/test/setup.ts` shims what jsdom lacks (`matchMedia`, `ResizeObserver`,
  `scrollIntoView`, `getAnimations`, `scrollTo`) and clears `localStorage`, the
  root's classes and Sonner's toasts after each test.
- `src/test/server.ts` composes the generated per-tag handlers; override one endpoint
  for a single test with `server.use(...)`.
- Build bodies with `src/test/fixtures.ts` (`project`, `projectPage`, `network`,
  `networkPage`) and pass them to the generated handlers:
  `server.use(getListProjectsMockHandler(projectPage([...])))`. Never assert on names
  or `total` from a faker body: they are random, so `_unassigned` never appears in
  them and a listing's `total` is unrelated to its items.
- Answer a refusal with `problemResponse(status, slug, detail)` from
  `src/test/problem.ts` in a hand-written `server.use(http.x(...))`; the generated
  handlers only answer success.
- Open a menu inside the shell with `openMenu(trigger)` from `src/test/menu.ts`, not
  `userEvent.click`. jsdom measures every element as zero, so every pointer lands on
  the shell's resize handle, which calls `preventDefault` on the `pointerdown` a
  Base UI menu opens on. Popovers and dialogs open on click and are unaffected.
- Keep the reserved-project default listing in `src/test/server.ts` ahead of the
  generated handlers: the explorer reads pages until `total`, and the generated
  `total` is a random integer, so without it every test that renders the shell hangs.
- MSW is set to `onUnhandledRequest: "error"` in `src/test/setup.ts` — a test hitting an
  unmocked endpoint is a missing handler, not a warning. `check:boundaries` fails if
  that setting changes.
- The generated mocks mean the whole UI can be built and tested with no backend running.
  Use that.

## Conventions

- **Formatting is Biome's, not yours**: tabs, double quotes, sorted imports. Run
  `biome check --write` rather than hand-formatting.
- **`biome.json`'s `$schema` version must match the installed `@biomejs/biome`**, or
  `check` fails to deserialize the config. Bump both together.
- **No `.gitignore` here.** The repo keeps one at the root; add frontend entries to its
  `## Frontend` section. That file's Python block ignores `lib/` at any depth, so a new
  `lib/` directory under `src/` needs the negation extending or it silently never
  commits.
- Biome's `files.includes` excludes `src/routeTree.gen.ts`, `src/sdk/generated/` and
  `src/ui/styles.css`. Moving any of them means moving its exclusion too.
- `scripts/` holds repo tooling run by Node directly, with no build step, so its
  TypeScript must be erasable: no `enum`, no `namespace`, no parameter properties.

## Known traps

`check:boundaries` fails on either of these.

- Recharts 3.8 expects the app to provide `react-is` package. Add it explicitly and match the installed React version.
- `src/ui/styles.css` imports `shadcn/tailwind.css`. Several generated components use
  utilities defined there. Do not remove that import.

## Pre-commit

The root `.pre-commit-config.yaml` runs `biome check --write` on a staged change under
`frontend/`. It rewrites files, so a commit that trips it aborts and the fixes need
re-staging. It needs `pnpm install` to have been run — `pnpm exec` resolves Biome from
`node_modules`, which is what keeps the version pinned in `package.json` alone.

`check:boundaries` is not a pre-commit hook: `make -C backend lint` runs every hook but
the ones it lists in `SKIP`, so a second Node hook would have to be added there too.
It runs from `make lint` instead, which every route to CI already goes through.

## CI

Two workflows cover this side. `lint.yml` runs the root `make lint`, which runs the
repo-wide pre-commit hooks (Biome's skipped) and then `make -C frontend lint`, which runs
Biome and `check:boundaries`; it has no path filter, so it is the check that can be
required. `frontend.yml` runs the SDK drift check, `typecheck`, `test`, `build`, and then
fails if the build changed `routeTree.gen.ts`, filtered on `frontend/**` and
`contracts/**`.

`build` is a gate in its own right, locally and in CI: an import can resolve for
`tsc` and vitest and still fail the bundler, which is how a moved stylesheet once
broke the build with everything else green.

## Grids

`src/lib/data-grid` is the only place ag-grid is imported (`grid-import` in
`check:boundaries`). Call sites use `DataGrid<TRow>` with `DataGridColumn<TRow>[]`, a
`rowId`, and the rows straight from a query. Do not move it into `src/ui`.

- Columns take edition-neutral options: `filter: "set"`, `groupBy`, `numeric`. The
  wrapper translates them for the edition it has; community maps a set filter to a
  text filter and drops grouping. Never pass an enterprise option through.
- Cell renderers type their props as `DataGridCellProps<TRow>`; `data` is optional.
- `columns` must be a module constant or memoised: a new array re-applies the
  column definitions.
- The theme is `themeQuartz` with every colour a token through `var()`, so light and
  dark follow `styles.css`.
- **The fork seam is `edition.ts`.** Here it answers `"community"` with a selective
  set of community modules. A licensed fork adds `ag-grid-enterprise` to
  `package.json` and replaces that one file with one that sets the key, imports the
  enterprise modules lazily and answers `"enterprise"`. The wrapper imports nothing
  from `src/sdk`, so a one-file fork takes its key from a build-time `import.meta.env`
  value; a key the API serves at runtime also changes `register.ts` or `main.tsx`.
  Call sites and the theme do not change. `registerGridModules()` is awaited in
  `main.tsx` before the first render, because a grid reads its modules once, at
  creation.
- Add a module to `edition.ts` when a wrapper option needs it; the dev validations
  fail the tests otherwise.
- Tests: `src/test/setup.ts` calls `configureGridForTests()`, which suppresses row
  virtualisation, parents popups on `document.body` (jsdom gives the unstyled grid no
  offset parent) and makes ag-grid's dev validations throw, so an option whose module
  is missing fails the run. The tests are edition-aware rather than unchanged by a
  fork: shared fixtures carry no edition-specific option, and a test of one asserts
  per `gridEdition()`. Keep grid fixtures to ten rows or fewer (a jsdom grid of 200
  rows takes minutes) and assert through `gridTestId` from
  `#/lib/data-grid/testing`.

## Pull requests

- A PR that changes what the app looks like embeds screenshots of the affected screens
  in its description, light and dark where the theme matters: the built app under
  `vite preview` against a stub API, 1440x860. The images live on the `pr-assets`
  branch under `pr-<number>/` and are linked as
  `https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/pr-<number>/<file>.png?raw=true`,
  since the repository is private. Retake them when a change alters a screen.

## Style

- Comments: default to none. Add one only where a reader would otherwise break the code
  or lose time.
- This repository is public. No internal links, no private repository names, no
  colleagues' names in code or comments.
