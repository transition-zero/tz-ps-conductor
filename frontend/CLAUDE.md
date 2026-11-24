# Frontend

A React SPA for Conductor, served from the same origin as the API: in dev through Vite's
proxy, otherwise by `tz_ps_app`, which serves the build `make bundle` copied in. No
authentication, no tenancy, no user concept.

The root `CLAUDE.md` holds what spans the subprojects: pre-commit, secrets, specs,
comments and docstrings, and the CI rules every workflow in `.github/workflows/` follows.

Package-level files, which load only when a file in that directory is read:

- `src/routes/CLAUDE.md`: what a route file holds, and which components it sets.
- `src/test/CLAUDE.md`: the traps in the shared test setup, server and render helpers.
- `e2e/CLAUDE.md`: how a Playwright journey runs, seeds and asserts.

## Setting things up

**Router-only, not TanStack Start.** Add-ons that assume Start (deployment adapters,
server functions, `db`, auth) do not apply, and adopting Start is a deliberate change.

Configure every tool as close to its official quick start as possible: no custom
wrappers, tuned defaults, global error handlers or clever abstractions unless something
concrete demands it. Three things did, and are not up for casual removal: the SDK's
`client.ts`, `src/test/render.tsx` and `src/lib/data-grid`.

## Dependencies

Add a package only when the platform or an existing dependency cannot do the job in a
few lines. Check the browser and JavaScript built-ins first (`Intl`, `URL`, `fetch`,
`structuredClone`, `crypto.randomUUID`), then what is installed: formatting
`d MMM yyyy` is a month list, not `date-fns`. When a package is warranted, say in the PR
why the alternatives fall short, pin it exactly, and hold the `latest`-pinned packages
at their locked versions during the add, so the lockfile changes only by it.

## Commands

- **`engines.node` and `devEngines.runtime` in `package.json` stay identical**; pnpm 12
  enforces only the second. The range is where Node strips types by default, which
  `scripts/` needs. There is no `packageManager` pin: pnpm 12 answers one by rewriting
  the lockfile on every run.
- `vite dev` and `vite build` regenerate the route tree. The SDK is regenerated in
  `frontend-sdk/`: with `make -C frontend-sdk api` after a change to `contracts/openapi`,
  and with `make -C frontend-sdk grammar` after one to `contracts/grammar`.

## Layer rules

    routes -> features -> { ui, sdk }

The SDK is the `@tz-ps-conductor/sdk` package, not a directory under `src/`.

| Layer          | May import                                   |
| -------------- | -------------------------------------------- |
| `src/ui`       | only `src/ui`                                |
| `src/lib`      | `src/lib`, `src/ui`, the SDK                 |
| `src/features` | `src/features`, `src/lib`, `src/ui`, the SDK |
| `src/routes`   | anything but `src/test`                      |
| `src/*.ts(x)`  | anything but `src/features` and `src/test`   |
| `src/test`     | anything                                     |

`biome.json` holds the `src/ui`, `src/lib` and `src/features` rows as one
`noRestrictedImports` override each; the `src/ui` one bans `@tz-ps-conductor/sdk`.
Change a row there and in this table together.

- **An override replaces the top-level `noRestrictedImports` list rather than adding to
  it,** so each override repeats the global bans. A new global ban goes in every one.
- **Only tests import the SDK's `*.msw` and `*.faker` files.** The last overrides in
  `biome.json` repeat the top-level list and each layer's list with that ban, for every
  file but `*.test.ts(x)` and `src/test/**`. A new layer override, and a new global ban, needs its twin there.
- **The overrides catch only `#/` and `@/` paths, and the SDK's package name.** Cross a
  layer through an alias; a relative import that climbs into another layer is not caught.
- Only a test file or `src/test` imports `src/test`. A test file otherwise obeys its
  own layer's row: a `src/ui` test may not mock the SDK.
- `src/ui` imports nothing outside itself, nor outside `src/`. It is a package in
  waiting; keep it extractable by `git mv`.
- `src/ui` holds no data fetching and no domain types. A component that knows about a
  `Network`, a `Run` or a `Component` belongs in `src/features`.
- A new directory under `src/` is not a layer until it has a row here and, if it is
  restricted, an override.
- `ag-grid-*` and `ag-charts-*` are imported only under `src/lib/data-grid/`; tests
  import `gridTestId` from `#/lib/data-grid/testing`.
- `uplot` is imported only under `src/lib/chart/`, and a chart elsewhere is a `LineChart`.
- `@xyflow/*` is imported only under `src/lib/flow/`, and a graph elsewhere is a
  `FlowGraph`.

## The SDK

The SDK is `@tz-ps-conductor/sdk`, in `frontend-sdk/`, whose `CLAUDE.md` holds how it is
generated and refreshed. Import it by the path under its `src/`, without the extension:
`@tz-ps-conductor/sdk/generated/networks/networks`.

- **Never hand-edit `routeTree.gen.ts`.**
- **Never hand-write a request, or restate a type the contract describes.** Add the
  endpoint to the contract and use the generated hook.
