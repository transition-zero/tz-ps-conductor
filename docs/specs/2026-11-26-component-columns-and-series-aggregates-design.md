# Component columns and series aggregates: take the map's shape out of the API

`GET /projects/{project}/networks/{name}/map` answers a projection of a network that is
named, shaped and selected for one screen. This design replaces it with two general reads.
A caller says which attributes it wants and which aggregate it wants over a series, and the
API decides nothing about a view.

## Goal and scope

**Goal.** Remove the view's decisions from the API, and remove the cost those decisions
carry on the read path.

**In scope.**

- A new read that answers chosen attributes of one component type as columns.
- A new read that answers a chosen aggregate of each selected input series.
- A new read on the `NetworkWarehouse` contract that aggregates the stored values in place.
- Deleting `GET …/map`, its response types, `MapDescription`, `Framework.map_description`
  and the problem `map-not-supported`.
- Moving the list of attributes the map draws into the frontend map feature.

**Out of scope.**

- The map's look, its clustering, its inspector and its tools. The screen does not change.
- Generic `role` and `topology` metadata for a framework, which
  `docs/specs/2026-10-01-framework-description-design.md` defers and
  `docs/specs/2026-11-19-network-map-design.md` leaves to later. This design removes the
  need for it on the read path, and does not supply it.
- Output series for `GET …/series` and its siblings, which keep covering input series
  only.

  > **Amended after the review, on the owner's decision.** The columns read covers them.
  > It first left an output attribute unrefused and unanswered, so its column said null,
  > which the read's own contract reads as "the component holds no value". A column of an
  > attribute a solve writes now answers `Series`, and `aggregate` answers that series'
  > number: a request naming one reads `get_output_series_index` beside the document and
  > asks the warehouse for a selection that includes results. A request naming only inputs
  > makes the same reads it made before.

## Words used here

- **Column.** One array, holding one attribute's value for each component of one type, in
  the same order as the array of names.
- **Aggregate.** One number worked out from every value of one series: its mean, its
  minimum or its maximum.
- **Url token.** The plural, lower-case name of a component type in a path or a body key,
  such as `buses` for `Bus`.
- **Map description.** The constant in `tz_ps_pypsa` that lists the types and attributes
  the map reads today. This design deletes it.

## What changed since the map read was designed

`docs/specs/2026-11-19-network-map-design.md` recorded the mean of `loads.p_set` as a
measured decision. On a full-year PyPSA-Eur network of 1,024 buses the endpoint answered in
a warm p95 of 1,873 ms on git and 961 ms on PostgreSQL, inside the 2 s target, so the
payload kept the mean.

That premise no longer holds. On a network of 5,392 buses, 26,803 generators and 3,000
loads, each load holding 8,760 hourly values, a cold request takes 1.16 s to 1.22 s of
server time, and the browser saw 1.42 s. The map canvas appeared at 2.2 s and the main
thread went quiet at 3.0 s. The same design also chose a column payload over one
`list_components` for each type, on size: 144 KB against 377 KB raw on SciGRID-DE. This
design keeps the column payload, so that decision stands.

The phases of the 1.2 s, measured on that network:

| Phase | Time |
| --- | --- |
| Read the component document | 0.19 s |
| Copy the selected series into a staged parquet | 0.73 s |
| Average the staged values | 0.16 s |
| Build the columns | 0.08 s |
| Validate, serialise and compress the body | 0.03 s |

The aggregation is 0.9 s of the 1.2 s, and 0.73 s of that is a copy made only so that a
query can run over it. The copy also runs inside the warehouse's exclusive record lock, so
every other read of the same network waits: a version read that takes 0.04 s on a quiet
server took 0.85 s while a map read ran.

## Decisions

### 1. One general read replaces one view-shaped read

> **Amended during the build.** The design gave this to two reads: `GET …/components:columns`
> for stored values and `GET …/series:aggregates` for numbers worked out from series. One
> read now answers both, because every request parses the whole stored document under the
> network's record lock. The amendments to decisions 3 and 7 record it.
> `GET …/series:aggregates` is not published.
> `NetworkWarehouse.read_series_aggregates` and `Project.read_series_aggregates` stay, so a
> later caller can have that read.

`GET …/components:columns` answers stored values, and with `aggregate` the numbers worked out
from the series among them. The map read goes.

