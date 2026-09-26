# Frontend: project management

Date: 2026-09-26

Builds on the frontend layer rules (#313, `frontend/CLAUDE.md`) and the projects and
networks CRUD stacks (#288 → #304, #306 → #319). The mockups it cites are in
`2026-09-26-frontend-project-management-mockups/`, rendered from the app's own tokens; the
pages and the generator that drew them are in the history of that folder.

## Why

The frontend is a scaffold: a placeholder route, two shadcn components, a generated SDK
and the layer rules. This part turns it into an app a modeller can open: the projects
they hold, the networks each holds, and the ways to create, describe and delete them,
against the REST API as it stands. It is also the seed of the next Scenario Builder, so
its shell, tokens and conventions are Scenario Builder's, and the screens are the first
place those conventions are applied here.

The product spec (17 Aug 2026, screens 4.1 and 4.2) and the mockups ("Composer Mockups
v2") say what the screens hold. Scenario Builder's frontend says how they look. Where the
two disagree, Scenario Builder wins for the shell, tokens and typography, and the mockups
win for content.

## Scope

In: the app shell, the explorer, the projects home, the project page, creating a
project, editing its description in place, deleting it, creating a network, a placeholder
network route, the data-grid wrapper, the data-loading and form conventions, and the
`frontend/CLAUDE.md` changes that record them.

Out, and where it goes:

| Not here | Because | Owner |
| --- | --- | --- |
| Network import | No HTTP route; import exists only in the Python API | #325; the New network dialog grows into the mockup's two-way page |
| Network delete and update | PR D of the networks design | #326 |
| Search, and paging on the networks listing | Deferred by the projects and objects-by-default designs | #327 |
| Network count and last activity on the project listing | The listing carries neither; a per-project fetch on load is the wrong cost | #323 |
| A framework listing route | None exists; `PyPSA` is the only registered name | #324 |
| The network overview, components, runs, results | Product spec 4.3 onwards | later parts |
| Enterprise ag-grid | Stays out of this repo; a private fork swaps one file | the fork |
| Charts | Not needed by these screens | later |

## Rulings

Ruled by the owner during design, in order.

1. **Scenario Builder's shell**, with the mockups' content inside it, and a re-skin kept
   cheap: tokens are the one place colour, type and radius live, and the shell is a few
   components in `src/ui` that pages compose.
2. **The rail is a full explorer tree**: every project, expandable to its networks.
3. **The reserved project is pinned first**, labelled `<No Project>`.
4. **Route loaders prefetch; components read from the cache.** The convention
   Scenario Builder's frontend already follows, recorded in `frontend/CLAUDE.md` with
   that provenance.
5. **Grids are ag-grid community** behind one wrapper. Enterprise is not a dependency
   here; the fork replaces the edition file and supplies the key.

## The shell

![Projects home](2026-09-26-frontend-project-management-mockups/01-projects-home.png)

Scenario Builder's composition, rebuilt rather than copied:

- The page ground is stone (`stone-50`, dark `stone-950`) with an 8px gutter. One inset
  content panel, `rounded-xl border`, on `stone-100` / `stone-900`, holds the page. The
  page owns its own scroll and draws no second frame.
- The rail is a resizable panel, 180 to 320px, default 240, collapsible to 56px, with no
  fill of its own. Its width persists per browser. The logo row is 36px.
- The header is a 36px row: rail toggle and breadcrumbs on the left, a theme toggle on
  the right. An overflow menu joins it with its first item. No avatar, since there is no
  user.
- Breadcrumbs come from the route: Projects, the project, the network. The project crumb
  is a picker, a popover with a filter box listing every project and a New project item.
- DM Sans, `text-sm` for content and `text-xs` for chrome, weights 400 and 500, one
  radius, `ring-1 ring-foreground/10` for depth instead of shadows, Phosphor icons,
  Sonner toasts at bottom centre.
- Light and dark are both first-class; the toggle writes the `dark` class on the root.

![Dark](2026-09-26-frontend-project-management-mockups/08-project-page-dark.png)

### The icon

A busbar with two feeders above and one lit load below: the single-line diagram of a
power system, in the primary navy with the TZ yellow on the load. The production files
are the only copies: `frontend/public/favicon.svg` and its PNGs at 16, 32, 180, 192 and
512, linked from `frontend/index.html`, and the monochrome mark drawn in `currentColor`
as `frontend/src/ui/components/app-mark.tsx` for the rail's logo row.

## The explorer

The rail is one tree:

- **`<No Project>` first.** It is the reserved project, addressed as `_unassigned`; the
  client identifies it by that token because the API sends no flag. It expands to its
  networks and offers New network. It offers neither Describe nor Delete, since the API
  answers 409 `reserved-project` to both.
- **Every other project** in the API's order, each expandable to its networks. On load
  the tree reads pages of the listing until `total` is reached, at the maximum page size.
  A project's networks load the first time it is expanded, into the same query the
  project page reads, so expanding and then opening a project fetch once.
- **Selection follows the route.** The current project and network are highlighted with
  `bg-sidebar-accent`; a node is a link. A node's overflow (right-click or the `⋯` on
  hover) offers New network and, where the API allows it, Delete, so the tree is a
  place to act from.
- **Counts arrive with the data.** A project shows its network count once its networks
  are in the cache, from expansion or from a visit to its page, and nothing before.
- **States.** While the first page loads the rail shows skeleton rows. A warehouse with
  no projects shows `<No Project>`, one line, and a New project button:

![Empty](2026-09-26-frontend-project-management-mockups/06-empty.png)
![Loading](2026-09-26-frontend-project-management-mockups/07-loading.png)

## The screens

### Projects home, `/projects`

A page header: the title, the number of projects as "N projects", and New project as the
primary button. Below it the projects grid on the data-grid wrapper, columns Name,
Description, Created and Updated, all four from the API, sorted by Updated descending by
default, with client-side sort, filter and column resize. Name links to the project.
`<No Project>` is a row like any other, shown muted and italic, because the listing
includes it and it holds networks. "No description" stands in for an empty one.

The empty state, one line and one button, shows when the listing holds only the reserved
project, since that one is always listed. The count in the header excludes the reserved
project: the listing's `total`, less one when the listing includes it. The empty state
replaces the count when there are no other projects.

### New project

![New project](2026-09-26-frontend-project-management-mockups/02-new-project-dialog.png)

A dialog: Name, required, and Description, optional. Enter submits. The name is checked
as it is typed against the rules the API enforces but does not publish: not empty, no
leading or trailing whitespace, none of `/`, `?`, `#`, no control character, not `.` or
`..`, and not `_unassigned`. A 409 `project-exists` is shown on the name field verbatim.
On success the dialog closes, a toast says "Created {name}.", the listing and the tree
refresh, and the route goes to the new project.

### Project page, `/projects/$project`

![Project page](2026-09-26-frontend-project-management-mockups/03-project-page.png)

The header shows the name as the title. The description sits under it, editable in
place: click to edit, Enter or blur saves through `PATCH`, Escape cancels, a refusal
reverts and toasts. There is no rename: the name is the record's identity. The primary
button is New network; an outline `⋯` holds Delete project.

Below, the networks grid: Name, Framework as a badge, Version as "v{n} {title}", Status
as a pill with a dot in the status colour, Created. Name links to the network route. The
API sends the whole listing, so the grid sorts and filters client-side.

On `<No Project>` the page has no description editor and no overflow.

### Delete project

![Delete refused](2026-09-26-frontend-project-management-mockups/04-delete-refused.png)
![Delete confirm](2026-09-26-frontend-project-management-mockups/05-delete-confirm.png)

Delete opens an alert dialog naming the project. Confirming runs the mutation, closes
the dialog, navigates to `/projects` when deleting from the project's own page, and
toasts "Deleted {name}." or the failure. When the project holds networks the item is
disabled, with a tooltip saying the networks must go first, because the API answers 409
`project-has-networks` and networks cannot be deleted until PR D.

### New network

A dialog: Name and Framework. Framework is a text field defaulting to `PyPSA`, since no
route lists frameworks; a 422 `unknown-framework` is shown on it verbatim, as is a 409
`network-exists` on the name. On success the dialog closes, a toast confirms, the
project's networks refresh in the page and the tree, and the route goes to the network.

### Network placeholder, `/projects/$project/networks/$name`

A page header with the network's name, its framework badge and its version, and nothing
else. It exists so the tree and the grid have a destination, and it is where the network
overview lands later.

### Shared states

- **Pending.** A page shows a centred logo in the content panel while its loader waits,
  with the rail and header already drawn; the tree and lists inside a page show skeletons
  in the real layout.
- **Not found.** "Project not found" or "Network not found", the name, a link to Projects
  and a New project button, rendered in the content panel by the page route's not-found
  component.
- **Error.** "Something went wrong", Try again and Go to Projects, in the content panel.
  The message is a problem document's `detail`; else "The server could not be reached."
  when the request never reached the API or a gateway answered 502, 503 or 504; else "The
  server answered {status}." for any other error status; else "Try again, or go back to
  Projects.". The raw error shows only in development. The shell always renders: the tree
  loads inside it, and a failed listing shows "Projects could not be loaded." and Try
  again in the rail.

## Structure

### Routes

| Route | File | Loader |
| --- | --- | --- |
| `/` | `routes/index.tsx` | redirect to `/projects` |
| pathless layout | `routes/_shell.tsx` | prefetches the first page of projects for the tree |
| `/projects` | `routes/_shell/projects/index.tsx` | ensures the first page of projects |
| `/projects/$project` | `routes/_shell/projects/$project/index.tsx` | ensures the project and its networks |
| `/projects/$project/networks/$name` | `routes/_shell/projects/$project/networks/$name.tsx` | ensures the network |

Route files hold the route definition and a few lines of composition; everything else is
in a feature.

### Folders

| Path | Holds | May import |
| --- | --- | --- |
| `src/features/explorer` | the tree, the project picker, the tree's node menu | `features/projects` (paging, dialogs, the reserved project), `features/networks` (the New network dialog), ui, sdk, lib |
| `src/features/projects` | the home grid, the page header, the two project dialogs, the edit-in-place binding, the problem-document mapping, the projects paging, the reserved project | `features/networks` (the grid and New network dialog on the project page), `features/shell` (not found), ui, sdk, lib |
| `src/features/networks` | the networks grid, the New network dialog, the placeholder page | `features/projects` (names, the problem-document mapping, the reserved project), `features/shell` (not found), ui, sdk, lib |
| `src/ui` | shadcn output, plus five domain-free pieces: `app-shell`, `app-mark`, `page-header`, `editable-text`, `theme-toggle` | itself |
| `src/lib/data-grid` | the grid wrapper | ui |

Nothing in `src/ui` or `src/lib` names a project or a network.

### shadcn components

Added with the CLI, into `src/ui/components/`: `sidebar`, `breadcrumb`, `popover`,
`command`, `dialog`, `alert-dialog`, `dropdown-menu`, `tooltip`, `form`, `input`,
`textarea`, `label`, `badge`, `skeleton`, `empty`, `sonner`, `resizable`, `scroll-area`,
`separator`. Base UI underneath (`render`, not `asChild`), Phosphor for icons.

Two pieces the registry does not have, written for `src/ui` with no domain knowledge,
as Scenario Builder had to: a page header (title, subtitle slot, actions slot, wrapping
under `@xl`) and an edit-in-place text control (Enter saves, Escape cancels, blur saves,
a `commit` callback that may reject).

### The `src/test/render.tsx` change

Testing the explorer and the breadcrumbs needs a router. `render.tsx` is one of the three
protected hand-written files, with `src/sdk/client.ts` and `bundle-spec.ts`; it gains a
`renderWithRouter({ initialLocation })` beside `renderWithQuery`. This is the one change
to a protected file in this part, and it is recorded here as the decision.

## Data flow

**Loaders prefetch, components read from the cache.** A route's loader calls
`context.queryClient.ensureQueryData(getXSuspenseQueryOptions(...))` for what the page
cannot render without, and `void context.queryClient.prefetchQuery(...)` for what it can.
The component calls `useSuspenseQuery(getXSuspenseQueryOptions(...))` with the same
options, and gets a cache hit. The generated SDK exports every `getXSuspenseQueryOptions`
builder already, so no hook is written around one. This is what Scenario Builder's
frontend does on every route, and its rule "don't wrap queries in helper hooks" comes
with it.

**Mutations** use the generated hooks. On success they invalidate by the generated query
keys: a project create or delete invalidates the projects listing; a network create
invalidates that project's networks. The tree and the page read the same queries, so one
invalidation refreshes both.

**Errors.** The generated client throws an `ApiError` carrying the parsed problem
document. A loader failure reaches the page route's error component; a 404 is turned
into `notFound()` in the loader so the not-found component renders. A mutation failure
is mapped to fields where the document names them, else shown at the top of the form.

## Forms and problem documents

Forms are TanStack Form, already installed, rendered with the shadcn form fields. Client
validation mirrors the name rules above for instant feedback. Server refusals are
mapped by one function in `src/features/projects`, reused by networks:

- a document with `errors[]` maps each `FieldError.location` (`body.name`) to the form
  field of that name and shows `message` verbatim;
- a document with no `errors[]` (a 409 by slug) is shown on the field the slug concerns:
  `project-exists` and `network-exists` on the name, `unknown-framework` on the
  framework, anything else at the top of the form with `detail`.

The slug is read from the document's `type`, `/problems/<slug>`; there is no `slug`
member. The generated `Error` type shadows the global and is imported under an alias.

## The data-grid wrapper

`src/lib/data-grid` is the only place `ag-grid-community` and `ag-grid-react` are
imported; a `check:boundaries` rule holds that. It exports:

- `registerGridModules()`, called once from `main.tsx` before the first render. Here it
  registers the selective set of community modules that `edition.ts` lists: the
  client-side row model, the quick, text, number and date filters, and cell and row
  styles. A wrapper option that needs another module adds it there.
- `DataGrid<TRow>`: typed column definitions, `rows` straight from a query result, a
  required `rowId`, an empty-state slot, and a theme built once from the shadcn tokens
  through `var()` (`--background`, `--foreground`, `--border`, `--primary`,
  `--muted-foreground`, `--font-sans`, the radius), so light and dark follow the app.
  Rows are 36px, the header 40px, text 13px, numbers `tabular-nums` right-aligned.
- Edition-neutral options on columns and the grid, such as `filter: "set"`, which the
  wrapper translates for the edition it has. Community maps a set filter to a text filter
  and drops grouping.

**The fork seam** is one file, `edition.ts`. Here it answers `"community"` with that
module set. The fork replaces it with one that reads a licence key, imports the enterprise
package lazily as its own chunk, and answers `"enterprise"`. Call sites and the theme do not
change; the tests are edition-aware, asserting per `gridEdition()`, and the edition is settled before the first grid mounts, because a
grid reads its modules once at creation.

**Tests.** The wrapper's tests render it under jsdom with row virtualisation suppressed
and fixtures of ten rows or fewer, and the test setup turns on the grid's dev validations
so an enterprise-only option fails the run. Screen tests assert through the grid's test
ids, not the DOM.

## Restyling

A re-skin touches `styles.css` for the tokens and, at most, the shell components in
`src/ui`. Nothing in `src/features` names a colour, font, radius or size outside the
Tailwind scale; the grid theme reads the same tokens. Copy rules live in
`frontend/CLAUDE.md`: sentence case for buttons, headings and menu items; British
spelling; dates as `d MMM yyyy`; toasts as a short sentence with a full stop; the
reserved project shown as `<No Project>` and never as `_unassigned`.

## Testing

Each feature gets component tests through MSW: the generated handlers for the happy
paths, hand-written responses for the problem documents. Pinned: the tree pages until
`total`; selection follows the route; `<No Project>` is first and offers no delete; the
home grid sorts by Updated; New project maps a 409 to the name and navigates on success;
the description saves on Enter and reverts on refusal; delete is disabled with networks
and navigates away on success; New network maps `unknown-framework` to its field; the
not-found component names the project. The wrapper has its own tests. No browser
end-to-end tests in this part. `make -C frontend check` (Biome, the boundary check,
typecheck, tests, build) is the gate.

## `frontend/CLAUDE.md` changes

- **Data loading**: the loader-prefetch convention above, with its Scenario Builder
  provenance, and the rule against wrapping queries in hooks.
- **Grids**: the Stack line changes from TanStack Table to the data-grid wrapper; the
  wrapper joins the list of hand-written exceptions; the fork seam is described.
- **Copy**: the rules under Restyling.
- **The reserved project**: identified by `_unassigned`, shown as `<No Project>`.

## Prerequisites

#313 was rebased onto `main` on 2026-09-26, so its generated SDK carries
`Project.created_at` and `updated_at` and the reserved-project statuses. Nothing else
has to land first.

## Steps

Five ordered units of work, each leaving `main` green, tracked in #322. How they are sliced
into pull requests is decided when the plan is written.

1. **Shell**: the layout route, the shadcn components, the page header and edit-in-place
   pieces, the icon and the rail mark, the theme toggle, the pending, error and not-found components, the
   `render.tsx` router helper, the `CLAUDE.md` data-loading and copy rules.
2. **Explorer**: the tree with paging, selection and `<No Project>`, and the breadcrumb
   picker.
3. **Data grid**: the wrapper, its theme, the boundary rule, its tests, the `CLAUDE.md`
   grid lines.
4. **Projects home**: the grid, New project, the empty state.
5. **Project page and networks**: the header, the description editor, delete, the networks
   grid, New network, the placeholder network route.

## What this leaves to later parts

- #323: a `network_count` and `last_activity` on the project listing, so the home grid can
  show the mockup's columns without a fetch per row.
- #324: a framework listing route, so New network offers a choice rather than a text field.
- #325: an import route, so New network becomes the mockup's two-way page.
- #326: network delete and update (PR D) and their screens, which unlock deleting a project
  that holds networks.
- #327: search and paging on the networks listing, in the API and the explorer.
- #333: serving the built app from the API without the `/projects` path collision.
- The network listing carrying `version_number` and `version_title`, so the Version column
  stops reading one version listing per network (noted on #323).
