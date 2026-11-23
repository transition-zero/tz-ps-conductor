# Frontend SDK

`@tz-ps-conductor/sdk`, the API client and the expression language that `frontend/` and
`frontend-next/` both depend on as `file:../frontend-sdk`. Orval generates
`src/generated` from `../contracts/openapi/core-api.yaml`: the typed client, the
TanStack Query hooks, the MSW handlers and the faker factories. antlr-ng generates
`src/expressions/generated` from `../contracts/grammar`.

## Generating

- **Never hand-edit `src/generated/**` or `src/expressions/generated/**`.** To change
  the client, change the contract and run `make api`; to change the parser, change the
  grammar and run `make grammar`. `make drift` checks both.
- **The hand-written code in `src/` is `client.ts` and `src/expressions/`,** with their
  tests. Another hand-written module is a decision, not a fix. The expressions hold no
  React and no styling; an app draws them itself.
- **Orval is pinned exactly.** Another version generates different code, and the drift
  check then fails on a contract nobody changed. An orval bump regenerates in the same PR.

## How the apps get it

- **The package ships TypeScript source, with no build.** Each app's Vite and `tsc`
  compile it, so it must type-check under both apps' `tsconfig`, and its one environment
  read, `import.meta.env.VITE_API_BASE_URL`, is filled by the app's Vite.
- **Each app holds a copy, which only that app's pnpm updates.** `make api` and
  `make grammar` run `make refresh`, which updates the copy in both apps and clears
  Vite's pre-bundle in `node_modules/.vite`. Run `make refresh` after an edit to
  hand-written code or to `dependencies` too, and commit both apps' lockfiles. A running
  dev server still needs a restart.
- **`file:`, never `link:`.** A symlinked package resolves `@tanstack/react-query` from
  this directory's `node_modules`, so the app holds two copies and the hooks fail with
  "No QueryClient set". Each app's `src/sdk.test.ts` checks for one copy.
- **A change to `dependencies` reaches the apps through `make refresh`, never a bare
  `pnpm install`,** which keeps the dependencies it recorded for a `file:` package.
  `make lock-check` fails on a lockfile that records other dependencies.
- **A change to a peer range here needs the same edit in both apps' lockfiles.**
  Neither `pnpm install` nor `--lockfile-only` rewrites the peer ranges recorded for a
  `file:` package, and a frozen install does not notice. `make lock-check` fails on a
  lockfile that differs, in CI and in the root `make check`.
- **`msw` and `@faker-js/faker` are optional peers,** imported only by the `*.msw.ts`
  and `*.faker.ts` files. An app imports those from its tests alone, which keeps them out
  of its bundle.
- **`exports` maps `./*` to `src/*.ts`.** A directory import needs an entry of its own,
  as `./generated/model` has.

## Conventions

- **`biome.json`'s `$schema` version matches the installed `@biomejs/biome`,** or
  `check` fails to deserialize the config. Bump both together.
- The pre-commit hook runs `biome check --write` through `pnpm exec`, so it needs
  `pnpm install` first.