Rejected: keeping `GET …/map` and making it faster. It answers the page in one request, but
it leaves five view decisions in the API, listed under **What the leak is** below, and
every new attribute the map draws stays a change across the backend, the contract, the SDK
and the frontend.

### 2. The verb sits on the network, not under the type

The path is `…/components:columns?type=buses`, not `…/components/buses:columns`.

`backend/CLAUDE.md` records that Starlette's `[^/]+` backtracks to the last `:` in a
segment, so a verb in a path segment can also match a token that holds that verb.
`components:referrers` already takes this form, so this follows the house rule rather than
making a new one.

### 3. One request answers every component type

A repeated `type` beside a repeated `attribute` cannot say which attribute belongs to which
type. The alternatives are worse. A compound value such as `columns=buses:x,y` invents a
syntax in a query string. A POST body loses GET caching, which this read depends on.

Each type therefore has its own request, its own ETag and its own cache entry. The map makes
nine of them, and the page gains from that: today the 1.33 MB generators section travels in
the same body as the 0.24 MB buses section, so the buses cannot draw until the generators
arrive.

> **Amended during the build (owner).** One request answers every type instead. Each
> attribute names its type, as `buses.x` and `lines.bus0` do, so a repeated `type` beside a
> repeated `attribute` says which attribute belongs to which type, and `port_family` names
> its type the same way. Nine requests measured 2.2 s against 0.3 s for one on a network of
> 5,392 buses, because every request parses the whole stored document under the network's
> record lock. The page loses the per-type draw this decision bought.

### 4. `columns` is a map of attribute name to values

> **Amended during the build.** The published contract names no attribute, as this decision
> asks. The frontend does not yet take each attribute's value type from the framework's
> component types: `MAP_LAYERS` in `frontend/src/features/map/map-reads.ts` holds a
> fixed `numbers` and `texts` split, and the drawing reads the type with `typeof`. The map
> draws PyPSA networks alone today, so the two cannot disagree. Taking the split from the
> cached component types is left to the part that draws a second framework's map.

This is the decision that stops the published contract naming one framework's attributes.
Today `MapBuses` declares `v_nom` and `MapLoads` declares `p_set`, and
`contracts/openapi/core-api.yaml` publishes each one, so the contract is frozen to PyPSA
while the route's own abstraction claims each framework describes its own map.

The cost is that the generated SDK loses each attribute's type. A column's published type is
a list of `number | string | boolean | null`. The frontend learns which attribute is which
from `GET /frameworks/{framework}/component-types/{type}`, which already publishes each
attribute's value type, and caches that for each framework.

### 5. A column answers the attribute's one stored value, and a sentinel for a series

> **Amended after the build, on the owner's decision.** A column answers a sentinel, not
> `null`: `Series` where the component holds the attribute as a series, `Curve` where it
> holds a curve, and an `ExtendedFloat` sentinel for a number JSON cannot carry. `null` then
> says one thing, that the component holds no value of the attribute.
>
> The first choice below sent a caller to `GET …/series:index` to tell a series from an
> absent value. It does not hold, for three reasons. `null` carried five meanings at once:
> not set, held as a series, held as a curve, a number that is not finite, and a value whose
> type is not the attribute's. The published `ExtendedFloat` schema already states that
> "null is reserved for genuinely absent fields", so this read broke a rule the contract
> states about itself. And `GET …/components`, the row-shaped read of the same stored data,
> already tells those shapes apart, so the two reads of one value disagreed.

A column answers the value whether it sits on the component or in the document's parameters
block as a constant, which is what the map read does today. An attribute held as a series
answers its sentinel, because this read reads no series value.

### 6. A port family is a query parameter

`&port_family=bus` adds each port a component connects as an ordinary column, so the body
holds `bus0` and `bus1` as plain keys. The map response's separate `ports` object goes, and
with it a special case in the schema.

### 7. `aggregate` is repeatable

> **Amended during the build.** `aggregate` is a parameter of the columns read, and the body
> carries `aggregates` only when a request names one. The design made it a parameter of a
> separate read that answered the mean when the request named no aggregate.

One request can ask for several aggregates, and one DuckDB pass over the stored values
answers them all. A map that sizes a marker by average demand and shows peak demand in a
tooltip makes one request, not two, and the second aggregate costs no extra scan.

### 8. The aggregates are `mean`, `min` and `max`

A closed set of values is a `StrEnum`, as `backend/CLAUDE.md` requires. Adding a member
later is additive and breaks no client.

