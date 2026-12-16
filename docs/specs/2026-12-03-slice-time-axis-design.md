# Slice a time axis by its range

## Intent

The Edit time axis dialog slices a network to a continuous range of its snapshots. Today
it asks for the range with two comboboxes, From and To (inclusive), each holding every
label on the axis: 8,760 rows for an hourly year. A person cannot see where the range
sits in the year, and choosing "four weeks from 1 February" means finding both ends by
hand.

The owner wants to choose the start and the end clearly: see the range on the whole
axis, drag it, and still type and filter a snapshot in a dropdown.

## Goals

- The range shows on a strip of the whole axis, and can be dragged there.
- The start is a typeable, filterable dropdown of the axis's snapshots, as now.
- The end is chosen either as a snapshot (`until`) or as a length from the start
  (`for 4 weeks`), the same way the New network form chooses an axis's end.
- The dialog always states the resolved end and how many snapshots the slice keeps.

## Non-goals

- Keeping anything but one continuous range: no every-Nth-step or sample weeks. Those
  need snapshot weightings rescaled, which is a modelling decision for later.
- A load or price profile drawn behind the strip.
- Presets such as First week. The `for` length covers them.
- Any change to the slice API, or to when the dialog offers Slice.

## Anti-goals

- A strip that disagrees with the fields. Every way of changing the range moves all
  three: the strip, the From dropdown, and the end.
- An end that silently runs off the axis. A `for` length past the last snapshot is cut
  at the last snapshot, and the "Ends …" line under the length says where it ends.

## Constraints

- `POST …/timesteps:slice` takes `keep`, the labels to keep in axis order. The range is
  sent as the labels from the start to the end, as now.
- The slice API refuses a label that is empty or has spaces at either end. The current
  refusal message stays.
- Labels that are not dates have no length. The `for` choice is not offered, and the
  strip shows the range without month labels.

## Approaches

1. **A timeline strip with exact fields (chosen).** The chart overview strip, which the
   series charts already use to zoom, shows the range on the whole axis, and the fields
   set it exactly. It changes only how the range is picked, so it is frontend-only.
2. **A choice of slice type: range, every Nth step, or sample weeks.** It covers more
   ways to shrink a model, but the sampled kinds need weightings rescaled to keep annual
   totals. It was set aside for later; its range picker would be this one.
3. **Presets beside the strip** (First day, First week, First month). The owner chose a
   `for` length instead, which covers the same cuts and any other.

## The design

```
 Slice to a range
 ┌──────────────────────────────────────────────────────────────┐
 │ ░░░░░░▐████████▌░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │
 └──────────────────────────────────────────────────────────────┘
  Jan   Feb   Mar   Apr   May   Jun   Jul   Aug   Sep   Oct   Nov   Dec

 From                        End          Until
 [ 2013-02-01 00:00 ▾ ]      [ until ▾ ]  [ 2013-02-28 23:00 ▾ ]
 672 of 8,760 snapshots

 From                        End          Length
 [ 2013-02-01 00:00 ▾ ]      [ for ▾ ]    [ 1 ]  [ month ▾ ]
 672 of 8,760 snapshots                   Ends 2013-02-28 23:00
```

Decided with the owner:

- **From** is the start's label: a typeable, filterable dropdown of the snapshots, as
  the current From picker is.
- A dropdown after From chooses **until** or **for**.
  - **until** shows a second typeable, filterable dropdown of snapshots: the last one
    kept.
  - **for** shows a whole number and a unit dropdown. The units are hours, days, weeks
    and months, limited by the axis's step the way the New network form limits them.
- The strip shows the range on the whole axis, and dragging it changes the range.
- No presets.

## Behaviour

- **Opening:** `until`, from the first snapshot to the last, as the form opens today.
- **Dragging the strip** sets From and the end. It switches the connector to `until`,
  as a drag picks a specific end.
- **Switching `until` to `for`** fills in the largest whole unit that fits the current
  range, so the range does not jump (28 days becomes 4 weeks). Where no whole unit fits
  exactly, the length rounds down and the end moves to match.
- **Switching `for` to `until`** keeps the end the length reached.
- **A `for` end** is the last snapshot before the start plus the length. A length past
  the end of the axis stops at the last snapshot.
- **Under From**, only the count: "672 of 8,760 snapshots", in every mode. The owner
  dropped the note about cutting the series and running again as text the form does
  not need. The slice button stays disabled while the range keeps every snapshot.
- **"Ends …"** shows only for a `for` length, under it and to the right. Under `until`
  the Until field already names the end.

## Reuse

- `ChartOverviewStrip` (`components/chart/overview-strip.tsx`) draws the strip, with its
  start and end handles (sliders, keyboard-operable) and a grab area that moves both.
  It reads and writes the window through a chart store; the slice form makes its own
  with `createChartStore` and `ChartStoreContext`, and keeps the form and the store in
  step.
- The strip's minimum window, `MIN_ZOOM` (6 snapshots), keeps a chart from zooming too
  far. A slice may keep fewer, so the strip takes its minimum as an optional prop that
  defaults to `MIN_ZOOM`, and the slice passes 1.
- The strip draws a silhouette. The slice passes a flat one, so the strip shows only the
  window.
- `addLength` and the length units in `features/networks/time-axis/timesteps.ts` work
  out a `for` end, calendar months included. `addLength` is exported for this.

## Left to the builder

- The month ticks under the strip, and their form for an axis shorter than two months.
- How the form and the chart store stay in step without each change echoing back.
- The tests: the dialog's behaviour through its public interface, in
  `edit-time-axis-dialog.test.tsx`, and the strip's new minimum in its own tests.
