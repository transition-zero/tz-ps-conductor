# Network map: see a PyPSA network on a geographic map

Epic: #2344. Its `## Decisions` section holds the settled decisions this design cites by number.

## Goal and scope

In `frontend-next/`, a PyPSA network's **Map** tab stops being a "Coming soon" placeholder. It lives at `/projects/$project/networks/$name/map`, and at `versions/$version/map` for an earlier version. A modeller sees their network on a geographic map. An earlier version is read-only. On the latest version, the modeller edits the selected component in the inspector:

- an OpenFreeMap basemap;
- the network drawn on it:
  - every bus with plausible coordinates;
  - lines, transformers and links between buses;
  - generator, load, storage-unit and store markers at each bus;
- nearby buses gathered into bubbles when zoomed out;
- a tooltip on hover for every feature;
- an inspector on click, read-only for an earlier version and editable for the latest;
- a Split view that docks a component table under the map, synced with it;
- right-click menus, Show on map, Legend, Full view and the zoom controls.

The design is the design prototype's Map tab. It is read for look and behaviour only. Nothing is ported from it: its drawing and clustering were not built for production, and decision 1 replaces them. `frontend/` has no map.

**Out of scope:**

- **Editing on an earlier version.** An earlier version has no editing, Duplicate or Delete. On the latest version, the inspector edits a component (see "Editing in the inspector"). Duplicate, Delete and editing in the table stay out.
- **Building on the map.** No Add tools, bus dragging or lasso.
- **Results.** No results, timeline strip or weather panel.
- **The schematic view.**
- **Region bubbles** grouped by bus `location`. The design has them switched off.
- **Line shading by voltage** (decision 13).
- **Calliope.** The endpoint answers `map-not-supported` (decision 6).
- **Offline basemap tiles for the desktop app.**

## What the user sees

### Opening the tab

The map opens fitted to every plausible bus, stopping at zoom 8. The page holds:

- **Top left:** a Map | Split switch, then three tools: Show on map, Legend and Full view.
- **Top right:** Zoom in, Zoom out and Fit to network.
- **Along the bottom:** a strip of type tabs, each with its count. It is the closed table.
- **Basemap:** OpenFreeMap's Positron style, or its dark style in dark mode, restyled in code for a quiet, nearly greyscale look with sparse labels.
- **The map's own text** (bus names, counts) is set in the app's Figtree, declared through MapLibre's `font-faces`. Non-Latin characters fall back to the style's glyphs.
- **Attribution:** OpenStreetMap and OpenMapTiles sit bottom right, as the style declares.

### Buses, lines and markers

- **A bus** is drawn in one of two ways:
  - **Full:** a hexagon with its name and its markers on an arc above it. A bus is full when it is unclustered and nothing else sits within about 64 px.
  - **Dot:** otherwise.

  Clustering and the 64 px rule apply at any bus count: a small network whose buses sit close together on screen is gathered or drawn as dots too. Epic #2489 removed the earlier exemption for networks of 60 buses or fewer (owner, 24 Nov 2026).
- **A line** is a solid line in one colour. Once zoomed in, its thickness follows `s_nom`.
- **Parallel lines** between the same two buses are offset so each shows.
- **A transformer** is a short line with a transformer symbol at its midpoint. The symbol only shows when the transformer's two buses are both drawn in full.
- **A link** is dashed, with arrows from `bus0`.
  - A link with three or more ports fans out from `bus0`, one leg to each other port.
  - The legs are one feature, so hovering or clicking any leg selects the whole link (decision 10).
  - A leg between buses at identical coordinates has no length and is not drawn.
- **Markers:**
  - **Generator:** a house shape in the carrier's colour.
  - **Load:** a shield.
  - **Storage unit:** a filled pill.
  - **Store:** an outlined pill.

  A bus draws one marker per type and carrier, sized by summed MW.

  **A load marker is not sized.** Every load marker draws at the minimum size, because the map reads no demand: the mean of each load's `p_set` series cost more than the rest of the read together. #2814 made this change, and #2801 may size a load again once a version stores its demand.
- **Bus names** collide through MapLibre's label placement, so an overlapping name hides instead of piling up.

### Clustering

Nearby buses are gathered by on-screen distance at the current zoom, not by the zoom number (decision 9):

