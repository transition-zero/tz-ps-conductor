# Frontend next

The redesign of Composer's React SPA, built beside `frontend/` until it replaces it. It
is for local development and CI only: the desktop app, the image, the wheel and the
release workflows build from `frontend/`. The two trees share only `frontend-sdk/`, the
API SDK both depend on; its `CLAUDE.md` holds its rules.

The root `CLAUDE.md` holds what spans the subprojects: pre-commit, secrets, specs,
comments and docstrings. `.github/CLAUDE.md` holds the rules every workflow follows.

## Design and code

**"The design" is the redesign's high-fidelity prototype,** an app our design team built
in place of static screens. Each epic names where it runs and the files that draw its
screens; its numbered decision comments (`D651: …`) carry the design team's reasoning.

**This tree looks and behaves exactly as the design renders in the browser, and is built
as `frontend/` is built.** Port neither: the design's code has no architecture, and
`frontend/`'s screens are the old look.

- **The design decides what the user sees and does:** layout, spacing, type, colour,
  motion, copy, the control each choice uses, and how a flow moves. Read its source as a
  spec for exact values, then rebuild with this tree's primitives, tokens, Lingui and
  layers.
- **The design is the default in its `src/lib/style-lab.ts`.** Some screens have
  alternatives behind switches there; an option marked archived or "Was:", and a
  component's fallback branch, are not the design.
- **`frontend/` decides how the code is built and what a feature can do:** routes, state,
  data fetching, forms, validation, errors, tests, and every option and state the API
  offers.
- **An undesigned state is one `frontend/` or the API has and the design does not draw:**
  loading, empty, an error, a refusal, an option. Expect them on every screen. Before
  building a screen, list its undesigned states, draw each in the design's own patterns
  (its dialogs, rows and fields), and record each as a decision in the PR. The epic's
  Design changes name most of them.

## Setting things up

**Router-only, not TanStack Start.** Add-ons that assume Start (deployment adapters,
server functions, `db`, auth) do not apply, and adopting Start is a deliberate change.

Configure every tool as close to its official quick start as possible: no custom
wrappers, tuned defaults, global error handlers or clever abstractions unless something
concrete demands it.

**A form's state is TanStack Form's** (`@tanstack/react-form`), as in `frontend/`.

## Dependencies

- Add a package only when the platform or an existing dependency cannot do the job in a
  few lines. When one is warranted, say in the PR why the alternatives fall short.
- **Ranges are carets capped at the major, never `latest`;** the lockfile pins. Dependabot
  does not watch this tree, so it is upgraded by hand.
- Node is `engines.node` (`>=24`) here and `lts/*` in CI. There is no `.nvmrc`.

## Commands

- `make -C frontend-next install`, then `dev` (:5173), `lint`, `typecheck`, `test`,
  `build`, or `check` for all four and the build.
- `make extract` updates the catalogues after a string changes; `lint` fails while they
  are stale.
- `vite dev` and `vite build` regenerate the route tree; `make routes` is for when
  neither has run.
- **The TanStack devtools are opt-in:** `VITE_TANSTACK_DEVTOOLS=true` in `.env.local`
  shows them in `dev`, so a fork's `dev` shows none, and no build carries them. No
  `@tanstack/devtools-vite`: its dev server takes unauthenticated install commands on a
  local port.

## Layer rules

    routes -> features -> { components -> ui, sdk }

The SDK is the `@tz-ps-composer/sdk` package, not a directory under `src/`.

| Layer            | May import                                                                  |
| ---------------- | --------------------------------------------------------------------------- |
| `src/ui`         | `src/ui`, `src/hooks`, `src/lib/utils.ts`                                   |
| `src/components` | `src/components`, `src/ui`, `src/hooks`, `src/lib/utils.ts`                 |
| `src/hooks`      | `src/hooks`, `src/lib/utils.ts`                                             |
| `src/lib`        | `src/lib`, `src/ui`, `src/components`, `src/hooks`, the SDK                 |
| `src/features`   | `src/features`, `src/lib`, `src/ui`, `src/components`, `src/hooks`, the SDK |
| `src/routes`     | anything but `src/test`                                                     |
| `src/*.ts(x)`    | anything but `src/features` and `src/test`                                  |
| `src/test`       | anything                                                                    |

