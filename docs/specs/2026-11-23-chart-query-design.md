# The chart query: one grouped read of a value on the server

The design of epic #2458, Network Visualisation part I of III.

## Goal and scope

A chart in `frontend-next/` needs numbers that no existing read can give it: one value of one component type, grouped, combined across components and reduced over time, in an answer small enough to draw. This epic adds one read-only route that answers exactly that, on every storage kind, and regenerates the SDK. Nothing about solving changes. On git storage, run values are partitioned by measure, and extracted tables are cached on disk (decision 37).

The route is a grouped read, not a chart: it is named for the data and knows nothing about how its answer is drawn (decision 31). The chart system of Part II draws the answer, and the Visualisation tab of Part III is the first screen to ask for it, deciding which key is the x axis, which the colour and which the panel. Until Part III lands, nothing in the app calls the route.

### The chart query

`POST /projects/{project}/networks/{name}/values:query?version=…` (decision 31). One read-only route. The request is five independent parts, so one implementation serves every combination the Customise popover can produce:

| Part | Request field | Meaning |
| --- | --- | --- |
| What to read | `component_type`, `value: {kind: attribute \| measure, name}` | One numeric attribute (input or output) or one measure of one component type; or, from sub-issue 3, an expression (decision 51) |
| Up to three keys | `group_by`, an ordered list of one to three keys | Each is `time` (first only), `component`, or an attribute a component holds as one text or yes/no value |
| How components combine | `aggregate`: `sum` \| `mean` \| `max` \| `min` | Inside one group |
| Time | `time: {offset, limit, reduce: buckets \| m4, bucket_starts, max_points}` | The window by snapshot index, and how snapshots reduce |
| Limits | `limits`, keyed by key name, each `{count, other}`; `split_by_sign`; `filters` | The largest groups to keep, whether the rest combine into one more group, and whether positive and negative contributions are answered apart |