- **`e2e/` and `scripts/` import the SDK with `import type` only.** Node and Playwright
  load them without Vite, and neither strips types from a `.ts` file under
  `node_modules`, so a value import fails at run time.
- **Calls are same-origin, under `/api`,** and no page lives under `/api`.
  `VITE_BASE_PATH` is Vite's `base`, which the router reads back as
  `import.meta.env.BASE_URL`; a build for a project site sets it to `/tz-ps-composer/`,
  and `VITE_API_BASE_URL` then names the API's origin plus `/api`.
- **Use the suspense builders**: `getXSuspenseQueryOptions` with `useSuspenseQuery` and
  `ensureQueryData`. The plain `getXQueryOptions` admit `skipToken` and do not
  type-check against `useSuspenseQuery`.

## Data loading

Route loaders prefetch; components read from the cache.

- A loader calls `ensureQueryData(getXSuspenseQueryOptions(...))` for what the page
  cannot render without, and `void prefetchQuery(...)` for what it can. The component
  calls `useSuspenseQuery` with the same options. A secondary read that must not
  suspend the page uses `useQuery(getXQueryOptions(...))`.
- Never write a hook around a generated builder. A plain function that returns query
  options is fine.
- **A loader that depends on a capability reads it on every navigation** with
  `loadCapabilities` (`src/features/capabilities/capabilities.ts`), not from the cache,
  so an open tab sees a restart onto other storage. A loader that combines the
  capabilities with what they describe reads both with `fetchFresh`. A component that
  reads a capability from the cache alone goes through its helper, such as
  `keepsHistory`, which counts a pending or failed read as available.
- Mutations use the generated hooks and, on success, invalidate by the generated key.
  The explorer and the pages read the same queries, so one invalidation refreshes both.
- A loader turns a 404 into the page's not-found with `notFoundFrom(error, names)` from
  `src/features/shell/shell-not-found.tsx`; any other error reaches the
  `errorComponent`.

## Forms

- **A form is made with `useAppForm`** from `src/features/forms/app-form.ts`, never
  TanStack's `useForm`. Use its `withForm` for part of one form and `withFieldGroup` for
  fields several forms share. Either takes `form` as a typed prop; never cast `form`.
  Its `fieldComponents` and `formComponents` stay empty until a second form needs the
  same field component.
- A panel that only computes a value for its caller is not a form.
- **A pop-out tool for a field is a `FieldHelper`, passed in by the page.** The grid and
  the sheet never import the feature behind it.
- **A form's refusal goes through `mapProblem`** in `src/features/forms/problem.ts`. A
  mutation with no form, such as an edit in place or a confirmed delete, calls
  `toastProblem` from the same file.
- Server refusals live in component state beside the form, not in its error map, held
  by `useRefusal` (`src/features/forms/refusal.ts`), and a field's refusal clears when
  that field is edited. A refusal the client builds itself goes in with
  `useRefusal().show`.
- **A field's error or warning is shown on its control by `FieldControl`,** never on a
  line below it: a red or amber border, and an icon whose tooltip holds the message,
  which is also the control's accessible description. Its one child must pass
  `className` and the `aria-*` props to the element that takes focus. A name input is
  `MessageInput`, which adds the warning for spaces at either end. `FieldMessage` shows
  only help text, never `FieldDescription` directly. A message for several fields or
  the whole form is a `FieldError`.
- **Names are trimmed, not refused,** with a warning for spaces at either end. A name in
  use is refused ignoring case, over the names already listed for that scope; the
  checks are in `src/features/forms/names.ts`. A create dialog suggests the next free
  `"New <thing> N"` with `nextNewName`.
- **A variant of a create reuses its form, not a copy of it,** as Duplicate and Edit
  reuse the Add component sheet through its `source`. Split one off only when its
  behaviour diverges.
- **A file input is a `form.Field` holding the `File`,** checked by its `onChange`
  validator. `accept` filters only the picker, and a drop goes around it, so the
  validator checks the extension too, ignoring case.
- **A file field is shown with `FileDropZone`, and its dialog takes a drop anywhere,**
  through `useFileDrop` on its `DialogContent`, ignoring a drop while the form submits.
  A drop goes through the same field and validator as the picker.
- **`NetworkDrop` takes a network file dropped on the window, and its header comment
  says where.** The component type page takes window drops of its own, `.csv` only, so
  a network file dropped there is refused.
- **A dialog opened from more than one place has one host in `ShellLayout`,** opened
  through a module store read with `useSyncExternalStore`, as `ImportNetworksHost` is.
  A dialog mounted per rail row cannot be that host.
- **The folder imports live in a module store, `folder-imports.ts`, not the dialog.**
  `startFolderImport` takes the `QueryClient` from `useQueryClient()`, since there is no
  global one. A run's toast neither times out nor swipes away (`dismissible: false`),
  so its failures and Retry stay in reach.
- **A long job is polled with `settleJob` over the generated call, not `useQuery`,**
  as `settleImport` does, so the wait survives the dialog unmounting. Once the dialog
  closes, one toast follows the job, replaced in place (`progressToast`).
- **A one-off landing summary travels in router state,** not the cache or the URL, as
  `HistoryState.imported` does.
