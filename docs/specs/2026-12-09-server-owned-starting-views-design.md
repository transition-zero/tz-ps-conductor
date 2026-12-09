# Server-owned starting views

## What is wrong today

A network that nobody has arranged a dashboard on holds no saved view. The Visualisation
tab draws the starting views, which the browser composes and does not save
(`use-dashboards.ts`, `served`). The job that fills stored query answers reads the panels
of the first saved view, so for such a network it finds none and writes nothing
(`tidy_up_jobs.py`, `_list_first_view_panels`).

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
  "query": { "limits": { "carrier": { "count": 33 } } },
  "display": { "v": 1, "kind": "chart", "cols": 4, "rows": 8, "...": "..." }
}
```

`query` is laid over the preset's query, field by field, so the document repeats no
formula and a change to a preset reaches the starting views with it. A panel that names no
preset, as the Results view's objective card does, carries a query of `null`, which
`Panel` already allows and which the job skips.

### The time window

A starting panel over a time axis cannot carry a fixed `time`: the window depends on the
version's timesteps, which the document cannot know. One snapshot for each plotted point
opens on the first week, when the snapshots are under a day apart and the period runs
longer than a week, and on the whole period otherwise. A panel of wider points, such as
the Overview's availability chart of daily points, opens on the whole period and names the
first snapshot of each day (`openingTime` and `timeQuery` in
`components/chart/time.ts`).

So the document states how wide one point is, as `time_buckets`, and the server works the
offset, the limit and the bucket starts out from the version's own timesteps
(`StartingViews.build_for_timesteps`). How wide a point is, is a drawing decision the
document states; grouping a period by the calendar is not.

The rule is then written in both languages, so `contracts/fixtures/opening-time-windows.json`
holds a table of timestep labels and the window each one opens on, and a test in each
language answers it.

The read route answers the views without a window, because it answers a framework and not
a network. The job fills the window in, and so does the client, from the period it has
already loaded.

The alternative, leaving a time-axis panel unanswered, was rejected: those are the two
most expensive charts on the Overview.

### Proving the document matches what the browser sends

A stored answer is keyed by a digest of the query, so a document that differs from the
browser's request by one number prefills answers nobody reads. Nothing in Python can
compare itself with the TypeScript.

So each framework package commits the composition the frontend produced for its presets,
as `starting_views.composed.json`, and a test asserts that the document answers the same
panels: the same view names, the same `display` for each panel, and the same digest for
each query. The fixture was produced by running the frontend's own composition over the
same presets. It is the only guard, because the composition it came from is now deleted.

## Parts

1. `Framework.starting_views`, the document in `tz_ps_pypsa`, and the join.
2. The read route and its contract entry.
3. The job's fallback to the framework's starting views.
4. The window rule and the table both languages answer.
5. The frontend reads the route and the composition is deleted: `startingViews`,
   `layoutCards` and `starting-layouts.json`. `startingCards` now picks the served view
   whose layout matches, and answers nothing for a view no starting view matches, so
   "Restore default" is offered only where there is a default to put back. `PRESET_LOOKS`
   stays, because adding a panel from a preset still uses it.

## What this leaves undone

- A framework whose package ships no document has no starting views, so a network of that
  framework shows no dashboard until somebody makes one. Both shipped frameworks ship a
  document.
- A user who edits a starting view before the job reaches it pays for the first load of
  the panels they changed. The request stores its own answer, so the second load is fast.
- A starting view's name comes from the document, which is written in English. The client
  names the two views it knows itself, so a third view a framework ships would show the
  document's name whatever the person's language.