- A five-bus UK network does not cluster at country zoom. SciGRID-DE does.
- A **bubble** shows its bus count and is sized by installed MW, never smaller than its count needs. It has no carrier ring.
- Clustering gathers buses within 52 px and stops after zoom 9, tuned on SciGRID-DE and PyPSA-Eur.
- **Lines inside one bubble** are hidden.
- **Lines between two ends** are drawn as one merged line, where an end is a bubble or a lone bus:
  - Its thickness (1–4 px) follows the summed `s_nom` of its lines and transformers plus the summed `p_nom` of its links.
  - It is hoverable but not clickable, and the cursor stays the default arrow.
- **A selected component's buses** never join a bubble, and the selection draws above the bubbles, so it is always seen.
- **Buses at identical coordinates** merge into one marker reading "3 buses" at every zoom. A click lists them. The build prototypes its look and shows it to the owner.
- **Clicking a bubble** zooms in at most 3 levels, enough to split it.

### Hover

A tooltip, the shadcn Hover Card, sits under the pointer in the map's top half, above it in the bottom half.

| Feature | Tooltip |
| --- | --- |
| Bus | Name; carrier and `v_nom` kV; MW installed; the carrier mix bar and its top five carriers |
| Line | Name; rating (`s_nom` MVA); length km |
| Transformer | Name; rating (`s_nom` MVA) |
| Link | Name; carrier (DC when unset); `p_nom` MW |
| Generator or storage-unit marker | Name, carrier, `p_nom` MW; for several, the count and the largest six |
| Store marker | Name, carrier, `e_nom` MWh |
| Load marker | Name, bus |
| Bubble | "35 buses · 9.7 GW installed" and its top three carriers |
| Merged line | "12 lines · 4.2 GVA, 3 links · 1.4 GW" |

**No row states a demand.** The map reads no `p_set`, so a bus shows no average load and a load marker shows no MW. A zero would state a demand of zero where the truth is that nothing was read. A load marker's rows list its loads by name, since no value ranks them.

### Selection and the inspector

The selected component lives in the URL search as `?selected=<url token>/<name>`, the single source of what is selected. Back restores the previous selection, and Back or Forward onto a selection opens its inspector. On load it opens the inspector, and in Split it opens that type's tab and highlights the row.

**In Map view:**
- Clicking a bus, line, link, transformer or marker selects it and opens the **inspector**.
- The inspector is the shared component panel in **view mode**, in the house Drawer, a floating panel sliding in from the right. The Components tab's Add, Duplicate and Edit open the same panel (see "Adding and editing in the panel" in the Components tab design). It shows:
  - the type icon, name and type;
  - a **Required** section first, with every required field;
  - the attributes grouped (Basics, Electrical and so on), each group showing its usual fields, each field labelled with its PyPSA name;
  - a "Show all N fields" link.
- In view mode, every field is read-only, and there is no Delete. A true/false field shows as a switch that cannot be changed.
- Clicking the selection again, or pressing Esc, closes it.

### Editing in the inspector

On the latest version the canvas draws the draft, as the inspector and the Split table show it (`docs/specs/2026-11-29-draft-on-map-and-history-design.md`):
- Components the draft adds, renames or changes draw as Save would leave them, and deleted ones draw only as ghosts. Series edits are ignored, because the map reads no series.
- Buses, lines, links and markers the draft adds or changes carry the draft mark, in the Split table's draft-mark colour: a bus or line drawn in it, a marker ringed in it. Selected, a marked line keeps a casing in it and a marked marker's selection ring a border in it. A row changed only by a rename's cascade is not marked. Clusters and merged lines carry no mark.
- Components the draft deletes draw as ghosts at their saved geometry, even where the draft moved a bus at one end: muted outlines and dotted lines at half opacity, in their own layers below the network. Ghost buses and lines draw at every zoom; a ghost marker draws only where its saved spot would draw in full, not where it would be a bubble or a dot. A line's ghost keeps the side of a parallel pair its saved line drew on, and a bus's or marker's ghost is outlined a ring wider than its saved glyph, so it shows around a bus or marker left at that place. Show on map hides a type's ghosts with its features. Ghosts take no part in clustering, grouping, counts, flying, hover or selection, and fade with everything else under a bus filter. A type's tab, Buses included, fades every ghost but its own type's. A component the draft both adds and deletes leaves none. The camera's fit counts ghosts, so a draft that deletes every bus still draws the canvas.
- An edit redraws the canvas without moving the camera, even one that leaves nothing plotted, and so does a Discard that leaves the same version with nothing plotted. While the draft's map is worked out, after a Re-apply or a first rename while the framework's types are read, the last drawing stays. Save keeps the draft's drawing, and the Split table and inspector keep the draft it draws, until the saved version's map arrives; a failed read of that map shows "The map didn't refresh" and Retry.
- A draft that does not rest on the current version, its series part included, draws the saved current map until it is re-applied.
- A draft that renames needs the framework's types. When they cannot be read, the page offers Try again; once a map is drawn, it stays with "The map didn't refresh" and Retry.
- Selection, `?selected=` and the Split table key a component added in the draft by its draft name, and every other component by its saved name. A renamed component draws under its new name and selects by its saved name; its new name selects nothing.