`sum` is left out on purpose. The plain sum of an hourly power series ignores the network's
snapshot weightings, so it is not energy, and a client would read it as energy. A weighted
total is its own design, listed under **Left to later**.

### 9. The aggregation runs over the stored values, in place

`NetworkWarehouse` gains `read_series_aggregates`. It answers each selected series'
aggregates, with DuckDB querying the version's own stored parquet.

This is an exception to the rule in `backend/CLAUDE.md` that the storage ports stay fixed
and the adapters conform. It is needed because the contract offers no aggregate read today:
`write_input_series` stages a copy and `get_series_index` reads no value, so every aggregate
must pay the 0.73 s copy. The exception is recorded here and needs the owner's approval
before the work starts.

### 10. The ETag digests the selection

Both bodies depend on their query parameters, so each validator must too, as
`_build_described_etag` digests the `descriptions` flag. A response stays cacheable for good
when the client names an explicit version and the warehouse gives unique version ids, as
`_is_cacheable_for_good` already decides for the series read.

### 11. The attribute list moves to the frontend

`PYPSA_MAP_DESCRIPTION` lists `v_nom`, `p_set`, `nice_name` and the rest. `network.ts`
already reads `map.buses.v_nom`, `loads.p_set` and `carriers.nice_name` by name, so the list
exists twice today. After this change it exists once, beside the code that draws from it.

### 12. `UnknownAttributeError` earns a problem mapping

The columns read takes attribute names from the client, so an attribute no type declares must
be refused. `UnknownComponentTypeError` maps to 422 `unknown-component-type` today;
`UnknownAttributeError` maps to nothing, so it would reach a client as a 500. The mapping
belongs to this change, because this is the change that first lets a client name an
attribute.

## What the leak is

Each item is a decision the API makes on behalf of one screen.

- The endpoint is named for a screen. Nothing in the body is a map.
- The published response names one framework's attributes, although the route's abstraction
  claims each framework describes its own map.
- The backend decides which attributes a map draws.
- The backend decides that a series collapses to its mean. That is a marker-sizing decision,
  and it costs 0.9 s of a 1.2 s request.
- A framework with no map description makes the API refuse with 422 `map-not-supported`. The
  API refuses a concept because a view does not exist for it.

## The columns read

> **Amended during the build.** The request and the body below are the built ones, which
> the amendments to decisions 1, 3 and 7 record. One request names several types, each
> attribute and port family names its type, `aggregate` comes in the same request, and
> each type's section sits under `types`.

```
GET /api/projects/demo/networks/model/components:columns
      ?type=buses&type=loads
      &attribute=buses.x&attribute=buses.y&attribute=buses.carrier&attribute=buses.v_nom
      &attribute=loads.bus&attribute=loads.p_set
      &aggregate=mean
```

| Parameter | Meaning |
| --- | --- |
| `version` | The version to read. Without it, the current version. |
| `type` | A url token. Repeatable. At least one is required. |
| `attribute` | An attribute to answer as a column, as `buses.x`. Repeatable. Its type must be one `type` names. |
| `port_family` | A port family whose used ports become columns, as `links.bus`. Repeatable. Its type must be one `type` names. |
| `aggregate` | `mean`, `min` or `max` over each series among the attributes. Repeatable. Without it the body carries no `aggregates`. |
| `limit`, `offset` | A page of the components, as `list_components` takes them. |

```json
{
  "version_id": "01JF3K8QX7V2M4",
  "limit": null,
  "offset": 0,
  "types": {
    "buses": {
      "total": 5392,
      "name": ["bus_0", "bus_1"],
      "columns": {
        "carrier": ["AC", "AC"],
        "v_nom": [380.0, 220.0],
        "x": [7.21, 8.03],
        "y": [51.4, 50.9]
      }
    },
    "loads": {
      "total": 3000,
      "name": ["industrial_south", "residential_north"],
      "columns": {
        "bus": ["bus_0", "bus_1"],
        "p_set": ["Series", "Series"]
      }
    }
  },
  "aggregates": {
    "mean": {
      "loads": { "p_set": { "industrial_south": 412.6, "residential_north": 88.04 } }
    }
  }
}
```

`loads.p_set` answers `Series` in its column for each component, because the network holds
it as a series, and its mean comes back under `aggregates`.

The rules the body keeps from the map read:

- Every array holds one entry for each component, in name order, in code-point order.
- A number that is not finite answers its `ExtendedFloat` sentinel, as a component's own
  body answers it. A text value that is not a string answers `null`.
