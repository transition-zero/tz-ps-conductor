Owner: @jdunkerley

The design was settled on issue #335.

> **How this was decided.** The owner asked on 2026-10-06, before going offline overnight, for Playwright journeys to be designed and started on top of the component-editor stack (epic #563). The suite runs end to end against the real backend with the git warehouse. It covers the CRUD work of the past days: project screens, network screens, component editing, batch updates, and viewing and exploring frameworks. It is used "to check for regressions in designs and to make sure the platform is stable and reliable as we push towards a first release", and the owner said to "make some reasonable design decisions".
>
> So each decision below is marked **Decided (delegated)**. Claude took it under that instruction, and the owner is to confirm or overturn it. Sub-issues are **not** created until the owner adds `epic:approved`. The work proceeds as stacked draft PRs titled `ISSUE 335: … (part n)`.
>
> This supersedes the earlier body's proposals in three ways. It uses the real backend, not a stub first. Visual regression is in scope, not a follow-up. And it covers the screens built since (networks, time axis, frameworks, the component editor).

## Goal and scope

Pin the app's user journeys in a real browser against the real backend, so a change that breaks a flow or a screen's design is caught before release. The component suite (Vitest, Testing Library and MSW, about 380 tests at the top of #563) proves each screen in isolation. It does not run the real API, the git warehouse, routing, caching, preloading, layout or theming together. Several defects were found only by driving headless Chrome by hand: a blank first second, a dark-theme flash, a stale row after a delete, a rail width lost on reload, and a filter button read as an empty column.

**In:**
- the shell and explorer;
- projects (create, rename, describe, delete);
- networks (create with a time axis, describe, delete, version, time axis);
- frameworks (browse the framework, its types, and a type's fields and references);
- the component editor:
  - browse a type;
  - edit cells into a draft, and keep the draft across a reload;
  - save the draft as one titled version through `components:batch`;
  - a save the server refuses;
  - add a component;
  - delete with a cascade;
  - move a draft behind the latest version to it;
- failure modes;
- visual snapshots of each main screen in light and dark;
- local and CI runs.

**Out:** mobile viewports (the app is desktop-first); browsers other than Chromium.

**Brought in later (owner, 2026-10-15):** runs, import and the other network-level flows the app gained after this design was written. Part 3 pins that a run starts, logs, succeeds and lands its results; Part 6 checks solved numbers against PyPSA's quickstarts.

## Why this is not trivial

- **Each worker needs its own backend.**
  - The API keeps per-process state: a module-global warehouse cache, and a DBOS runtime in `<root>/state/jobs.sqlite` (`backend/libs/tz_ps_http/src/tz_ps_http/app.py:495-515`).
  - A shared root would mix workers' projects in every listing, so no Projects-home snapshot could be stable.
  - A fresh root costs about 2.4 s to become ready. It already holds the reserved `_unassigned` project, shown as `<No Project>`.
- **One origin per worker is possible.**
  - `tz-ps-composer serve` serves the API under `/api` and the bundled SPA from the same port, once `make bundle` has copied `frontend/dist` into the app package (`backend/libs/tz_ps_app/src/tz_ps_app/__main__.py:39-52,99-115`; `app.py:40-50`; `Makefile:39-44`).
  - This is the shape the release image ships (`deploy/entrypoint.sh`).
  - With it, no `vite preview` proxy is needed, and the proxy could not point at one API per worker anyway.
- **The warehouse kind must be named.** If `warehouse_kind` is left out and `git` is missing, the backend silently falls back to a non-versioned warehouse (`backend/src/tz_ps_composer/dependencies.py:306-317`).
- **Nothing on screen holds a fixed time:**
  - server timestamps are git commit dates, so freezing the browser clock does not fix them;
  - the New network dialog defaults to next year (`frontend/src/features/networks/timesteps.ts:81-83`);
  - toasts and skeletons are transient.
- **Baselines differ by OS.** Glyph rendering differs between macOS and Linux, so screenshot baselines need one canonical platform.
- **Repo rules:**
  - The boundary check walks only `src/` (`frontend/scripts/check-boundaries.ts:79-86`).
  - Biome lints only listed paths (`frontend/biome.json`).
  - Vitest's `exclude` replaces its defaults and would pick up `*.spec.ts` (`frontend/vite.config.ts:50`).
  - `tsc` includes every `.ts` file.
  - Every action must be pinned to a SHA (`ci_scripts/check_action_pins.sh`).
  - A path-filtered job must not be required (root `CLAUDE.md` CI).
- **There is no import route** (#325). Seeding goes through the HTTP API, which is the contract anyway: create a project, create a network with its time axis, run a `components:batch`, `PATCH …/series`.

## Decisions

### 1. What the browser talks to — **Decided (delegated)**

- **Option A: the real backend, git warehouse, one server per worker.**
  - Each worker starts `tz-ps-composer serve --no-open` with `TZ_PS_COMPOSER_CONFIG` naming a fresh temporary `root_path`, `"warehouse_kind": "GIT"`, a free port and no log file. The built bundle (`make bundle`) is served from the same origin.
  - This is the highest fidelity: the same process shape the release image runs.
  - Each worker's server costs about 2.5 s to start.
- **Option B: one shared backend,** with every test creating uniquely named data. Faster to start, but no stable Projects-home snapshot, and a bad test can leak into others.
- **Option C: a stub API** (the old proposal). Deterministic, but it is not the platform, and the owner asked for the real backend.

**Decided (delegated):** A.
- A test that needs an empty warehouse, or a snapshot of a listing, asks for a **test-scoped** server with its own fresh root.
- Every other test shares its worker's server and names its data uniquely.

### 2. Where the suite lives and how it runs — **Decided (delegated)**

- **Location:** `frontend/e2e/` with `frontend/playwright.config.ts`, outside `src/`, so the boundary check does not apply. The layout follows tz-frontend2: `e2e/*.spec.ts` beside `e2e/support/` for fixtures, the server, seeding and page helpers.
- **Config changes elsewhere:**
  - Biome's `files.includes` gains `e2e/**` and `playwright.config.ts`.
  - Vitest's `test.exclude` gains `e2e/**`.
- **Make targets:**
  - `make -C frontend e2e` runs the suite against an existing build and bundle.
  - Root `make e2e` builds, bundles, then delegates. It spans both stacks, so it belongs at the root.
  - Neither is part of `make check` or `make test`.
- **Docs:** a short **End-to-end tests** section in `frontend/CLAUDE.md`.
- **Options not taken:**
  - A top-level `e2e/` directory. The suite drives the frontend, and the frontend's toolchain owns the browser.
  - Running against `make dev`. A dev server is not what ships.

### 3. The dependency — **Decided (delegated)**

- `@playwright/test` as an exact-pinned dev dependency of `frontend/`. The owner asked for Playwright.
- The pin is a version whose Chromium is cached locally (browser revision 1223, Playwright 1.60.0), so no download is needed locally.
- The `latest`-pinned packages are held at their locked versions while it is added.
- **Chromium only, Desktop Chrome at 1440×860,** matching the PR screenshot standard.
- **Not taken:** `channel: "chrome"`. The system Chrome version differs between machines and would make snapshots drift.

### 4. Visual regression — **Decided (delegated)**

- **How:** Playwright's `toHaveScreenshot`, one baseline per screen state, light and dark. Baselines live in `frontend/e2e/__snapshots__/`.
- **One canonical platform: Linux, in the official Playwright image** `mcr.microsoft.com/playwright:v<pinned>-noble`, pinned by digest.
  - CI runs the suite in that container.
  - Locally, `make -C frontend e2e-visual` runs the visual tests in the same image through Docker. It checks `docker info` first and says so if Docker is not running.
  - Only a run with `E2E_VISUAL=1` asserts the baselines: the CI job, `make -C frontend e2e-visual` and `make -C frontend e2e-update-snapshots` set it. Any other run, on any host, skips them, since a native Linux or WSL browser renders differently from the image.
  - `make -C frontend e2e-update-snapshots` regenerates the baselines in the image.
- **Determinism:**
  - `timezoneId: "UTC"`, `locale: "en-GB"`;
  - `reducedMotion: "reduce"` and `animations: "disabled"`;
  - wait for `document.fonts.ready` (the fonts are bundled locally);
  - wait out toasts, or hide them;
  - mask server-timestamp cells (`[col-id="created_at"]`, `[col-id="updated_at"]`) and any version id shown;
  - `page.clock.setFixedTime` where the client computes a date (the New network default);
  - a small `maxDiffPixelRatio` (0.002) to absorb anti-aliasing, and no more.
- **Not taken:**
  - per-OS baselines, which doubles the review of every design change;
  - a hosted visual service, which is a new third-party dependency.

### 5. Seeding and test data — **Decided (delegated)**

- Seed over HTTP from Playwright's `request` fixture, against the worker's API, through helpers in `e2e/support/seed.ts`.
- The helpers are typed with the generated SDK's model types (`src/sdk/generated/model`), so a contract change breaks them at typecheck.
- One deterministic scenario builder, `iberia()`, creates the network most journeys use:
  - a project, and a PyPSA network with 24 hourly timesteps;
  - buses, carriers, about 12 generators (some set values, some defaults), loads, a line and a link (`bus2`);
  - one `p_max_pu` series.
- Names are suffixed per test (`iberia-<testId>`) on a shared server, and fixed on a test-scoped one, where snapshots need fixed names.
- **Not taken:**
  - `tz-ps-composer seed`, which is too small for the editor journeys;
  - `example_3.nc`, which can only be loaded from Python and has 8,760 timesteps.

### 6. CI — **Decided (delegated)**

- **Workflow:** a new `.github/workflows/e2e.yml`.
  - Triggers: `pull_request` with `types: [opened, synchronize, reopened, ready_for_review]`, and `push` to `main`.
  - Paths: `backend/**`, `frontend/**`, `contracts/**` and the workflow itself, with the Markdown negations.
  - It carries the draft guard. It is **not required**, because it is path-filtered.
- **Job:**
  - runs in the pinned Playwright container;
  - sets up uv (`astral-sh/setup-uv`, cache on `backend/uv.lock`) and syncs `--package tz-ps-composer --extra pypsa`;
  - sets up pnpm and Node 22;
  - runs `make build bundle`, then the suite.
- **Artefacts:** the HTML report is always uploaded, and traces and diffs on failure (`actions/upload-artifact`, SHA-pinned).
- **Flake policy:** `retries: 1` in CI with `failOnFlakyTests: true`. A retry captures a trace, but a test that passes only on retry still fails the job. Locally there are no retries.
- **Not taken:** a job inside `frontend.yml`, which would miss a backend-only change that breaks a journey.

### 7. How a journey is written — **Decided (delegated)**

- **Selectors and waiting:**
  - assert on roles, labels and visible text, never on classes;
  - grid cells by `[row-id] [col-id]`, the grid's own stable ids;
  - wait on visible outcomes such as a toast, a heading or a row, never on a timeout.
- **Structure:**
  - one spec file per area: `shell`, `projects`, `networks`, `frameworks`, `component-browse`, `component-draft`, `component-structure`, `component-rebase`, `failures`;
  - a journey that needs two users (the draft behind the latest version) uses two browser contexts against one server.
- **Visual snapshots:**
  - live with their journey, at the moment the screen is in the designed state;
  - the toast is waited out first;
  - masks come from one helper.
- **Failure modes:**
  - 500, unreachable API, and a 4xx with no problem document are injected with `page.route` on `/api/**`;
  - the real backend cannot produce them on demand, and this is the only interception allowed.
- **Proving a test:** each journey is shown failing once for its stated reason, by breaking the behaviour, before it is trusted (the repo's prove-the-test rule).

## Changes by package

- `frontend/`:
  - `playwright.config.ts`, `e2e/**`, `package.json` (dependency and scripts), `biome.json` (`includes`), `vite.config.ts` (vitest `exclude`);
  - `Makefile`: `e2e`, `e2e-visual`, `e2e-update-snapshots`;
  - `CLAUDE.md`: a new **End-to-end tests** section.
- Root: `Makefile` (`e2e`), `.github/workflows/e2e.yml`, and `.gitignore` (`frontend/playwright-report/`, `frontend/test-results/`).
- `backend/`: no change expected. If `serve` needs a flag to run with the config file and no browser, that is a note for the first part, not a widening.

## Test plan (the journeys)

Each journey is pinned by its spec. (V) marks a visual snapshot in light and dark.

**Shell and explorer** (`shell.spec.ts`)
- `/` redirects to `/projects`, and the shell renders before the listing resolves. (V) for the empty warehouse.
- The theme toggle switches to dark, and a reload keeps dark with no light frame.
- Collapse the rail and reload: it stays collapsed. Expand restores the last width.
- An unknown path shows "Page not found" in the shell, with a way back.
- The section switcher moves between Projects and Frameworks.
- In the tree:
  - `<No Project>` is first;
  - expanding a project lists its networks;
  - expanding a network lists its component types with **saved** counts and folds the empty ones;
  - the selection follows the route.

**Projects** (`projects.spec.ts`)
- **Projects home** lists the projects, with `<No Project>` muted. (V)
- **New project:**
  - the name is suggested, Enter creates the project once, the toast shows, and the tree selects it;
  - a duplicate name shows the 409 at the field;
  - client name rules refuse a bad name;
  - a name that needs escaping (`50% RES + Việt Nam`) round-trips.
- **On the project page:**
  - rename from the actions menu, a refusal staying in its dialog at the field; describe in place, a refusal reverting;
  - the networks grid lists versions and statuses. (V)
- **Delete:** disabled while the project holds networks; an empty project deletes from its page and from the tree, with no stale row.

**Networks** (`networks.spec.ts`)
- **New network** with a time axis (start, step, count):
  - it opens the network page, showing the framework badge, `v1 create network` and the time axis. (V)
  - 409 `network-exists` shows at the name field.
- **Describe** in place; Delete from the page and from the tree.
- **The network page after component edits:** the version moves on, and the input-series count reads 1 held.

**Frameworks** (`frameworks.spec.ts`)
- The Frameworks home lists PyPSA. (V)
- The framework page lists component types with field counts, and a type opens.
- **Generator's type page** (V):
  - its fields show units, defaults, facts and references;
  - its "Referenced by" and the reference links reach the target type.
- **Link's port families** are shown.

**Component editor**
- `component-browse.spec.ts`:
  - **Open a type from the tree:** the grid shows set values in full ink, defaults muted, units in the headers, references as links and series chips. (V)
  - Columns persist; the quick filter, column sort and CSV export work.
- `component-draft.spec.ts`:
  - **The draft:** edit cells into it (number, bool, reference picker, reset to default). The cells turn amber, the bar counts the edits, the tree dots appear, and a reload keeps the draft. (V of the grid with a draft)
  - **Save:**
    - the suggested title is editable;
    - the save posts one batch and a new version appears on the network page, with the title the user gave;
    - the grid shows the saved values and the draft is gone.
  - **A refused save:** the cell is marked with the server's message, Go to cell works, and the draft is kept. (V)
  - **Rename:** rename a bus, and a generator's `bus` follows after the save.
  - **Discard** empties the draft.
- `component-structure.spec.ts`:
  - **Add a component:**
    - the sheet shows the required fields first (V);
    - an advisory dangling carrier warns;
    - Add puts a green row in the draft;
    - after the save the row exists and the tree count rises.
  - **Delete a bus with referrers:**
    - the cascade dialog lists the closure (V);
    - after the save every removed component is gone, and the toast reconciles the result against the preview.
  - **Delete with only advisory referrers** shows a plain confirm.
- `component-rebase.spec.ts`:
  - **Two contexts:** A drafts an edit while B saves a conflicting one. A sees the Draft behind bar, the rebase flags the field, and Keep mine saves against the new version. (V of the rebase dialog)
  - A field nobody else changed carries over.

**Failures** (`failures.spec.ts`)
- A 500 everywhere: the page and the rail show their errors, and Try again recovers both.
- An unreachable API: "The server could not be reached."
- A 4xx without a problem document: "The server answered N."

**Suite health**
- `make e2e` passes three times in a row locally, with the runtime reported.
- CI passes.

## Parts (stacked draft PRs; sub-issues only after `epic:approved`)

### Part 1. Infrastructure and smoke

- **Base:** #583, the top of #563's stack. The PR commits this design as the spec.
- **Contents:**
  - the dependency, the config, the server fixture (worker- and test-scoped) and the seeding helpers;
  - the `iberia()` scenario and the visual helper (masks, waits);
  - the Make targets, `e2e.yml`, and the `frontend/CLAUDE.md` section.
- **Journeys:** `/` redirect with the empty warehouse (V); New project creates once; the theme survives a reload; a 500 shows the error and recovers.
- **Baselines** are generated in the Playwright image.
- **Acceptance:** `make e2e` passes three times locally; the visual tests pass in the image; CI is configured and the workflow lints.

### Part 2. Shell, explorer and projects
All the shell, explorer and projects journeys above.

### Part 3. Networks and frameworks
All the networks and frameworks journeys above, and a journey for each network-level flow the app gained since this design was written:
- **Edit time axis:** replace the axis of a network with no series, and slice the axis of one whose series use it.
- **Version history:** list the versions newest first and show one's summary, compare a version with the current one (and swap), and restore an earlier version as a new one.
- **Save as new network:** copy the current version into another project from the menu, and copy a listed earlier version.
- **Load a model:** import a PyPSA `.nc` file as a network's first version, with the import report.
- **Run:** start a run from the network page, follow it to the run page, see its solver log, and see it succeed and land its results as a new version. Solved numbers are Part 6's.

### Part 4. Component editor: browse, draft and save, batch updates
`component-browse` and `component-draft`.

### Part 5. Component editor: add, delete and rebase; failure modes
`component-structure`, `component-rebase` and `failures`.

### Part 6. The three PyPSA quickstarts, through the UI

Build PyPSA's three quickstarts with clicks, typing and uploads only, solve each with Run, and check the run page's results against the published figures. The plan is on #335 (2026-10-14).

### When the UI falls short (owner, 2026-10-15)

Check correctness however the UI currently allows, and mark the missing or wrong UI behaviour as a `test.fixme` citing its filed bug. The gap then shows in the test report, and the fixme passes once the bug is fixed. This replaces the earlier rule that a UI gap is filed and its step skipped, not worked around, for every part from Part 6 on.

After the parts: a follow-up for a nightly run on `main` with the full suite repeated three times to surface flakes, if the owner wants one.
