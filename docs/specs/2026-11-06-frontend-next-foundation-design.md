# E0: frontend-next foundation

The design of epic #1555.

Line numbers are at `origin/main` `625ad3c7`.

## Goal and scope

The Composer redesign (Ben's prototype is the source of truth for the UI) is built as a
brand-new frontend in `frontend-next/`, not in place in `frontend/`. E0 lays its
foundation: a bare app with `frontend/`'s architecture, its data and test plumbing ("the
chassis"), the design tokens and theme, and CI. E1 (shell), E2 (Home/Projects/Networks)
and E7 (Solve) branch from `main` once E0's last rung merges; E2 and E7 depend on E0 only,
not on E1.

`frontend/` stays as it is, the reference frontend for exercising backend features, with
its in-flight stacks (`@jdunkerley`'s measures, `@thomaschristopherking`'s workflow runs,
`@jed72`'s Sienna). Nothing is mirrored between the trees, and no PR or issue on
`frontend/` is touched. The desktop app, its nightly beta builds, the Dockerfile, the
wheel and the release workflows keep building from `frontend/` only. `frontend-next/` is
for local development and CI only.

E0 **ports no code** from `frontend/`.

### What this leaves to later

- Porting any domain code (`src/lib/*`, `features/*`, `frontend/src/ui`): each later epic
  ports what it needs, when it needs it.
- The flip that replaces `frontend/` with `frontend-next/`: #1556.
- The chart library, the route URL scheme, and every shadcn primitive but `button`,
  `tooltip` and `toast`.
- `@thomaschristopherking`'s workflow-runs UI, which stays in `frontend/`: it has no
  design, and it exists to test the backend.
- Visual baselines: each later epic's e2e rung adds its own at 1440×900.

### Owner actions (not a rung's work)

- Run `make -C frontend-next api` once, after the contract PRs now in flight (Jed, Thomas,
  James E/D) land, to catch the committed SDK up.

## Why this is not trivial

- **Two trees share one repo's wiring.** `frontend/` is named outside itself in the root
  `Makefile:3-52`, `Dockerfile:15-17,27`, `.dockerignore:24-25`, `.gitignore:303,313-321,357`,
  `.pre-commit-config.yaml:19,21,131-136`, `backend/Makefile:15`, `.github/dependabot.yml:48`,
  seven workflows and `backend/tests/test_release_workflow.py:196-244`. E0 widens only the
  dev and check paths (`install`/`dev`/`lint`/`test`/`check`, the hooks, `lint.yml`), and
  must leave every shipping path alone.
- **The root `.gitignore` swallows `lib/`.** The Python block's `lib/` (`.gitignore:19`)
  matches frontend source directories; `frontend/` survives only through
  `!frontend/src/**/lib/` (`:319-321`). Without a matching line, `frontend-next/src/lib/utils.ts`
  is silently not committed. The Playwright output lines (`:313-315`) need the same.
- **`backend/Makefile:15` skips the Node hooks.** `make -C backend lint` runs
  `SKIP=frontend-biome,desktop-biome … pre-commit run --all-files`, because those hooks
  shell out to `pnpm` and the target must work on a backend-only setup (comment at
  `backend/Makefile:11-13`). Both new hooks need pnpm, so both join that list, and the root
  `make lint` runs `frontend-next`'s own lint instead (`Makefile:22-25`).
- **`lint.yml` is the required check that runs the root `make lint`**
  (`lint.yml:66-83`). Once `make lint` reaches `frontend-next`, `lint.yml` needs Node and
  `frontend-next`'s dependencies, or every PR fails.
- **The boundary checker has hard invariants beyond the layer table.** It reads aliases
  only from tsconfig `paths` (`frontend/scripts/check-boundaries.ts:291-309`), so an
  import through an alias missing there resolves as a package and escapes every layer
  check (`:352-370`). It fails without `src/ui/styles.css` importing `shadcn/tailwind.css`
  (`:228-236`) and without `src/test/setup.ts` calling `server.listen({ onUnhandledFrame: "error" })`
  (`:238-245`). It rejects an unlisted top-level `src/` directory (`:115-121`), but a
  missing layer directory is fine (`walk`, `:663-671`), so an empty `features/` or `lib/`
  needs no placeholder. Its failure message names `frontend/CLAUDE.md` (`:707`).
- **The generator does not emit `frontend/`'s shape as-is.** `create-tsrouter-app`
  (0.54.61) is deprecated in favour of `@tanstack/cli create --router-only`, which it
  wraps. Its output matches `frontend/`'s layout (`src/routes`, `src/router.tsx`,
  `@tailwindcss/vite`, Biome), but it ships a `biome.json` `$schema` behind the Biome it
  installs (`frontend/CLAUDE.md` requires them to match), both `#/*` and `@/*` aliases plus
  a `package.json` `imports` field, devtools in `__root.tsx`, a `src/styles.css`, an
  example index route, a `README.md`, `.gitignore` and `.npmrc`, and a
  `pnpm-workspace.yaml` without `frontend/`'s `msw: false` and `minimumReleaseAge`.
- **Biome in a nested root is invisible to CodeRabbit.** `.coderabbit.yaml:17-20` already
  turns CodeRabbit's Biome off for that reason; `lint.yml` stays the Biome gate.
- **#1472's Tailwind rules are Biome's built-in nursery rules,** not plugins. They need the
  top-level `"tailwind": { "stylesheet": … }` key that points them at the token file, and
  #1472 lives under `frontend/src/ui-toolkit/` with checker changes E0 does not take.

## Decisions

All sixteen were decided by the owner on 6 Nov 2026.

### 1. Is E0 its own epic? — **Decided**

- **Option A: its own epic.** E1, E2 and E7 each branch from E0's merged foundation, and
  E2 and E7 need not wait on E1.
- **Option B: rung 1 of E1.** E2 and E7 would wait on E1's stack.

**Decision:** A.

### 2. Where does the new tree live, and what is it called? — **Decided**

- **Folder `frontend-next/`, package name `frontend`.** Nothing in the toolchain reads the
  folder name. It must sit one level below the repo root, beside `contracts/` and
  `backend/`: `orval.config.ts:6` reads `../contracts/openapi/core-api.yaml`, and
  `playwright.config.ts` starts the backend from `../backend`.

**Decision:** `frontend-next/`, package `frontend`.

### 3. How is the app generated, and what architecture does it keep? — **Decided**

- Create it with `create-tsrouter-app` with the options `frontend/.cta.json:1-19` records:
  file router, TypeScript, Tailwind, pnpm, router only, the Biome add-on. Then strip the
  examples listed under "Why this is not trivial".
- The same tools as `frontend/`: Vite, TanStack Router (file-based, `routeTree.gen.ts`)
  and Query, Orval, Biome, Vitest, Testing Library, MSW, faker, Playwright, Tailwind v4,
  shadcn on Base UI.
- The same layer table, `routes → features → {ui, sdk}` plus `lib`, enforced by a
  Biome plugin (decision 7), and the same route conventions: a route file is routing and wiring
  only, and its loader calls a feature.
- Consequence: the generator now prints a deprecation pointing at `@tanstack/cli create
  --router-only`, which it wraps; the output is the same.

**Decision:** as above.

### 4. How are dependency versions set? — **Decided**

- Latest stable on the day, as caret ranges capped at the major (`"^10.2.0"`), never
  `"latest"`. The committed `pnpm-lock.yaml` pins exact versions.
- `.github/dependabot.yml` is not edited, so Dependabot opens no version PRs for
  `frontend-next`; it is upgraded by hand.
- Alternative: a Dependabot entry beside `dependabot.yml:48`, which would double the
  update PRs until the flip.

**Decision:** as above.

### 5. Which Node? — **Decided**

- `package.json` `engines: { "node": ">=24" }`. No `.nvmrc`.
- `frontend-next`'s workflows use `actions/setup-node` with `node-version: lts/*`, so CI
  follows each new LTS with no PR. The pin rule constrains only `uses:`
  (`ci_scripts/check_action_pins.sh:26-39`), so the existing pin
  `actions/setup-node@949feb2… # v7.1.0` takes `lts/*`.
- `frontend/`, `desktop/` and every existing workflow stay on Node 22.
- Alternative: pin `node-version: 24`, which needs a PR per LTS.

**Decision:** as above.

### 6. Which import alias? — **Decided**

- `@/` only: tsconfig `"paths": { "@/*": ["./src/*"] }`, read by Vite
  (`resolve.tsconfigPaths`), Vitest and Playwright.
- No `package.json` `"imports"` field and no `#/` alias; the generator's are removed.
- `components.json` aliases: `@/components`, `@/ui`, `@/lib/utils`, `@/lib`, `@/hooks`.
- Copied files have `#/` rewritten to `@/`: the `src/test` files.
- The layer overrides match `@/` paths as written. Consequence: an import through any
  other alias escapes the layer rules, so none may remain.
- Alternative: keep `frontend/`'s two aliases (`frontend/tsconfig.json:8-9`,
  `frontend/package.json:15-17`).

