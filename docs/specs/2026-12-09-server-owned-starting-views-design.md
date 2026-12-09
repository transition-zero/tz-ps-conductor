# Server-owned starting views

## What is wrong today

A network that nobody has arranged a dashboard on holds no saved view. The Visualisation
tab draws the starting views, which the browser composes and does not save
(`use-dashboards.ts`, `served`). The job that fills stored query answers reads the panels
of the first saved view, so for such a network it finds none and writes nothing
(`query_answers.py`, `_list_first_view_panels`).

So the first dashboard load of a freshly imported network computes every chart. On the
PyPSA-EUR `elec.nc` network each chart over a year of hourly values costs 0.60 s. The
import trigger of #3157 does not help: it brings the job's firing forward, and the job
has no panel to answer.

The server cannot work the panels out either. The query the browser sends is not the
preset's query. Four frontend tables decide the rest: `PRESET_LOOKS` (the card kind, the
chart type, whether the second group key is a colour or a facet),
`starting-layouts.json` (which 12 of the 38 PyPSA presets the Overview shows, and each
card's width), `GROUPS_KEPT` (the card's width as a group count, so 4 columns means 33
groups) and `STACKED` with `FACET_LIMIT` (`split_by_sign` and the facet count). Each is a
drawing decision, and a Python copy of them would break the rule that the server draws
nothing.

## What the reader sees after this change

The server answers the starting views of each framework. The frontend reads them and
composes none of its own. The job reads them for a network with no saved view, so a
network nobody has arranged is prefilled like one that is.

## The shape

Each framework package ships one JSON document beside the presets it already declares,
as `tz_ps_pypsa` ships its registry artefact. `Framework` grows `starting_views`, which
answers `tuple[ViewContent, ...]`, the type a saved view already uses. A new read route
answers them, and the job reads the first one's panels.

### What keeps drawing knowledge out of the server's code

- **A panel's `display` stays opaque.** `Display` is `dict[str, JsonValue]`, and
  `view.py` says the server stores it whole and never reads it. Every drawing decision
  rides there. No type in the backend names a chart kind, a card width or a colour, and
  no code branches on one.
- **A panel's `query` is data.** `PanelQuery` holds `expression`, `group_by`,
  `aggregate`, `filter`, `time`, `limits` and `split_by_sign`. The document states the
  numbers; the server derives none of them, so the four tables above stay in the
  frontend.

### The document

One entry per starting view, in the order the tabs open. Each panel names the preset it
comes from, states what the preset's query does not carry, and carries its drawing blob:

```json
{
  "id": "installed-capacity",
  "preset": "installed-capacity",
  "group_limit": 33,
  "facet_limit": 12,
  "split_by_sign": false,
  "time": "none",
  "display": { "v": 3, "kind": "chart", "cols": 4, "rows": 8, "...": "..." }
}
```

The package joins each panel onto its preset's query at load, so the route and the job
both see a finished `ViewContent` and neither knows a join happened. A panel that names
no preset, as the Results view's objective card does, carries a query of `null`, which
`Panel` already allows and which the job skips.

`group_limit` applies to the first group key and `facet_limit` to the facet key, whose
position the document states. Those two sentences are the only query knowledge the join
needs.

### The time window

A starting panel over a time axis cannot carry a fixed `time`: the browser's window is
the first week when the snapshots are under a day apart and the period runs longer than a
week, and the whole period otherwise (`openingWindow` in `components/chart/time.ts`). It
depends on the version's timesteps, which the document cannot know.

So `time` names the rule, and the job works the offset and the limit out from the
version's own timesteps. The rule is about a period, not about drawing, and it is about
25 lines. It is the one rule that then exists in both languages, so a committed fixture
of timestep labels and expected windows pins the two together.

The alternative, leaving a time-axis panel unanswered, was rejected: those are the two
most expensive charts on the Overview.

### Proving the document matches what the browser sends

A stored answer is keyed by a digest of the query, so a document that differs from the
browser's request by one number prefills answers nobody reads. Nothing in Python can
compare itself with the TypeScript.

So the guard lives in the frontend, where both are reachable: a test asserts that the
starting views the API answers equal what `startingViews` composes from the same presets.
The old composition is deleted once that test passes, and the test goes with it. After
that the served document is the only definition, and no drift is possible.

## Parts

1. `Framework.starting_views`, the document in `tz_ps_pypsa`, and the join.
2. The read route and its contract entry.
3. The job's fallback to the framework's starting views.
4. The window rule and its fixture.
5. The frontend reads the route, the equality test, then the composition is deleted:
   `startingViews`, `defaultCards`, `layoutCards` and `starting-layouts.json`.
   `PRESET_LOOKS` stays, because adding a panel from a preset still uses it.

## What this leaves undone

- A framework whose package ships no document has no starting views, and a network of
  that framework is prefilled with nothing, as today. Calliope's Overview has no cards,
  so it ships an empty list.
- A user who edits a starting view before the job reaches it pays for the first load of
  the panels they changed. The request stores its own answer, so the second load is fast.
