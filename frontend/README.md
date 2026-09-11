# Frontend

Frontend for the TZ Power System Composer — a React SPA built with Vite and
TanStack Router.

## Running it

```bash
pnpm install
pnpm dev        # http://localhost:3000
```

```bash
pnpm build      # static assets in dist/
pnpm preview    # serve that build locally
```

## Checks

```bash
pnpm check              # biome: lint, format, import order
pnpm exec tsc --noEmit  # typecheck
```

## Routes

Routing is file-based: a file under `src/routes/` becomes a URL, and
`src/routeTree.gen.ts` is generated from that tree by `tsr`. Don't edit the
generated file — `vite dev` and `vite build` rewrite it.

See `CLAUDE.md` for the stack decisions and conventions.