**View mode shows the draft** (latest version only):
- A changed cell carries the draft's changed-cell mark.
- A renamed component shows "Saved as" with its saved name.
- A component deleted in the draft shows "Deleted in the draft".
- A component added in the draft shows "Added in the draft; edit it in Components". It opens view-only.
- An earlier version reads no draft. It says "An earlier version is read-only."

**Edit mode:**
- Edit shows only for a saved component that the draft does not delete, on the latest version.
- Apply to draft makes one change and one Undo step, then returns to view mode.
- Cancel or Escape returns to view mode. When the panel holds input, it first asks "Discard your input?".
- These actions also ask first when the panel holds input: changing the selection, flying to a component, the map menu's Select, Back or Forward, and changing the version.
- The edit keeps its input through a refresh of the data. Apply waits until the refresh ends.
- While the panel holds input, a refresh that leaves nothing to draw, or whose version is not found, keeps the last map. Apply stays disabled until the input is discarded.

**In Split view,** a map click does not open the inspector. It switches the table to that type and highlights and scrolls to the row.

**The inspector is generic.** It is mounted once in `_shell.tsx` and opened through a Zustand store, so the Components table and the editing epic reuse it (decision 8). Its target names the framework, the type and the component; the map passes them from `?selected=`.

### Split view

Split docks the component table under the map. Its tabs, in order, are Buses, Lines, Links, Transformers, Generators, Loads, Storage units and Stores, each with its count.

- **Resizing:** drag the handle between 56 px and 75% of the window. The map keeps at least 160 px, and the 75% cap gives way on a window too short for both. Releasing below 180 px closes it back to Map, and a double-click resets the height.
- **Rows:** the grid is the Components page's, with the map's name cell and ⋯ in front. It shows the draft, with the Components tab's marks. The bus filter and the counts use the drawn network, keyed as selection is, so a row the draft adds or renames counts and lists under the filter, and the filter follows a rename of its bus. A row added in a stale draft is neither counted nor listed under the filter, even when a saved component shares its name, and a struck row is not listed under the filter. A row flies the map only when it has a plotted place: a bus or marker at a bus with coordinates, and a branch when its first end and another end are plotted, even at one spot. A struck row, a row added in a stale draft and a bus without coordinates do not fly, and a fly confirmed after a redraw took the row's place away, after the draft struck the row, or after an added row's name came to name another component, does nothing. An added row opens view-only. It opens on the type's default columns, and Columns shows or hides any; the choice is the one the Components page keeps for that type. A field held as a series reads its step count. On the latest version the table ends in Add a row, which adds a row to the draft as the Components page does, clearing the bus filter first.
- **Switching to Split** with the Map | Split toggle refits the map to the network once the pane has shrunk. Show in table keeps the camera on its bus.
- **The name cell:** clicking it flies the map to the bus, or fits a line's or link's ends. No other cell does anything until the editing epic.
- **The ⋯ menu:** each row has one, holding **Open in inspector**. It reads **Close inspector** while that row's inspector is the one open.
- **Dimming:** choosing a tab dims buses that have none of that type.
- **The filter chip:** filtering to a bus narrows every tab and dims the rest of the map. The chip reads "<bus> bus · Clear" on the map and in the table header, and a line counts if either end is in the filter.
- **Header buttons:** Columns, Open in Components and Close table, as the design has them.

