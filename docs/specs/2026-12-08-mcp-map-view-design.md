# MCP: Show a map

The design of [#3283](https://github.com/transition-zero/tz-ps-conductor/issues/3283), under [epic #1422](https://github.com/transition-zero/tz-ps-conductor/issues/1422).

## Scope

The user asks an AI client for a map of a network.
The client shows the map that Conductor's Map tab draws, between the paragraphs of its reply.
This part adds one tool, `show_map`, and one MCP Apps view.
With the 31 tools of #3027, the server then holds 32.

**Left out:**

- Edits from the map, such as a move of a bus.
- Results on the map. #3271 is the power flow card for dashboards.
- A network of a framework that declares no map. #2460 is the Map tab's own gap for Calliope.
- A link from the view to the Map tab.
- Tables.
- A map that the model draws itself. The instructions tell the model not to draw one.
- A workaround for a client that shows only one view for each chat.

## What it builds on

| Source | Consequence |
| --- | --- |
| [MCP: Show a chart](2026-12-03-mcp-chart-view-design.md), from #3027 | The same pattern: a tool that names a view, a view built beside the frontend, and `client_shows_view`. |
| [Network map](2026-11-19-network-map-design.md) | The view draws with the Map tab's `MapCanvas`, `useMapDrawing`, `buildMapData` and `drawNetwork`. |
| [Component columns and series aggregates](2026-11-26-component-columns-and-series-aggregates-design.md) | Reuse `Project.read_component_columns`, the code behind `GET …/components:columns`. |
| [Solve and read results](2026-11-26-mcp-read-results-design.md), from #2958 | Reuse `ResponseCap` and the version rules. |
| [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) | A tool names a `ui://` resource, and a client that supports the extension shows it. |

A throwaway prototype came before this design. It found five things that the design follows:

- The Map tab's map draws in an MCP Apps view in Claude Code.
- In Claude Code, a view cannot call a server tool: `app.callServerTool` fails with "ProtocolError: IPC not available for MCP tool call". So the view cannot read the columns itself.
- The model receives an answer's `structuredContent` and not its `_meta`. A `_meta` of 3.32 MB gave the model 280 bytes.
- The client keeps a view's HTML under its URI, so a new build needs a new URI.
- The model does not see what the view draws. A network of one bus with no place gave a map with no node, and the model could not say so.

## Proposed design

### The tool

`show_map(project, network, version_id)` is read-only.
It reads the columns that the Map tab reads, through `Project.read_component_columns`.
The server draws nothing: the tool answers columns, and the view decides the pixels.

- `version_id` omitted reads the current version.
- The map draws the network's components where they are, and no result of a solve.
- A network of a framework that declares no map is refused, and the refusal names the framework.

### What a map reads

The shared packages hold no framework's words, so `tz_ps_http` cannot name the columns of a PyPSA map.
A framework declares them instead, as `Framework.network_map`.
The property answers a `NetworkMap` of `tz_ps_models`, or None for a framework whose networks no map draws.

| Field | Holds |
| --- | --- |
| `layers` | One `MapLayer` for each component type: the type, its attributes, and the port families whose members are columns of their own. |
| `placed_type` | The component type that holds a place. |
| `longitude_attribute`, `latitude_attribute` | The two attributes of that type that hold the place, in degrees. |
| `is_origin_unset` | True for a framework that writes (0, 0) for a place nobody set. |

`NetworkMap.is_placed` decides if a component holds a place.
It applies the rule of `isPlausible` in the frontend's `features/map/network.ts`, so the tool and the view name the same components.

`tz_ps_pypsa` declares `NETWORK_MAP`, which repeats `MAP_LAYERS` of the frontend's `features/map/map-reads.ts`.
A test of the tool compares its columns with the REST API's answer for the Map tab's own request, so a difference between the two lists fails.

### The answer

The structured content is what the model reads:

| Field | Holds |
| --- | --- |
| `project`, `name`, `version_id` | The network and the version that the map draws. |
| `counts` | How many components of each type the map reads. |
| `placed_type` | The component type that holds a place. |
| `unplaced` | The names of the components of that type that hold no longitude and latitude in degrees. The map draws none of them. |
| `unplaced_total` | How many such components the version holds. |
| `client_shows_view` | True when the server holds a view and the client declared MCP Apps. |

The columns go in the answer's `_meta`, under `tz-ps-conductor/map-columns`.
They are the body of `GET …/components:columns` for the map's request, written through the same schema, with the mean of each attribute that a component holds as a series.
A client gives `_meta` to the view and not to the model, so the columns cost the model nothing.
A server that holds no view sends no columns.

### The size of an answer

The text that the model reads stays within `mcp.max_response_bytes`, as every other tool's answer does.
When the names in `unplaced` do not fit, the answer holds the first of them, and `unplaced_total` still counts them all.
When the first name alone does not fit, the answer holds none of them.

The columns in `_meta` take no limit.
They do not reach the model, and the cap exists to protect the model's context.
A network of 36 buses with its generators, loads and lines gave 178,287 bytes of columns, which is already more than the cap's default of 60,000 bytes.

### The view

The view is `ui://conductor/map-<digest>.html`, with the MIME type `text/html;profile=mcp-app`.
The digest is the first 8 characters of the SHA-256 of the view's HTML, so a new build takes a new URI and a client never draws an old build.
The tool names the view in `_meta.ui.resourceUri`.
A server that holds no view registers the same tool with no `_meta`.

The view is a third entry of the frontend, `frontend/src/features/mcp-map/`.
It connects with `App` of `@modelcontextprotocol/ext-apps`, takes the columns from the answer's `_meta`, and draws them with the Map tab's own code:

- `buildMapData` and `drawNetwork` turn the columns into the map's features, and `MapCanvas` with `useMapDrawing` draws them on the Map tab's basemap.
- The user can pan and zoom. The view holds no selection, no legend and no filter.
- A header names the project and the network.
- A line under the map counts the buses that the map does not show.
- A network with no placed bus shows a sentence in place of the map, as the Map tab does. So does a device that cannot draw the map.
- When the basemap fails before it loads, the view draws on the plain basemap.
- The view follows the host's light or dark theme, and the system's own while the host sends none.

The view calls no HTTP API of Conductor. It needs only the tool's answer and the basemap.
The view's resource names `https://tiles.openfreemap.org` in its CSP, for `connect` and for `resource`, and the client then requests the basemap from that host as the Map tab does.

### How the view ships

The view ships as the chart view does.
`frontend/vite.mcp-map-view.config.ts` builds one HTML file with `vite-plugin-singlefile`.
`pnpm build` runs that build after the chart view's, into the same `dist/`, as `mcp-map.html`.
`make bundle` then copies it into `tz_ps_app/static` with the rest of the frontend.

MapLibre starts its worker from a file of its own, and a view is one file.
The build puts the worker's source in the bundle and loads it from a blob URL.

`tz_ps_app.build_app` reads `static/mcp-map.html` when the server serves MCP, and passes its text to `tz_ps_http.build_app(map_view=...)`.
MCP on the API's port and MCP on a port of its own take the same text.
No config key names the view, and no environment variable turns the tool on.
A server with no built frontend, such as `make -C backend serve`, has the tool and no view.

The view's build writes its own `MCP_MAP_THIRD_PARTY_NOTICES.txt` beside the frontend's notices.
The file is 2.67 MB, measured on 2026-12-08.

### What the model is told

The tool's description and the server instructions give the order of a reply: the text that introduces the map, the call, then the text that says what the map shows.
One call draws one map at the place of the call.

When `unplaced_total` is not 0, the model tells the user how many components the map leaves out, and names at most ten of them unless the user asks for all.

`client_shows_view` true tells the model that the user sees the map, so it says in a sentence or two what the map shows.
False tells it that the user sees no map. The model then says so, gives the counts, and tells the user that the Map tab of the network draws the map.
The model never draws a map of its own, as an image or as text characters.

The description also says what MCP cannot do: the tool writes no file, and no tool gives a link that opens the Map tab.

## Decisions

Decided by the owner on 2026-12-07 and 2026-12-08:

- No feature flag. No environment variable turns the tool on.
- The tool replaces the prototype. No prototype tool stays on the server.
- When no view shows, the tool answers as `show_chart` does: the same summary, with `client_shows_view` false.
- The answer follows the limits of the other tools.
- A framework declares what a map of its networks reads. `tz_ps_http` names no column of PyPSA.

Made in the build, for the owner to keep or change:

- The response cap covers the text that the model reads. The columns in `_meta` take no limit.
- The view's URI holds a digest of the view's HTML.
- `NetworkMap` is a plain dataclass with one placed type, and a framework sets it through a property, as it sets `guide`.
- `show_map` and `client_shows_view` are named for what draws them, as `show_chart` is.
- The view reuses the Map tab's map and adds no pattern of its own, so it needs no design of its own.

## Changes by package

- `backend/libs/tz_ps_models/src/tz_ps_models/`:
  - `network_map.py` (new): `NetworkMap` and `MapLayer`.
  - `framework.py`: `Framework.network_map`.
- `backend/libs/tz_ps_pypsa/src/tz_ps_pypsa/network_map.py` (new): `NETWORK_MAP`, which `PyPSAFramework.network_map` answers.
- `backend/libs/tz_ps_http/src/tz_ps_http/`:
  - `mcp/map_tools.py` (new): the tool and the view's resource.
  - `mcp/server.py`: registers both, `McpSettings.map_view`, one `Apps` extension for the two views, and the instructions.
  - `column_bodies.py` (new): `build_columns_body`, which the REST route and the tool share.
  - `app.py` and `mcp/listener.py`: `build_app(map_view=...)`, and the listener on MCP's own port takes the view.
- `backend/libs/tz_ps_app/src/tz_ps_app/app.py`: reads `static/mcp-map.html`.
- `frontend/`: `src/features/mcp-map/`, `src/mcp-map.tsx`, `mcp-map.html`, `vite.mcp-map-view.config.ts`, and the third build in `package.json`.
- `docs/specs/2026-11-03-mcp-server-design.md`: the tool.
- No change to `tz_ps_conductor`, `contracts/openapi` or any packaging config. `APPLICATION_VERSION` stays as it is. No new dependency.

## Validation

- `libs/tz_ps_models/tests/test_network_map.py` and `test_framework.py`: the placement rule, and a framework that declares no map.
- `libs/tz_ps_pypsa/tests/test_network_map.py`: every layer names a type, attributes and port families that PyPSA declares.
- `libs/tz_ps_http/tests/test_map_tools.py`: the counts, the unplaced names, a named version, the same columns as the REST API, no columns in the model's text, no columns with no view, the response cap, the refusal for a framework with no map, the view's binding, URI, MIME type and CSP, both views on one server, and `client_shows_view` in each case.
- `libs/tz_ps_app/tests/test_app.py`, `tests/contract/mcp_endpoint.py` and `libs/tz_ps_http/tests/test_mcp_startup.py`: how the view reaches the server, on the API's port and on MCP's own.
- `frontend/src/features/mcp-map/mcp-map-view.test.tsx`: the wait, the map, the count of buses not shown, the sentences in place of the map, the plain basemap, the failures and the theme.
- By hand on 2026-12-08: a real MCP client read the tool, the view and an answer from a built server. The built view drew that answer in a browser page that plays the host, in the light and the dark theme.
- By hand in Claude Code: the prototype's map of a solved network, between two paragraphs of a reply.

## Left to a later part

- A limit on the columns in `_meta`, or a view that reads them in parts. No network was measured at the size where a client refuses an answer.
- A legend, a hover card and a selection in the view.
- A link, in the answer and in the view, to the same network on the Map tab.
- Results on the map, with #3271.
- A map of a Calliope network. `tz_ps_calliope` declares a `network_map` when the Map tab draws one, with #2460.
- More than one placed type in a `NetworkMap`.
- One module for the theme code that the chart view and the map view both hold.
- A smaller view. MapLibre and its worker are most of the file.
- `client_shows_view` false means "the server cannot tell" in a client whose capability does not reach the server.