- An unconnected `bus0` answers `""`, as `list_components` answers it.
- A type the network holds none of answers empty arrays.
- Where two stored spellings of one type hold the same name, the declared spelling wins,
  then the first in code-point order, as the series read decides it.

Without `limit` the read answers every component it keeps, as `list_components` does.

## The aggregates read

> **Amended during the build.** This read is not published. Its `aggregate`, its body's
> nesting and its rules are part of `GET …/components:columns`, which answers `aggregates`
> beside `types`. Of the narrowing below, the columns read carries `version`, `type` and
> `attribute`, each attribute naming its type. It carries no `component` filter: no screen
> asks for one, and the columns read already narrows to the components of its page.
> `GET …/components:columns` aggregates a series only where its own type named its
> attribute.

```
GET /api/projects/demo/networks/model/series:aggregates
      ?type=loads&attribute=p_set&aggregate=mean&aggregate=max
```

| Parameter | Meaning |
| --- | --- |
| `version` | The version to read. Without it, the current version. |
| `type` | A url token. Repeatable. Without it, every type. |
| `attribute` | An attribute. Repeatable. Without it, every attribute. |
| `component` | A component name. Repeatable. Without it, every component. |
| `aggregate` | `mean`, `min` or `max`. Repeatable. Without it, `mean`. |

```json
{
  "version_id": "01JF3K8QX7V2M4",
  "aggregates": {
    "mean": {
      "loads": { "p_set": { "industrial_south": 412.6, "residential_north": 88.04 } }
    },
    "max": {
      "loads": { "p_set": { "industrial_south": 980.0, "residential_north": 141.2 } }
    }
  }
}
```

- The narrowing parameters are those of `GET …/series:index`, and the nesting inside each
  aggregate is url token, then attribute, then component name, as `GET …/series` keys its
  body. A caller holding a component's name needs no search.
- An aggregate covers the series' whole length. There is no window.
- An aggregate that is not a finite number answers `null`. A series of all `NaN` has no mean
  to draw, and DuckDB's `max` over such a series answers `NaN`.
- A series the network does not hold is absent from the body, not `null`. A client learns
  what exists from `GET …/series:index`.

## Caching

The read answers an `ETag` and 304 to a matching `If-None-Match`. The validator digests the
version id, the framework revision and the whole selection, because the body moves with each
of them, and a digest for the absent form of a parameter differs from its present form.

It answers `Cache-Control: no-cache` for every read, so a client revalidates on each fresh
page load.

**Amended after the build, on the owner's decision.** The design first gave this read
`private, max-age=31536000, immutable` for a named version, the rule
`_is_cacheable_for_good` applies to the output series reads. That header promises that the
body at this URL never moves, and the version id does not identify the body: the framework
supplies the section spellings, each attribute's declared value type and the value
conversion, and a framework revision moves while the stored version stays. `immutable` also
stops the client comparing the validator that records the revision, so a registry change
would leave a map drawn from the old registry for up to a year, with no error and no way
back but a hard reload. The cost of `no-cache` is one conditional GET for each fresh page
load: the 304 re-sends no body and skips the stored document parse, and TanStack Query
already holds a named-version read for the browsing session.

## Refusals

| Condition | Answer |
| --- | --- |
| A url token the framework does not declare | 422 `unknown-component-type` |
| An attribute the type does not declare | 422 `unknown-attribute`, new |
| An unknown `aggregate` | 422, from the enum's own validation |
| A missing network or version | 404, as other network reads answer |
| A storage failure | 503, as other network reads answer |

`422 map-not-supported` goes. A Calliope network answers columns for the types it declares,
and has no `x` and `y` to ask for. Nothing refuses the concept of a map, because the API no
longer holds the concept.

The frontend's `Empty` state for a framework with no map therefore stops coming from a
problem document. The map feature decides it from the framework's component types, which it
reads anyway for each attribute's value type.

## Changes by package

### `tz_ps_models`

- Add `SeriesAggregate`, a `StrEnum` of `MEAN`, `MIN` and `MAX`.
- Delete `MapDescription`, including its `layers` field.
- Keep `TypeColumns` and `ColumnSelection` in `component_selection.py`. They are the storage
  mechanism for reading only named attributes of named types, which is a warehouse concern.
  Only the source of their contents changes, from a constant to the query parameters.
- Delete `Framework.map_description`.

### `tz_ps_datawarehouse`

