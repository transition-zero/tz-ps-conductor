# Frontend

A React SPA for Composer. Static build output, meant to reach the browser from the
same origin as the API: in dev through Vite's proxy, and otherwise from `tz_ps_app`,
which serves the build that `make bundle` copied in at `/` and the SPA's paths, beside
the API under `/api`. No
authentication, no tenancy, no user concept.

See the root `CLAUDE.md` for what spans both subprojects — CI layout, pre-commit,
secrets, specs, comments.

## Stack

- React 19 + Vite, static SPA. pnpm.
- TanStack Router (file-based, `autoCodeSplitting`), TanStack Query v5, TanStack Form
- Tailwind v4, CSS-first. There is no `tailwind.config`.
- Components from the shadcn CLI, `style: "base-nova"` -> Base UI. Never Radix.
- Phosphor icons. Grids are ag-grid community behind `src/lib/data-grid`. No charts
  yet; when they come, shadcn `chart` (Recharts). Sonner for toasts, next-themes for
  the `dark` class.
- Plain `fetch` API. No `axios`, no `ky`, no wrapper around it outside `src/sdk/client.ts`.
- Orval for the API client. Biome for lint and format. Vitest + Testing Library + MSW.

**Router-only, not TanStack Start.** Add-ons that assume Start — deployment adapters,
server functions, `db`, auth — do not apply. Adopting Start later is a deliberate
change, not a drop-in.

## Setting things up

Configure every tool as close to its official quick start as possible. No custom wrappers,
no tuned defaults, no global error handlers, no clever abstractions, unless something
concrete demands it. `new QueryClient()` beats a configured singleton.

Three things did demand it, and are not up for casual removal: `src/sdk/client.ts`,
`src/test/render.tsx`, and `src/lib/data-grid`. The SDK, Testing and Grids sections
say why.

**Add a package only when the platform or an existing dependency cannot do the job in
a few lines.** Before `pnpm add`, check the browser and JavaScript built-ins (`Intl`,
`URL`, `fetch`, `structuredClone`, `crypto.randomUUID`), then what is already installed.
A helper of under about twenty lines beats a dependency: formatting `d MMM yyyy` is a
month list, not `date-fns`. When a package is warranted, say in the PR why the
alternatives fall short, pin it exactly, and hold the `latest`-pinned packages at their
locked versions during the add so the lockfile changes only by it.

## Commands

`engines.node` and `devEngines.runtime` in `package.json` must stay identical; pnpm 12
enforces only the second. The range, `>=22.18 <23 || >=23.6`, is where Node strips types
by default, which `scripts/` needs. There is no `packageManager` pin: pnpm 12 answers
one by rewriting the lockfile on every run.

`Makefile` wraps the pnpm scripts and mirrors the backend's target names — `make check`
is lint + typecheck + test + build, and lint is Biome plus the boundary check. Run either, from `frontend/`:

```
pnpm dev              # dev server on :3000
pnpm build            # production build to dist/
pnpm preview          # serve dist/ on :4173, proxied to the API like dev
pnpm test             # vitest, once
pnpm test:watch       # vitest, watching
pnpm test:coverage    # vitest with v8 coverage
pnpm typecheck        # tsc --noEmit
pnpm check:boundaries # layer rules, src/sdk allowlist, src/ui layout, known traps
pnpm check            # biome: lint + format + import order + banned packages
pnpm exec biome check --write   # apply the fixable ones
pnpm generate-api     # regenerate src/sdk/generated from contracts/openapi
pnpm generate-routes  # regenerate routeTree.gen.ts by hand
pnpm a11y-audit       # accessibility audit; needs Chrome, so prefer make a11y-audit
```

`vite dev` and `vite build` regenerate the route tree themselves, so
`generate-routes` is only for when neither has run. `generate-api` has no such hook.

`make dev` at the repo root runs this dev server and the API together.

`make a11y-audit` audits the app already running at `A11Y_BASE_URL` (default
`http://localhost:3000`, so start `make dev` first). It installs Playwright's Chromium,
which `puppeteer-core` drives, so the audit and the end-to-end suite share one browser
download, imports `backend/tests/fixtures/example_3.nc` as network `example3` in project
`demo` through the API unless it is there, crawls the links from `/projects` and `/frameworks` (25
pages per route and 80 in all at most), and runs Lighthouse's accessibility category on
each page in the light and dark themes, plus the network page with a rail row hovered,
since the rail's row actions are transparent until then. The reports, `report.md`,
`failing.json` and `status` go to `a11y-report/` (`--out` or `A11Y_OUT_DIR`), and a run
removes only those files there. It exits non-zero when any audit fails, and writes no
`status` when the crawl misses `/projects` or `/frameworks`. The nightly `a11y-audit.yml`
runs it against the bundle `make bundle` builds and `tz-ps-composer serve` serves, the
build users run. What counts as failing, the report and the tracking issue's plan live in
`scripts/a11y-findings.ts`, which has no side effects and is tested there;
`scripts/a11y-issue.ts` writes the plan out for the workflow.

## Layout

    src/
      ui/          styles.css; components/ (CLI output plus the hand-written pieces,
                   flat), hooks/, lib/utils.ts
      sdk/         client.ts + generated/
      features/    screens, domain logic, composition
      routes/      file-based routes; routing and wiring only
      lib/         shared app utilities: data-grid/ (the ag-grid wrapper), format-date.ts,
                   format-number.ts, save-file.ts, short-id.ts, invalidate-all.ts,
                   fetch-fresh.ts, progress-toast.ts, collect-files.ts, formula-guard.ts
      test/        test helpers: render, server (MSW), setup, fixtures, problem, draft,
                   networks, explorer, download, run-log, series, indexed-db, drop
    main.tsx, router.tsx, routeTree.gen.ts   app wiring, directly in src/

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

- `src/ui` has no data fetching, no domain types, no SDK: no `@tanstack/react-query`,
  no `fetch`, no `XMLHttpRequest`.
- Nothing imports `src/features` except `src/routes` (and tests).
- Only a test file (`*.test.ts(x)`) or `src/test` itself imports `src/test`. A test
  file otherwise obeys its own layer's row: a `src/ui` test may not mock `src/sdk`.
- `src/ui` and `src/sdk` may not import anything outside themselves, including files
  outside `src/`. They are packages in waiting; keep them extractable by `git mv`.
- A new directory under `src/` is not a layer until it is added to
  `scripts/check-boundaries.ts`. Until then the check fails on every file in it.
- Generated files are members of their layer: `src/sdk/generated/**` is `src/sdk`,
  `routeTree.gen.ts` is app wiring.
- `ag-grid-*` and `ag-charts-*` are imported only under `src/lib/data-grid/`, tests
  and stylesheets included (`grid-import`). Everything else imports `DataGrid` and its
  types from there, and tests import `gridTestId` from `#/lib/data-grid/testing`.

