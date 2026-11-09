# A shared frontend SDK

## Goal and scope

The team is building up `frontend-next/` and will move over to it. The old `frontend/`
stays in use until then, which will take a while. Both apps must call the API the same way
through that time, from one generated client, without either copying it or drifting from
the contract.

So the API SDK that lives in `frontend/src/sdk/` today moves to a new top-level package,
`frontend-sdk/`, that both apps depend on. This is the first step of the move to
frontend-next.

### Settled with the owner on 2026-11-09

- **Both apps use the package** until `frontend/` is retired.
- **Each tree keeps its own install and lockfile.** There is no root pnpm workspace.
  `frontend-sdk/` gets its own `package.json` and lockfile as well. `desktop/` is not
  touched.
- **The package ships the MSW handlers and the fake-data factories** with the hooks and
  types, so frontend-next's tests can build on the same mocks as the old frontend's.
- **The old frontend moves to Node 24 first, in a small PR of its own** (below). Both apps
  and the package then share one Node floor.

### Out of scope

- Publishing the package to a registry. It is `"private": true`, and only the two apps in
  this repository consume it.
- Changing what Orval generates: the same hooks, types, mocks, overrides and mutator.
- MSW in frontend-next's tests. Its `src/test/setup.ts` stays a stub; the package only makes
  the mocks available for when that test setup is built.
- Any API call in frontend-next's pages. It gains the dependency and the one smoke use in
  answer B, not a feature.
- `desktop/`, which consumes the built frontend through `make bundle` and is unaffected.

### What would make this a failure even if it builds

- **Two copies of `@tanstack/react-query` in one app.** The SDK's hooks would then look
  for a different `QueryClient` from the one the app provides, and fail at run time with
  "No QueryClient set".
- **The mocks in an app's production bundle.**
- **The generated SDK drifting from `contracts/openapi/core-api.yaml`** with no CI check
  that notices.
- **An SDK change that breaks one app while CI runs only the other.**

## Prerequisite: the old frontend on Node 24

A separate PR, merged before this work:

- `frontend/package.json`: raise `engines.node` and `devEngines.runtime.version` together to
  `>=24` (they stay identical, as `frontend/CLAUDE.md` requires).
- The Dockerfile's frontend stage: `FROM node:24-…`, pinned by digest like the current line.
- Every workflow step that sets `node-version: 22` for `frontend/` moves to the same Node 24
  that frontend-next uses (`lts/*` today). Those steps are in `frontend.yml` (two),
  `e2e.yml`, `lint.yml` (the frontend half), `desktop.yml`, `build-wheel.yml`,
  `deploy-pages.yml` and `a11y-audit.yml`. In `lint.yml` and `desktop.yml` the step also
  serves `desktop/`, which moves with it (answer C).
- `@types/node` in `frontend/` follows to the Node 24 major. `dependabot.yml` ignores
  `@types/node` majors for `/frontend`, so the bump is by hand.

## The package

### Layout

```
frontend-sdk/
  package.json         # "@tz-ps-composer/sdk", private, type module
  pnpm-lock.yaml
  pnpm-workspace.yaml  # the same allowBuilds and minimumReleaseAge the apps use
  orval.config.ts      # moved from frontend/, paths adjusted
  tsconfig.json
  biome.json
  Makefile             # install, api, lint, typecheck, test
  CLAUDE.md            # the SDK rules, moved from frontend/CLAUDE.md
  src/
    client.ts          # moved unchanged from frontend/src/sdk/client.ts
    client.test.ts     # moved from frontend/src/sdk/
    generated/         # Orval's output, committed, as today
      model/
      <tag>/<tag>.ts, <tag>.msw.ts, <tag>.faker.ts
```

`src/client.ts` and `src/generated/` keep their current positions relative to each other,
so the generated files' relative imports (`../../client.ts`) do not change.

### The import name

The package is `@tz-ps-composer/sdk`. Its `exports` map every path under `src/` without
the extension (`"./*": "./src/*.ts"`), so an import keeps the path it has today after the
`sdk/` segment:

| Today in `frontend/` | After |
| --- | --- |
| `#/sdk/client` | `@tz-ps-composer/sdk/client` |
| `#/sdk/generated/networks/networks` | `@tz-ps-composer/sdk/generated/networks/networks` |
| `#/sdk/generated/networks/networks.msw` | `@tz-ps-composer/sdk/generated/networks/networks.msw` |
| `#/sdk/generated/model/network` | `@tz-ps-composer/sdk/generated/model/network` |