### Right-click

- **On a bus:**
  - Open in inspector;
  - Select bus, which selects without opening the inspector;
  - Show in table, which opens Split filtered to the bus;
  - Open row in Components, which links to `…/components/$type` and shows that tab's placeholder until it exists.
- **On a line, link, transformer or marker:** the same, without Show in table.
- **On a bubble:** Zoom here.

### Map tools

- **Show on map:** one toggle per type, in the table's tab order, then Bus names. Every type starts on, and hovering a toggle reveals an **Only** button. **Reset** appears once anything differs from the default. There is no Geographic | Schematic switch, and nothing is remembered between visits.
- **Legend:** lists only the types the network has, with counts:
  - on the map: Bus, Line, Link and Transformer;
  - at each bus: Generator, Load, Storage unit and Store;
  - your draft: "Added or changed" when the canvas draws a marked component of a shown type, and "Removed" when it draws a ghost of one;
  - the carriers by capacity, with the first six shown and a "Show all" that adds search;
  - one line: "Bubble = nearby buses, sized by installed MW".
- **Full view:** the map fills the window under a slim bar with the breadcrumb and Exit. Esc also exits.
- **The icon buttons** carry shadcn Tooltips.
- **Zoom in and Zoom out** move one level. Manual zoom is capped at 14. There is no zoom-to-selection button.

### What is remembered

- **Map | Split and the table height:** a persisted Zustand store in localStorage, like `frontend-next/src/features/projects/use-projects-view.ts`. They are per browser and follow the user across networks and versions.
- **Not remembered:** the Show on map toggles and the camera.

## Design changes

These are the states and behaviours the design does not draw, or draws differently, as the epic decided them:

- **Stores are drawn** as an outlined storage pill, with their own legend row and a Show on map toggle (decision 9).
- **Every type has a Show on map toggle,** in the table's tab order. The design has none for buses, transformers or stores.
- **Clustering follows on-screen density at the current zoom.** In the design, the same zoom looked different depending on where the map opened.
- **Lines take one colour.** The design's voltage shading is dropped (decision 13).
- **Merged lines are hoverable,** with counts split by type. In the design they are inert.
- **Bus names:** label collision applies on every network. The design skips it on small networks, so names pile up.
- **A selected line keeps its buses out of bubbles.** The design only does this for a selected bus.
- **Only the name cell flies the map;** the other cells are read-only. In the design, the other cells start editing.
- **The row ⋯ menu's label follows that row's inspector.** The design's label can stick on "Close inspector".
- **The bubble right-click menu opens,** with Zoom here. The design's falls through to the empty-map menu.
- **The inspector is read-only on an earlier version:** no edit controls and no Delete. On the latest version, it edits through Edit and Apply to draft.
- **Empty and failure states** use frontend-next's `Empty` component (`frontend-next/src/ui/empty.tsx`), in the design's spacing:
  - **No buses:** "This network has no buses". Read-only wording; no Add bus.
  - **No plausible coordinates:** no bus has x or y set, or only (0, 0): "This network's buses have no coordinates". Some bus has x or y set but none can be placed as longitude and latitude: "This network's coordinates are not longitude and latitude".
  - **Some buses missing coordinates:** a "n buses not shown" notice over the map.
  - **Tiles fail:** after the style or its tiles fail, the network draws on a plain background with a "Map tiles didn't load · Retry" pill.
  - **No WebGL2:** a device that cannot draw the map shows its own message, with no Retry.
