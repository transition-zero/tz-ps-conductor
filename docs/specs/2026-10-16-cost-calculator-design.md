# Cost calculator for capital_cost

Owner: @jdunkerley

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/2026-10-16-cost-calculator-design.md`; after that the spec is, and
this body links to it.

## Goal and scope

PyPSA's examples (for example [3-node capacity expansion](https://github.com/PyPSA/PyPSA/blob/master/docs/examples/3-node-cem.ipynb)) set every extendable component's cost as `capital_cost = annuity(r, n) × overnight_cost`, usually with a ×1000 to turn a per-kW figure into per MW. A person editing a network in Composer can do the same from a **cost calculator** that opens beside a `capital_cost` field:

1. **Annuity:** overnight cost, discount rate (%) and lifetime (years) give the annuity factor and the annual cost. The maths matches `pypsa.costs.annuity` (PyPSA 1.3.0): `r / (1 − (1 + r)^−n)`; 0 % gives `1/n`; an infinite lifetime gives `max(r, 0)`; a lifetime of 0 or less is refused; a negative rate is allowed.
2. **Fixed O&M (FOM):** as % of overnight cost per year (as technology-data tables give it), or as an absolute amount per unit per year. It is added into the one `capital_cost`.
3. **Unit scaling:** the cost is entered per kW or per MW (per kWh or per MWh for a Store), times units, thousands or millions, and converted to the target field's `unit`. The currency is a label only; it is never converted.
4. **Per km:** for a type with a `length` field (Line, Link), the cost is per unit per km and is multiplied by the component's `length`.
5. **Model horizon:** the annual cost is multiplied by `hours / 8760`, where `hours` is the sum of the network's objective snapshot weighting (one hour a timestep when it has none), shown as its own line with a switch, on by default.
6. **Parts:** "Add a part" adds a part with its own overnight cost, unit, lifetime and FOM; the parts' annuities sum into the one `capital_cost`. The discount rate, per km and the model horizon apply to the whole sum. For a type with a `max_hours` field (StorageUnit) a part's unit may also be per kWh or per MWh times Duration (`max_hours`), read from the component's own value (each row's, in bulk). The first part is the one whose unit, lifetime, FOM and the rate are remembered.
7. **Apply to selected rows:** on the component grid, the calculator writes one draft edit per selected row, each with its own `length` in per-km mode.

The calculator writes a plain `capital_cost` number. The result updates as the user types; nothing goes to the API until the draft is saved as usual.

```
annual   = overnight × unit_factor × (annuity(r, n) + FOM%)          or  … × annuity(r, n) + FOM_abs × unit_factor
per row  = annual × length_km                                         (per-km mode only)
written  = per row × hours / 8760                                     (horizon switch on)
```

The panel shows each factor as a line of the breakdown, and warns, without blocking, when:

- the component has `overnight_cost` set, so PyPSA ignores the `capital_cost` written here;
- the network has no time axis, so PyPSA uses one snapshot and the horizon is 1/8760;
- always, as a note: the rate and lifetime aren't saved, and the component's `lifetime` (which also retires assets in multi-period models) is left as it is.

The last discount rate, lifetime, units and FOM are remembered in this browser, per component type.

**Left out:** writing PyPSA's native `overnight_cost`, `discount_rate`, `lifetime` and `fom_cost` (decision 1); a marginal-cost helper (fuel ÷ efficiency + VOM + CO₂); currency conversion; curves on `capital_cost`; any backend or contract change. The other gaps the 3-node example shows (statistics, charts and map, snapshot weightings, custom constraints, bulk create, solver choice) are separate work.

## Why this is not trivial

- **PyPSA 1.3 already has its own annuity.** `overnight_cost` takes precedence over `capital_cost` (`pypsa/data/component_attrs/generators.csv`, the `overnight_cost` row), and `periodized_cost` scales it by `nyears` (`pypsa/costs.py`, `periodized_cost`). A calculator that writes `capital_cost` on a component with `overnight_cost` set has no effect, hence the warning.
- **`capital_cost` is the cost for the modelled horizon, not per year.** PyPSA weighs each snapshot's operating cost by its objective weighting, so the solve covers their sum in hours, and a one-week network charged the annual figure pays 52 years of capacity cost in one week.
- **Three entry points with three ways to write:**
  - The Add sheet holds its texts in `useState` (`features/components/add/add-component-sheet.tsx:164`), and a field sees only its own text (`add-component-sheet.tsx:273`). Per-km and the `overnight_cost` warning need the sibling texts passed down.
  - The cell editor commits through `context.edit(row, field.name, value)` (`features/components/grid/editors.tsx:226-235`), with the row's draft body in reach (`editors.tsx:228`). Its popup must keep Enter and Escape from reaching AG Grid (`editors.tsx:146-163`).
  - The grid page has selection (`features/components/component-type-grid-page.tsx:174-206`) and a toolbar slot (`component-type-grid-page.tsx:291-304`), but `draftEdits` has no bulk method (`grid/draft-edits.ts:17-66`). The multi-field reduce inside one `updateDraft` in `applyEdit` (`add-component-sheet.tsx:215-231`) is the pattern to follow.
- **The unit comes from the framework.** `FieldDescription.unit` can be null (`sdk/generated/model/fieldDescription.ts`), and Stores are per MWh and Lines per MVA, so the conversion reads `field.unit` and never hard-codes it.
- **A `capital_cost` cell is not always editable:** a curve or series value, or a deleted row, makes `editableIn` false (`grid/columns.tsx:410-422`), and the sheet shows "Curves are not edited here" (`add-component-sheet.tsx:296`).
- **The timestep count is on the network read** (`sdk/generated/model/network.ts:74`), which the grid page already loads (`component-type-grid-page.tsx:116-118`). The add sheet and the editor do not; the page passes it down.

## Decisions

### 1. What the calculator writes — **Decided**

- **Option A: a plain `capital_cost`, computed in the browser.** Instant, no round trip, no side effects on other attributes; the inputs are not kept with the network.
- **Option B: PyPSA's native `overnight_cost`, `discount_rate`, `lifetime`, `fom_cost`.** The inputs stay visible and round-trip through `.nc`; but `lifetime` also retires assets in multi-period models, and the result depends on `nyears`.
- **Option C: both, chosen in the panel.**

**Recommendation:** B.

**Decided:** A, with the computation replicated in the frontend so it is instant, by @jdunkerley in the design session (2026-10-16).

### 2. First-version features — **Decided**

Annuity, FOM, unit scaling, per-km and apply-to-selected-rows.

**Decided:** all four groups, by @jdunkerley in the design session (2026-10-16).

### 3. Model horizon — **Decided**

- **Option A: scale by `timesteps / 8760`, shown, on by default, with a switch.**
- **Option B: always annual, with a warning when the axis is not a year.**
- **Option C: always annual.**

**Decided:** A, by @jdunkerley in the design session (2026-10-16).

### 4. Remembering inputs — **Decided**

- **Option A: the last inputs per component type, in this browser.**
- **Option B: nothing kept.**
- **Option C: saved with the network** (needs a contract change).

**Decided:** A, by @jdunkerley in the design session (2026-10-16). FOM is folded into `capital_cost`, not written to `fom_cost`, and the entry points and computation in "Goal and scope" were approved in the same session.

### 5. The horizon on an axis whose step is not one hour — **Decided**

The time axis can step by more than an hour (`features/networks/timesteps.ts:6`, `STEPS`), but the solver sets no weightings, so PyPSA counts every timestep as one hour whatever the labels say.

- **Option A: `timesteps / 8760`, matching what the solver does today,** with a note in the panel when the axis's step (`spanOf`, `timesteps.ts:133`) is not an hour. The cost is right for the model as it solves; it becomes wrong the day snapshot weightings arrive, and that work must revisit it.
- **Option B: hours from the labels (`timesteps × step / 8760`).** It is right for what the user means, but wrong for what the solver does now: a 3-hourly year would be charged a full year of capacity against a third of a year of operation.

**Recommendation:** A. The calculator must agree with the solver; the note keeps the mismatch visible.

**Decided:** A, `timesteps / 8760` with a note when the step is not an hour, by @jdunkerley in the design session (2026-10-16).

**Revisited once snapshot weightings arrived (#2107):** the horizon is the sum of the objective weighting over 8760, read from `GET …/snapshot-weightings`, so a 3-hourly year weighted 3 is a full year. The note shows only when that sum differs from the axis's span in hours, and names the sum.

### 6. Precision of the written value — **Decided**

- **Option A: the full double** (`String(x)`). Exact, but can show values like `1234.5678900000001` in the sheet.
- **Option B: rounded to 6 significant figures.** It reads cleanly and matches what `formatNumber` shows (`lib/format-number.ts:2`); the error is at most 0.00005 %, far below any cost input's uncertainty.

**Recommendation:** B.

**Decided:** B, 6 significant figures, by @jdunkerley in the design session (2026-10-16).

### 7. When the field already has a value — **Decided**

- **Option A: the panel shows "Replaces <current value>" and writes on Use.** The draft keeps the old value revertible (`revertField`, `grid/draft-edits.ts:50`).
- **Option B: as A, and the panel also starts from the current value** as an overnight cost of the same amount. This is rarely what the user means, since the current value is already annual.

**Recommendation:** A.

**Decided:** A, "Replaces <current value>", by @jdunkerley in the design session (2026-10-16).

### 8. How the panel holds its inputs — **Decided**

This is a convention: the Forms rule says a form is made with `useAppForm` (`frontend/CLAUDE.md`, Forms).

- **Option A: `useState`, as the Add sheet** (`add-component-sheet.tsx:164`) and the cell editors (`editors.tsx:94`) do. The panel never submits to the API; Use only hands a number to its caller. The Forms section gains one line: "A panel that only computes a value for its caller is not a form."
- **Option B: `useAppForm`.** It follows the rule as written, and gives field validation for free, but the form has no submit, and no other popover uses it.

**Recommendation:** A, and write the line into `frontend/CLAUDE.md` with rung 1.

**Decided:** A, `useState`, with the Forms line in `frontend/CLAUDE.md`, by @jdunkerley in the design session (2026-10-16).

### 9. Scope of the remembered inputs — **Decided**

- **Option A: per framework and type,** keyed `composer.costs.<framework>/<type>`, as the column chooser keys its choice (`grid/column-chooser.tsx:18`). Read and write in try/catch with the shape checked (`column-chooser.tsx:20-46`).
- **Option B: per network as well.** Different networks may use different currencies, but the user then re-enters the rate on every new network.

**Recommendation:** A.

**Decided:** A, per framework and type, by @jdunkerley in the design session (2026-10-16).

## Changes by package

The grid and the sheet know only a generic **field helper**, so neither imports `features/costs` (owner decision, 2026-10-17):

- `frontend/src/features/components/field-helper.tsx` (new): the `FieldHelper` type (`label`, `title`, a Phosphor `icon`, `offers(field, type)` and a `Panel` that hands a value back through `onUse`), `helpersFor`, and `FieldHelperButton`, the popover a helper opens from beside a field's input.
- `frontend/src/features/costs/` (new): `annuity.ts`, `cost-calculation.ts` (inputs → value and breakdown lines), `remembered-inputs.ts`, `cost-calculator-panel.tsx`, and their tests; `cost-calculator-helper.tsx` exports `costCalculatorHelper`, whose `Panel` derives the length, the overnight-cost warning and the timesteps (read from the network query the page's loader ensures) and renders `CostCalculatorPanel`.
- `frontend/src/features/components/component-type-grid-page.tsx`: composes the helpers, `[costCalculatorHelper]`, and passes them to the sheet and the grid's column context; the toolbar action for selected rows.
- `frontend/src/features/components/add/`: `add-component-sheet.tsx` passes each field the helpers it offers and the parsed texts as their `values`; `sheet-field.tsx` renders a `FieldHelperButton` for each in the input group.
- `frontend/src/features/components/grid/`: `columns.tsx` picks the helpers a field offers and `editors.tsx` renders their buttons beside the cell editor's input, with the row's draft body as `values`.
- `frontend/src/features/components/grid/draft-edits.ts`: a bulk edit of one field across rows inside one `updateDraft`.
- `frontend/CLAUDE.md`: the shared-pieces rows for the calculator and the field helper, the Forms line if decision 8 is A, and the field-helper line.
- `docs/specs/2026-10-16-cost-calculator-design.md`: the spec, with rung 1.

No backend, contract or SDK change.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The annuity matches PyPSA: 7 %/25 y → 0.0858…, 0 %/20 y → 0.05, −2 %/20 y → 0.040…, infinite lifetime → r, lifetime ≤ 0 refused | `annuity.test.ts` (logic that warrants pinning) |
| FOM as % and as an absolute amount, kW→MW and kWh→MWh, per km, horizon factor | `cost-calculation.test.ts` |
| Add sheet: 2000 per kW, 5 %, 30 y on a full-year network fills `capital_cost` with 130,103, and Save sends it | `add-component-sheet` test through `renderWithRouter` |
| Horizon: a 168-step network shows ×168/8760 and scales the value; the switch off writes the annual value | as above |
| `overnight_cost` set on the component shows the warning | as above |
| A 3-hourly axis weighted 1 notes that the objective weightings add up to 2,920 hours, and weighted 3 scales by 8,760 / 8,760 with no note; an existing value shows "Replaces …"; the value is written to 6 significant figures | as above |
| No button on a `capital_cost` holding a curve | as above |
| Remembered inputs reopen per type, and the panel still works when `localStorage` throws | panel test |
| A stub helper the page gives shows its button in the Add sheet and the cell editor, and its value is written | `field-helper` test |
| Cell editor: Use makes a draft edit on the cell; Escape in the panel does not end the grid edit | `component-type-grid-page` test |
| Bulk: three selected Links in per-km mode each get their own value; a row with no length is listed and not written | `component-type-grid-page` test |

Each test that pins a behaviour is shown to fail by breaking the code (`prove-the-test`).