**`pnpm check:boundaries` enforces these**, as part of `make lint`. It reads `import`, `import type`, `export … from`, `import()` (value
and type), `require()`, `import.meta.glob` and `vi.mock`-family paths, resolving relative paths and the
`#/` and `@/` aliases from `tsconfig.json`, and a stylesheet's `@import`s for the grid
rule. Its own tests, in
`scripts/check-boundaries.test.ts`, build a tree per rule and show it failing. Change a
rule there and in this table together.

## The SDK

Generated by Orval from `../contracts/openapi/core-api.yaml` into `src/sdk/generated`,
`mode: "tags-split"` — one module per tag, plus `.msw.ts` handlers and `.faker.ts`
factories. The output is committed and must stay byte-identical to the generator's,
which is why the whitespace fixers in `.pre-commit-config.yaml` skip this directory.

- Never hand-edit `src/sdk/generated/**` or `routeTree.gen.ts`. `frontend.yml`
  regenerates both and fails on a diff. To change the client, change the contract.
- **Never hand-write a request, or restate a type the contract already describes.**
  Add the endpoint to `contracts/openapi/`, run `pnpm generate-api`, use the hook.
- **The hand-written file in `src/sdk` is `client.ts`**, plus its test.
  `check:boundaries` fails on any other file outside `src/sdk/generated/`. Adding one
  is a decision, not a fix: `src/sdk` is meant to stay generated.
- `client.ts` exports `customFetch`, the Orval mutator every generated call goes
  through, so it is the one place base URL, headers and error shape are decided. A non-2xx response
  throws `ApiError`; the `ErrorType` alias beside it is the name Orval reads to make
  the generated hooks declare that rather than the response body.
- **Calls are same-origin, under `/api`; the dev server proxies them.** `/api` is the
  path of the contract's server URL: `client.ts` puts it before every generated path
  and `vite.config.ts` proxies `/api` alone to the backend. No page lives under
  `/api`, so a page load or refresh on `/projects/...` reaches the app, not the API.
- **`VITE_BASE_PATH` (default `/`) is Vite's `base`, and the router's `basepath` reads it
  back as `import.meta.env.BASE_URL`.** A build for a project site sets it to
  `/tz-ps-composer/`, and `VITE_API_BASE_URL` then names the API's origin plus `/api`.
- **Orval generates suspense builders** (`override.query.useSuspenseQuery`). Use
  `getXSuspenseQueryOptions` with `useSuspenseQuery` and `ensureQueryData`: the plain
  `getXQueryOptions` admit `skipToken` and do not type-check against
  `useSuspenseQuery`. Both share `getXQueryKey`.

## Data loading

Route loaders prefetch; components read from the cache. Don't wrap queries in helper
hooks.

- A loader calls `context.queryClient.ensureQueryData(getXSuspenseQueryOptions(...))`
  for what the page cannot render without, and
  `void context.queryClient.prefetchQuery(...)` for what it can.
- The component calls `useSuspenseQuery(getXSuspenseQueryOptions(...))` with the same
  arguments and gets a cache hit. A secondary read that must not suspend the page
  uses `useQuery(getXQueryOptions(...))`.
- Never write a hook around a generated builder. A plain function that returns
  query options is fine.
- **A loader that combines the capabilities with what they describe reads both fresh**,
  with `fetchFresh` from `src/lib/fetch-fresh.ts`, which reads past the cache and any
  read of the same key in flight, since another tab or a server restart can change them while the
  cache still holds the old answer. The run and Versions page loaders do this.
- **A run's log is Orval's infinite query** (`get_run_log`'s `useInfinite` override,
  paged by `after`), built by `runLogQueryOptions(id)` and followed by
  `useFollowRunLog(query)`, which takes the query's result rather than wrapping the
  builder. It polls with `fetchNextPage` every `LOG_POLL_MS`, never `refetchInterval`,
  which would read every page again, and `staleTime` is `Infinity` for the same reason.
  Before the first line there is no cursor, so it refetches the first page instead. It
  stops once the last page is `complete`. The Log tab and the hover preview share its
  cache key.
- Mutations use the generated hooks and, on success, invalidate by the generated
  key: `queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() })`.
  The explorer and the pages read the same queries, so one invalidation refreshes
  both.
- A loader throws `notFoundFrom(error, names)` from
  `src/features/shell/shell-not-found.tsx`, with `names` one of
  `{ project, network?, version? }`, `{ framework, componentType? }` or `{ run }`: a 404
  whose slug is the not-found slug of one of those records becomes `notFound()` carrying
  that record, and the route's `notFoundComponent` renders it. A missing version leads
  back to its network's Versions page rather than to Projects. Any other error, a 404
  for a record the page does not name included, passes through unchanged to the
  `errorComponent`.
- Every page route under `_shell` sets `pendingComponent`, `errorComponent` and
  `notFoundComponent` from `src/features/shell`. TanStack Router renders a route's
  error or not-found component in place of that route's own component, so set on
  the layout route alone they would replace the rail and header. The splat route
  `_shell/$` only ever throws `notFound()`, so it sets only `notFoundComponent`.
- `_shell` sets `errorComponent` for its own loader's failure, and no
  `pendingComponent`: the router would show it until the page's loader settled too,
  hiding the rail and header for the whole load.

## Forms

- **A form is made with `useAppForm`** from `src/features/forms/app-form.ts`, never
  TanStack's `useForm`. That file is the one `createFormHook` call, and also exports
  `withForm`, for a part of one form, and `withFieldGroup`, for fields that several
  forms share, typed by their own shape and mounted under a key of the form's values:
  `<TimeAxisFields form={form} fields="timeAxis" />`. Either takes `form` as a typed
  prop; never cast `form`. Its `fieldComponents` and `formComponents` stay empty until
  a second form needs the same field component.
- A panel that only computes a value for its caller is not a form.
- **A pop-out tool for a field is a `FieldHelper`, passed in by the page.** The grid and
  the sheet never import the feature behind it. `helpersFor` picks the helpers a field
  offers, and `FieldHelperButton` renders one beside the input as a popover holding its
  `Panel`, which hands a value back through `onUse`.
- A form's refusal goes through `mapProblem` in
  `src/features/forms/problem.ts`: to the field its `location` names (with the `body.`
  or `query.` prefix stripped, since an import's name and framework travel in the
  query), else to the field its slug from `type` concerns, else to the top of the form. A mutation with
  no form, such as an edit in place or a confirmed delete, toasts the problem
  document's `detail` from `readProblem`.
- Server refusals live in component state beside the TanStack Form, not in its error
  map, and a field's refusal clears when that field is edited. `useRefusal` in
  `src/features/forms/refusal.ts` holds that state, and `shownError` shows a field's
  refusal, else its first error once touched. A refusal the client builds itself, such
  as a name another write took while an import waited, goes in with `useRefusal().show`.
