# Routes

- **A route file is routing and wiring only.** Its loader calls a load function from
  `src/features`, and its component renders a feature's page.
- **Every page route under `_shell` sets `pendingComponent`, `errorComponent` and
  `notFoundComponent`** from `src/features/shell`. TanStack Router renders a route's
  error or not-found component in place of that route's own, so set on the layout route
  alone they would replace the rail and header. The splat route `_shell/$` only throws
  `notFound()`, so it sets only `notFoundComponent`.
- **`_shell` sets `errorComponent`, for its own loader, and no `pendingComponent`:** the
  router would show it until the page's loader settled too, hiding the rail and header
  for the whole load.