**Decision:** `@/` only.

### 7. What is copied from `frontend/`? — **Decided**

- **The chassis only,** verbatim apart from the alias rewrite:
  - `orval.config.ts`: fetch client, `customFetch` mutator, React Query hooks, MSW handlers
    with faker.
  - `src/sdk/client.ts` and its test.
  - `src/test/server.ts`, `render.tsx`, `problem.ts` and `setup.ts`. In `setup.ts`, drop
    the draft-store, folder-import and series-store resets and the grid-module
    registration (`frontend/src/test/setup.ts:5-10,58,63,75-79`), because those modules do
    not exist. Keep `server.listen({ onUnhandledFrame: "error" })` (`:64`); nothing checks
    it. `render.tsx` imports the
    router, so it follows the new `src/router.tsx`.
  - `biome.json` (see decision 11).
  - The `Makefile` targets.
- **Not copied: `scripts/check-boundaries.ts`.** `biome.json` holds the layer rules
  instead: one `noRestrictedImports` override each for `src/ui`, `src/components`, `src/hooks`, `src/sdk`, `src/lib` and
  `src/features`, banning the `@/` paths of the layers they may not import, plus
  `@tanstack/react-query` and the `fetch` global in `src/ui`, `src/components` and `src/hooks`. An override replaces the
  top-level list, so a global ban would be repeated in each. Dropped with the script: relative
  imports across layers, the `src/test` rule, the `src/` layout, the `ag-grid`/`uplot`
  confinement, and the `react-is`, `styles.css` and MSW `setup.ts` checks.
