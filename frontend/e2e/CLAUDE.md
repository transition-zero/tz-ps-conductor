# End-to-end journeys

The design is `docs/specs/2026-10-07-end-to-end-journeys-design.md`. The suite is
outside `src/`, so the boundary check does not apply; Biome and `tsc` do.

- One spec file per area; fixtures, the server, seeding and the visual helper live in
  `support/`.
- **The journeys drive the real backend,** one server per Playwright worker on a fresh
  warehouse. A test that needs an empty warehouse, or snapshots a listing, sets
  `test.use({ isolatedServer: true })` for a server of its own. Others share the
  worker's and name their data uniquely.
- Seed over HTTP through `support/seed.ts`, typed with the generated model types. The
  only request interception is `page.route` on `/api/**`, for failures the real backend
  cannot produce on demand.
- **A workflow run is the one exception to seeding over HTTP:** no route starts one
  until milestone 5, so `support/workflow-run.ts` starts it as a notebook does, in a
  second process on the server's storage.
- Assert on roles, labels and visible text, and grid cells by `[row-id] [col-id]`. Wait
  on what the user sees, never on a timeout.
- Take screenshots through `expectScreen` in `support/visual.ts`.
