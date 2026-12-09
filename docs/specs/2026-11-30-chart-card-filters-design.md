# Saved filters on chart cards

A chart card in the Visualisation tab keeps its own filters: "only solar and onshore
wind, only over 100 MW". They are set in a Filters tab beside Customise's
options, saved with the card, sent with its request, and described in its title.

## Goal and scope

- **Customise gets two tabs, Chart and Filters.** Chart holds today's options. Filters
  holds the card's filter rows.
- **A filter is one row:** an attribute, then "is any of" or "is none of", then values
  chosen in a searchable checklist. A yes/no attribute takes Yes | No instead. A number
  attribute takes a comparison ("Greater than", "Less than or equal to", …) and one number.
- **Rows join with one "and" / "or" for the whole card.** Several values in one row
  always mean "any of these".
- **Filters narrow the query itself,** on the server, so a filtered card reads fewer
  values and can escape "Too much data".
- **The title says what is filtered,** in plain English.
- **The legend is unchanged.** It lists only what the filtered answer holds, and hiding
  an entry there stays temporary.

The rest of the design's advanced option and picking buses on a map are out of scope.

### The design

The design is a working prototype on invented data: simple filter rows inside an
advanced design's Chart | Filters tabs, chosen by product on 30 November 2026. The
screenshots below are the reference. Where this document departs from the design, the
departure is listed under Decisions and this document wins.

### Screenshots

| | |
| --- | --- |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-chart-card-filters/design-filters-tab.png?raw=true" alt="Design: the Filters tab with two rows" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-chart-card-filters/design-value-picker.png?raw=true" alt="Design: the value picker" width="420"> |
| The Filters tab: two rows joined by "and", the badge, the match line, and the title. The caption's "of 13" and "526 of 3,698" totals are not built (decision 12). | The value picker: search, Select all, Clear, counts that allow for the other rows, and Done. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-chart-card-filters/design-attribute-menu.png?raw=true" alt="Design: the attribute menu" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-chart-card-filters/design-or-mode.png?raw=true" alt="Design: or mode" width="420"> |
| The attribute menu, grouped by the type's own fields and then "Through its bus", with number fields marked by their unit. The "1,024 values" notes are not built (decision 15). | "Or" mode: the pill flipped, and the title in its "where …, or …" form. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-chart-card-filters/design-titles.png?raw=true" alt="Design: title rules" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-chart-card-filters/app-customise-today.png?raw=true" alt="The app today: Customise over a half-width card" width="420"> |
| The title rules. Column 1 is the one built. The "Every bus in 2 countries" row is not built (decision 4). | The app today: Customise is an overlay drawer, and it stays one (decision 1). The Filters tab joins its Chart options. |
| <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-chart-card-filters/design-number-operators.png?raw=true" alt="Design: the number operator menu" width="420"> | <img src="https://github.com/transition-zero/tz-ps-conductor/blob/pr-assets/epic-chart-card-filters/design-number-rows.png?raw=true" alt="Design: number rows" width="420"> |
| Number filters (decision 19): the operator menu of a number row. | A capacity range from two rows on `p_nom`, and `bus.v_nom` through the bus, each with its unit. |

## Decisions

Settled with the owner on 30 November 2026.

1. **Customise stays the overlay drawer it is today.** It is not docked beside the
   chart, and it does not open full view. Docking may follow later.

   > **Replaced on 2 December 2026.** Customise opens the card in full view with its
   > settings in a resizable panel beside it. See
   > `docs/specs/2026-12-02-composable-dashboards-design.md`.

2. **The filter travels as a structured `filter` field on `values:query`,** not as a
   selection written into the formula's text. The formula stays as it was written, and
   the contract change stays minimal.
3. **Attributes:**
   - The card type's own text and yes/no input fields, as `groupingsOf` already finds
     them.
   - The text and yes/no input fields of each type that one of the card type's fields
     refers to, under "Through its <field>". `bus.location` is one of these. A Line
     offers both `bus0.location` and `bus1.location`. Only a reference of kind
     `component` to exactly one type, with no `type_from_field`, is offered, because
     that is the only step a selection follows (`_find_target` in
     `tz_ps_pypsa/network_lookup.py`).
   - Output fields are not offered. A field that holds nothing on this network is still
     listed, and its picker says "No values on this network."