- **Zoom limits:** manual zoom is capped at 14. The design allows 22.
- **The filter keeps a click inside it:** a map click on a component inside the bus filter keeps the filter, and one outside clears it.
- **Hover highlights:** hovering a bus or bubble rings it, and hovering a line, link or transformer draws it in the selection colour, lighter than a selection.
- **Marker halos follow their fill:** a dark fill takes a light halo and a light one a dark halo, so a carrier's colour reads on either basemap. The type colours take their own dark-mode values.
- **A field held as a time series** shows a "Time series" badge in the inspector instead of its static value.
- **Buses at one spot:** each bus in the list opens a submenu with that bus's actions.
- **Show in table from Map view** opens the Buses tab with that bus's row highlighted.
- **The map's filter chip gives way to the inspector** in a pane narrower than 64rem; the table header, or the tab strip in Map view, still shows it (owner, 23 Nov 2026).
- **On a pane narrower than 384 px,** the zoom controls hide while the inspector is open.
- **Links with three or more ports fan out from `bus0`.** The design draws only `bus0`→`bus1`.
- **Bubbles use this tree's tokens:** a `card` fill, a 1 px `border-strong` outline and a Figtree Bold count. The design has a raised fill, a `line-strong` outline and a weight-600 count.
- **Bubbles split and merge without motion;** the bubbles swap at each whole zoom. Motion needs its own design for MapLibre layers.
- **A dot grows from 7 px at zoom 6 to 12 px at zoom 7 and 14 px at zoom 8.** The design measures the same stops from the zoom the map opened at.
- **Inspector fields** follow the API and `frontend/`, not the design's own field list (owner, 23 Nov 2026):
  - each label is the framework's `display_name`, with no help icon or required star;
  - a curve reads "Curve · N points";
  - an unset field shows the framework's default as faint placeholder text;
  - the carrier reads as text with its colour dot, and the bus as text, with no picker;
  - "Show all N fields" is one-way and counts every field;
  - a port member (`bus2`, `efficiency2`) follows its base field, in its group, labelled from it ("Bus2", "Efficiency 2").

## Coordinates

A bus's coordinates are plausible when:

- `x` is in [-180, 180];
- `y` is in [-90, 90];
- they are not both 0. PyPSA defaults both to 0, so (0, 0) means "never set".

Nothing is guessed or reprojected. Longitudes are passed to `supercluster` as they are, since they are already in range.

## The map payload

> **Superseded by `docs/specs/2026-11-26-component-columns-and-series-aggregates-design.md`.**
> That design deletes `GET …/map`, `MapDescription`, `Framework.map_description` and the
> problem `map-not-supported`. The map now reads `GET …/components:columns` once, which
> answers every component type it draws and the mean of each series among them, and the list
> of attributes below lives in the frontend's map feature. The column payload and the
> two-spellings rule in this section stand. Three value rules changed: a number that is not
> finite answers its `ExtendedFloat` spelling rather than `null`, an attribute held as a
> series answers `Series` and one held as a curve answers `Curve`, and a series' mean comes
> in the read's `aggregates` rather than in its column. Every other value rule stands,
> numeric text and booleans included.
>
> This section's choice to answer the mean of `loads.p_set` in the payload was measured on a
> network of 1,024 buses, where the whole read took a warm p95 of 1,873 ms. On a network of
> 5,392 buses and 3,000 hourly loads it took 1.2 s, of which 0.9 s was that mean, so the
> later design works each aggregate out where the warehouse keeps the values and leaves the
> marker sizing to the view. **#2814 then dropped the mean from the map's read.** The map
> asks for no attribute of a load but its bus, and for no aggregate, so the whole mechanism
> that answers a series' mean is unused by this page.

`GET /projects/{project}/networks/{name}/map?version=<version_id>` returned `200` with `NetworkMap`:

```json
{
  "version_id": "…",
  "buses":         { "name": [], "x": [], "y": [], "carrier": [], "v_nom": [] },
  "lines":         { "name": [], "bus0": [], "bus1": [], "s_nom": [], "length": [] },
  "transformers":  { "name": [], "bus0": [], "bus1": [], "s_nom": [] },
  "links":         { "name": [], "bus0": [], "bus1": [], "carrier": [], "p_nom": [], "ports": { "bus2": [] } },
  "generators":    { "name": [], "bus": [], "carrier": [], "p_nom": [] },
  "loads":         { "name": [], "bus": [], "p_set": [] },
  "storage_units": { "name": [], "bus": [], "carrier": [], "p_nom": [] },
  "stores":        { "name": [], "bus": [], "carrier": [], "e_nom": [] },
  "carriers":      { "name": [], "color": [], "nice_name": [] }
}
```

- **Keys** are url tokens, as `Network.component_counts` uses.
- **Columns** are named as the attributes in `GET /frameworks/pypsa/component-types/{type}`.
- **Every array in a section** has one entry per component.
- **Values:**
  - a number column answers `null` for any value that is not a finite number, booleans and numeric text included;
  - a text column answers `null` for any value that is not a string;
  - an unconnected `bus0` or `bus1` is `""`, as `list_components` answers it;
  - a type the network holds none of has empty arrays;
  - each section is sorted by name in code-point order, as `list_components` is.