- **Not copied:** `fixtures.ts`, `networks.ts`, `series.ts`, `explorer.ts`, `run-log.ts`,
  `canvas.ts`, `draft.ts`, `drop.ts`, `download.ts`, `indexed-db.ts`. Each epic writes or
  ports its own.

**Decision:** as above.

### 8. How is the generated SDK kept? — **Decided**

- `src/sdk/generated/` is committed, as in `frontend/`. `make -C frontend-next install`
  runs `orval`.
- A new pre-commit hook, `frontend-next-api`, runs `orval` in `frontend-next/` on any
  commit touching `^contracts/openapi/`, so the regenerated SDK lands in the same commit
  with no manual step. It is the repo's first generator hook.
- The generated-code excludes at `.pre-commit-config.yaml:19,21` gain
  `frontend-next/src/sdk/generated/` in their alternation.
- `frontend-next.yml` runs `orval` before typechecking and testing, with **no drift gate**,
  so the contract PRs in flight (Jed, Thomas, James E/D) merge untouched. After they land,
  the owner runs `make -C frontend-next api` once to catch up.
- `frontend/`'s manual `make -C frontend api` habit and its drift check
  (`frontend.yml:72-85`) are unchanged.
- Alternative: a drift gate like `frontend.yml`'s, which would fail every in-flight
  contract PR until each regenerated `frontend-next`.