- A form dialog stays open while it submits: Cancel is disabled and the dialog ignores
  Escape, outside clicks and its close button until the submission settles, the
  invalidation after it included. Otherwise a request finishing after a cancel closes a
  reopened dialog and navigates anyway.

## UI

- Add components with `pnpm dlx shadcn@latest add <component>`. Hand-write one only
  when the registry has no equivalent and the piece is domain-free; it goes flat beside
  the CLI output in `src/ui/components/`. A hand-written file opens with a comment
  saying so, and a CLI file carrying a hand edit opens with a comment naming the edit,
  because `--overwrite` silently discards it.
- Base UI and Phosphor icons, never Radix or Lucide. `biome.json`'s
  `noRestrictedImports` holds the bans. They are on imports, not the lockfile: `cmdk`
  depends on `@radix-ui/react-dialog`.
- Flat directories, not atomic design.
- **Warning text and solid dots are `warning`; borders, icons and rings are
  `warning-accent`,** as are the tints behind text (`bg-warning-accent/10`). `warning` is
  the darker colour that meets 4.5:1 on those tints; the accent meets 3:1 on white only,
  not on a highlighted rail row.
- A newly added CLI component that trips a Biome rule joins the `overrides` entry in
  `biome.json`, for that rule only.

### Shared pieces

Use these rather than writing the markup or the logic again. A second copy of any of
them is a review finding. Paths are under `src/`.

