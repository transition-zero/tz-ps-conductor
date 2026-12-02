# Narrow a series read to its timestep window

Issue 2941, part 1. Issue 2798 measured the cost of a timeseries read and PR #2805 fixed
five of its seven causes. This design covers the first cause that is left: a read of one
week out of a year costs the whole year.

## What is wrong today

A series read takes `offset` and `limit`, and the body holds only the timesteps that
window names. The time does not move with the window. Over 500 generators, 5 attributes
and 8,760 timesteps, a whole year reads in 0.139 s on git and one week of it reads in
0.140 s. On PostgreSQL the pair is 0.057 s and 0.058 s.

The window reaches no adapter. `SeriesSelection`, the type a read narrows a warehouse
read with, holds component types, attributes and component names, and no timestep pair.
Every adapter therefore stages every number of every selected series to a parquet object,
and the window is applied last, as a `FILTER` inside the `string_agg` of the DuckDB query
that builds the JSON body (`series_read._build_series_query`). DuckDB applies a `FILTER`
after the scan, so it reads every row group anyway.

Timed on its own over a parquet of 4.4 million numbers, that final query takes 0.164 s for
a window of 168 timesteps, and 0.015 s with the same window as a `WHERE` on the scan.

## What the reader sees after this change

The body is the same body. The time falls with the window, because each adapter stages
only the numbers in the window.

## The window on the port

`SeriesSelection` gains a half-open pair of timestep indexes:

```python
start: int = 0
stop: int | None = None
```

The default pair keeps every timestep, so every caller that wants a whole series is
unchanged. The owner ruled this placement on 2026-12-01.

Two reads of the port ignore the pair, and each says so in its own docstring:

- `read_series_aggregates` already covers each series' whole length, whatever the window.
- `get_series_index` and `get_output_series_index` read a length off the document.

Each adapter honours the pair where it already narrows a copy:

- The JSON and the git adapter put it on the scan of the stored partition files, and on
  the view that holds each series the document keeps inline.
- The PostgreSQL adapter slices the stored array in the inner SQL, so the database sends
  168 numbers rather than 8,760, and adds `start` back to the timestep index the slice
  renumbers from zero.

The `FILTER` then leaves `series_read`, and nothing applies the window twice.

## The staged series must still name themselves

Today a series the window empties is still a key in the body, with `[]` for its values:
the row survives the scan and the `FILTER` aggregates to nothing. Narrow at the scan and
that series stages no row at all.

The body is a published shape, and a paging chart reads its series from the body it is
drawing. A series that leaves the body on page three takes its line off the chart. So the
key stays, and the staged identities reach the final query.

`write_input_series` and `write_output_series` answer a `SeriesIndex` rather than a
`NetworkRecord`. `SeriesIndex` is the type `get_series_index` already answers: the version's
record, and each series with its length. The two writes already know which series they
copied, so naming them costs no extra read.

That index does three things in `series_read`:

1. It is the source of the url token lookup, which was a `SELECT DISTINCT component_type`
   over the staged parquet. One scan of the staged object goes away, and a component type
   held only by a series the window empties keeps its token.
2. The final query reads `FROM` the identities and `LEFT JOIN`s the staged rows onto them,
   so a series with no row in the window aggregates to `[]`.
3. `NetworkSeriesRead.holds_series` answers from the index rather than from the parquet.
   That is what keeps `Project.read_series_item` answering 200 with `[]` for a real series
   whose window is empty, rather than raising `SeriesNotFoundError`.

`NetworkSeriesRead.read_means` is deleted. Nothing called it, and its contract, the mean
over each series' whole length whatever the window, is not one a windowed parquet can
keep.

## What could break, and what proves it did not

- **A window answers the wrong numbers.** The warehouse contract suite reads a window of
  a series held inline, a series held in parquet, and a selection of both, on every
  backend, and asserts the numbers at their own positions.
- **A series the window empties leaves the body.** The acceptance scenario
  `A window that starts past the last timestep holds no values` already asserts that every
  written series is a key with `[]`, and the item read has a scenario of its own.
- **Two stored spellings of one component type merge their values.**
  `tests/test_series_read_spellings.py` builds the read straight from a staged parquet and
  an index, and still asserts one spelling's values.
- **The window is applied twice, or not at all.** A read of a window whose
  numbers differ from the numbers at the same positions of the whole series fails the
  contract suite.

## What this part leaves undone

- The other parts of issue 2941: every series in parquet, the moving `ETag`, one staging
  write for every attribute pair, and the three notes PR #2805 left behind.
- `Project.read_series_aggregates` still reads every number of each series it aggregates,
  which is its contract.