- **Every field's message goes through `FieldMessage`** in
  `src/features/forms/field-message.tsx`. Its line keeps its height whether it
  shows an error, a warning, a description or nothing, so a message appearing does not
  resize the form. Do not render `FieldError` or `FieldDescription` under a field
  directly. The add and edit component sheet is the exception: its rows pass `compact`,
  so an empty line takes no room, and a field's help shows only while focus is in its
  row (`SheetRow` in `features/components/add/sheet-field.tsx`).
- **Names are trimmed, not refused.** Spaces at either end show a warning, with a
  tooltip giving the saved name, and the trimmed value is sent. `nameProblem` and
  `projectNameProblem` in `src/features/forms/names.ts` check the trimmed name.
- **A name already in use is refused in any case.** `nameInUse` compares the trimmed
  name, ignoring case, with the names already listed for that scope (all projects, or
  the project's networks), and the message names the spelling held. `nameRefusal` runs
  the name check, then this one. The API compares
  exactly until it too ignores case; the listed names are all the check sees.
- A create dialog suggests the next free `"New <thing> N"` with `nextNewName`, over
  the same listed names, ignoring case.
- **A variant of a create reuses its form, not a copy of it.** Duplicating a component
  opens the Add sheet with a `source` whose `mode` is `"duplicate"`, which sets its
  title, prefills the source's set values and suggests the next free variant of the
  source's name; saving makes an ordinary create. Editing a row opens the same sheet
  with a `source` whose `mode` is `"edit"`, and applying writes each changed field
  through the draft as a cell edit would. Split it into a form of its own only when its
  behaviour diverges.
- **A file input is a `form.Field` holding the `File`,** set with
  `field.handleChange(event.target.files?.[0])` and checked by its `onChange` validator,
  as `fileProblem` in `src/features/networks/network-import.ts` checks the import's
  file. The generated mutation takes it as `data: { file }` and sends `FormData`.
  `accept` filters only the picker, so the validator checks the extension too, ignoring
  case: a drop goes around `accept`. A test of that refusal uploads with
  `userEvent.setup({ applyAccept: false })`.
- **A file field is shown with `FileDropZone`, and its dialog takes a drop anywhere.**
  The dialog spreads `useFileDrop`'s `targetProps` on its `DialogContent`, passes `over`
  to the zone, and ignores a drop while the form submits. A drop goes through the same
  field and validator as the picker. A file the validator refuses does not rename the
  network. On the New network dialog, a drop of a folder or of several files, and
  "Choose folder", close it and open the folder import for its project.
- **A drop on the window is the default handler `NetworkDrop`**, mounted once in
  `ShellLayout`, and a `.nc` becomes a new network only where a project is in view. On
  a project page, one `.nc` file is imported into that project under its stem made
  free, with the preselected framework, behind one toast, and the person stays on the
  page; a folder or several files open the folder import for that project. Above a
  project (Projects, Frameworks, no project in the route) the same drop first asks
  which project, `<No Project>` included, in a dialog holding `ProjectPickerList`. On a
  network page or below (a `name` or a run's `id` in the route) nothing is imported,
  and a toast says to drop on a project page or on Projects. The overlay says which
  of the three a drop does. With no framework to preselect, or on "Choose framework",
  it opens the New network dialog, which takes a `file` to open on "Load a model" with
  it loaded.
- **The component type page takes window drops of its own:** it accepts `.csv` and
  `.json`, so a `.nc` there is refused as any other file, and it opens
  `ImportComponentsDialog` on a drop, so several files or a folder are refused there as
  the dialog refuses them. A drop before the network's series are read is refused with
  a toast, since its plan would miss them.
- **A dialog opened from more than one place has one host in `ShellLayout`**, opened
  through a module store read with `useSyncExternalStore`, as the draft stores are.
  The Import networks dialog is one: `ImportNetworksHost` holds it and the folder
  input, and the rail's "Import folder" calls `chooseFolderToImport(project)`. A
  dialog mounted per rail row, as `NewNetworkDialog` is, cannot be that host.
- **A folder import names each `.nc` file "<folders below the chosen one> - <stem>"**
  (`readFolder` in `features/networks/folder-read.ts`), keeping each top folder's name
  when a drop holds several items. A character `nameProblem` refuses becomes `_`, and a
  name past 100 characters loses its leading folders, then the middle of its stem; each
  change warns on the row. A name in use gets the next free name. A drop on the review
  list (`addToFolder`) adds what it holds, leaving out a path already listed, and names
  the new rows free over the rows' names as they stand. `importFiles` in
  `folder-import.ts` uploads one file at a time, in list order, while the polls run
  together, and refreshes the networks list after each import that succeeds. A file
  that can no longer be read fails its row before the upload. A folder or drop the
  browser cannot read shows why, with "Choose another folder", in place of the review
  list; a drop on the review list that cannot be read says so in a toast.
- **The folder imports live in a module store, `folder-imports.ts`, not the dialog.**
  `startFolderImport` takes the `QueryClient` from `useQueryClient()`, since there is
  no global one, and every run shares one upload loop, so two runs never upload at
  once. The dialog shows a run by its id (`showFolderImport`); closing it, or opening
  another folder over it, leaves the run going behind one toast whose "Show" opens it
  again, on any page. That toast does not time out, even once the run ends, and a swipe
  does not close it, so a run's failures and Retry stay in reach. A run the dialog
  showed to the end is forgotten when it closes.
  "Stop the rest" marks the rows not started Stopped; an import the server accepted
  carries on. "Retry" sends a failed row again through the same loop, under the next
  free name ("Retry as …") when its name was taken. Failed rows sort first once
  every import ends. A reload loses the runs.
- **A long job is polled with a plain loop over the generated call, not `useQuery`**:
  `settleImport` reads `getImport` every `IMPORT_POLL_MS` (2 s) until
  the import ends, so the wait survives the dialog unmounting. The upload holds the
  dialog as any submit does; once the API has accepted the file the footer offers
  "Continue in background". Once the dialog closes, one toast follows the import,
  through `importToast` in `src/features/networks/import-toasts.ts`: "Importing
  <file>.", replaced in place by "Imported <name>." with an Open action, or "Could not
  import <file>." with `importFailureWords`' reason. A name taken while the import
  waited offers "Import as <next free name>", which sends the file again under it. A
  reload loses the toast.
- **A one-off landing summary travels in router state,** not the cache or the URL:
  the import passes the finished `NetworkImport` as
  `HistoryState.imported`, declared in `network-import.ts`, and `ImportedSummary` on the
  network page reads it and clears it on Dismiss by replacing the history entry.
- A form dialog stays open while it submits: Cancel is disabled and the dialog ignores
  Escape, outside clicks and its close button until the submission settles, including
  the invalidation after it. Otherwise a request finishing after a cancel closes a
  reopened dialog and navigates anyway.

## UI

- Add components with `pnpm dlx shadcn@latest add <component>`. Hand-write one only
  when the registry has no equivalent and the piece is domain-free; it goes flat
  beside the CLI output in `src/ui/components/`. A hand-written file opens with a
  comment saying so, and a CLI file carrying a hand edit opens with a comment naming
  the edit, because `--overwrite` silently discards it. These headers are a
  constraint the code cannot state, so they pass the root Comments test.
- `style: "base-nova"` in `components.json` -> Base UI, Phosphor icons. **Never Radix,
  never Lucide.** Biome's `noRestrictedImports` in `biome.json` bans `@radix-ui/*`,
  `radix-ui`, `lucide-react`, `lucide`, `axios`, `ky` and `@tanstack/react-start`
  everywhere Biome lints. That list is the one place the bans live.
- The ban is on imports, not on the lockfile: `cmdk` depends on
  `@radix-ui/react-dialog`, so Radix packages in `pnpm-lock.yaml` are expected.
- Flat directory. Not atomic design. `src/ui` holds `styles.css` and the CLI's alias
  directories, `components/`, `hooks/` and `lib/`, each flat. `check:boundaries` fails on
  a nested directory or a file anywhere else in `src/ui`.
- Five CLI files (`breadcrumb`, `field`, `input-group`, `label`, `sidebar`) trip
  Biome's recommended rules; the `overrides` entry in `biome.json` turns those rules
  off for those files only. A newly added component that trips a rule joins that
  list; its bans still apply. `scroll-area` arrives with an unused React import that
  `tsc` refuses; delete it.
- **The shell has two sections, Projects and Frameworks.** `sectionOf` in
  `src/features/shell/section.ts` reads the section from the path, and the root
  crumb, its switcher and the rail all follow it: under `/frameworks` the rail is the
  frameworks tree, everywhere else the project tree. A new section joins `SECTIONS`
  there.
- No domain types in `src/ui`. If a component needs to know about a `Network`, a `Run`
  or a `Component`, it belongs in `src/features`. The check enforces this through the
  import ban on `src/sdk`; it does not police identifiers by name.

### Shared pieces

Use these rather than writing the markup again. A second copy of any of them is a review
finding.

| For | Use | From |
| --- | --- | --- |
| A file input as a drop zone: idle with "Choose file" (and "Choose folder" given `onFolder`), a drag over it, a loaded file's name and size with "Choose another", and refused; the drop target is the caller's, and `buttonLabelledBy` names its file button by the field's label | `FileDropZone` | `ui/components/file-drop-zone` |
| A drop target for a drag that holds files: `over` without flicker across children, and the drop's files and entries, read during the event (a folder is an entry with `isDirectory`), and `reset()`, which a target that closes calls, since a drag over it then gets no `dragleave` | `useFileDrop` | `ui/hooks/use-file-drop` |
| A drop of files anywhere on the window: one target in `ShellLayout`, cancelling the browser's default for a drag of files, with an overlay naming what the drop does; a page registers `{ label, accept, onDrop }`, the deepest route's handler wins, a drop of one file outside `accept` is refused with a toast, and no drop is taken while a dialog is open | `useWindowDropHandler`, `WindowDrop` | `features/shell/window-drop` |
| The files of a chosen folder (`<input webkitdirectory>`) or a drop (entries read in batches until empty): the given extensions kept, ignoring case, dot-paths and the rest left out and counted by extension, each file's path below the one folder chosen or dropped | `collectFiles`, `countLeftOut` | `lib/collect-files` |
| A tree of rows with check boxes: a folder's box selects or clears every row below it and shows `[-]` for some, "Select all" with the count selected; each row's content is the caller's | `CheckTree` | `ui/components/check-tree` |
| A file size in decimal units ("2.4 MB") | `formatSize` | `ui/lib/format-size` |
| Opening the Import networks dialog from anywhere: the folder picker (called from the click that asks for it), or a source already in hand | `chooseFolderToImport`, `openImportNetworks` | `features/networks/import-networks-opener` |
| A status (run, network) | `StatusPill`, `StatusDot`, given a tone; the feature keeps only its status→tone map | `ui/components/status` |
| An error banner | `Alert variant="destructive"`, not a hand-made `role="alert"` box | `ui/components/alert` |
| A link inside text | the `text-link` utility class | `ui/styles.css` |
| A page section and its heading | `PageSection` (named by its heading), `SectionLabel`, inside `PageBody` | `ui/components/page-header` |
| A count with its noun | `plural(count, one, many?)`; a bare count is `formatCount` | `lib/format-number` |
| A draft's list of changes | `ChangeList`, `ChangeRow`, `OpBadge` | `features/components/change-list` |
| A node in the rail | `TreeToggle`, `TreeCount`, `TreeMessage`, `useOpenWhen` | `features/explorer/tree` |
| A picker in the breadcrumbs | `CrumbPicker`, `PickerItem` | `features/shell/crumb-picker` |
| A card on hover or focus | `HoverCard`, `HoverCardTrigger`, `HoverCardContent` (Base UI's preview card) | `ui/components/hover-card` |
| A Copy button with its toast | `CopyButton` | `features/runs/copy-button` |
| One toast that follows a long job, replaced in place: pending, then success or failure, each with an optional description, action, duration and `dismissible` (`false` stops a swipe closing it), and dismissed when the job shows elsewhere | `progressToast` | `lib/progress-toast` |
| A folder import started, stopped, retried or shown again from anywhere, its rows read with `useSyncExternalStore`, and its toast while the dialog does not show it | `startFolderImport`, `stopFolderImport`, `retryFolderImport`, `useFolderImport` | `features/networks/folder-imports` |
| A network import's toast (Importing, Imported with Open, Could not import with "Import as <next free name>" for a name taken at the upload or while the import waited, and "Choose framework" for a file the framework cannot read when the caller passes `chooseFramework`), and a whole import run in the background behind it | `importToast`, `importInBackground` | `features/networks/import-toasts` |
| The framework an import preselects (PyPSA if installed, else the only one), and the `.nc` and size check of an import's file | `preselectFramework`, `fileProblem` | `features/networks/network-import` |
| Saving a `Blob` as a file | `saveFile(fileName, blob)` | `lib/save-file` |
| A run's solver log | `runLogQueryOptions`, `useFollowRunLog`, `latestAttemptLines`, `LogLines` | `features/runs/solver-output` |
| A run's pill, previewing its log while in flight | `PreviewedRunPill` | `features/runs/run-log-preview` |
| A write's `If-Match`, and refreshing every read under the network after it | `ifMatch(version)`, `settle(queryClient, network)` | `features/series/series-write` |
| A whole series, read in windows at one version (the latest, or a pinned `version`), and its statistics; with `output`, a solve's output series from that version's results | `seriesQueryOptions`, `readSeries`, `seriesStatistics` | `features/series/series-read` |
| A series CSV or its template, and reading a CSV back once into a `CsvTable` (rows, delimiter, column count) whose labels column is read | `seriesHeader`, `writeSeriesCsv`, `parseCsv`, `readLabels` | `features/series/csv` |
| A column of values from a CSV, each with its file row, and its `name [unit]` header | `readValueColumn`, `readValue`, `readSeriesHeader` | `features/series/csv` |
| A CSV text cell guarded against a spreadsheet's formulas with a leading `'`, even one that already opens with `'`, and the one `'` removed on reading; every CSV writer and reader uses this pair | `guardFormula`, `unguardFormula` | `lib/formula-guard` |
| A component file read into rows of cells by header, each with its file row: CSV through `parseCsv`, or JSON as an array or one object per line; a byte-order mark stripped | `readComponents` | `features/components/import/read-components` |
| A component file's headers matched to a type's fields: the attribute name, then a port family's pattern, then a display name the grid shows, then either as `name [unit]` in the field's unit; unknown, output and `unmapped` columns, and a `name [unit]` in another unit, ignored with a warning | `mapColumns` | `features/components/import/map-columns` |
| A component file planned row by row against the type's rows as the draft leaves them, under Update, Skip or Rename: new, changed, unchanged, skipped or refused, with only the values it changes, its problems and its warnings. A CSV cell reads a decimal comma under `;`, `inf` and `nan`, and `yes`/`no`/`1`/`0` for a bool; an empty cell or the export's `series ·` and `curve ·` labels leave the field, a JSON `null` clears it, a value equal to the default of a field left unset changes nothing, and a cell where the component holds a series is skipped with a warning. A reference to a component that is not there refuses the row when required and warns when advisory, a name the file creates counting while its row stays new; a JSON curve of two or more numeric points is applied and a JSON array of the network's timestep count becomes the row's `series`, both refused from CSV; given a `seriesRefusal`, each array is left out with it as a warning | `planImport` | `features/components/import/plan-import` |
| The names a type's references may take, for `planImport`: the referenced types' rows as the draft leaves them, and the standard types where a reference takes the catalogue | `referencedTypes`, `referenceNames` | `features/components/import/reference-names` |
| The port-family member a key names, described as the family's base is | `familyMember` | `features/components/grid/grid-fields` |
| A component file's plan written into the draft in one pass: a create for each new row, a changed row merged into the draft's create, or into its update with each field's `before` the saved value; refused, unchanged and skipped rows left out; and its series arrays written into the series draft over every timestep | `applyImport`, `applySeries` | `features/components/import/apply-import` |
| Importing a type's components from a file: one `.csv` or `.json` of at most 5,000 rows and 5 MB, dropped or chosen; the review of every row under Update existing, Skip existing or Rename; one `updateDraft` of the rows not refused, and one series draft write of their series arrays, which are left out while the series draft is on another version than the network's; and the toast whose "Undo import" puts both drafts back unless either changed since; "Download template" saves `componentTemplate` as `<type>-template.csv`; given `dropped`, it opens on that drop, taken as a drop on the dialog is | `ImportComponentsDialog` | `features/components/import/import-dialog` |
| A type's import template: one CSV header line, `name` then the type's input fields by attribute name in grid order (ranked first), with no port-family member, since a family is open-ended | `componentTemplate` | `features/components/import/template` |
| An uploaded series file: one column of values, or timestep and value pairs, read from the columns given, by default the first one or two | `readSeriesCsv`, `defaultSeriesColumns` | `features/series/csv` |
| A CSV wider than its reading needs: a preview of a table's first rows whose column headers are clicked to give each a role | `ColumnPicker` | `features/series/column-picker` |
| Timestep and value pairs put in axis order, date-times matched with or without seconds | `matchTimesteps` | `features/series/match` |
| Filling a series' gaps forward, back, linearly or with a constant | `fillGaps` | `features/series/fill` |
| A series' statistics as tiles | `Statistics` | `features/series/series-statistics` |
| Writing one series from a dialog: the locked dialog, the save (If-Match, no-op skip, stale Reload, refusals), the version title and description following the dialog's text until edited, the footer | `SeriesWriteDialog`, `useSeriesSave`, `SaveProblems`, `VersionTextFields`, `SaveFooter` | `features/series/series-save` |
| Writing many whole series as one `PATCH …/series`: If-Match, an empty patch not sent, stale Reload, refusals listed by component | `useSeriesPatch`, `SaveProblems` (`problems`) | `features/series/series-save` |
| One attribute across a type as a CSV: `timestep` then a column per component headed `name [unit]`, read back and planned against the held series (one match, one fill, no-op columns left out) | `writeWideCsv`, `readWideCsv`, `planWideUpload`, `WideUploadDialog` | `features/series/csv`, `wide-upload`, `wide-upload-dialog` |
| The wide template, Download all and Upload for all buttons, shared by the series sheet and the grid page | `WideTemplateButton`, `wideTemplate`, `DownloadAllButton`, `UploadAllButton`, `saveCsv` | `features/series/wide-series-actions` |
| Whether another network's axis is the same, and the series a network offers to copy | `axisDifference`, `copySources` | `features/series/copy-source` |
| A series' side sheet, opened from a grid cell; read-only for an output or a version that is not current | `SeriesSheet` | `features/series/series-sheet` |
| Whether a series is shown read-only, its badge, and the version it shows ("Output of run <id>, version <n>") | `isReadOnly`, `ReadOnlyBadge`, `ShownVersion` | `features/series/shown-version` |
| One attribute's series across a type, read in windows at one version (or pinned, or an output from results, as `seriesQueryOptions`) | `attributeSeriesQueryOptions`, `readAttributeSeries` | `features/series/series-read` |
| A network's series draft, held in IndexedDB; read once loaded outside React, or awaited until it is | `useSeriesDraft`, `editSeriesDraft`, `writeSeriesDraft`, `readSeriesDraft`, `loadSeriesDraft` | `features/series/series-draft-store` |
| A spreadsheet paste as cell edits, a Fill down or Set range dialog, the list of cells that are not numbers | `pastedEdits`, `RangeDialog`, `CellProblems` | `features/series/series-grid-tools` |
| The series draft's bar, saved as one `PATCH …/series` of each edited series in full | `SeriesDraftBar`, `draftPatch` | `features/series/series-draft-bar`, `series-draft-save` |
| The series draft saved straight after a component save that started from its base, as the next version with that save's `If-Match`; a draft on another base is left alone, and one refused keeps its own bar, rebased onto the component save's version | `saveSeriesDraftAfter` | `features/series/series-draft-save` |
| A text editor over a grid cell, committing on Enter or a click elsewhere | `TextEditor` | `features/components/grid/editors` |
| A bool field's checkbox: the effective value, an unset one muted with "default", and a reset to unset | `BoolToggle` | `features/components/bool-toggle` |
| A pop-out tool beside a field's input: the helper type, the helpers a field offers, and its button and popover | `FieldHelper`, `helpersFor`, `FieldHelperButton` | `features/components/field-helper` |
| A `capital_cost` from an overnight cost, rate, lifetime and FOM: the annuity, the cost and its factors, the inputs remembered per type, the panel that hands back the value, the field helper that offers it, and the toolbar action that writes one value for each selected row (per km reads each row's length) | `annuity`, `calculateCost`, `CostCalculatorPanel`, `costCalculatorHelper`, `BulkCostCalculatorButton` | `features/costs/annuity`, `cost-calculation`, `cost-calculator-panel`, `cost-calculator-helper` |
| A newer release on the user's channel, as a dismissable banner with the upgrade command; hidden when `window.desktop` exists | `UpdateBanner`, `isInDesktopApp`, `DesktopBridge` | `features/updates/update-banner`, `desktop-bridge` |
| A version's summary (time axis in words, component counts in the framework's order, a run's outcome) | `VersionSummary` | `features/versions/version-summary` |
| A version named by project, network and version id, and the only queries for its body, read once | `VersionRef`, `versionBodyQueryOptions`, `versionBodySuspenseQueryOptions` | `features/versions/version-body` |
| A link to a version's page | `VersionLink` | `features/versions/version-link` |
| One version's component types as a rail, each opening its grid read-only at that version, and the prefetch of that grid; the run page's solved grid is one | `VersionTypeRail`, `prefetchVersionGrid` | `features/versions/version-type-rail` |

## Grids

Call sites use `DataGrid<TRow>` from `src/lib/data-grid` with `DataGridColumn<TRow>[]`,
a `rowId`, and the rows straight from a query. Do not move the wrapper into `src/ui`.

- Columns take edition-neutral options: `filter: "set"`, `groupBy`, `numeric`. The
  wrapper translates them for the edition it has; community maps a set filter to a
  text filter and drops grouping. Never pass an enterprise option through.
  `pinned`, `hide` and `headerSubtitle` (a second line under the header's name) work
  in either edition, and the grid's `actions` slot puts controls in the toolbar
  beside the Export menu.
- `first` keeps the rows it holds for above the rest under any sort, as the
  projects grid keeps `<No Project>` first.
- A long text column sets `wrapText` and `autoHeight`, so its rows grow to fit.
  `fitRows` sizes the grid to its rows instead of filling its parent, for a short
  list on a page that scrolls.
- `exportName` adds an Export menu: JSON, CSV (selected columns) and CSV (all
  columns, hidden ones too), each of the rows the grid shows, in its order, but those
  `exportRow` refuses. A CSV holds each column's `exportValue(row)` if it sets one,
  else its value (a `valueFormatter`'s if it has one, else a `valueGetter`'s, never a
  renderer's), and leaves out a column with `exported: false`, such as a column of row
  actions. Its header is the column's `exportHeader`, else its `headerName`, so a grid
  whose CSV is read back sets both and every other grid keeps its display headers. A
  text value goes through `guardFormula`, so a spreadsheet does not run it as a formula.
  JSON holds `exportJson(row)` for each row, the row itself by default; the component
  grids pass the component body. Excel export is enterprise-only and is not offered.
- **A component grid's CSV reads back through the import as all unchanged.** Its headers
  are attribute names (`name` for the name), an unset field is empty rather than its
  default, a series or a curve is the label the import skips, and the editing grid
  leaves out the rows its draft deletes (`exportedRow`).
- Cell renderers type their props as `DataGridCellProps<TRow>`; `data` is optional.
- **A control inside a cell opens that cell's editor with `startEditing(props)`** from
  `src/lib/data-grid`, passing the renderer's own props, as the reference cells' caret
  does. Do not hand the grid API to features through the column context. If a second
  grid wants the same control, move it into the wrapper as a column option.
- **A popover an editor opens carries `editorPortalClass`** from `src/lib/data-grid`.
  It renders in a portal outside the editor, and the grid ends the edit on a mousedown
  outside the editor unless the target sits inside that class, so the cell editor
  passes it to `FieldHelperButton` as `popupClassName`. `TextEditor`'s `addon` puts a
  field's helper buttons beside the input, and commits a helper's value in place of the
  text typed.
- Community has no clipboard or range selection. `onPaste(text, cell, rows)` hands over
  the text pasted while a cell has focus and no editor is open, read from the paste event
  (not the async clipboard API, so a test drives it with `userEvent.paste`), with the ids
  of the rows shown from that cell down, in their order, so a paste can skip the rows a
  filter hides. `onCellFocused` reports the focused cell; what a paste or a range does is
  the caller's.
- `onSpace(row)` on a column runs when Space is pressed on its focused cell with no
  editor open, as a bool cell flips itself. `equals` decides whether a cell's value
  changed; a renderer that shows more than its value, as a component field's cell
  shows a set value apart from its default, sets it so the grid redraws the cell when
  the row changes.
- `columns` must be a module constant or memoised: a new array re-applies the
  column definitions.
- The theme is `themeQuartz` with every colour a token through `var()`, so light and
  dark follow `styles.css`.
- **The fork seam is `edition.ts`.** Here it answers `"community"` with a selective
  set of community modules. A licensed fork adds `ag-grid-enterprise` to
  `package.json` and replaces that one file with one that sets the key, imports the
  enterprise modules lazily and answers `"enterprise"`. The wrapper imports nothing
  from `src/sdk`, so a one-file fork takes its key from a build-time `import.meta.env`
  value; a key the API serves at runtime also changes `register.ts` or `main.tsx`.
  Call sites and the theme do not change. `registerGridModules()` is awaited in
  `main.tsx` before the first render, because a grid reads its modules once, at
  creation.
- Add a module to `edition.ts` when a wrapper option needs it; the dev validations
  fail the tests otherwise.
- **A component grid opens on the fields the framework ranks.** `gridFields` puts the
  ranked inputs, then the ranked outputs, in `default_rank` order, then the rest as
  declared. `defaultColumns` shows the ranked fields, the required ones, any a row sets,
  any the solved grid holds a series for, and PyPSA's unit-commitment fields once a row
  is `committable: true`. A port-family member takes no rank from its base. The add sheet's
  Common fields are the ranked fields and the columns shown.
- **A component grid with room to spare opens on more columns.** The grid reports its
  width once, through `onMeasured`, and `fillToWidth` adds the hidden fields in order
  while the next one fits. A choice the user made is kept as it is. An editing grid
  puts an empty `fill` column before its pinned row actions, so the rows' lines reach
  them however few columns show. A test sets the width with `stubGridWidth`.

## Copy

- Sentence case for buttons, headings, menu items and dialog titles: "New project",
  "Delete project", "Go to Projects" (Projects is the page's name).
- British spelling.
- Dates as `d MMM yyyy` ("26 Sep 2026"), through `formatDate` in
  `src/lib/format-date.ts`. `Intl`'s `en-GB` short month is "Sept", so do not swap it in.
- Toasts are one short sentence with a full stop: "Created Iberia 2035.",
  "Deleted Sandbox.".
- The reserved project is `_unassigned` on the wire and `<No Project>` on screen.
  Never show the token. `projectLabel` in `src/features/projects/reserved-project.ts`
  is the one place it is translated, and the API sends no flag, so
  `isReservedProject` is the one place it is recognised.

## Devtools

The TanStack devtools are not rendered. The packages stay installed, so enabling them
locally is a paste into `src/main.tsx`, beside `<RouterProvider>`, and never committed:

```tsx
import { TanStackDevtools } from "@tanstack/react-devtools";
import { ReactQueryDevtoolsPanel } from "@tanstack/react-query-devtools";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";

<TanStackDevtools
	config={{ position: "bottom-right" }}
	plugins={[
		{ name: "TanStack Router", render: <TanStackRouterDevtoolsPanel router={router} /> },
		{ name: "TanStack Query", render: <ReactQueryDevtoolsPanel /> },
	]}
/>
```

`main.tsx`, not `__root.tsx`: rendered inside the route tree they throw on unmount
under jsdom, which fails every `renderWithRouter` test.

## Testing

- Vitest + Testing Library + the generated MSW handlers and faker factories. The
  whole UI can be built and tested with no backend running.
- Tests sit next to the code they cover, as `*.test.ts(x)`. **Test through what the
  user sees**: a screen through `renderWithRouter`, not its internal functions. A
  test of a single function is for logic that warrants pinning on its own, like
  `formatDate`. Structure tests with bare `// Arrange`, `// Act`, `// Assert`.
- **Render through `renderWithQuery` or `renderWithRouter` from `src/test/render.tsx`**,
  not Testing Library's bare `render`. Changing either is a decision, not a fix. Both
  supply a per-test `QueryClient` with retries off, so a test fails on an error
  response instead of stalling behind retries, and with the app's `staleTime`, so a
  component mounting after a loader's prefetch does not fetch again.
  `renderWithRouter({ initialLocation })` renders the app's own route tree, loaders
  and layout included; use it for anything a route renders.
- A test router comes from the app's `getRouter` with a memory history, never from
  its own `createRouter` call, so the router options tests run under cannot drift
  from the app's.
- `src/test/setup.ts` shims what jsdom lacks (`matchMedia`, `ResizeObserver`,
  `scrollIntoView`, `getAnimations`, `scrollTo`), swaps jsdom's `FormData` for Node's,
  and clears `localStorage`, the
  root's classes and Sonner's toasts after each test.
- `src/test/server.ts` composes the generated per-tag handlers; override one endpoint
  for a single test with `server.use(...)`.
- Build bodies with `src/test/fixtures.ts` (`project`, `projectPage`, `network`,
  `networkPage`) and pass them to the generated handlers:
  `server.use(getListProjectsMockHandler(projectPage([...])))`. Never assert on names
  or `total` from a faker body: they are random, so `_unassigned` never appears in
  them and a listing's `total` is unrelated to its items.
- `fieldReference(componentType, overrides?)` in `fixtures.ts` builds a required
  component reference, and `portFamily(name, base, overrides?)` an input port family
  whose `pattern` matches PyPSA's numbered members.
- `storeDraft` and `storedDraft` in `src/test/draft.ts` write and read a draft under
  the store's key (Iberia 2035 / iberia-base, `v-8`, by default).
- A component draft the browser will not store is kept in memory for the page's life,
  and the first such write warns once, as the series draft's store does.
  `forgetUnstoredDrafts`, which `setup.ts` calls after each test, empties that memory
  and the warning.
- `serveIberiaWithBase()` and `renderComponentGrid(type?)` in `src/test/networks.ts`
  serve Iberia 2035's two networks and open a component grid on iberia-base.
- `arrangeSeries()`, `serveSeries(values, labels)` and `openSheet(buttonName)` in
  `src/test/series.ts` serve a generators grid with a series and open its side sheet;
  `serveTypeSeries(series)` answers the generators' p_max_pu across components, and
  `capturePatches()` records each `PATCH …/series`.
- jsdom has no IndexedDB, so `src/test/indexed-db.ts` stands in for the calls the series
  draft store makes, and `setup.ts` empties it after each test. A reload is
  `unmount()`, then `forgetLoadedSeriesDrafts()`, then a fresh render.
- `new FakeLog().serve()` in `src/test/run-log.ts` answers `GET /runs/{id}/log` as the API
  does; `write`, `numbered`, `retry` and `ended` drive it, and `reads` records each query.
  `src/test/server.ts` answers every other run with an empty, complete log, because the
  generated one is random and the Log tab polls until it is complete.
- **A multipart upload is tested with Node's `File`,** from `node:buffer`, cast to
  `File`: Node's fetch, which MSW answers, cannot read the bytes of jsdom's, and jsdom's
  `FormData` sends it as `"[object File]"`, hence the swap in `setup.ts`. The handler
  reads the body with `request.text()` and matches the part's `filename`, because Node's
  multipart parser fails on it under jsdom. Fake a size with
  `Object.defineProperty(file, "size", …)`. `new-network-import.test.tsx` has the pattern.
- jsdom has no `DataTransfer`. `drop(...items)` in `src/test/drop.ts` builds one for
  `fireEvent.dragEnter`, `dragOver` and `drop`, with `files`, `types` and `items` whose
  `webkitGetAsEntry` gives file and directory entries. `directory(name, children)`
  makes a folder, which reads at most 100 entries a call, as a browser's does, and shows
  in `files` too. `fakeFile` is Node's `File`, `unreadableFile` one whose entry fails
  its read, and `textDrag()` a drag of text.
  `chosenFolder(directory(...))` gives the files a folder picker hands over, each with
  its `webkitRelativePath`, for `userEvent.upload`; `droppedEntries(...)` gives a drop's
  entries. `setup.ts` forgets the folder imports, then closes the Import networks
  dialog, after each test. A test that ends with an import still polling leaks into
  the next, so answer its last upload with an import that has ended.
- Answer a refusal with `problemResponse(status, slug, detail)` from
  `src/test/problem.ts` in a hand-written `server.use(http.x(...))`; the generated
  handlers only answer success.
- Open a menu inside the shell with `await userEvent.click(trigger)`. jsdom measures
  every element as zero, so without `src/test/setup.ts` moving each `role="separator"`
  box off the origin, every pointer would land on the shell's resize handle, which calls
  `preventDefault` on the `pointerdown` a Base UI menu opens on.
- Keep the reserved-project default listing in `src/test/server.ts` ahead of the
  generated handlers: the explorer reads pages until `total`, and the generated
  `total` is a random integer, so without it every test that renders the shell hangs.
  The default framework listing beside it, PyPSA alone, keeps the frameworks rail and
  the framework picker (shown only for more than one) the same on every run.
- MSW is set to `onUnhandledFrame: "error"` in `src/test/setup.ts` — a test hitting an
  unmocked endpoint is a missing handler, not a warning. `check:boundaries` fails if
  that setting changes.
- Grid tests: `src/test/setup.ts` calls `configureGridForTests()`, which suppresses row
  virtualisation, parents popups on `document.body` (jsdom gives the unstyled grid no
  offset parent), gives each cell a one-pixel box (ag-grid closes, every 200 ms, a
  popup editor whose cell measures zero, which would drop any edit slower than that)
  and makes ag-grid's
  dev validations throw, so an option whose module
  is missing fails the run. The tests are edition-aware rather than unchanged by a
  fork: shared fixtures carry no edition-specific option, and a test of one asserts
  per `gridEdition()`. Keep grid fixtures to ten rows or fewer (a jsdom grid of 200
  rows takes minutes) and assert through `gridTestId` from
  `#/lib/data-grid/testing`.

## End-to-end tests

The design is `docs/specs/2026-10-07-end-to-end-journeys-design.md`.

- Playwright journeys live in `e2e/*.spec.ts`, one file per area, with fixtures,
  the server, seeding and the visual helper in `e2e/support/`. They are outside
  `src/`, so the boundary check does not apply; Biome and `tsc` do.
- **They drive the real backend.** Each Playwright worker starts
  `tz-ps-composer serve --no-open` on a free port with a fresh temporary git
  warehouse (`TZ_PS_COMPOSER_CONFIG`), which serves the bundled build and the API
  from one origin. A test that needs an empty warehouse, or snapshots a listing, sets
  `test.use({ isolatedServer: true })` for a server of its own. Others share the
  worker's and name their data uniquely. It runs the backend venv's script with
  `uv run --no-sync`; a sync there would strip `pre-commit`.
- Seed over HTTP through `e2e/support/seed.ts`, typed with the generated model types.
  `iberia()` builds the network most journeys use. The only request interception is
  `page.route` on `/api/**`, for failures the real backend cannot produce on demand.
- Assert on roles, labels and visible text; grid cells by `[row-id] [col-id]`. Wait
  on what the user sees, never on a timeout.
- `quickstarts.spec.ts` builds PyPSA's three quickstarts through the UI. Quickstart 3
  downloads model.energy's 2011 Seville solar series (ERA5 by way of atlite; contains
  modified Copernicus Climate Change Service information) into the gitignored
  `e2e/.cache/`, checked by its SHA-256, and is not committed. Offline, a local run
  skips it with a note; in CI it fails.
- Root `make e2e` builds, bundles and runs the suite. `make -C frontend e2e` runs it
  against the bundle already there, after `pnpm exec playwright install chromium`, so a
  first run downloads the browser `pnpm install` does not. Neither is part of
  `make check`.
- **Visual baselines are renders** from the pinned Playwright image, in
  `e2e/__snapshots__/`. Only a run with `E2E_VISUAL=1` asserts them, which the CI job
  and the two targets below set; any other run, on Linux too, skips them.
  `make -C frontend e2e-visual` runs the `@visual` tests with that image's browser
  through Docker, and `make -C frontend e2e-update-snapshots` regenerates the baselines
  there. Take screenshots through `expectScreen` in `e2e/support/visual.ts`, which
  takes light and dark, masks server timestamps and waits out toasts.
  `@playwright/test`, `PLAYWRIGHT_IMAGE` in the `Makefile` and the image in `e2e.yml`
  move together.
- `e2e.yml` runs the suite in that image on a PR touching either stack. It is
  path-filtered, so it is not a required check.

## Docstrings

The root Comments rules, applied to TypeScript. **Write no more JSDoc than is
necessary.** A function, component or type whose name and signature say what it does,
or whose body is trivial, gets none, and that is most of them. Where one is earned, it
carries only what the reader cannot get from the name and the code, in the fewest
sentences: no restating the name, no `@param`/`@returns` that repeat the types, no
`@throws` for what the code does not guard, no history. Delete a JSDoc block that
paraphrases its name, including one a bot generated.

## Conventions

- **Formatting is Biome's, not yours**: tabs, double quotes, sorted imports. Run
  `biome check --write` rather than hand-formatting.
- **`biome.json`'s `$schema` version must match the installed `@biomejs/biome`**, or
  `check` fails to deserialize the config. Bump both together.
- **No `.gitignore` here.** The repo keeps one at the root; add frontend entries to its
  `## Frontend` section. Its Python block ignores `lib/` at any depth, and
  `!frontend/src/**/lib/` re-includes every one under `src/`; keep that negation.
- Biome's `files.includes` excludes `src/routeTree.gen.ts`, `src/sdk/generated/` and
  `src/ui/styles.css`. Moving any of them means moving its exclusion too.
- `scripts/` holds repo tooling run by Node directly, with no build step, so its
  TypeScript must be erasable: no `enum`, no `namespace`, no parameter properties.

## Known traps

`check:boundaries` checks both.

- When Recharts arrives, it expects the app to provide `react-is`: add it explicitly,
  matching the installed React version. The check runs once `recharts` is a dependency.
- `src/ui/styles.css` imports `shadcn/tailwind.css`. Several generated components use
  utilities defined there. Do not remove that import.

## Pre-commit and CI

- The root pre-commit config runs `biome check --write` on staged `frontend/` files. It
  rewrites them, so a commit that trips it aborts and the fixes need re-staging. It
  needs `pnpm install` first: `pnpm exec` resolves Biome from `node_modules`.
- `check:boundaries` is not a hook; it runs in `make lint`, as `lint.yml` does.
  `make -C backend lint` runs every hook but those in its `SKIP`, so a second Node
  hook would have to join that list too.
- `frontend.yml`, filtered on `frontend/**` and `contracts/**`, runs the SDK drift
  check, `typecheck`, `test` and `build`, then fails if the build changed
  `routeTree.gen.ts`. `build` is a gate of its own: an import can resolve for `tsc`
  and vitest and still fail the bundler.

## Pull requests

- A PR that changes what the app looks like embeds screenshots of the affected screens
  in its description, light and dark where the theme matters, at 1440x860. Take them
  from `make -C backend serve` (its data lives under `.context/`, so seed what the
  screen needs through the API) and `make -C frontend build preview`; `vite preview`
  proxies the API as the dev server does. The images live on the `pr-assets` branch
  under `pr-<number>/` and are linked as
  `https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/pr-<number>/<file>.png?raw=true`,
  because raw links do not render while the repository is private. Retake them when a
  change alters a screen.

## Style

- This repository will be public. No internal links, no private repository names, no
  colleagues' names in code or comments.