**Decision:** as above.

### 9. What does the app show? — **Decided**

- The root route holds the providers: QueryClient, ThemeProvider, and the providers of
  shadcn's Base UI `tooltip` and `toast` primitives. No devtools in `__root.tsx`.
- Toasts are Base UI toast (`shadcn add toast` in the base style), not `sonner`; the
  redesign does not use `sonner`.
- An empty pathless `_shell.tsx` renders only `<Outlet />`. E1 fills it; E2 and E7 add
  their routes under it from day one.
- One index route reads `GET /api/capabilities` through the generated hook and shows
  "Composer" and the capabilities, with one Vitest + MSW test.
- No domain routes.
- Rung 1's root route holds only the providers that need no `src/ui`; rung 3 adds
  `tooltip` and `toast` and wires their providers, so no later epic edits `__root.tsx`.

**Decision:** as above.

### 10. How is shadcn set up? — **Decided**

- `components.json` with style `base-nova`, `iconLibrary: "lucide"`,
  `tailwind.css: "src/styles.css"`, and shadcn's default aliases, except `ui`, which is `@/ui`.
- E0 adds only `button`, `tooltip` and `toast`: `button` proves that the CLI, the
  aliases and Biome agree, and the other two hold the root route's providers
  (decision 9). The aliases put primitives flat in `src/ui/` and the components built from them flat in
  `src/components/`. `src/ui` may import `src/hooks` and `src/lib/utils.ts`, where the CLI's
  imports point, and nothing else of `src/lib`. `src/lib/utils.ts` exports a `cn` built with
  `createCn` from the tokens, and Biome bans importing the `cn` package elsewhere.
- The new `src/ui` is built from the CLI; nothing is copied from `frontend/src/ui`.

**Decision:** as above.

### 11. Where do the tokens and theme come from? — **Decided**

- **From PR #1472, by copy, in E0's last-but-one rung.** From branch
  `issue-1463-ui-toolkit-scaffold`, re-pathed from `frontend/src/ui-toolkit/` to
  `frontend-next/src/`:
  - `styles.css` (Figtree; light and `.dark` sets mapped to shadcn names; it already
    imports `shadcn/tailwind.css`, which generated components need);
  - `components/theme-toggle.tsx` and `components/theme.test.tsx`; the provider is
    shadcn's Vite one, with a listener for the OS theme;
  - Biome's nursery rules `noTailwindRawColors` and `noTailwindArbitraryValue` (not
    #1472's `noTailwindRestyledComponents`: a component's classes are ours to set), with the `"tailwind": { "stylesheet": "./src/styles.css" }`
    key, and `scripts/biome-lint.test.ts`.
- The rules apply with **no exemption list**, since the tree starts clean.
- Biome bans no package that isn't installed in `frontend-next`, so the Radix, Phosphor,
  Lucide, `axios`/`ky` and TanStack Start bans `frontend/` carries are not copied.
- Not taken: #1472's `check-boundaries.ts` changes (no checker here), its `ui-toolkit`
  folder and layer, its `@transitionzero/ui` alias, and Storybook.
- #1472 is closed unmerged once this rung merges.

**Decision:** as above. **Amended** by the owner on 6 Nov 2026: no ban on a package that is not installed.

### 12. How does local development run both trees? — **Decided**

- The root `make dev` (`Makefile:12-19`) runs three processes under its existing
  `trap 'kill 0'`: `make -C backend serve` (:8080), `make -C frontend dev` (:3000) and
  `make -C frontend-next dev` (:5173). Its comment names both frontend ports.
- `frontend-next`'s Vite config sets `server.port: 5173` (no `strictPort`) and proxies
  `/api` to `VITE_API_PROXY_TARGET ?? "http://localhost:8080"`, as
  `frontend/vite.config.ts:17-27` does.