| For | Use | From |
| --- | --- | --- |
| A field's error or warning on its control, as a coloured border and an icon's tooltip; a name input with it | `FieldControl`, `MessageInput` | `features/forms/field-message` |
| A field's help text | `FieldMessage` | `features/forms/field-message` |
| A description's text box, three lines tall before it scrolls | `DescriptionTextarea` | `features/forms/description-textarea` |
| A file input as a drop zone; `buttonLabelledBy` names its file button by the field's label; `detail` replaces the chosen file's size | `FileDropZone` | `ui/components/file-drop-zone` |
| A drop target for files; a target that closes calls `reset()`, since a drag over it then gets no `dragleave` | `useFileDrop` | `ui/hooks/use-file-drop` |
| Whether focus inside an element came from the keyboard, not a click; `:focus-visible` cannot tell them apart in a text input | `useKeyboardFocusWithin` | `ui/hooks/use-keyboard-focus` |
| A drop of files on the window | `useWindowDropHandler`, `WindowDrop` | `features/shell/window-drop` |
| The files of a chosen or dropped folder | `collectFiles`, `countLeftOut` | `lib/collect-files` |
| A tree of rows with check boxes | `CheckTree` | `ui/components/check-tree` |
| A file size | `formatSize` | `ui/lib/format-size` |
| Opening the Import networks dialog | `chooseFolderToImport`, `openImportNetworks` | `features/networks/import-networks-opener` |
| A status (the feature keeps only its status→tone map) | `StatusPill`, `StatusDot` | `ui/components/status` |
| An error banner, not a hand-made `role="alert"` box | `Alert variant="destructive"` | `ui/components/alert` |
| A link inside text | `text-link` | `ui/styles.css` |
| A page section and its heading | `PageSection`, `SectionLabel`, `PageBody` | `ui/components/page-header` |
| Previous and Next over pages counted from 1, each off at its end and Next off while the count is unknown; a range text, the page's position, and a step that names the buttons | `Pager` | `ui/components/pager` |
| A count with its noun | `plural`, `formatCount` | `lib/format-number` |
| A draft's list of changes, and of its series; its counts | `ChangeList`, `ChangeRow`, `OpBadge`, `SeriesChangeList`; `draftLabel` | `features/components/change-list` |
| A node in the rail; its count, which hovering swaps for its actions trigger | `TreeToggle`, `TreeCount`, `TreeMessage`, `useOpenWhen`, `useScrollIntoViewWhenCurrent`; `TreeCountActions`, `TREE_COUNT_ACTION` | `features/explorer/tree` |
| The refresh after a write adds or removes a network: its project's list and the projects listing, which carries `network_count` | `invalidateNetworkLists` | `features/networks/network-lists` |
| A picker in the breadcrumbs | `CrumbPicker`, `PickerItem` | `features/shell/crumb-picker` |
| A card on hover or focus | `HoverCard`, `HoverCardTrigger`, `HoverCardContent` | `ui/components/hover-card` |
| A Copy button with its toast | `CopyButton` | `features/runs/copy-button` |
| One toast that follows a long job; `dismissible: false` stops a swipe closing it | `progressToast` | `lib/progress-toast` |
| A folder import, from anywhere | `startFolderImport`, `stopFolderImport`, `retryFolderImport`, `useFolderImport` | `features/networks/folder-imports` |
| A network import's toast, or a whole import behind it | `importToast`, `importInBackground` | `features/networks/import-toasts` |
| The formats the server imports, from the cache for a dialog or read fresh for a drop | `importableFormatsQueryOptions`, `readImportableFormats` | `features/capabilities/capabilities` |
| A new network's preselected framework; an import's formats for a file, its preselected format, its file check and its extensions | `preselectFramework`, `formatsOf`, `preselectFormat`, `fileProblem`, `fileExtensions`, `extensionWords` | `features/networks/network-import` |
| An import's Format select; the alert, with Try again, for a failed read of the formats | `FormatSelect`, `FormatsNotRead` | `features/networks/format-select` |
| Saving a `Blob` as a file; following a link to a file, so the browser writes it to disk while it arrives | `saveFile`, `downloadFile` | `lib/save-file` |
| A link to the API, for the browser to follow rather than the SDK to fetch | `apiUrl` | `@tz-ps-conductor/sdk/client` |
| Polling a job until it succeeds or fails | `settleJob` | `lib/settle-job` |
| The formats a network's framework exports, from the cache; an export, its toast and its download | `exportableFormatsQueryOptions`; `exportInBackground`, `exportLabel` | `features/capabilities/capabilities`; `features/networks/network-export` |
| A run's solver log | `runLogQueryOptions`, `useFollowRunLog`, `latestAttemptLines`, `LogLines` | `features/runs/solver-output` |
| A run's pill, previewing its log | `PreviewedRunPill` | `features/runs/run-log-preview` |
| A read-only grid of values, as tall as its rows up to ten, then scrolling; a column of values scaled by a divisor or formatted its own way, sorted by number, or of a key with a gap as "—"; a grid of values by shape, by component or by timestep, whose value over both shows a chosen component's timesteps; `compact` narrows a value column to 80 px, wrapping its header's name in smaller type, and a key column to 120 px; `headerHint` is a header's tooltip | `ValuesGrid`, `valueColumn`, `keyColumn`, `ShapedGrid` | `features/runs/cells` |
| A value or gap as text, a column's unit scaled with k, M, G or T (only `W`, `Wh` and `currency`), and a CSV of text and values in base units | `formatCell`, `scaleFor`, `writeCsv` | `features/runs/cells` |
| A small inline table of values, for a preview beside an editor | `CellsTable` | `features/runs/cells` |
| A grid's cells as text, in the order it shows them, once it has rendered (tests) | `findGrid`, `headersOf`, `rowsOf` | `test/grid-text` |
| The measures a run's results still wait on, and those they cannot have, with why; whether any is still computing | `StillComputing`, `Unavailable`, `isComputing` | `features/runs/still-computing` |
| Cancelling a run in flight, with its confirm dialog and refusal toasts | `CancelRunButton`, `CancelRunIconButton` | `features/runs/cancel-run` |
| A run's status as a dot or a pill | `RunDot`, `RunPill` | `features/runs/run-status` |
| A poll every 5 seconds while a read is active, which a 4xx answer stops; a note that a poll failed and the page shows the last answer | `pollWhile`, `RefreshFailed` | `features/runs/run-status`, `refresh-failed` |
| Whether an error is a 4xx answer, which the same request gets again | `isClientError` | `lib/client-error` |
| A workflow run's status as a pill; a node's or a step's, or its tone, word and pulse; its name, or "Unnamed run"; whether it is in flight; the seconds it took | `WorkflowRunPill`, `NodeStatusPill`, `describeNodeStatus`, `workflowRunName`, `isWorkflowRunInFlight`, `secondsTaken` | `features/workflow-runs/workflow-run-status` |
| A workflow's JSON form as a graph; a value of the form as a modeller writes it | `WorkflowGraph`, `formatWorkflowValue` | `features/workflow-runs/workflow-graph`, `workflow-values` |
| Which run a view's results are of, with its solve options, linked to the run | `ResultsOfRun` | `features/runs/results-of-run` |
| A network's runs, every page; the earlier succeeded run of a version's inputs with the same method and options, back to the version a method that writes inputs wrote | `networkRunsQueryOptions`, `repeatedRun` | `features/runs/repeated-run` |
| A field's description in a popover from a help button beside its label or in its column header; its backtick and tilde marks as code and subscript | `HelpPopover`, `DescriptionText` | `features/forms/help` |
| A component type's fields with their descriptions, the one query for them in `features/components` | `componentTypeQueryOptions` | `features/components/component-type` |
| A run's Method select, and why a method cannot run on a version | `RunMethodField`, `methodRefusal` | `features/runs/run-method-field` |
| A run's link to its results, to itself where its method writes inputs, or to its log; and when it ran | `RunLink`, `runFacts` | `features/networks/latest-run` |
| A run's method as its network's framework declares it, and whether it writes results; the version a succeeded run wrote | `useRunMethod`, `useRunMethods`, `writesResults`; `writtenVersion` | `features/runs/run-method`, `solved` |
| Whether a run is a power flow that did not converge at some timesteps, and its words | `isPartlyConverged`, `PARTLY_CONVERGED` | `features/runs/run-format` |
| Whether a network changed since its latest run; its runs in the History | `changedSinceRun`, `runHistoryQueryOptions` | `features/networks/latest-run` |
| How many series a network's index holds, in all or one type | `seriesCount` | `features/networks/network-components` |
| A write's `If-Match`, and the refresh after it | `ifMatch`, `settle` | `features/series/series-write` |
| A whole series, an input's or (at a named version) an output's, and its statistics | `seriesQueryOptions`, `readSeries`, `seriesStatistics` | `features/series/series-read` |
| One attribute's series across a type, an input's or (at a named version, its holders from `…/results/series:index`) an output's, read whole in parts of at most `PART_VALUES` values and a short URL each, a longer single series in windows of `PART_VALUES` steps, sized by `{ steps }`; the parts of a set of names | `attributeSeriesQueryOptions`, `readAttributeSeries`, `PART_VALUES`, `seriesParts` | `features/series/series-read` |
| A series CSV, its template, and reading a CSV | `seriesHeader`, `writeSeriesCsv`, `parseCsv`, `readLabels` | `features/series/csv` |
| A column of values from a CSV | `readValueColumn`, `readValue`, `readSeriesHeader` | `features/series/csv` |
| A CSV text cell guarded against formulas; every CSV writer and reader uses it | `guardFormula`, `unguardFormula` | `lib/formula-guard` |
| A component file read into rows | `readComponents` | `features/components/import/read-components` |
| A component file's headers matched to a type's fields | `mapColumns` | `features/components/import/map-columns` |
| A component file planned row by row | `planImport` | `features/components/import/plan-import` |
| The names a type's references may take | `referencedTypes`, `referenceNames` | `features/components/import/reference-names` |
| The port-family member a key names | `familyMember` | `features/components/grid/grid-fields` |
| A component file's plan written into the drafts | `applyImport` | `features/components/import/apply-import` |
| Importing a type's components from a file | `ImportComponentsDialog` | `features/components/import/import-dialog` |
| A type's import template | `componentTemplate` | `features/components/import/template` |
| Picking a CSV's columns from a preview | `ColumnPicker` | `features/series/column-picker` |
| A CSV's value columns fitted to a network's timesteps across years, resolutions, leap days, zones and DST, read once for many columns, with ISO times or a spreadsheet's day-first or month-first dates, another network's labels read as ISO alone; a file's all-empty columns; the columns that fit with nothing to choose; whether it holds times; its notes and its spans | `readAxis`, `fitTable`, `fitSummary`, `fileSpan`, `axisSpan`, `tableHeaders`, `timeColumnOf`, `blankColumns`, `exactFit`, `holdsTimes`, `byTimestep`; the series CSV reader both dialogs use, `readSeriesTable`; one series by its own labels, `fitSeries` | `features/series/fit` |
| A read-only graph of boxes, notes and groups, each placed below the one before it, a group's columns side by side inside it, a link drawn beside the column; a status pill in the header of a box or a group, a reason below its lines, and a strip of selectable dots below a group's lines; a box or group with lines or a reason expands to show each value in full | `FlowGraph`, `FlowItem`, `FlowLink`, `FlowStatus`, `FlowStrip` | `lib/flow/flow-graph`, `flow-layout` |
| A run of a stored workflow, with each variable's value and the step it stops after | `RunWorkflowDialog` | `features/workflows/run-workflow-dialog` |
| The run the editor started, polled while it is in flight, with its pill and its Cancel | `editorRunQueryOptions`, `EditorRunStatus` | `features/workflows/editor-run` |
| The workflows a project stores, as a section with the way into the editor of each | `ProjectWorkflows`, `prefetchProjectWorkflows` | `features/workflows/project-workflows` |
| A stored workflow, its list, and the draft a modeller opens it on | `storedWorkflowQueryOptions`, `storedWorkflowListQueryOptions`, `loadStoredWorkflow`, `buildStoredDraft` | `features/workflows/stored-workflow` |
| The check of the draft as it stands, run after a pause, and the refusal it puts on a field | `useWorkflowCheck`, `readRefusalOf` | `features/workflows/workflow-check` |
| Saving a workflow, as a first version or on the version the editor opened | `SaveWorkflowButton` | `features/workflows/workflow-save` |
| The way into the workflow editor of a project, as a link styled as a button | `NewWorkflowButton` | `features/workflows/new-workflow-button` |
| The steps a server installs, read once per reload; their groups, `Other` last; a step's label or its name | `stepListQueryOptions`, `stepListSuspenseQueryOptions`, `groupSteps`, `stepLabel` | `features/workflows/step-list` |
| A palette of those steps, by group, each with its description on hover; a step the editor cannot build is shown, disabled, with the reason in words, because a disabled button opens no hover card | `StepPalette` | `features/workflows/step-palette` |
| One control for each step parameter kind, keyed on the kind the server gives; `references` names the variables a reference may point at | `StepValueField` | `features/workflows/step-value-field` |
| A `Set`, `Add` or `Scale` change, whose `Set` takes text with `takesText`; the rows of a change step's attributes, each with its own identity so a rename keeps the focus, and a name another row holds refused | `ChangeField`, `AttributeChangesField`, `readChange` | `features/workflows/step-change-fields` |
| A workflow the modeller is building, in `localStorage` by project and workflow, with the place of each moved node and the version it was built on; a browser that refuses to keep it holds it in memory until the page closes | `useWorkflowDraft`, `readWorkflowDraft`, `writeWorkflowDraft`, `buildEmptyDraft`, `draftKey` | `features/workflows/workflow-draft-store` |
| A banner saying the workflow changed since the draft began, with Keep my draft and Discard my draft; it says nothing while either version is unknown or the two are the same | `DraftVersionBanner` | `features/workflows/draft-version-banner` |
| A banner saying the statuses belong to a run of another version, linking to the run; it says nothing while either version is unknown or the two are the same | `RunVersionBanner` | `features/workflows/run-version-banner` |
| The node statuses of a run, polled while it is in flight and left alone once it ends; no read while no run is named | `runNodesQueryOptions` | `features/workflows/workflow-run-statuses` |
| Adding, removing and changing a node of a workflow form, and the step ids that obey decision 20 of #956; the entries of a `**` parameter are keywords of their own, so `setChanges` replaces every keyword the step does not declare | `addNode`, `removeNode`, `changeNode`, `setKeyword`, `setChanges`, `setFinishedWhen`, `buildStepNode`, `buildLoopNode`, `buildStepId`, `findNode` | `features/workflows/workflow-edits` |
| A workflow layout with the places the code no longer holds dropped; the code wins, a node with no place takes the automatic one, and a node the graph draws for a held node, named `<node id>:<part>`, keeps its place | `reconcileLayout` | `features/workflows/workflow-layout` |
| A workflow's variables, and the network variables a reference may name | `WorkflowVariablesPanel`, `listNetworkVariables` | `features/workflows/workflow-variables-panel` |
| The types a variable holds, each with the label a modeller reads | `variableTypesQueryOptions` | `features/workflows/variable-types` |
| An expression field with the syntax check of #1197, completing the component types and fields of the workflow's framework through the shared editor; a workflow has no network at edit time, so the values a component holds are the one suggestion it leaves out | `ExpressionField` | `features/workflows/step-expression-field` |
| A field holding JSON, refused while the text is not JSON | `JsonField` | `features/workflows/step-json-field` |
| A line chart of a series, or of several over one axis with a legend and the span shown, reduced to each pixel's min and max; zoom by drag; points drawn over it, a `highlight` band over a range of steps, and a `compact` bare line | `LineChart`, `ChartLine`, `reduceMinMax`, `reduceLines` | `lib/chart/line-chart`, `lib/chart/reduce` |
| A series' statistics as tiles | `Statistics` | `features/series/series-statistics` |
| Writing one series from a dialog | `SeriesWriteDialog`, `useSeriesSave`, `SaveProblems`, `VersionTextFields`, `SaveFooter` | `features/series/series-save` |
| Loading one series from a CSV, fitted to the network's timesteps, as one version, or with `intoDraft` into the draft | `LoadSeriesDialog` | `features/series/load-series-dialog` |
| Importing a sheet of columns for one attribute: each column matched to a component by name or pointed elsewhere, fitted once, written as one `PATCH` of at most `IMPORT_CAP` values from `series:index` alone; the fit's choices and notes shared with the load dialog; the load dialog's file check and cap | `ImportSheetDialog`, `IMPORT_CAP`, `FitSection`, `fileProblem`, `MAX_BYTES` | `features/series/import-sheet-dialog`, `import-sheet`, `fit-section`, `load-series-dialog` |
| Writing many whole series as one `PATCH …/series` | `useSeriesPatch`, `SaveProblems` | `features/series/series-save` |
| One attribute across a type as a CSV | `writeWideCsv` | `features/series/csv` |
| Download CSV of the matched set, written by the server at the shown version: an input's after saving the draft, an output's from `…/results/series:csv`; and Import a sheet | `DownloadMatchedButton`, `ImportSheetButton`, `saveCsv` | `features/series/wide-series-actions` |
| Whether another network's axis is the same, and its series to copy, the same attribute first | `axisDifference`, `copySources` | `features/series/copy-source` |
| A series' side sheet, which edits one series in a grid of its timesteps | `SeriesSheet` | `features/series/series-sheet` |
| A paste no grid takes, as text: one that fits exactly goes into the draft as edits of the cells it changes, any other as a CSV file for Load from CSV or Import a sheet, whose `pasted` prop reads it as a drop; a paste with times, which a grid hands to the page | `usePastedText`, `pastedFile`, `pastedEdits`, `isTimedPaste` | `features/series/pasted-file` |
| Every series of one attribute, eight components at a time, an output's read-only: its search in the URL, its filters and its page | `AttributeSeriesPage`, `SERIES_SET`, `readSeriesSetSearch`, `filterFields`, `matchRows`, `pageOf` | `features/series/attribute-series-page`, `series-set` |
| A series grid's rows, cell renderer and editor, and its edits, Set, Fill down and Undo through the draft's one history; saved values with the draft's numbers over them | `timestepRows`, `ValueCell`, `SeriesCellEditor`, `SeriesEditContext`, `useSeriesCellEditing`, `withEditedValues` | `features/series/series-cells`, `use-series-cell-editing` |
| Whether a series is read-only, its badge and shown version | `isReadOnly`, `ReadOnlyBadge`, `ShownVersion` | `features/series/shown-version` |
| A network's draft, one IndexedDB record of its component entries and series edits, kept in step across tabs; a page's loader waits on `loadDraft`; the whole record, its component part and its series part; what a save sent, taken out of it; Discard, shown only once stored | `loadDraft`, `useDraftRecord`, `readDraftRecord`, `writeDraftRecord`, `clearSaved`, `discardDraft`; `useDraft`, `readDraft`, `writeDraft`, `updateDraft`; `useSeriesDraft`, `editSeriesDraft`, `writeSeriesDraft`, `readSeriesDraft`, `loadSeriesDraft` | `features/components/draft/store`, `use-draft` |
| Whether both parts of a draft rest on a version; its series, or one component, under the names a save gives them | `restsOn`, `afterBatch`, `seriesAfterBatch`, `savedName` | `features/components/draft/record` |
| A series grid's cells that are not numbers; its Copy (the selection, else Copy all with headers), Set selected cells, Fill down, Undo and selected count above it, Copy alone over a read-only grid | `CellProblems`, `RangeTools` | `features/series/series-grid-tools` |
| The draft's one bar, and its one Save, Discard and Re-apply | `DraftBar`, `DraftDialogs` | `features/components/draft-bar`, `draft-dialogs` |
| The one Save for a caller that must save before it goes on, such as a download or a series load | `SaveDraftDialog` | `features/components/save/save-draft-dialog` |
| The series part of a save, each series in full; a refusal's series location | `draftPatch`, `locateSeries` | `features/series/series-draft-save` |
| A text editor over a grid cell | `TextEditor` | `features/components/grid/editors` |
| A rectangle of grid cells a person selects and copies, as its row and column ids in display order; given to the editor of a cell it holds; Delete or Backspace on it; Ctrl/Cmd+D on it; Ctrl/Cmd+Z outside an editor; its right-click menu, with a page's own items built from it; the rectangle reported to a page's own toolbar | `DataGrid`'s `cellRange`, `CellRange`, `DataGridEditorProps.range`, `onCellRangeClear`, `onCellRangeFillDown`, `onUndo`, `menuItems`, `DataGridMenuItem`, `onCellRangeChange` | `lib/data-grid` |
| A paste laid out from the range's top-left, tiled across a larger range, with the cells past the grid's edge counted in a toast; a range's cells, each given its text; Paste in the right-click menu; Copy from a page's own toolbar; a paste on one cell, by key or menu, that the page takes whole | `DataGrid`'s `onPaste`, `takePaste`, `PastedCell`, `cellsOf`; `DataGrid`'s `handle`, `DataGridHandle` | `lib/data-grid` |
| Text set, cleared or pasted into component cells, skipping and listing what cannot take it, as one draft change | `planCells`, `toastSkipped`, `draftEdits().editCells` | `features/components/grid/bulk-edit`, `draft-edits` |
| A dialog that sets every selected cell to one typed value | `SetCellsDialog` | `features/components/grid/set-cells-dialog` |
| A draft's Undo, 20 whole drafts deep, components and series alike in the order of the edits, and its button in the draft bar; a change made around it, another network or an emptied draft clears it. The components layout holds the one history, and a series grid reaches it through `useComponentsEditor` | `useUndoHistory`, `UndoHistory`, `UndoButton` | `features/components/undo-history` |
| A bool field's checkbox | `BoolToggle` | `features/components/bool-toggle` |
| A pop-out tool beside a field's input | `FieldHelper`, `helpersFor`, `FieldHelperButton` | `features/components/field-helper` |
| A `capital_cost` from an overnight cost | `annuity`, `calculateCost`, `CostCalculatorPanel`, `costCalculatorHelper`, `BulkCostCalculatorButton` | `features/costs/annuity`, `cost-calculation`, `cost-calculator-panel`, `cost-calculator-helper` |
| A newer release, as a banner | `UpdateBanner`, `isInDesktopApp`, `DesktopBridge` | `features/updates/update-banner`, `desktop-bridge` |
| A version's summary | `VersionSummary` | `features/versions/version-summary` |
| A version's name and the only queries for its body | `VersionRef`, `versionBodyQueryOptions`, `versionBodySuspenseQueryOptions` | `features/versions/version-body` |
| A link to a version's page | `VersionLink` | `features/versions/version-link` |
| One version's types as a rail, and its grid's prefetch | `VersionTypeRail`, `prefetchVersionGrid` | `features/versions/version-type-rail` |