4. **Departure:** a Bus filter always says "at N buses". The design's "a whole country
   reads as the country" rule is dropped. A field through the bus, such as its
   location, covers that need.
5. **"Or" stays.** Its real use is components with two ends: "bus0 location is DE **or**
   bus1 location is DE" is every line touching DE, including the lines that leave it,
   which "and" leaves out.
6. **Counts use `values:query` with a new `aggregate: "count"`.** An open picker sends
   two count queries in "and" mode and one in "or" mode, and the match line sends two.
   Nothing is counted up front for every row.
7. **Filters do not make a default chart "customised".** A preset keeps its own title,
   with the filter clause added after it.
   - The Customise dot shows when the card is customised or has a filter applied.
   - Reset to preset also clears the filters.
8. **How filters behave when other things change:**
   - Changing the component type clears the filters.
   - Changing any other option keeps them.
   - Duplicate copies them.
   - On an earlier version the rows show but cannot be changed.
   - A saved value the viewed version does not hold stays in its row, shows a count of
     0, and matches nothing.
9. **A card whose formula reads several component types cannot be filtered.** The
   Filters tab is disabled with "Filters need a chart of one component type." An
   example of such a formula is `optimal_energy_capacity()`, which covers Stores and
   StorageUnits.
10. **Empty and too-large states:**
    - A filtered card with an empty answer says "No generators match these filters" and
      offers **Clear filters**.
    - "Too much data" says "Narrow it with a filter." and offers **Add a filter**, which
      opens Customise on the Filters tab.
