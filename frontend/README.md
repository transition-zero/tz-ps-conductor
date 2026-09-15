# Frontend

Frontend for the TZ Power System Composer — a React SPA built with Vite and
TanStack Router.

| Piece | Choice |
| --- | --- |
| Framework | React 19 on Vite |
| Routing | TanStack Router, file-based |
| Server state | TanStack Query |
| Forms | TanStack Form |
| API client | Orval, generated from `contracts/openapi` |
| Components | shadcn/ui on Base UI |
| Styling | Tailwind |
| Tests | Vitest + Testing Library + MSW |
| Toolchain | Biome (lint + format + import sorting) |

## Getting started

```bash
make install    # pnpm install, then generate the API client
make dev        # http://localhost:3000
```

`src/sdk/generated/` is committed, so it is there on clone; `make install` regenerates
it anyway, which keeps it honest if the contract moved under you.

`make dev` starts this side only, and the API calls it proxies will fail until a
backend is listening. To run both, use `make dev` at the repo root.

## Commands

Every target is a thin wrapper over a `pnpm` script, so use whichever you prefer.

| Command | Description |
| --- | --- |
| `make dev` | Dev server on http://localhost:3000. |
| `make build` | Production build to `dist/`. |
| `make preview` | Serve that build locally. |
| `make check` | `lint`, `typecheck`, `test` and `build` in one go. |
| `make lint` | Biome: lint, format and import order. |
| `make lint-fix` | Apply the fixable ones. |
| `make typecheck` | `tsc --noEmit`. |
| `make test` | Vitest, once. |
| `make test-watch` | Vitest, watching. |
| `make coverage` | Vitest with v8 coverage. |
| `make api` | Regenerate the API client from `contracts/openapi`. |
| `make routes` | Regenerate `src/routeTree.gen.ts` by hand. |

## Routes

Routing is file-based: a file under `src/routes/` becomes a URL, and
`src/routeTree.gen.ts` is generated from that tree by `tsr`. Don't edit the
generated file — `vite dev` and `vite build` rewrite it, so `make routes` is only
for when neither has run.

## Talking to the API

Requests are not hand-written. Orval reads `contracts/openapi` and emits a typed
client, TanStack Query hooks, and MSW handlers into `src/sdk/generated/`. Every
generated call goes through the `customFetch` mutator in `src/sdk/client.ts`,
which is the one place the base URL, headers, and error shape are decided; a
non-2xx response throws `ApiError`.

To add an endpoint, change the contract and run `make api` — don't write a fetch
call or restate a response type by hand.

Calls go to the app's own origin. In dev the Vite server proxies the API's path
roots — `/projects`, `/component-types`, `/runs` — through to the backend on
:8080; `vite.config.ts` reads those roots from the contract, so an endpoint under
a new root is proxied without touching the config. `VITE_API_PROXY_TARGET` points
the proxy at a different backend, and `VITE_API_BASE_URL` overrides the origin
the client calls in the first place.

## Tests

Tests sit next to the code they cover as `*.test.tsx`, and run in jsdom. Render
through `renderWithQuery` from `src/test/render.tsx` rather than Testing
Library's bare `render` — it supplies a per-test `QueryClient` with retries off.

HTTP is mocked at the network boundary by MSW, using the handlers Orval generates
from the same contract, so the mocks cannot drift from the API. Override a single
endpoint for one test with `server.use(...)`. An unhandled request fails the test
rather than warning.

See `CLAUDE.md` for the stack decisions and conventions.
