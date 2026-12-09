# Server-owned starting views

## What is wrong today

A network that nobody has arranged a dashboard on holds no saved view. The Visualisation
tab draws the starting views, which the browser composes and does not save
(`use-dashboards.ts`, `served`). The background job that fills stored query answers reads
the panels of the first saved view, so for such a network it finds none and writes nothing
(`query_answers.py`, `_list_first_view_panels`).

So the first dashboard load of a freshly imported network computes every chart. On the
PyPSA-EUR `elec.nc` network each chart over a year of hourly values costs 0.60 s. The
import trigger of #3157 does not help: it brings the job's firing forward, and the job has
no panel to answer.

The server cannot predict the panels either. The query the browser sends is not the
preset's query. Four frontend tables decide the rest:

- `PRESET_LOOKS`, which decides whether a preset becomes a metric, a table or a chart,
  which chart type, and whether the second group key is a colour or a facet.
- `starting-layouts.json`, which decides which 12 of the 38 PyPSA presets the Overview
  shows, and each card's width.
- `GROUPS_KEPT`, which turns a card's width into the group limit in the query. A card of
  4 columns asks for 33 groups, one of 8 columns for 67.
- `STACKED` and `FACET_LIMIT`, which decide `split_by_sign` and the facet count.

Each is a drawing decision. A Python copy of them would break the rule that the server
draws nothing, and no test could prove the copy stays equal to the TypeScript.

## What the reader sees after this change

The server serves the starting views of each framework. The frontend reads them and
composes none of its own. The job reads them for a network with no saved view, so a
network you have never arranged is prefilled like one you have.

## The shape

The frontend owns the file. The server carries it and never reads inside it.

Two properties make this possible, and both exist already.

- **A panel's `display` is opaque to the server.** `Display` is `dict[str, JsonValue]`,
  and `view.py` says the server stores it whole and never reads it. Every drawing
  decision rides there, so no new type names a chart kind, a column width or a colour.
- **A panel's `query` is data.** `PanelQuery` holds `expression`, `group_by`,
  `aggregate`, `filter`, `time`, `limits` and `split_by_sign`. A composed query states
  those as numbers and names. The server does not derive them, so the four tables above
  stay in the frontend.

The server therefore holds one list of `ViewContent` per framework, which is the type a
saved view already uses, and hands it out.

### Where the file comes from

`tz_ps_app` reads `mcp-chart.html` from its packaged static directory at start-up and
holds the text (`app.py`, `_find_chart_view`). The frontend builds that file with a Vite
config of its own. A starting-views file follows the same path: the frontend's build
writes `starting-views.json` into `dist/`, the backend reads it from the static directory
at start-up, validates it, and holds it.

The frontend build runs offline, so its generator must learn each framework's presets
without a server. **Decision 1** below settles how.

### What the server does with it

The file is read at start-up and held in memory. Nothing is written to storage. A
network's `views.find` keeps answering None until the user changes something, so "saved
no view" keeps meaning "nobody arranged one". The job reads the framework's starting
views for such a network.

Re-reading at each start-up, rather than persisting into the warehouse, keeps the views
and the shipped frontend in step. The desktop app and the image ship both halves
together, so a held copy can never be older than the frontend serving it.

## Decisions

### Decision 1: how the frontend's generator learns the presets

The composition needs each preset's `group_by` and `component_type`, because the group
limit names the first group key. The browser reads the presets from the API; a build step
cannot.

- **(a) The backend emits a committed presets artefact.** `make view-presets` writes one
  JSON file per installed framework, with `make view-presets-check` as the drift gate.
  The frontend's build step reads it and composes the starting views fully. This is the
  pattern `make registry`, `make models` and `make grammar` already use: a projection of
  a pinned source, committed, with a check. Every rule stays in the frontend, and the
  backend carries bytes it never parses. Cost: two generated artefacts and a build order,
  backend before frontend.
- **(b) The browser posts its composed starting views once.** No build step, and the
  composition runs with the real presets. Cost: a client configures the server, which is
  a new kind of write, and the first visit is still slow because nothing is held until
  someone looks.
- **(c) The file states the derived numbers against placeholders.** A panel says
  `limits: {"$first_group": 33}` and the server substitutes the preset's first group key.
  One generated file and no presets artefact. Cost: the server gains a substitution rule,
  which is a small piece of query knowledge rather than drawing knowledge, and the file
  is no longer a plain `ViewContent`.

**Recommended: (a).** It matches an existing repo pattern, it keeps every drawing rule in
one language, and the served file stays the same type a saved view uses, so the frontend
reads starting views and saved views through one shape.

### Decision 2: the time window

A starting panel over a time axis cannot carry a fixed `time`. The window the browser
sends is the first week when the snapshots are under a day apart and the period runs
longer than a week, and the whole period otherwise (`openingWindow` in
`components/chart/time.ts`). It depends on the version's timesteps, which the file cannot
know.

- **(a) The file names the rule** (`"time": "opening-window"`) and the server works the
  offset and the limit out from the version's timesteps. About 25 lines, and it is a rule
  about a period, not about drawing. Cost: the rule then exists in both languages, so a
  generated fixture of labels and expected windows must pin them together.
- **(b) The job skips a panel over time.** No duplicate rule. Cost: the two most
  expensive Overview charts, which read a year of hourly values, are the two the prefill
  misses.

**Recommended: (a).** The charts in (b) are the ones worth prefilling.

### Decision 3: the development server

`make dev` runs Vite and the backend as two processes, and the backend serves no static
directory, so it would find no file. `_find_chart_view` has this gap today: the MCP chart
view is absent in development.

- **(a) A config key names the directory,** which `make dev` sets to the frontend's build
  output. One key, and the prefill works in development once the frontend is built.
- **(b) Accept the gap.** The prefill is inert in development, as the MCP chart view is.

**Recommended: (a).** It is the wiring as well as the development fix. The static
directory is known only to `tz_ps_app`, which sits two layers above the job in
`tz_ps_conductor`. `tz_ps_app` pushes the chart view down into `build_app` because only
`tz_ps_http` needs it. The starting views are needed by `tz_ps_http` for the route and by
`tz_ps_conductor` for the job, so a key that both read through the composition root is
one mechanism rather than two hand-offs. `tz_ps_app` sets its default to the packaged
static directory.

### Decision 4: what the frontend deletes

`startingViews`, `defaultCards`, `layoutCards` and `starting-layouts.json` go. The
starting views come from the API, and `canRestore` and `holdsDefault` compare against the
served starting view rather than a locally composed one. `PRESET_LOOKS` stays, because
adding a panel from a preset still uses it.

## What this leaves undone

- A framework that no package installs has no starting views, and a network of that
  framework is prefilled with nothing, as today.
- A user who edits a starting view before the job reaches it pays for the first load of
  the panels they changed. The request stores its own answer, so the second load is fast.

## Parts

1. The `ViewContent` list on `Framework`, the read route, and the contract entry.
2. The presets artefact and its drift gate (Decision 1a).
3. The frontend's generator and build step, and the deletion of its composition.
4. The job's fallback to the framework's starting views.
5. The window rule and its shared fixture (Decision 2a).