That makes the move in `frontend/` a prefix rewrite of `#/sdk/` (and `@/sdk/`, if any) over
the roughly 218 files in `src/` that import it, and the two in `e2e/`, with no other edit.

### Dependencies

- **Peer dependencies:** `@tanstack/react-query` (required), `msw` and `@faker-js/faker`
  (both optional through `peerDependenciesMeta`). An app that never imports the mocks does
  not have to install msw or faker; frontend-next adds them when it builds its test setup.
  The peer ranges are the majors both apps use: react-query 5, msw 3, faker 10.
- **Dev dependencies:** `orval`, `typescript`, `vitest`, `@biomejs/biome`, and the three peers,
  so the package can generate, type-check and test on its own.
- **No runtime dependency of its own.** `client.ts` uses only `fetch`.

### How each app installs it

Each app depends on it as `"@tz-ps-composer/sdk": "file:../frontend-sdk"`. pnpm 12 copies
a `file:` directory's files into the app's own `node_modules` (on macOS as clones, with
their own inodes) and resolves its peers from that app's install, so each app holds one
react-query and one msw. A `link:` dependency would not: a symlink resolves the SDK's
imports from `frontend-sdk/node_modules`, giving a second react-query.

The copy has a catch. Neither an edit in place nor a regenerate reaches the app until the
app runs `pnpm install`, which brings the copy up to date: new files, changed files and
deleted ones. Vite also caches pre-bundled dependencies in `node_modules/.vite`, keyed on
the lockfile, which a refreshed copy does not change. So after each regenerate both apps
need a `pnpm install`, their Vite cache cleared, and a dev server restart. Root
`make install` installs `frontend-sdk` first and then both apps; `make -C frontend-sdk api`
refreshes both apps' copies after it generates. A running dev server then needs a restart
(answer A).

### Compiled as source

The package ships TypeScript source, not a build. Each app's Vite and `tsc` compile it as
part of the app. That keeps `client.ts` exactly as it is, including its one environment read,
`import.meta.env.VITE_API_BASE_URL ?? "/api"`, which only Vite fills in.

The builder must confirm three things, in both apps:

1. Vite replaces `import.meta.env.VITE_API_BASE_URL` inside the package, in the dev server
   and in a build. The Pages deploy sets it, so check a build with it set. If the dev
   server's dependency pre-bundling gets in the way, list the package in
   `optimizeDeps.exclude`.
2. `tsc --noEmit` in each app type-checks the package under that app's `tsconfig`. The
   package must compile cleanly under both.
3. Only one `@tanstack/react-query` resolves in each app.

### Not loadable by Node or Playwright directly

Node's type stripping refuses `.ts` files under `node_modules`, and Playwright's loader does
not transform them either. `frontend/e2e/` imports the SDK today with `import type` only,
which is erased, so the move is safe. A value import from the package in `frontend/e2e/` or
`frontend/scripts/` would fail at run time. `frontend-sdk/CLAUDE.md` states this rule.

## Generation and the contract check

- `orval.config.ts` moves to `frontend-sdk/`. Its input becomes
  `../contracts/openapi/core-api.yaml` relative to `frontend-sdk/` (the same relative path),
  its output `./src/generated`, and its mutator `./src/client.ts`. The overrides and their
  comments move unchanged.
- `make -C frontend-sdk api` runs `pnpm generate-api`. `make -C frontend api` and the
  frontend's `generate-api` script are removed; the frontend's `make install` no longer
  generates.
- A new workflow, `.github/workflows/frontend-sdk.yml`, runs on `frontend-sdk/**`,
  `contracts/**`, both apps' lockfiles and its own file. It installs, generates, runs a
  drift check (a `diff -r` of the committed `src/generated` against a regeneration, so a
  new, changed or removed file fails whether or not it is staged), checks that both
  lockfiles record the package's peers, and type-checks, lints and tests the package. Pin each action by SHA,
  as `.github/CLAUDE.md` requires of every workflow.
- The drift check leaves `frontend.yml`.

## Wiring

### CI

- `frontend.yml` and `frontend-next.yml` add `frontend-sdk/**` to their path filters, so a
  package change type-checks, builds and tests both apps.