The response names the version and the run it read, echoes the value with its unit, describes each key other than `time` in `group_by` order (`{by, values, total, has_other}`), and holds `series[]`. Each series runs along the first key (the time buckets, or the first key's groups) and is one combination of the other keys, named by its index into each key's `values`; the index one past the last value is "Other". Each has `values`, `negative` (with `split_by_sign`) and `at` (the snapshot index of each point, with `m4`).

Three things the response holds are facts about the data, whatever the client draws: the groups each key kept, because a series is positional and carries no label; `total`, the number of groups before the limit, which a client cannot work out from a truncated answer; and `has_other`, whether one more group holds every group left out.

<details>
<summary>Example: dispatch over time, grouped by carrier and bus, daily</summary>

```jsonc
// Request
{ "component_type": "generators",
  "value": { "kind": "attribute", "name": "p" },
  "group_by": ["time", "carrier", "bus"],
  "aggregate": "sum",
  "time": { "offset": 0, "limit": 8760, "reduce": "buckets", "bucket_starts": [0, 24, 48] },
  "limits": { "carrier": { "count": 2, "other": true },
              "bus": { "count": 2, "other": false } },
  "split_by_sign": true }

// Response 200
{ "version_id": "v8", "results_run_id": "run_01JD3K",
  "value": { "kind": "attribute", "name": "p", "unit": "MW", "varies_over_time": true },
  "aggregate": "sum",
  "time": { "offset": 0, "limit": 8760, "reduced_by": "mean", "starts": [0, 24, 48] },
  "keys": [
    { "by": "carrier", "values": ["wind", "gas"], "total": 9, "has_other": true },
    { "by": "bus", "values": ["bus_12", "bus_40"], "total": 489, "has_other": false } ],
  "series": [
    { "groups": [0, 0], "values": [410.5, 388.0, 402.1], "negative": [0, 0, 0], "at": null },
    { "groups": [1, 0], "values": [120.0, 180.4, 95.3],  "negative": [0, 0, 0], "at": null },
    { "groups": [2, 0], "values": [33.1, 30.9, 35.0],    "negative": [-12.4, -8.0, -15.1], "at": null },
    /* bus_40: the same three carriers, groups [0, 1], [1, 1], [2, 1] */ ] }
```

The browser draws this with time on the x axis, carrier as the colour and bus as the panel; another client could tabulate the same answer.

</details>

Rules the server enforces: `time` is allowed only as the first key of `group_by`, and only for a value that varies over time; the keys differ; `limits` names only keys in `group_by`, never `time`; with `buckets` the server sums a measure and takes a weighted mean of an attribute, and `time.reduced_by` says which; `m4` needs `time` first and cannot combine with `split_by_sign`; `split_by_sign` needs `aggregate: sum`. `reduce`, `max_points` and `bucket_starts` are data-access parameters: how many points to keep is the client's to say, even when it takes the number from a plot's width. An input attribute is read from the version; an output attribute or a measure is read from the latest successful run of that version.

Errors: 404 for a missing project, network or version; 409 `network-not-solved` when the value needs results and the version has none; 422 for a body that is not valid (decision 36 lists the new problem types); 501 `measures-not-kept` for a measure on PostgreSQL storage.

### How the server answers it

For "Generation by carrier, daily" on the 2019 zonal network (2,643 generators, 8,760 snapshots):

1. It finds the latest successful run of the version.
2. It opens the stored table for generator output: one row per generator per snapshot, 23.2 million rows.
3. It labels each row with its generator's carrier, from the network.
4. It adds up the rows that share a carrier and a snapshot: 2,643 generators become 12 carriers.
5. It reduces over time using the bucket boundaries the browser sent: 8,760 snapshots become 365 days.
6. It keeps the largest 12 groups and combines any others.
7. It answers 4,380 numbers, about 79 KB.

Steps 2 to 6 are one DuckDB statement over the files that already exist. Nothing about solving changes.

**Measured** (an engineering review, 24 November 2026), on a synthetic network of 2019 size in the layout the warehouse stores, each figure the median of three runs in a fresh process, about 20 per cent either way. The statement answers the example's 4,380 numbers in 0.264 s over parquet, and git adds 0.294 s to extract one partition. The response is about 79 KB. End to end, for a typical card (one value over a year, by carrier, daily, 12 entries):

| One request | git today | git with the thread cap and the single insert | JSON storage | PostgreSQL |
| --- | --- | --- | --- | --- |
| By carrier over a year, daily | about 1.6 s | about 0.87 s | about 0.58 s | about 2.6 s |
| A zoom to one day on that card | about 1.1 s | about 0.33 s (0.04 s with the cache) | about 0.04 s | about 0.09 s |

Add a few tens of milliseconds for the route, the version resolve and the response, which were not measured; nor were the real adapters, or the lineage join every PostgreSQL version read makes, so the PostgreSQL figures are a lower bound. The thread cap, the single insert and the measure partitioning are in sub-issue 1; the cache is sub-issue 3.

**The group limit earns its place.** The same query faceted by bus answers 713,940 numbers in 5.19 s at 1.8 GB with no limit, against 21,900 numbers in 0.555 s with 12 buses and Other.

**PostgreSQL and git fail in opposite directions.** PostgreSQL costs 2.55 s for the full year, about ten times the plain-files path, and five sixths of that is staging 23.2 M rows; PostgreSQL keeps each series as an array in TOAST, and the series are expected to move out of it, which this epic does not do. On a zoom it is 3.5 times faster than git, because an array slice prunes where a git extraction does not. Git storage is the path this epic tunes; charts on PostgreSQL work and are a known slow path (decision 26).

**Reduction.** A line over time whose window holds more snapshots than the plot has pixels uses M4: for each pixel column the server keeps the first, last, lowest and highest value, so every peak and trough survives and a line is at most four points per pixel. Stacked and column charts use the same time buckets for every entry, so a stack still adds up. Components are combined first, so reduction runs on at most a few dozen entries (decision 25).

### Limits

- The answer holds only what a chart draws: the tab asks for at most 12 legend entries plus "Other", 12 panels (40 in full view), and no more points per entry than its plot is wide (four per pixel for an M4 line).
- The server refuses an answer over its size limit (decision 36), and the card says "Too much data".

### Out of scope

- **Keeping measures on PostgreSQL storage.** A measure is refused there with a stated reason (decision 26).
- **Moving PostgreSQL's series out of TOAST.** Charts on PostgreSQL stay a known slow path on a full-year read until that work lands.
- **New stored measures:** curtailment, emissions without a cap, peak line loading and renewable share are not values the API holds, so no chart or figure of them ships.
- **A second value in one query,** such as a ratio or a product of two attributes, except as one expression (decision 51, sub-issue 3).
- **Charting a custom statistic,** which has no grouping today, except by writing its expression (decision 51, sub-issue 3).
- **Charting unsaved changes** (decision 27). The server never sees a draft.
- **"By carrier" on a Calliope network** (decision 40).
- **Anything in `frontend-next/`.**

### What every sub-issue shares

- Paths are from the repo root. Line numbers are those on `main` at `3f8fc2b74` (23 November 2026). Find a symbol by name if it has moved.
- `DW` is `backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse`, and `HTTP` is `backend/libs/tz_ps_http/src/tz_ps_http`.
- Where a sub-issue and a **Decided** decision differ, the decision wins. Raise the difference on the epic.
- A step marked **Check** is something nobody has verified yet.
- Every decision is **Decided**. Decisions 51 to 58, added on 25 November 2026, bind sub-issue 3 (#2570) only. On 24 November 2026 the owner took every amendment from an engineering review (the comments on this issue): decisions 31 and 37 changed from their earlier recommendation, and the sub-issues carry its performance changes.

## Why this is not trivial

- **No read can serve a chart.** The series reads answer raw values with no upper bound on a response (`contracts/openapi/core-api.yaml:5620`, `:6742`). `POST /runs/{id}/measures:query` sums by group but only sums, has no time reduction, no panels and no limit on groups, and covers results only (`core-api.yaml:8199`, `MeasureQuery` at `:3806`). The 2019 zonal network's `generators/p` alone is 23.2 M values, about 18 bytes each as JSON (`docs/specs/2026-11-02-output-series-reads-design.md:9-17`).
- **The design holds every value in the browser,** so its charts are "something it shows the API cannot do", which `frontend-next/CLAUDE.md:23-26` says is decided in the epic, never in the build.
- **Unreduced data does not draw.** On stacked areas over 8,760 snapshots, a legend click took 13.6 s at 40 panels × 10 entries, and 40 × 40 crashed the tab. Reduced to 600 points per entry the same cases took 355 ms and 2.8 s.
- **The weighting rules will exist twice.** The expression engine reduces over time in numpy (`backend/libs/tz_ps_expressions/src/tz_ps_expressions/evaluation.py:127`); the chart query does it in SQL. Measures are already weighted per snapshot, an attribute such as `p` is not, and prices take the objective weighting.
- **A value's storage depends on its length, not its kind.** A series of up to 512 values is kept inline in the network's document and a longer one in parquet (`backend/libs/tz_ps_datawarehouse/src/tz_ps_datawarehouse/config.py:23`), and an attribute can be a constant on one component and a series on another. The query must read both.
- **PostgreSQL storage keeps no measures** (`backend/src/tz_ps_conductor/capabilities.py:17`, `:71`), so a card whose value is a measure cannot be answered there.
- **The route's results are those of the version asked for.** Two meanings of "results" exist in the routes today: one falls back to the network's latest solved version, the other reads the current version and answers 409 once an edit follows the solve (`backend/libs/tz_ps_http/src/tz_ps_http/routes.py:2696`, `:2758`). Decision 4 of Part III (#2454) is the second: a card reads the version it shows.

## Changes by package

- `contracts/openapi/core-api.yaml`: the `values:query` route, `ValueQuery`, `GroupedValues` and their parts, and the new problem types.
- `backend/libs/tz_ps_models`: the query and result types.
- `backend/libs/tz_ps_expressions`: one exported function for the weighting facts, so SQL and numpy share them.
- `backend/libs/tz_ps_datawarehouse`: the query on the warehouse port, one shared module for git and JSON storage beside `_run_values.py`, a thread cap in `DuckdbLimits`, a single-statement insert in place of the `executemany` loop in `_create_component_table`, run values partitioned by `(kind, name)` on git (decision 43), PostgreSQL's form for attributes (with the time window sliced in the array) and its refusal for measures, and a cache of extracted tables on git.
- `backend/src/tz_ps_conductor`: resolving "the results of this version", the project method, and the thread cap passed from the composition root.
- `backend/libs/tz_ps_http`: the route, validation and problems.
- `frontend-sdk`: regenerated.
- `docs/specs/2026-11-23-chart-query-design.md`: this design.
- `backend/CLAUDE.md`: the rule that a route and its fields are named for the data, not for what draws it.
- Sub-issue 3 (#2570): `contracts/openapi/core-api.yaml` gains the `expression` value, the `component_type` key and the time-reduction field; `backend/libs/tz_ps_expressions` a time window on `ValueSource` (decision 54); `backend/libs/tz_ps_datawarehouse` the grouping stage over a staged grid (decision 56); `backend/src/tz_ps_conductor` the fast-path compile and the evaluation; `backend/libs/tz_ps_http` the refusals; `frontend-sdk` regenerated; the spec amended in the same PR.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A chart of a year of hourly values across thousands of components answers in a bounded response | HTTP test: a query on a network of 2019 size answers within the size limit, and an answer over it is refused before the main statement runs. DuckDB's memory cap is not the bound: it covers DuckDB's own buffers, not the result or the staged table, and measured peaks passed it twice |
| The 2019-size query is fast enough on each storage | A recorded timing of a full-year card and a one-day zoom, on git and on PostgreSQL, each measured: one does not stand in for the other |
| Grouping, combining and reducing give the right numbers | HTTP tests on a small network with known values: each `aggregate`, one, two and three keys with and without `time`, `buckets` and `m4`, `limits` with and without `other`, `split_by_sign` |
| Weighting matches the expression engine | One test compares the chart query with a derived value on a network with unequal snapshot weightings |
| A constant, an inline series and a long series of one attribute are read together | HTTP test on a network holding all three |
| Results come from the latest successful run of the version | HTTP tests: a later failed run, a version with no run (409), an earlier version |
| PostgreSQL answers attributes and refuses measures | Adapter tests, and the capability read |
| Run values on git are partitioned, and a run written before still answers | Adapter tests: a measure query extracts one partition; a run held as one file reads the same numbers |
| A zoom on git reads the cache, not git | Adapter test: a second query of the same partition extracts nothing |
| An invalid body is refused with its problem type | HTTP test per problem type |
| Concurrent requests stay fast under the thread cap | A recorded timing of four requests at once with and without the cap |
| An expression is answered in the same shape as an attribute (sub-issue 3) | HTTP tests: the `aggregate`, key, `buckets`, `m4`, `limits` and `split_by_sign` cases on an expression |
| A bare reference takes the fast path (sub-issue 3) | HTTP test: `Generator.p` as an expression answers what `{kind: attribute, name: p}` answers, with the engine not called |
| An expression's numbers are right after grouping (sub-issue 3) | HTTP test: `supply(Generator) * Generator.bus.marginal_price` by carrier, on a small network with known values |
| The expression path is bounded (sub-issue 3) | HTTP test: an expression over the limit is refused before evaluation; a window evaluates only its snapshots |
| An invalid expression is refused with the language's message (sub-issue 3) | HTTP test per refusal |
| An expression of inputs answers before a solve (sub-issue 3) | HTTP test on a version with no run |
| PostgreSQL answers expressions of attributes and refuses measures (sub-issue 3) | HTTP test on the PostgreSQL warehouse |
