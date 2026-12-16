# Export a chart as PNG, SVG or CSV

The design of issue #2809. Its decisions are recorded on the issue, with its screens. **Frontend only, no contract change.**

## Goal

A user can take a chart out of Conductor, to share with colleagues or put in a report. Every chart card gets an **Export** button that opens a menu: **Download PNG**, **Download SVG**, **Download CSV**.

## The button and menu

- **Export** sits in the card header after **Show data**, with the `Download` icon and the same `HEADER_TOGGLE` / `HEADER_LABEL` classes, so it collapses to an icon below `@2xl` like Show data.
- The menu is a `DropdownMenu` aligned to the end, with three plain text items and no icons, as in `series-page-download.tsx`: **Download PNG**, **Download SVG**, **Download CSV**.
- **Nothing goes to the clipboard.** There is no copy image or copy data action.
- **Disabled whenever Show data is** (`dataDisabled`). While the card draws no chart (an error, an empty state, loading), only **Download CSV** is enabled.
- **While an export is being made, the Export trigger is disabled**, as the series Download menu disables its trigger while busy. No spinner in the menu.
- **On a narrow card** (`@max-md`), Export moves into the ⋯ menu with Show data and Full view, as an **Export ›** submenu holding the same three items.
- **Full view's header** has Export too.

  > **Replaced on 2 December 2026**, with the line above it. Full view is the card editor's screen with its panel hidden, at its own address, and no longer a dialog. See `docs/specs/2026-12-02-composable-dashboards-design.md`.


## PNG and SVG

`@tanstack/charts` 1.5.0 ships `@tanstack/charts/export` (`serializeChartSvg`, `renderChartImage`). It exports only what TanStack draws: the plot and its axes. The title, legend, unit and pie total are our HTML overlays and are not in its output. So:

- **We compose one SVG:** the card title, a subtitle (component type · the card's caption, then the date range shown), the unit, the plot from `serializeChartSvg`, and a legend drawn from the same entries as the card's legend. **The PNG is that SVG rasterised** at `scale: 2`.
- **Left out:** the header buttons, the date pill, the overview strip and hover overlays (the readout and the hover dots `<svg>`). Export targets the chart's own `svg.ts-chart`, not the first `<svg>` in the card.
- **What's on screen:** a zoomed card exports the zoomed window, and the subtitle names that range.
- **Always light**, whatever the app theme: an offscreen copy of the chart is drawn in a light-themed container and serialized. A dark rectangle in a white report looks broken.
- **Fixed width 1200 px** (PNG 2400 px); height follows the content.
- **Faceted cards** export every panel the card shows in one image, in two columns as a card 1200 px wide lays them out, with one shared legend. The card's lines on what it leaves out ("Top N of M", "Largest N of M", "Showing N of M") go under the plot.
- **The title and subtitle wrap** rather than truncate, and the date range has a line of its own, named only when the value varies over time.
- **The SVG names a system sans-serif font stack** and embeds no font file.
- **A very tall chart can be past the browser's canvas limit at 2×.** Its PNG then fails into the toast, which points to the SVG.

## CSV

- **Exactly the Show data table:** the same columns and rows, every row (not only those paged in), built client-side from the same data. Numbers unformatted, times in ISO 8601, UTF-8.

## Files

- Named `<network> - <card title> - <YYYY-MM-DD>.<ext>`, with characters a file name cannot hold stripped, e.g. `aus-demo - Demand over time - 2026-11-30.png`.
- Saved with `saveFile` from `@/lib/save-file`, in the browser and the desktop app alike. No Save As dialog.

## Failure

- A failed export shows the app's error toast, **"Could not export the chart."**, as the series download does. A CSV's description is the server's reason; a PNG's is "The browser could not draw the image. Try again, or download the SVG."; an SVG's is "The browser could not draw the chart. Try again."

## Usage event

- Reuses **`results_exported`**: `"chart"` is added to `EXPORTS` and an optional `format` (`png` | `svg` | `csv`) in `features/product-tips/events.ts`, sending `{ what: "chart", format }`.

## Out of scope

- Copying to the clipboard.
- JPEG, WebP and PDF.
- A size or theme picker.
- Exporting the raw per-component values behind an aggregated chart.

## Proved while building

- **`serializeChartSvg` captures the zoomed window.** The chart slices its entries to the window before TanStack draws them, so the serialized plot holds only the zoomed positions: on the test network a zoom to 19 Feb – 24 Mar 2013 serialized ticks from 19 Feb to 24 Mar, against 1 Jan to 31 Dec before it.
- **A light theme can be forced on a subtree.** `styles.css` declares the light tokens on `:root, .light`, so a `.light` container redefines them under a dark `<html>`. The serializer inlines what a `var(...)` attribute computes to, and under `.light` that is the light value (a carrier's colour and the axis text both matched the light theme's, not the dark one's).

## How it is built

- `src/components/chart/export.tsx`: `ChartExport` draws the copy off screen in a `.light` container 1200 px wide, with the card's chart store state (hidden entries, window, shared axis), waits for every panel to draw, and composes the SVG from each `svg.ts-chart` (and a canvas layer's bitmap, for a column chart past `CANVAS_BARS`) and the HTML text and legend swatches marked `data-export-text` and `data-export-swatch`. `chartPng` rasterises it.
- `src/features/visualisation/use-chart-export.tsx` runs an export: the CSV from `dataTable` over the Show data request, the file name, `saveFile`, the event and the toast.
- `src/features/visualisation/chart-card-export.tsx` is the header menu and the narrow card's submenu.