## Grids

Call sites use `DataGrid<TRow>` from `src/lib/data-grid`. Do not move the wrapper into
`src/ui`.

- Columns take edition-neutral options. Never pass an enterprise option through.
- **A control inside a cell opens that cell's editor with `startEditing(props)`.** Do
  not hand the grid API to features through the column context. If a second grid wants
  the same control, move it into the wrapper as a column option.
- Add a module to `edition.ts` when a wrapper option needs it.
- **A cell range is the wrapper's, and edition-neutral.** Community has no range
  selection or clipboard, so the wrapper keeps the range and copies it itself. A page
  never holds a copy of it: an editor gets it as `DataGridEditorProps.range`, and a menu
  item is built from it by `menuItems`. Never ag-grid's `cellSelection` or clipboard
  options, so a licensed fork may map the same props onto them.
- **The wrapper imports nothing from the SDK,** so a licensed fork that replaces
  `edition.ts` alone takes its key from a build-time `import.meta.env` value; a key the
  API serves also changes `register.ts` or `main.tsx`.
- **A component grid's CSV reads back through the import as all unchanged.** Its headers
  are attribute names, an unset field is empty rather than its default, a series or a
  curve is the label the import skips, and the editing grid leaves out the rows its
  draft deletes.

## Copy

- **Add no text a part does not need.** No help line that restates a field's label or
  says "Optional.", no dialog description of the obvious, no remark the user does not
  act on. Keep a line only for what the user needs and cannot otherwise know, such as
  a size limit, and put it in the control's own wording where it fits.