- **`links.ports`** holds one `busN` column for each extra port any link uses, with `null` where a link has no such port or holds `""` there.
- **An attribute held as a series** answers the series' mean, so `loads.p_set` is the mean of the load's `p_set` series when it has one, and its static value otherwise.
- **Two stored spellings of one type** holding the same name answer once: the declared spelling wins, then the first in code-point order. The series read applies the same rule.
- **`ETag`** is the `version_id`. A matching `If-None-Match` answers `304`.
- **Problems:**
  - a network whose framework has no map description answers `422` with `map-not-supported`;
  - a missing network or version answers `404`, as other network reads do.

The PyPSA framework package supplies the map description through a new `map_description` property on the `Framework` protocol (`Framework.map_description` in `tz_ps_models`). The description lists the types and attributes the map reads. A framework whose property answers `None` has no map. This settles option C of decision 8 in `docs/specs/2026-10-01-framework-description-design.md` for PyPSA only. Generic `role` and `topology` metadata stays deferred, with this map as its first user.

On SciGRID-DE the payload is 144 KB raw and 44 KB gzipped, against 377 KB and 56 KB for one `list_components` per type.

## Data in the browser

| Query | When it loads | Feeds |
| --- | --- | --- |
| `GET …/map?version=` | When the tab opens; cached for good per `version_id` | Drawing, clustering, hover and the Legend |
| `list_components` for one type, at the map's `version_id` | When the inspector opens on that type, or the table shows its tab | The inspector and the Split table, from one shared cache entry |

The network layout's query already gives the `version_id`. When the network moves on, the existing stale reload rereads at the new version (`frontend-next/src/features/networks/use-stale-reload.ts`).

## Performance

**Target:** a cold Map tab on a 1,000-bus network is interactive in under 2 s on local HTTP, aiming lower. A revisit within a version is instant from the cache. It is a target, not a gate.

On SciGRID-DE (585 buses, 24 snapshots) the endpoint answers in a warm p50/p95 of 88/95 ms on git and 153/239 ms on PostgreSQL, and a `304` in a p50 of 17 ms and 8 ms.

On a full-year PyPSA-Eur network of 1,024 buses, with the load-series mean, the endpoint answers in a warm p95 of 1,873 ms on git and 961 ms on PostgreSQL, inside the target. That measurement held while the read carried the mean. #2814 removed the mean, and its own measurement stands in the pull request.

Benchmarks for `supercluster` 9.1.0: indexing 10k points takes about 30 ms, and a viewport query about 0.2 ms.

## Refusals and failures

| What happens | What the user sees |
| --- | --- |
| `422 map-not-supported` | The tab's `Empty` state: "Maps are available for PyPSA networks". The problem's `detail` is shown as received. |
| `404` on the network or version | The shell's not-found page, through `isApiNotFound` |
| The map request fails otherwise | The page's error state, with Retry |
| The style or tiles fail to load | The network on a plain background, with the "Map tiles didn't load · Retry" pill |
| The device has no WebGL2 | The tab's `Empty` state: "This device can't draw the map", with a hint to turn on hardware acceleration and no Retry |
| A `list_components` read for the inspector or table fails | That panel's error state, with Retry; the map stays usable |

## Testing

- **Pure functions with unit tests:**
  - the coordinate rule;
  - payload to GeoJSON, including the port fan;
  - clustering with identical-coordinate merging;
  - the line merge.
- **Page tests** render the map with `@vis.gl/react-maplibre` replaced by a test double. The double records the sources and layers, and lets a test fire hover, click and right-click on a feature (decision 16).
- **The look** is proved by the PR side-by-side screenshots that `frontend-next/CLAUDE.md` requires.

## Left to later

- **Editing in the table,** with Duplicate and Delete.
- **Server-side paging** for a type with tens of thousands of rows, in the Components tab epic.
- **A single-component GET**, if the first inspector open on a large type proves slow.
- **Line colour by voltage,** with a legend, as its own issue if wanted.
- **Region bubbles** by bus `location`.
- **Offline or self-hosted tiles** (Protomaps) for the desktop app.
- **Generic geospatial roles** for other frameworks.