`src/lib/utils.ts` imports nothing from `src/`, since `src/ui` imports it. `biome.json`
holds each restricted row, and `src/lib/utils.ts`, as one `noRestrictedImports` override;
the `src/ui`, `src/components` and `src/hooks` ones ban `@tz-ps-composer/sdk`.
Change a row there and in this table together.

- **Biome bans no package that isn't installed here.** When a package is added that must
  not be used somewhere, its ban comes with it.
- **An override replaces the top-level `noRestrictedImports` list rather than adding to
  it,** so a global ban goes in the top level and every override.
- **Only tests import the SDK's `*.msw` and `*.faker` files, `msw` and `@faker-js/faker`.**
  The last overrides in `biome.json` repeat the top-level list and each layer's list with
  that ban, for every file but `*.test.ts(x)` and `src/test/**`. A new layer override, and
  a new global ban, needs its twin there, and in the `src/ui/icons.tsx` override, which
  repeats the `src/ui` list without the `lucide-react` ban.
- **The overrides see only `@/` paths, and the SDK's package name.** Cross a layer
  through `@/`; a relative import that climbs into another layer is not caught.
- Only a test file or `src/test` imports `src/test`. A test file otherwise obeys its
  own layer's row: a `src/ui` test may not mock the SDK.
- `src/ui` imports nothing outside `src/`. It is a package in waiting; keep it
  extractable by `git mv` with `src/hooks`, `src/lib/utils.ts` and `src/styles.css`.
- `src/ui`, `src/components` and `src/hooks` hold no data fetching and no domain types. A
  component that knows about a `Network`, a `Run` or a `Component` belongs in
  `src/features`.
- A new directory under `src/` is not a layer until it has a row here and, if it is
  restricted, an override.
- `src/test/setup.ts` keeps `server.listen({ onUnhandledFrame: "error" })`, and
  `src/styles.css` keeps `@import "shadcn/tailwind.css"`; generated components use its
  utilities.

## Routes

- **A route and its component read a query through one query-options call,** the SDK's
  own or a feature's wrapper that fixes its parameters. If the options differ, the cache
  keys differ, and the component fetches again what the route already waited for.
- **A write invalidates what it changed inline, where it lands** (a mutation's
  `onSuccess`, a poll that sees a run settle), with `invalidatePath(queryClient, "/projects")`
  from `@/lib/query-client`, or the SDK's `get…QueryKey` for one exact query. No
  per-resource invalidation files.
- **A missing resource maps to the shell's not-found with `isApiNotFound` from
  `@/lib/errors`:** `if (isApiNotFound(error)) throw notFound(); throw error;`. The
  router's `isNotFound` tests for its own not-found, not an API 404.
- Otherwise a route file is wiring: its components come from `src/features`.
- **`_shell.tsx` is the pathless layout every page sits under.** A new page goes in
  `src/routes/_shell/`.
- The root route holds the app-wide providers. No devtools in `__root.tsx`: inside the
  route tree they throw on unmount under jsdom.
- **A URL is Composer's, one segment per tab:** `/projects/$project/networks/$name` is
  Overview, then `map`, `components` and `components/$type`, `visualisation`, `versions`
  (History) and `solve`. An earlier version is `versions/$version/<tab>`, where
  `$version` is its `version_id`, and mounts the same tab components. Network names are
  unique only within a project, so no URL names a network without its project.
- **`VITE_BASE_PATH` is Vite's `base`, which the router reads back as
  `import.meta.env.BASE_URL`** and strips before a route sees `location`; a build for a
  project site sets it to `/tz-ps-composer/`, and `VITE_API_BASE_URL` then names the
  API's origin plus `/api`. A test of a URL under the base reads
  `router.history.location`, not `router.state.location`, which never carries it.
- **A not-found shows inside the shell.** A route throws `notFound()` and `_shell`'s
  one `notFoundComponent` draws it; an unmatched URL reaches it through `_shell/$`.

## UI

- Add components with `pnpm dlx shadcn@latest add <component>`; they land flat in
  `src/ui/`. The CLI writes `import { cn } from "cn"`; point it at `@/lib/utils`, which
  knows the tokens. A component built from them goes flat in `src/components/`. Flat
  directories, not atomic design.