- Sentence case for buttons, headings, menu items and dialog titles: "New project",
  "Go to Projects" (Projects is the page's name).
- British spelling.
- Dates as `d MMM yyyy` ("26 Sep 2026"), through `formatDate` in `src/lib/format-date.ts`.
- Timestep labels, and the time axis summary that shows them, are simplified ISO: `YYYY-MM-DD HH:MM`,
  with `:SS` only when the seconds are not zero.
- Toasts are one short sentence with a full stop: "Created Iberia 2035.".

## Devtools

The TanStack devtools packages stay installed but are not rendered. Enable them locally
in `src/main.tsx`, beside `<RouterProvider>`, and never commit it. Not in `__root.tsx`:
inside the route tree they throw on unmount under jsdom, which fails every
`renderWithRouter` test.

## Testing

- Vitest, Testing Library, and the SDK's generated MSW handlers and faker factories.
  The UI is built and tested with no backend running.
- Tests sit next to the code as `*.test.ts(x)`. **Test through what the user sees**: a
  screen through `renderWithRouter`, not its internal functions. A test of one function
  is for logic that warrants pinning on its own, like `formatDate`. Use bare
  `// Arrange`, `// Act`, `// Assert`.
- **Render through `renderWithQuery` or `renderWithRouter`** from `src/test/render.tsx`,
  never Testing Library's bare `render`. Use `renderWithRouter({ initialLocation })` for
  anything a route renders.
- Override one endpoint with `server.use(...)`. Build bodies with `src/test/fixtures.ts`
  and pass them to the generated handlers. Never assert on names or `total` from a faker
  body: they are random. The generated handlers only answer success, so answer a
  refusal with `problemResponse` from `src/test/problem.ts`.
- **A multipart upload is tested with Node's `File`,** from `node:buffer`, cast to
  `File`. The handler reads the body with `request.text()` and matches the part's
  `filename`, because Node's multipart parser fails on it under jsdom.
  `new-network-import.test.tsx` has the pattern. A test of an extension refusal uploads
  with `userEvent.setup({ applyAccept: false })`.
- A test that ends with an import still polling leaks into the next, so answer its last
  upload with an import that has ended.
- A reload of a draft is `await draftsSettled()`, `unmount()`, then
  `forgetLoadedDrafts()`, then a fresh render. Another tab's write is
  `storeDraftFromAnotherTab` from `src/test/draft.ts`.
- **Grid tests:** keep fixtures to ten rows or fewer (a jsdom grid of 200 rows takes
  minutes) and assert through `gridTestId`. Shared fixtures carry no edition-specific
  option, and a test of one asserts per `gridEdition()`. Set a grid's width with
  `stubGridWidth`.

## End-to-end tests

`@playwright/test` in `package.json`, `PLAYWRIGHT_IMAGE` in the `Makefile` and the image
in `.github/workflows/e2e.yml` move together; the visual baselines are renders from that
image.

## Conventions

- **`biome.json`'s `$schema` version matches the installed `@biomejs/biome`,** or
  `check` fails to deserialize the config. Bump both together.
- `scripts/` is run by Node directly, with no build step, so its TypeScript must be
  erasable: no `enum`, no `namespace`, no parameter properties.
- The pre-commit hook runs `biome check --write` through `pnpm exec`, so it needs
  `pnpm install` first.

## Pull requests

A PR that changes what the app looks like embeds screenshots of the affected screens in
its description, light and dark where the theme matters, at 1440x860. Take them from
`make -C backend serve` (seed what the screen needs through the API) and
`make -C frontend build preview`. The images live on the `pr-assets` branch under
`pr-<number>/`, linked as
`https://github.com/transition-zero/tz-ps-composer/blob/pr-assets/pr-<number>/<file>.png?raw=true`,
because raw links do not render while the repository is private. Retake them when a
change alters a screen.

**A commit to `pr-assets` runs the hooks, never `--no-verify`.** TruffleHog skips binary
PNGs, so the hook guards nothing there; what protects the repository is the screen
itself. Take screenshots only against a local or stub API with scratch storage, never a
deployed one, and look at each image before committing it.

## Style

This repository will be public. No internal links, no private repository names, no
colleagues' names in code or comments.
