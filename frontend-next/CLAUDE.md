# Frontend next

The redesign of Composer's React SPA, built beside `frontend/` until it replaces it. It
is for local development and CI only: the desktop app, the image, the wheel and the
release workflows build from `frontend/`. No code is shared or mirrored between the two
trees.

The root `CLAUDE.md` holds what spans the subprojects: pre-commit, secrets, specs,
comments and docstrings. `.github/CLAUDE.md` holds the rules every workflow follows.

## Design and code

Two sources, and each decides one half.

- **The design prototype decides what the user sees:** layout, spacing, type, colour,
  motion, copy and interaction. It is a separate throwaway app; each epic names its
  location and the files that draw its screens, and its numbered `D123` comments carry
  the designer's reasoning. Read it for behaviour, then write the code to this tree's
  rules. Its code is unreviewed: no file, component, hook or dependency comes over from
  it.
- **`frontend/` decides how the code is built:** routes, state, data fetching, the SDK and
  tests. Port from it only what can be reshaped to match the design; a `frontend/` screen
  is never the design.
- **A state the prototype does not draw is undesigned.** Raise it on the issue rather
  than build it from guesswork.

## Setting things up

**Router-only, not TanStack Start.** Add-ons that assume Start (deployment adapters,
server functions, `db`, auth) do not apply, and adopting Start is a deliberate change.

Configure every tool as close to its official quick start as possible: no custom
wrappers, tuned defaults, global error handlers or clever abstractions unless something
concrete demands it.

## Dependencies

- Add a package only when the platform or an existing dependency cannot do the job in a
  few lines. When one is warranted, say in the PR why the alternatives fall short.
- **Ranges are carets capped at the major, never `latest`;** the lockfile pins. Dependabot
  does not watch this tree, so it is upgraded by hand.
- Node is `engines.node` (`>=24`) here and `lts/*` in CI. There is no `.nvmrc`.

## Commands

- `make -C frontend-next install`, then `dev` (:5173), `lint`, `typecheck`, `test`,
  `build`, or `check` for all four and the build.
- `vite dev` and `vite build` regenerate the route tree; `make routes` is for when
  neither has run.
- `make api` regenerates the SDK; `install` runs it too.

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

`biome.json` holds the `src/ui`, `src/sdk`, `src/lib` and `src/features` rows as one
`noRestrictedImports` override each. Change a row there and in this table together.

- **An override replaces the top-level `noRestrictedImports` list rather than adding to
  it,** so each override repeats the global bans. A new global ban goes in all five.
- **The overrides see only `@/` paths.** Cross a layer through `@/`; a relative import
  that climbs into another layer is not caught.
- Only a test file or `src/test` imports `src/test`. A test file otherwise obeys its
  own layer's row: a `src/ui` test may not mock `src/sdk`.
- `src/ui` and `src/sdk` import nothing outside themselves, nor outside `src/`. They are
  packages in waiting; keep them extractable by `git mv`.
- `src/ui` holds no data fetching and no domain types. A component that knows about a
  `Network`, a `Run` or a `Component` belongs in `src/features`.
- A new directory under `src/` is not a layer until it has a row here and, if it is
  restricted, an override.
- `src/test/setup.ts` keeps `server.listen({ onUnhandledFrame: "error" })`, and
  `src/ui/styles.css` keeps `@import "shadcn/tailwind.css"`; generated components use its
  utilities.

## Routes

- **A route file is routing and wiring only,** and its loader calls a feature.
- **`_shell.tsx` is the pathless layout every page sits under.** A new page goes in
  `src/routes/_shell/`.
- The root route holds the app-wide providers. No devtools in `__root.tsx`: inside the
  route tree they throw on unmount under jsdom.

## The SDK

Orval generates `src/sdk/generated` from `../contracts/openapi/core-api.yaml`, and it is
committed.

- **Never hand-edit `src/sdk/generated/**` or `routeTree.gen.ts`.** To change the
  client, change the contract.
- **The `frontend-next-api` hook regenerates and stages the SDK** in any commit that
  touches `contracts/openapi/`, and skips with a note where frontend-next is not
  installed. CI regenerates it before typecheck with no drift gate, so
  a stale committed SDK passes CI; `make api` catches it up.
- **`client.ts` is the one hand-written file in `src/sdk`.** Adding another is a
  decision, not a fix.
- **Use the suspense builders**: a loader calls `ensureQueryData(getXSuspenseQueryOptions())`
  and the component the matching `useXSuspense`. The plain `getXQueryOptions` admit
  `skipToken` and do not type-check against `useSuspenseQuery`.

## Testing

- Vitest, Testing Library, and the generated MSW handlers and faker factories. The UI is
  built and tested with no backend running.
- Tests sit next to the code as `*.test.ts(x)`; beside a route, as `-name.test.tsx`, so
  the route generator skips it. **Test through what the user sees**, and use bare
  `// Arrange`, `// Act`, `// Assert`.
- **Render through `renderWithQuery` or `renderWithRouter`** from `src/test/render.tsx`,
  never Testing Library's bare `render`. A test router comes from the app's `getRouter`
  with a memory history, so its options cannot drift from the app's.
- Override one endpoint with `server.use(...)` and the generated handler. Never assert
  on a faker body: it is random. The generated handlers only answer success, so answer a
  refusal with `problemResponse` from `src/test/problem.ts`.
- **`server.ts` lists its defaults before the generated handlers,** because MSW answers
  with the first handler that matches.
- **`setup.ts` resets, after each test, every store the app keeps at module level.** A
  store left out leaks into the next test.

## UI

- Add components with `pnpm dlx shadcn@latest add <component>`; they land flat in
  `src/ui/components/`. Flat directories, not atomic design.
- **A piece used a second time moves to `src/ui`.**
- **The first epic to need a shadcn primitive adds it, restyled to the tokens, as a PR to
  `main` with nothing else in it.** Another epic that needs it waits for that PR or
  merges it in, and never adds its own copy.

## Conventions

- **`biome.json`'s `$schema` version matches the installed `@biomejs/biome`,** or
  `check` fails to deserialize the config. Bump both together.
- `scripts/` is run by Node directly, with no build step, so its TypeScript must be
  erasable: no `enum`, no `namespace`, no parameter properties.
- The pre-commit hook runs `biome check --write` through `pnpm exec`, so it needs
  `pnpm install` first.

## Pull requests

A PR that changes what the app looks like embeds a light and a dark screenshot of each
affected screen, at 1440x900.

## Style

This repository will be public. No internal links, no private repository names, no
colleagues' names in code or comments.