11. **The title rules** are those under [The title](#the-title).
12. **Departure:** the caption block gains a "Filtered to …" line with no totals. The
    design's "of 13 carriers" and "1,224 of 3,698 generators" would cost a count query
    for every filtered card in the list. The match count shows only in the Filters tab.
13. **The request shape** is the one under [The route](#the-route).
14. **The card's filters are saved in the browser,** in the existing card list store,
    which moves to version 3.
15. **Departure:** the attribute menu does not show "1,024 values" beside an attribute.
    That would cost a count query for every attribute each time the menu opens. It
    shows "yes / no" and "In use" only.
16. **Changes apply live.** The value picker and the number box save 300 ms after the
    last change, or at once when the picker closes or the box loses focus. The chart's
    request and the match line's count follow the save. Every other change in the
    Filters tab saves at once, and the picker's own counts do not wait.
17. **Two pull requests:** the backend and contract first, for a backend reviewer, then
    every frontend change in one PR.
18. **No usage events.** Events for the Visualisation tab are a separate piece of work.
19. **Number filters are in scope.**
    - A number field takes the wording and order of AG Grid's number filter, which the
      app's tables already use: "Equals", "Does not equal", "Greater than", "Greater than or equal to", "Less than" or "Less than or equal to", and one number in the field's unit.
    - Offered: the type's `int` and `float` input fields that hold one value per
      component, and those through a reference (`bus.v_nom`).
    - A number field can be used in several rows, so two rows make a range. Text and
      yes/no fields stay one row each.
    - Text fields keep "is any of" / "is none of"; "Equals" would repeat them.
    - A number row has no picker and no counts. The match line still counts it.

## The route

`POST /projects/{project}/networks/{name}/values:query` gains one optional request
field and one aggregate. Nothing else in the request or the answer changes.

```jsonc
{
  "expression": "Generator.p_nom",
  "group_by": ["carrier"],
  "aggregate": "sum",
  "filter": {
    "component_type": "Generator",
    "match": "all",                       // or "any"
    "conditions": [
      { "key": "carrier", "operator": "in", "values": ["solar", "onwind"] },
      { "key": "bus.location", "operator": "not in", "values": ["DE"] },
      { "key": "p_nom_extendable", "operator": "in", "values": ["True"] },
      { "key": "p_nom", "operator": ">", "values": ["100"] },
      { "key": "bus.v_nom", "operator": "=", "values": ["380"] }
    ]
  }
}
```

- **`filter.component_type`** names the type the conditions describe.
- **`match`:** `all` keeps a component that meets every condition, and `any` keeps one
  that meets at least one.
- **`key`** is one of the type's attributes, or one step through a reference
  (`bus.location`).
- **`operator`** is `in` or `not in` for a text or yes/no key. `not in` keeps a
  component that holds no value for the key. A number key takes `>`, `>=`, `<`, `<=`,
  `=` or `!=`, which keep only components that hold a value.
- **`values`** are written as the route writes a key's `values` in its answer. A client
  can send back what a count answered, and a yes/no value needs no other type. A
  comparison holds exactly one value, a number written as text (`"100"`).
- **`null` in the `values`** of `in` or `not in` stands for a component that holds no
  value for the key. `in` then keeps such a component, and `not in` leaves it out.
- **An empty `conditions` list keeps every component.** That is how the match line
  counts its denominator.
- **A filter reads active components only,** as a chart does. So the match line and the
  picker count active components, and an inactive one is in neither.
- **`aggregate: "count"`** answers how many matched components fall in each group, and
  `expression` may then be left out. The answer has the usual shape:
  - one series of counts, with `unit` null and `varies_over_time` false;
  - `expression` echoes the query's, so `""` when it was left out.
  - `time`, `over_time`, a `time` key in `group_by` and `split_by_sign` are refused
    with `count`.
  - With an expression, a component of the formula counts once if it holds a value in
    any time step, and the formula is worked out as a chart's is.

```jsonc
// Request: the picker for Carrier, counting under the other rows
{ "aggregate": "count", "group_by": ["carrier"],
  "filter": { "component_type": "Generator", "match": "all",
              "conditions": [{ "key": "bus.location", "operator": "in", "values": ["DE", "FR"] }] } }

// Response 200
{ "version_id": "v8", "results_run_id": null, "expression": "", "unit": null,
  "varies_over_time": false, "component_types": ["Generator"], "aggregate": "count",
  "time": null,
  "keys": [{ "by": "carrier", "values": ["solar", "onwind", "CCGT"], "total": 3, "has_other": false }],
  "series": [{ "groups": [], "values": [263, 263, 41], "negative": null }] }
```

**Errors.** No new problem type. Each of these is a 422 `validation-failed`:
- a key the type does not hold, or a key with a second step;
- a comparison on a text or yes/no key, `in` or `not in` on a number key, a comparison
  without exactly one numeric value, or a key that can vary over time;
- a `filter.component_type` the formula does not read. The type must be written in
  the formula: `congestion_rent()` reads only lines but names no type, so a `Line`
  filter needs `congestion_rent(Line)`;
- `count` with neither an expression nor a filter, or with `time`, `over_time` or a
  `time` key in `group_by`.

### How the server answers it

1. **Resolve the filter to a set of component names.**
   - **Every operator** goes through the PyPSA selection code
     (`tz_ps_pypsa/network_lookup.py`): `list_matches` of a one-filter selection gives
     the condition's names as a `frozenset`. That code follows the step of
     `bus.location` from Generator's `bus` to Bus's `location`.
   - The route refuses, before the read, a key that varies over time, a comparison on
     text and `in` or `not in` on a number.
   - `!=` drops the components that hold no value, which the selection would keep.
   - A `null` among the `values` adds the components that hold no value to `in`, and
     takes them from `not in`.
   - `all` intersects the sets of the conditions, and `any` unites them.
2. **A count with no expression stops here.** It groups the matched names by the keys
   and answers.
   - It reads only the key attributes and builds no grid, so it runs **outside
     `evaluation_lock`**.
   - It must not wait behind a chart's read.
3. **Otherwise, rewrite the parsed formula.** Every reference to the filter's type gets
   one more selection condition, `name in (<matched names>)`. A selection the formula
   already holds is kept, and the two combine with "and".
   - A reference that names one component, such as `Generator["g1"]`, is left as it
     is. It stays a single value, so it still applies to every component the filter
     keeps.
   - This edits the parsed tree, never the text.
   - The cell count, the "Too much data" check, the plain-measure path's
     `_read_measure_groups` and the grid read then all see only the matched components.
4. **`name in` tests a set.**
   - Today a selection's `in` compares each value in turn (`_is_admitted` in
     `tz_ps_pypsa/network_lookup.py`).
   - With a few thousand names, that is millions of Python comparisons per request.
   - The PyPSA evaluator's name condition must test membership in a set built once per
     selection.

## The frontend

All of it is in `frontend/src/features/visualisation/`.

### State

`ChartSettings` gains:

```ts
filter: {
  match: "all" | "any";
  conditions: {
    id: string;
    key: string;
    operator: "in" | "not in" | ">" | ">=" | "<" | "<=" | "=" | "!=";
    values: string[];
  }[];
};
```

- The card list store (`use-chart-lists.ts`, key `conductor:chart-lists`) moves from
  version 2 to 3. Its `migrate` gives each saved card
  `{ match: "all", conditions: [] }`.
- A row with no values, or a number row whose box does not hold a number, is saved but
  is not **applied**. It is never sent, never counted in the badge and never in the
  title.
- `valueQuery` sends `filter` only when a condition is applied. `component_type` is
  `settings.componentType`.
- **What the other actions do to the filter:**
  - A component type change clears it.
  - Reset to preset clears it.
  - Duplicate copies it.
  - `isCustomised` ignores it.

### Customise

- **Two tabs at the top of the drawer, Chart | Filters** (`ui/tabs`).
  - The Filters tab carries a badge with the number of applied conditions.
  - The formula view replaces the tabs while it is open, as it replaces the form today.
- **The Customise button's dot** shows when the card is customised or a condition is
  applied. Its tooltip says "Customise · N filters on".
- **The Filters tab shows:**
  - "N of M generators", using the type's plural name in lower case.
  - The rows, with the and/or pill between them. The pill switches `match` for the
    whole card.
  - "Add filter".
  - "Clear all".
- **Every menu and the value picker opens over the rows,** anchored to its control
  (`ui/dropdown-menu`, `ui/popover`). None pushes the rows below it down.
- **A row has four controls:**
  - An attribute menu, grouped by the type's own fields and then "Through its <field>".
    A text or yes/no attribute another row uses is disabled and marked "In use"; a
    number attribute never is. A number attribute is marked by its unit ("number ·
    MW"). Changing a row's attribute empties its values.
  - An operator menu: "is any of" (Chart only these) or "is none of" (Chart everything
    except these).
  - A values field. It shows up to four chips and "+N more", or "Choose carriers…" in
    the warning tone while the row is empty, along with a note that the row is not
    applied.
  - Remove.
- **A number row** is the attribute, an operator menu with one line per operator and
  its symbol on the right, in AG Grid's wording and order (Equals =, Does not equal ≠,
  Greater than >, Greater than or equal to ≥, Less than <, Less than or equal to ≤; a new
  row starts on Greater than), and a number box with the field's unit after it. The box
  takes digits, one decimal point and a leading minus; the value is sent as typed, less
  any commas. An empty box shows "Not applied until you enter a number" in the warning
  tone.
- **A yes/no row** is the attribute and a Yes | No toggle (`ui/toggle-group`), stored
  as `in ["True"]` or `in ["False"]`, in the route's own spelling.
- **The value picker** is a popover anchored to the values field (`ui/popover`,
  `ui/checkbox`):
  - A search box searches labels and raw values.
  - The list is sorted by count, most first, and shows every value.
  - "Select all" (or "Select all N" while searching) adds every match. Clear sits at
    the top beside Select all, and Done at the bottom.
  - A line reads "2 of 13 selected · counts allow for the other filters" in "and"
    mode, and "2 of 13 selected" in "or" mode, where the counts ignore the other rows.
- **On an earlier version,** every control is disabled.
- **On a card that reads several types,** the Filters tab is disabled with its reason.
- **On a network that is not PyPSA,** the Filters tab is hidden: Customise shows only
  its Chart form, without tabs. No filter is sent, and the badge, the dot and its
  tooltip count no saved row. It is read from the network's `framework`, an exception
  to the Capabilities rule recorded in the root `CLAUDE.md`.

### Counts

Every count is a `values:query` with `aggregate: "count"`:

| What | `group_by` | `conditions` |
| --- | --- | --- |
| Picker values (every value, even at 0) | `[key]` | none |
| Picker counts, "and" mode | `[key]` | every applied row but this one |
| Picker counts, "or" mode | `[key]` | none: the picker values' query |
| Match line, N | `[]` | every applied row |
| Match line, M | `[]` | none |

- The picker lists the first query's values and adds any saved value the version does
  not hold, with a count of 0.
- **In "or" mode a value's count is every component with that value,** with no other
  row applied: another row widens the chart rather than narrowing it. "And" mode counts
  under every other applied row.
- Count queries use `staleTime: "static"` like a chart, so going back to an earlier
  selection costs nothing.
- **They skip the two-at-a-time `inTurn` queue in `values-query.ts`,** so they never
  wait behind a chart.

### The title

`titleOf` adds a clause for each applied row to the title it writes today. A preset's
title is the base while the card is otherwise uncustomised.

| Case | Rule | Example |
| --- | --- | --- |
| 1–3 values | name them, joined with "and" | for solar and onshore wind |
| 4+ values | count them | for 8 carriers |
| "is none of", 1–2 left out | name what is left out | excluding coal and lignite |
| "is none of", 3+ left out | count what is left out | excluding 5 carriers |
| Carrier | "for …" | for solar |
| Bus | "at …" | at 5 buses (decision 4) |
| Yes/no | "where <field> is yes/no" | where extendable is yes |
| Number, one row | "with <field> over / at least / under / at most / of / other than <value unit>" | with capacity over 100 MW |
| Number, a lower and an upper bound in "and" mode | "with <field> between <low> and <high>" | with capacity between 100 MW and 1 GW |
| Number in MW | 1,000 MW and above in GW, to one decimal | 1 GW |
| Two number clauses in a row | the second drops "with" and joins with "and" | with bus voltage of 380 kV and capacity over 100 MW |
| Any other text field | "where <field> is …", joined with "or" | where control is PV or PQ |
| "Or" mode | "where …, or …" | where carrier is nuclear, or extendable is yes |
| Too long | truncated, whole on hover (`OverflowTooltip`, as today) | |

- **Clause order:** carrier, then the type's other text fields, then bus, then fields
  through a reference, then number fields, then yes/no.
- **Joining clauses:** a clause starting "for", "with" or "at" joins with a space, and
  one starting "excluding" with ", ". A "where …" clause takes ", " after another
  clause, and so does the clause after it. A bus or end clause labelled with its field
  takes ", " after the first clause.
- **In "and" mode, consecutive "where …" clauses share one "where"** and join with
  "and": "where from bus country is DE and to bus country is FR". "Or" mode keeps its
  "where …, or …" form.
- **Value names:** a carrier is its `nice_name` in lower case, falling back to its
  name. Other values are written as stored.
- **Nouns:** the plural is the field's display name in lower case plus "s", with a small
  table of exceptions.
- **Counts** go through `i18n.number()`, and every phrase goes through Lingui.

### The caption block

- One line goes above the method line:
  - "Filtered to 2 carriers and 2 locations".
  - "all but 2 carriers" for "is none of".
  - "Extendable: yes" for a yes/no row.
  - "capacity over 100 MW" for a number row.
  - "Any of: …" in "or" mode.
- It has no totals (decision 12).

### Card states

- **An empty answer while a condition is applied** shows "No generators match these
  filters" with **Clear filters**, which removes every row.
- **"Too much data"** shows the server's detail, then "Narrow it with a filter." with
  **Add a filter**, which opens Customise on the Filters tab. Customise then opens from
  two controls on the card and stays the card's own drawer, an exception to the overlay
  rule recorded in `frontend/CLAUDE.md`.

## Out of scope

- The rest of the design's advanced option, such as turning a filter off without
  removing it.
- Picking buses on a map.
- Naming a whole country in a Bus filter's title.
- Docking Customise beside the chart.

  > **Replaced on 2 December 2026.** No longer out of scope: see
  > `docs/specs/2026-12-02-composable-dashboards-design.md`.

- Totals in the caption.
- Value counts in the attribute menu.
- Usage events.
- Saving card lists on the server.
- Calliope networks. Filters launch on PyPSA, and Calliope's selection evaluator is
  unchanged.
- Benchmarking the count and filtered queries. That is separate work, not a gate on
  this epic.

## What every sub-issue shares

- **Paths are from the repo root.** Find a symbol by name.
- **Frontend rules** are in `frontend/CLAUDE.md`. They cover text through Lingui
  (`make -C frontend extract`), numbers through `i18n.number()`, MSW handlers with
  explicit data, and axe at the end of each component test file.
- **The PR that changes what the tab looks like** shows the design board and this tree
  side by side, light and dark at 1440×900.
- **Where a brief says Check,** find the answer in the code, take the simplest option
  that meets the acceptance criteria, and list it under **Needs decision** in the PR.

## Sub-issues

### 1. Backend: `filter` and `aggregate: "count"` on `values:query`

- **Contract:** `ValueQuery.filter` (`ValueFilter`, `FilterCondition`, `FilterMatch`),
  and `count` in the aggregate enum, in `contracts/openapi/core-api.yaml` and
  `tz_ps_models`.
- **Server:** resolving names, comparisons through the PyPSA selection code, counting
  outside the lock, rewriting the parsed formula, and set membership for `name in` in
  the PyPSA selection evaluator.
- **SDK:** regenerated.

### 2. Frontend: the Filters tab, counts and words

Everything under [The frontend](#the-frontend), in one PR. The picker does not offer
`active` as a key: a filter reads active components only, so `active` could only ever
be true.

## Why this is not trivial

- **A formula is free text,** and can read its type several times or through a measure
  (`supply(Generator)`). Writing a selection into it would break on such formulas, so
  the server rewrites the parsed tree instead.
- **Selections only join with "and".** "Or" has to be resolved to names before the
  formula sees it.
- **Selection membership is linear today.** A filter of a thousand names would cost
  seconds without a set.
- **One evaluation runs at a time.** A count that took the lock would wait behind
  every open chart.
- **The browser queues charts two at a time.** Counts must not join that queue.
- **The design's title rules depend on the attribute,** and some depend on data the
  card does not have, such as each bus's country. That is why decision 4 drops one.

## Changes by package

- `contracts/openapi/core-api.yaml`: `ValueQuery.filter`, its schemas, and `count`.
- `backend/libs/tz_ps_models`: the filter types, and `Aggregate.COUNT`.
- `backend/src/tz_ps_conductor`: resolving names, counting, and rewriting the formula,
  in `value_queries.py` and `grouped_values.py`.
- `backend/libs/tz_ps_pypsa`: set membership for name conditions.
- `backend/libs/tz_ps_http`: the request schema.
- `frontend-sdk`: regenerated.
- `frontend/src/features/visualisation/`: the settings and store migration, the Filters
  tab, the picker, counts, `titleOf`, the caption line and the card states.
- `docs/specs/2026-11-30-chart-card-filters-design.md`.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| `all`, `any`, `in`, `not in` and a key through the bus keep the right components | HTTP tests on a small network with known attributes |
| Each comparison keeps the right components, on a field and through a reference (`bus.v_nom`) | HTTP tests |
| A comparison on text, `in` on a number, a non-numeric value and a time-varying key answer 422 | HTTP tests |
| A filtered chart answers the numbers of the same formula with a selection | HTTP test: `filter` against a hand-written `Generator[...]` selection |
| A filter applies on the plain-measure path | HTTP test on a solved network |
| A filter brings a formula under the cell limit | HTTP test with the limit lowered |
| `count` answers counts per group, with and without conditions | HTTP tests |
| A bad key, a type the formula does not read, and `count` with nothing to count answer 422 | HTTP tests |
| A count with no expression does not wait for the evaluation lock | Test holding the lock while a count answers |
| Saved cards from version 2 load with an empty filter | Store test |
| A card sends the filter its rows describe, and leaves out empty rows | Component test on the handler's received body |
| Rows, the and/or pill, the picker, Yes \| No, the badge and the dot behave as the design | Component tests on Customise |
| The picker lists values at 0 and saved values the version lacks | Component test |
| A number row sends its operator and number, repeats on one field, and is not applied while empty | Component tests on Customise |
| The title reads as each row of the title table | Unit tests on `titleOf`, one per row |
| Empty, too-large and several-types states | Component tests on the card |
| No accessibility violations | axe in every component test file |