- **`src/styles.css` stays lean: shadcn's variables, plus a token only for what they and
  Tailwind's scale cannot say:** a themed value, or one used across features. A one-off
  size, offset or effect takes the nearest step of Tailwind's scale (`text-xl`,
  `top-23.5`), and an arbitrary value (`text-[1.625rem]`) only when no step fits. The
  radius scale steps off `--radius` (`0.625rem`, shadcn's default), so a corner takes the
  nearest step. Outside `src/ui` a colour still names a token: Biome's
  `noTailwindRawColors` rejects a raw one.
- **Content that scrolls inside a container goes in `ScrollArea` from `@/ui/scroll-area`,**
  not a bare `overflow-*-auto`, with `orientation="horizontal"` for a sideways one. Its
  viewport draws the same thin scrollbar on Windows as on macOS, and fades each edge along
  its orientation that hides content. A strip that hides its scrollbar,
  such as a row of tabs, takes `scroll-fade-x` or `scroll-fade-y` itself. A fade never
  goes on an element with a shadow: its mask clips the shadow.
- **A button takes the nearest of our four sizes, not the design's pixel height:** the
  design's 24px is `xs`, 26–28px `sm`, 30–32px `default`, 36–40px `lg` (40px), and the
  `icon-*` sizes follow the same steps. Add no size variant for a height the design uses.
- **A piece used a second time moves to `src/components`.**
- **A file under `src/features` exports one thing, named for the file:** `project-card.tsx`
  exports `ProjectCard`, and a hook's file is `use-<name>.ts`. A helper
  only that file uses stays in it, unexported; one another file needs gets its own file.
  Two exceptions: ShadCN-style parts that carry the file's name as a prefix
  (`HomeSection`, `HomeSectionTitle` in `home-section.tsx`), and a constant or the query
  options the export is built on, when its route needs them too.
- **Every icon comes from `@/ui/icons`,** the one file that imports `lucide-react`. A
  hover animation goes in `src/ui/icons.css` under `prefers-reduced-motion: no-preference`.

## Grids

`DataGrid<TRow>` in `src/components/data-grid/` is the AG Grid wrapper, ported from
`frontend/src/lib/data-grid/` and kept to its names, so the rest of that wrapper (cell
ranges, clipboard, editors, export, selection) is ported into it as a page needs it. It
is the exception to flat directories under `src/components`.

- **AG Grid's modules are registered once,** by `registerGridModules()` from `main.tsx`
  and `src/test/setup.ts`; no grid takes a `modules` prop. `edition.ts` lists them and is
  the seam a licensed build replaces. Add a module there when a wrapper option needs it,
  and its text to `locale-text.ts`.

## Text and formatting

Its spec is `docs/specs/2026-11-06-frontend-next-i18n-design.md`.

- **Every user-facing string goes through Lingui,** attributes included: `` t`Run solve` ``
  from `useLingui()` in `@lingui/react/macro`. `<Trans>` only where the message holds
  markup, and `plural` or `<Plural>` for a count, never a hand-rolled `s`.
  `src/ui` and `src/components` call Lingui themselves rather than taking labels as props.
- **The English text is the message's ID.** Write no keys. Editing the English makes a
  new message and orphans its translations. Add `context` only where a translator needs
  it, as "Run" the verb against the noun.
- **Numbers and dates go through `i18n.number()` and `i18n.date()`** from `useLingui()`,
  which use the active locale. Never pass a locale to `Intl` yourself, and keep no
  month-name arrays.
- **Logical CSS properties only:** `ms-`, `me-`, `ps-`, `pe-`, `start-`, `end-`, never
  `ml-`, `mr-`, `pl-`, `pr-`, `left-`, `right-`.
- **Text the backend writes, such as a problem's `detail`, is shown as received.** The
  backend localises it; do not rewrite or translate it here.

## Conventions

- **`biome.json`'s `$schema` version matches the installed `@biomejs/biome`,** or
  `check` fails to deserialize the config. Bump both together.
- `scripts/` is run by Node directly, with no build step, so its TypeScript must be
  erasable: no `enum`, no `namespace`, no parameter properties.
- The pre-commit hook runs `biome check --write` through `pnpm exec`, so it needs
  `pnpm install` first.

## Pull requests

**A PR that changes what the app looks like proves it matches the design before it
leaves draft.** For each state it changes, light and dark at 1440x900:

- a state the design draws: the design and this tree side by side, then every difference
  between them, each fixed or named as a Design change;
- an undesigned state: this tree beside the design screen whose pattern it borrows,
  captioned with its decision.

These stand in for Playwright screenshot baselines, which `frontend-next/e2e` does not
keep.

## Style

This repository will be public. No internal links, no private repository names, no
colleagues' names in code or comments.