- Add `read_series_aggregates` to `NetworkWarehouse` and to `AsyncNetworkWarehouse`, with
  the rule written once on the sync form.
- Implement it in each adapter with one DuckDB query over the version's stored parquet,
  grouping by component type, component name and attribute, with one aggregate column for
  each requested member.
- Extend the warehouse contract suite, so each backend and each wrapper proves the same
  answers, the non-finite rule included.

### `tz_ps_pypsa`

- Delete `PYPSA_MAP_DESCRIPTION` and the `map_description` property.

### `tz_ps_conductor`

- Delete `network_map.py` and `Project.read_network_map`.
- Delete `MapNotSupportedError`.
- Add `Project.read_component_columns` and `Project.read_series_aggregates`, the second
  calling the warehouse's new read rather than staging a copy.

### `tz_ps_http`

- Add the route `get_component_columns`, which answers the columns and the aggregates.
- Add the generic schemas for its body.
- Delete `NetworkMap`, `MapBuses`, `MapLines`, `MapTransformers`, `MapLinks`, `MapUnits`,
  `MapLoads`, `MapStores`, `MapCarriers`, `MapNumbers` and `MapTexts`.
- Map `UnknownAttributeError` to 422 `unknown-attribute` in `_PROBLEM_BY_ERROR`.
- Delete the `map-not-supported` entry.

### `contracts/openapi`

- Add the read and its schemas. Delete `GET …/map` and the eleven map schemas.

### `frontend-sdk`

- Regenerate.

### `frontend`

- Hold the attribute list in the map feature, beside `drawNetwork`.
- Read every type and the aggregates in one request.
- Read each framework's component types once for the attributes' value types.

## Performance

Measured on this machine, on a synthetic PyPSA network with 5,392 buses, 6,692 lines, 72
links, 628 transformers, 26,803 generators, 3,000 loads and 1,183 storage units, each load
holding an hourly `p_set` series of 8,760 steps.

Amended after the build. The amendments to decisions 1 and 3 made the map one request,
not nine, so the two read rows below are one row.

| Call | Now | Expected |
| --- | --- | --- |
| The whole map payload | 1.2 s | not applicable |
| One columns read of every type, with `aggregate=mean` | not applicable | about 0.3 s |
| Another read of the same network, during the above | up to 0.85 s | about 0.04 s |

The expected column is an estimate. The 0.19 s document read, the 0.08 s column build and
the 0.16 s query over a staged copy are measured; the query over the stored parquet scans the
same 26.3 million values and makes no copy, so I expect a similar figure for it. No number in
the expected column is measured, because neither read exists yet.

The body stays the size it is. The map payload is 1.93 MB raw and 0.25 MB gzipped, of which
the generators are 1.33 MB. The nine column reads answer the same values with nine sets of
headers instead of one, so the column form that
`docs/specs/2026-11-19-network-map-design.md` chose on size is kept.

The frontend's own work is not what waits: it parses the payload in 6 ms and builds its
features in 94 ms.

## Test plan

- **Contract tests**, plain pytest under `tests/contract/`, for the read: the body's shape,
  the narrowing parameters, paging, the non-finite rule, the port family, the ETag and its
  304, the immutable header, and each refusal with its slug.
- **The warehouse contract suite** proves `read_series_aggregates` on every backend and
  through both wrappers, including a series of all `NaN` and a series holding one value.
- **A memory test** holds the aggregates to a cost for each value, as
  `tests/contract/test_series_read_memory.py` holds the series read, so no implementation
  makes a Python float for each stored number.
- **An acceptance scenario** in `tests/features/` for a user reading a network's columns and
  a series' aggregates, naming no route, as that directory requires of a library scenario.
- **Delete** `tests/contract/test_network_map.py`.
- **Frontend page tests** render the map from the new reads with the maplibre test double,
  as the map's own design describes.
- **Each new test is proved to fail** for the reason its name gives, by the loop in
  `.claude/skills/nightly/prove-the-test.md`.

## Left to later

- **A weighted total of a series**, which needs the network's snapshot weightings, and is
  the honest form of `sum`.
- **An aggregate over a window of timesteps**, if a screen needs one.
- **Aggregates of output series**, which `GET …/results/series` answers in full today.
- **Generic `role` and `topology` metadata** for a framework, deferred by
  `docs/specs/2026-10-01-framework-description-design.md`. This design removes the read
  path's need for it, and supplies none of it.