- Every other workflow that installs `frontend/` and has a path filter adds
  `frontend-sdk/**`: `e2e.yml`, `a11y-audit.yml`, and any of `build-wheel.yml` and
  `deploy-pages.yml` that filter on paths. `desktop.yml` does not: it does not filter on
  `frontend/**` either (the owner's call). Each workflow that installs
  `frontend/` needs the `frontend-sdk/` directory checked out, which a full checkout already
  gives.
- `lint.yml` runs the package's Biome as well as the two apps'.

### Docker

The frontend stage copies `frontend-sdk` before it installs `frontend`:
`COPY frontend-sdk frontend-sdk`. The app's install needs only the package's files, not
the package's own `node_modules`, because the generated code is committed.

### Root Makefile

`install`, `lint`, `test` and `check` include `frontend-sdk`, installed before the apps.
`bundle` is unchanged.

### pre-commit

- A `frontend-sdk-biome` hook in the shape of the two app hooks, covering `.mjs` so the
  package's `scripts/` is linted.
- The trailing-whitespace and end-of-file exclusions name `frontend-sdk/src/generated/`
  in place of `frontend/src/sdk/generated/`.

### Dependabot

An npm entry for `/frontend-sdk`. frontend-next stays unwatched, as it is today.

## Rules and documentation

- **`frontend-sdk/CLAUDE.md`** takes "The SDK" section of `frontend/CLAUDE.md`, rewritten
  for the package: never hand-edit `src/generated/`; change the contract and regenerate;
  `client.ts` is the one hand-written file; the suspense builders. It adds the `file:`
  refresh rule above.
- **`frontend/CLAUDE.md`:**
  - Drop the `src/sdk` row from the layer table. Add that `src/ui` may not import
    `@tz-ps-composer/sdk`, and that the SDK is the package, not a directory.
  - Point the SDK and testing sections at the package.
- **`frontend/biome.json`:**
  - Remove the `**/src/sdk/**` override and the `!**/src/sdk/generated` ignore.
  - The `src/ui` override bans `@tz-ps-composer/sdk` in place of `#/sdk` and `@/sdk`.
- **`frontend-next/CLAUDE.md` and `biome.json`:**
  - The same changes as `frontend/`.
  - Replace "No code is shared or mirrored between the two trees" with: the two trees share
    only `frontend-sdk/`.
- **Root `CLAUDE.md`:** add `frontend-sdk/` to Layout, with its index line.
- **The Shared pieces table in `frontend/CLAUDE.md`** names no SDK path today, so it needs
  no change. Check after the rewrite that no comment in either app names `src/sdk`.

## Test plan

- `make -C frontend-sdk check`: the drift check passes on a fresh generate, and the
  package type-checks, lints and passes `client.test.ts`.
- The old frontend's full suite, e2e and visual baselines pass unchanged after the import
  rewrite. Mocks and handlers now come from the package.
- frontend-next type-checks, tests and builds with the dependency in place.
- In each app, a check that only one `@tanstack/react-query` resolves (for example, `pnpm why
  @tanstack/react-query` names one version and one path).
- A production build of `frontend/` contains no `msw` or `@faker-js/faker` code, and a
  Biome `noRestrictedImports` ban in both apps stops a non-test file importing the SDK's
  `*.msw` or `*.faker` files.
- The Docker image builds, and `make release-smoke` serves the frontend.
- A Pages build with `VITE_API_BASE_URL` set calls that base URL.

## Answered by the owner on 2026-11-09

- **A. A regenerated SDK reaches a running app after a reinstall and a restart.** `file:`
  stands; live pickup is not needed.
- **B. frontend-next imports from the SDK in this work,** so its typecheck, build and CI
  compile the package. The import is the smallest real use the builder can make: a test that
  builds one generated query's options, or a type import in a place that already needs it,
  not a new page.
- **C. Desktop's CI moves to Node 24 with the frontend,** in the Node 24 PR: the shared
  `setup-node` step in `lint.yml` and `desktop.yml` moves for both. Desktop's own Node range
  already accepts 24 and is left as it is (my call).

## Left to the builder

- How the work is sliced into PRs, after the Node 24 PR.
- How `make dev` and `make install` refresh the apps' copies of the package.
- The exact `exports`, `tsconfig` and Vite settings that satisfy "Compiled as source".
- The codemod for the import rewrite.
