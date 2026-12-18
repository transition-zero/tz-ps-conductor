# MCP: Show a chart

The design of [#3027](https://github.com/transition-zero/tz-ps-conductor/issues/3027), under [epic #1422](https://github.com/transition-zero/tz-ps-conductor/issues/1422).

## Scope

The user asks an AI client for a chart of a network's inputs or results.
The client shows the chart that Conductor's Visualisation tab draws, between the paragraphs of its reply.
This part adds one tool, `show_chart`, and one MCP Apps view.
With the 30 tools of #2958, the server then holds 31.

**Left out:**

- Maps and tables.
- A chart that the model draws itself. The instructions tell the model not to draw one.
- A workaround for a client that shows only one view for each chat.

## What it builds on

| Source | Consequence |
| --- | --- |
| [Committed MCP design](2026-11-03-mcp-server-design.md) | Use `tz_ps_http.mcp`, `MCPServer`, the typed tool errors and the response cap. |
| [Solve and read results](2026-11-26-mcp-read-results-design.md), from #2958 | Reuse `ResponseCap` and the version rules. |
| [Network visualisation](2026-11-26-network-visualisation-design.md) | Reuse `Project.read_grouped_values`, the code behind `POST …/values:query`. |
| [Chart system](2026-11-26-chart-system-design.md) | The view draws with `src/components/chart/` and the Visualisation tab's `chartView`. |
| [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) | A tool names a `ui://` resource, and a client that supports the extension shows it. |

## Proposed design

### The tool

`show_chart(project, network, expression, chart_type, group_by, aggregate, over_time, max_points, filter, version_id)` is read-only.
It builds one `ValueQuery` and calls `Project.read_grouped_values`.
The server draws nothing: the tool answers numbers, and the view decides the pixels.

- `expression` is a formula of the expression language, such as `Generator.p_nom` or `supply(Generator)`. Its description is one sentence that names the `expressions` resource, which holds the grammar, the functions, each framework's measures and formulas from its chart presets, so the tool list does not carry them.
- `group_by` holds up to three keys. Their order decides the chart: the x axis, the colour, then one panel for each value. `time` is allowed only first.
- `chart_type` is one of the eight types the chart system draws. A stacked type with `sum` asks for values split by sign, as the Visualisation tab does.
- A `pie` takes one key that is not `time`, as the Visualisation tab offers. Any other `group_by` is refused, because the chart system draws a pie's slices from its first key alone.
- `aggregate` is `sum`, `mean`, `max` or `min`. The tool's schema offers no `count`, because no chart draws it.
- With `time` first, the period is cut into at most `max_points` buckets (default 120, at most 500). Each bucket is reduced by `over_time`. The buckets split the timesteps by count, so they cover unequal spans of time when the snapshot weightings differ.
- A bucket of means hides a peak: on the test network, weekly means showed about 135 GW where the hourly peak is 159.2 GW. So a bucketed chart reads the same query a second time with a number for each timestep, and answers the highest of each bucket as `bucket_maxima` (owner, 2026-12-09). The second read takes no split by sign, so a maximum is of the group's whole value. The REST contract does not change: `over_time` stays `sum` or `mean`. The groups reach their maxima at different timesteps, so the description tells the model not to add them. When the second read is too large to make, the chart answers without the maxima and a note says why.
- The first key, when it is not `time`, keeps its 100 largest groups, and a panel key its 12 largest. The colour key takes no limit. These are the limits of the Visualisation tab's own query.
- `filter` keeps only the components of one type that meet its conditions, as the Visualisation tab's filter does (#3194). It is the `filter` of the REST API's value query: a `component_type`, a `match` of `all` or `any`, and `conditions` of a `key`, an `operator` and `values`. The conductor refuses a key the type does not hold.
- `version_id` omitted reads the current version. A formula that reads a result needs a version with results, and the conductor's refusal says so.

### The answer

The structured content holds everything the model and the view need:

| Field | Holds |
| --- | --- |
| `project`, `name` | The network. |
| `chart_type`, `group_by` | What the model asked for. |
| `values` | The `GroupedValues`, written through the schema of the REST API's response. |
| `bucket_labels` | The label of the timestep each bucket starts at, or null with no time axis. |
| `bucket_maxima` | For each series of `values` in order, the highest value its group takes at one timestep of each bucket. Null where the period is not cut into buckets. |
| `looks` | The colour and label of a key's values, for the keys the framework's `group_looks` declares. A value that names no component has no row, and either field may be null. |
| `notes` | What the user must know to read the chart. |
| `client_shows_view` | True when the server holds a view and the client declared MCP Apps. |

The view draws exactly these numbers, so the model and the user read the same chart.
An answer larger than `mcp.max_response_bytes` is refused, and the refusal tells the model to send a smaller `max_points` or fewer keys.

One note exists so far: a key that no component holds a value of gives one group.
Without the note, a chart by `carrier` of a network with no carriers is one bar with no reason given.

### The view

The view is `ui://conductor/chart.html`, with the MIME type `text/html;profile=mcp-app`.
The tool names it in `_meta.ui.resourceUri`.
A server that holds no view registers the same tool with no `_meta`, and the answer is the same.

The view is a second entry of the frontend, `frontend/src/features/mcp-chart/`.
It connects with `App` of `@modelcontextprotocol/ext-apps`, takes the tool's structured content, and draws it with the Visualisation tab's own code:

- `chartView` and `Chart` draw the chart, so the colours follow the frontend's rules: one series takes the brand colour, more take the chart palette, and a carrier's own colour wins.
- `titleOf` writes the title. One measure takes its label, as the Value list gives it ("Supply over time, coloured by carrier"). One plain attribute takes the attribute's name. Any other formula shows as written.
- `captionOf` writes the method. A bucketed period takes its own line, "Each point is the mean of one of 120 buckets, over 8,760 time steps", because the buckets are none of the resolutions the caption can name. A second line says that the buckets split the time steps by count, not by the time each one covers.
- The view follows the host's light or dark theme, and the system's own while the host sends none.

The view calls no HTTP API. It needs only the tool's answer.

### How the view ships

An MCP client loads a view as one resource, so the view is one HTML file with its script, styles and fonts inside it.
`frontend/vite.mcp-view.config.ts` builds it with `vite-plugin-singlefile`.
`pnpm build` runs that build after the frontend's own, into the same `dist/`, as `mcp-chart.html`.
`make bundle` then copies it into `tz_ps_app/static` with the rest of the frontend, so the wheel, the image and the desktop app carry it with no change to their packaging.

`tz_ps_app.build_app` reads `static/mcp-chart.html` when the server serves MCP, and passes its text to `tz_ps_http.build_app(chart_view=...)`.
MCP on the API's port and MCP on a port of its own, as the image serves it, take the same text.
`tz_ps_http` never looks for the file, so the layers stay as they are.
No config key names the view.
A server with no built frontend, such as `make -C backend serve`, has the tool and no view.

The view's bundle holds packages the frontend's does not, so its build writes its own `MCP_CHART_THIRD_PARTY_NOTICES.txt` beside the frontend's notices.

The file is 1.52 MB, measured on 2026-12-04. The script is 85% of it, the styles 12%, and the two fonts 3%.
The view uses every large package in the script: `react-dom`, the one chart renderer (`@tanstack/charts`), the client of `@modelcontextprotocol/ext-apps` with `zod`, the expression parser that reads a formula for the title and the caption, the UI parts of the chart, and the calendar of the chart's time window.
`dataCsv` lives in `features/visualisation/csv.ts`, apart from `utils.ts`, so the view does not hold `papaparse`.

### What the model is told

The tool's description and the server instructions give the order of a reply: the text that introduces a chart, the call, the text that explains the chart, then the next chart.
One call draws one chart at the place of the call.
To compare two versions, the model calls the tool one time for each `version_id`.

`client_shows_view` true tells the model that the user sees the chart, so it explains the chart in a sentence or two and repeats no table.
False tells it that the user sees no chart, so it writes the numbers as a table.
The model never draws a chart of text characters.

The description also says what MCP cannot do, so the model does not promise it:

- No tool writes one chart as an image or as CSV. `export_network` writes the whole network.
- No tool gives a link that opens a chart in Conductor's UI, and the UI does not hold a chart the tool drew.
- The user can make the chart in the Visualisation tab, which exports a chart as PNG, SVG or CSV.
- A file the model writes from the answer holds the buckets and the largest groups, not every value. The model says so.

### Clients

Measured on 2026-12-02 and 2026-12-03, on a local server over Streamable HTTP:

| Client | Result |
| --- | --- |
| Claude Code (desktop app) | Shows one view for each call, inline, in the light and the dark theme. `client_shows_view` is true. Text, chart, text, chart works. |
| Codex desktop app | Shows the view, but keeps one view for a chat: a later call replaces the one before. `client_shows_view` is false, because the client's capability does not reach a stateless server. |

The design follows the first client.

## Decisions

Decided by the owner on 2026-12-02 and 2026-12-03:

- The chart is an MCP Apps view that Conductor's own chart components draw, not an image and not a chart the model draws.
- One call draws one chart. A view that held several charts was built for the one-view client and removed.
- To compare two versions, the model calls the tool one time for each version.
- The view keeps the frontend's colour rules.
- The view ships in the frontend's static folder, and no config key names it.
- `show_chart`, `chart_type` and `client_shows_view` are named for what draws them. This is an exception to the rule that a field is named for the data, for this tool alone: the tool's purpose is to draw.
- The view reuses the Visualisation tab's chart and adds no pattern of its own, so it needs no design of its own. Recorded on the epic.
- `vite-plugin-singlefile` and `@modelcontextprotocol/ext-apps` are new dev dependencies of `frontend/`.

## Changes by package

- `backend/libs/tz_ps_http/src/tz_ps_http/mcp/`:
  - `chart_tools.py` (new): the tool and the view's resource.
  - `server.py`: registers both, `McpSettings.chart_view`, and the instructions.
- `backend/libs/tz_ps_http/src/tz_ps_http/app.py`: `build_app(chart_view=...)`.
- `backend/libs/tz_ps_http/src/tz_ps_http/mcp/listener.py`: `build_mcp_settings` and the listener on MCP's own port take the view.
- `backend/libs/tz_ps_app/src/tz_ps_app/app.py`: reads `static/mcp-chart.html`.
- `frontend/`: `src/features/mcp-chart/`, `src/mcp-chart.tsx`, `mcp-chart.html`, `vite.mcp-view.config.ts`, and the two dev dependencies. `scripts/third-party-notices.ts` takes the name of the file it writes. `src/features/visualisation/csv.ts` takes `dataCsv` from `utils.ts`.
- `docs/specs/2026-11-03-mcp-server-design.md`: the tool.
- No change to `tz_ps_conductor`, `tz_ps_models`, `contracts/openapi` or any packaging config. `APPLICATION_VERSION` stays as it is.

## Validation

- `libs/tz_ps_http/tests/test_chart_tools.py`: an input, a result of a named version, the refusal for a version with no results, the buckets, the limits, the split by sign, the note, the looks, the aggregates the schema offers, the pie refusal, the same `values` as the REST API, the response cap, the view's binding and MIME type, and `client_shows_view` in each case.
- `libs/tz_ps_app/tests/test_app.py`, `tests/contract/mcp_endpoint.py` and `libs/tz_ps_http/tests/test_mcp_startup.py`: how the view reaches the server, on the API's port and on MCP's own.
- `frontend/src/features/mcp-chart/mcp-chart-view.test.tsx`: the wait, the title, the caption, the notes, the failures and the theme.
- By hand in Claude Code: text, chart, text, chart on a solved network of 8,760 timesteps, in the light and the dark theme.

## Left to a later part

- Calendar buckets.
- The maximum of each bucket in the view. The answer holds `bucket_maxima`, and the view draws the buckets only.
- A maximum over time in the value query itself (`over_time: "max"`), which the REST API and the Visualisation tab could then use.
- A link, in the answer and in the view, to the same chart on the Visualisation tab. The tab's route takes no chart from its URL yet. The link is built from the address of the UI, not of MCP, and is absent when the server serves no UI.
- A chart file over MCP. A tool can write the CSV that the tab's Show data table exports, with every group and timestep. A PNG or an SVG is drawn in the browser, so it needs an Export menu in the view that sends the file to a tool.
- A smaller view. The view holds the frontend's whole message catalogue, 8% of the script, and uses a small part of it. The expression parser is about 13% of the script before minification, and can leave when the server answers the title's words.
- An attribute's display name in the title ("Nominal power" for `p_nom`). The view holds no framework description.
- A line in the view that says it is not the Conductor app, for a client whose own label suggests that it is.
- A sort of the values for a duration curve. `ValueQuery` cannot sort by value.
- Buckets of equal weight. The buckets are equal counts of timesteps, and the view says so.
- A unit for `curtailment(Generator)` of a dispatchable generator, which answers large numbers with none. This belongs to the results work.
- `client_shows_view` false means "the server cannot tell" in a client whose capability does not reach the server.
- Maps and tables.