- The root `install`, `lint`, `test` and `check` targets cover both trees.
- No `FRONTEND_DIR` variable; `bundle` and `e2e` are untouched.

**Decision:** as above.

### 13. What CI does `frontend-next` get? — **Decided**

- Every new action is pinned per `.github/CLAUDE.md` (`ci_scripts/check_action_pins.sh`).
- **New `.github/workflows/frontend-next.yml`**, paths `frontend-next/**`,
  `!frontend-next/**/*.md`, `contracts/**` and itself. Job `check`: install, `orval`,
  typecheck, test, build, and the `routeTree.gen.ts` drift check `frontend.yml:115-118`
  has. Working directory `frontend-next`, pnpm cache `frontend-next/pnpm-lock.yaml`, Node
  `lts/*`. It carries the draft guard and `ready_for_review`, as `.github/CLAUDE.md`
  requires of a new PR job.
- **`check` is not a required check,** as `frontend.yml`'s is not: `.github/CLAUDE.md`
  says a path-filtered job never is, since a PR that misses its filter would wait on it
  forever. The required `lint.yml` still gates `frontend-next`'s Biome, and with it
  the layer rules.
- **New `.github/workflows/frontend-next-e2e.yml`**, paths `frontend-next/**`,
  `backend/**` and itself, with their Markdown negated (the idea of `e2e.yml`'s filter).
  No `contracts/**`: nothing in `frontend-next` reads it until the SDK package lands. It runs
  Playwright against `vite preview` plus a real backend, and never writes
  `backend/libs/tz_ps_app/src/tz_ps_app/static`. Not required.
- **`lint.yml`** (required; runs the root `make lint`) adds a second `setup-node` with
  `lts/*`, the `frontend-next/pnpm-lock.yaml` cache path and a `frontend-next` install,
  beside its Node 22 setup (`lint.yml:66-81`).
- **Pre-commit:**
  - a `frontend-next-biome` hook copied from `frontend-biome`
    (`.pre-commit-config.yaml:131-136`), folder swapped;
  - both new hook IDs added to `SKIP=` at `backend/Makefile:15`: the list exists because
    the Node hooks need pnpm and `make -C backend lint` must run on a backend-only setup
    (`backend/Makefile:11-13`), and both new hooks need pnpm.
- **Untouched:** `frontend.yml`, `e2e.yml`, `desktop.yml`, `build-wheel.yml`,
  `deploy-pages.yml`, `release.yml`, `nightly-release.yml`, `a11y-audit.yml`,
  `.github/dependabot.yml`. `backend/tests/test_release_workflow.py:196-244` pins
  `deploy-pages.yml`'s text, and stays green unchanged.

**Decision:** as above.

### 14. How does E2E start? — **Decided**

- `playwright.config.ts` with two `webServer` entries: `tz-ps-composer serve` on a fixed
  port over a `GIT` warehouse in the temp folder, wiped before each run, and
  `vite preview`, which proxies `/api` to it. No support code is copied from
  `frontend/`: its `server.ts` starts a backend per worker on a free port, which one
  shared backend does not need. The backend serves the bundled `static`, so the browser
  points at `vite preview` rather than at the backend's own origin.
- One smoke spec: in light and in dark, the index follows the system theme, then switches
  to the other through the theme menu. The capabilities assertion waits for the SDK
  package; until then the `webServer`'s readiness URL, `/api/capabilities` through the
  preview's proxy, is the only backend check.
- No visual baselines yet. Each later epic's e2e rung adds its own at 1440×900.
- `grid.ts` and `solar.ts` come over only when a spec needs them.

**Decision:** as above.

### 15. How do parallel epics share a shadcn primitive? — **Decided**

- The first epic to need a primitive adds it, restyled to the tokens, as a **standalone PR
  to `main`** with nothing else in it. Others wait for it or merge it in, and never add
  their own copy.
- This sits beside the existing "second use moves to `src/components`" rule, in
  `frontend-next/CLAUDE.md`.

**Decision:** as above.

### 16. What documentation does E0 write? — **Decided**

- `frontend-next/CLAUDE.md` holds only rules that hold for the new tree: the layers and
  their Biome overrides, route conventions, the committed generated SDK and its hook, the
  Tailwind token rule, the shared-primitive rule, the 1440×900 light-and-dark
  screenshot-pair rule for visual PRs, and which source decides what: the design
  prototype decides what the user sees and its code is never ported, `frontend/` decides
  how the code is built, and a state the prototype does not draw is raised, not built. It
  copies from `frontend/CLAUDE.md` only what still holds, and follows the root
  `CLAUDE.md` Comments rules.
- The design prototype's location stays out of the repo, which will be public:
  the epic and each later epic's issues name it, and the files that draw their screens.
- One index line in the root `CLAUDE.md` Layout:
  `frontend-next/  # the redesign (React SPA, pnpm + Vite). See frontend-next/CLAUDE.md: its rules.`
- The spec, `docs/specs/2026-11-06-frontend-next-foundation-design.md`, committed with
  rung 1.

**Decision:** as above. **Amended** by the owner on 6 Nov 2026: the design-source rule
and the prototype's location.

## Changes by package

- `frontend-next/` (new): the generated app, stripped; `package.json`, lockfile,
  `tsconfig.json`, `vite.config.ts`, `biome.json`, `components.json`, `orval.config.ts`,
  `playwright.config.ts`, `Makefile`, `CLAUDE.md`; `src/routes` (`__root`, `_shell`,
  index), `src/router.tsx`, `src/sdk`, `src/test`, `src/ui`, `src/components`; `scripts/biome-lint.test.ts`; one e2e spec.
- Root `Makefile`: `install`, `dev`, `lint`, `test`, `check` cover both trees.
- Root `CLAUDE.md`: one Layout line.
- `.gitignore`: `!frontend-next/src/**/lib/` and `frontend-next`'s Playwright output.
- `.pre-commit-config.yaml`: `frontend-next-biome`, `frontend-next-api`, the widened excludes.
- `backend/Makefile:15`: both new hook IDs in `SKIP=`.
- `.github/workflows/`: new `frontend-next.yml` and `frontend-next-e2e.yml`; `lint.yml`
  gains a second Node and the `frontend-next` install.
- `docs/specs/2026-11-06-frontend-next-foundation-design.md`.
- Nothing under `frontend/`, `desktop/` or `deploy/`.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| `frontend-next.yml` `check` and `frontend-next-e2e.yml` green on `main` | the workflows' runs on `main` after rung 4 merges |
| Root `make check` passes with both trees | `make check` locally and in each rung's PR |
| `make install` then `make dev` serves :3000 and :5173; :5173 shows the capabilities and the toggle switches light and dark in Figtree | manual on a fresh clone; the smoke spec covers the toggle in both themes |
| The index shows the server's capabilities | the index route's Vitest + MSW test |
| `pnpm dlx shadcn add <primitive>` writes under `src/ui/` and, once its `cn` import points at `@/lib/utils`, passes Biome's lint rules and `tsc`; the pre-commit hook applies the tree's formatting | manual in rung 3's PR, the result recorded in its description |
| `make -C frontend-next lint` fails on a raw colour or arbitrary value outside `src/ui`, a layer break | `scripts/biome-lint.test.ts` |
| Theme behaviour | `src/components/theme.test.tsx` |
| A contract edit commits a regenerated `frontend-next/src/sdk/generated/` | manual in rung 2's PR: touch `core-api.yaml`, commit, show the SDK in the same commit |
| Nothing changes under the untouched paths | `git diff --stat main...` over E0's final rung, in its PR description |
| #1472 closed | the issue state |
| E1, E2 and E7 add a route under `_shell` and a primitive touching no E0 file but `routeTree.gen.ts` | `_shell.tsx` is a bare `<Outlet />`; checked in rung 4's PR by a throwaway route and `shadcn add` |
