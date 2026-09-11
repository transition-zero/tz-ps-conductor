# A piecewise curve is a third parameter kind, indexed by breakpoint

Date: 2026-09-11
Issues: 206, 164

## 0. What this is, and how far to trust it

The opposite of the handover design beside this one. That was written before its
work and kept as written. This was written after, from the code that shipped.

Every symbol it names exists in the repository as named, checked mechanically
rather than by eye. Where the work differs from what issue #164 asked for, the
difference is stated and the reason given.

Read sections 2 to 4 as the specification: they state the behaviour precisely
enough to build from, and an agent given only those sections should arrive at the
same rules. Sections 5 to 8 record what was built and why.

The one part of #164 not built is [#245](https://github.com/transition-zero/tz-ps-composer/issues/245).
The work landed in [#243](https://github.com/transition-zero/tz-ps-composer/pull/243), against PyPSA 1.3.0.

## 1. Why a curve does not fit what we had

A `Parameter` holds one attribute's values, and `value_kind` said how to read
them: one value per timestep, or exactly one value. A curve is neither. It holds
one value per **breakpoint**, and each value is paired with an x coordinate that
a single flat tuple has nowhere to put.

So `ValueKind` gains a third member and its meaning generalises from "do the
values vary over time" to "what are the values indexed by".

| Kind | Indexed by | `values` | `x_values` |
|---|---|---|---|
| `CONSTANT` | nothing | one value | empty |
| `SERIES` | timestep | one per timestep | empty |
| `CURVE` | breakpoint | one per breakpoint | one per breakpoint |

## 2. The two curve semantics, which are not interchangeable

This is the part most likely to cause a wrong reading of a solve result. PyPSA
reads the same table two ways, chosen by the attribute.

**A cost curve integrates.** For `marginal_cost` and `capital_cost`, the y value
on a breakpoint is the price of the increment *from the previous breakpoint*.
PyPSA treats the y values as slopes and integrates them, and the y value at x=0
spans zero width and is ignored.

A generator with `p_nom` 100 and `marginal_cost={0.0: 0.0, 0.5: 40.0, 1.0: 80.0}`
dispatched to 30 MW costs 30 x 40 = 1200. The first 50 MW are priced at 40, and
30 falls inside that segment.

**An efficiency or rate curve multiplies.** For `efficiency` on Link and
Generator and `rate` on Process, the y value is the nominal coefficient at that
x, and PyPSA takes y x x. Nothing is integrated.

**The `_opt` outputs are effective average unit prices, not totals.** The same
generator made extendable with
`capital_cost={0.0: 0.0, 100.0: 900.0, 500.0: 1500.0}` and a chosen `p_nom_opt`
of 30 reports `capital_cost_piecewise_opt` of 900, and contributes 30 x 900 to
the objective. 900 is the unit price in force, not the amount spent.

## 3. Which attributes take a curve, and on which axis

Curve capability comes from upstream's `pypsa/data/piecewise.csv` and from
nothing else. The type token cannot answer it: every `capital_cost` takes a curve
while keeping the token `float`.

Fifteen declarations across seven component types. Each pairs a y attribute with
the x axis it varies against:

| x axis | Attributes | Kind of axis |
|---|---|---|
| `p_pu`, `p_dispatch_pu` | `marginal_cost`, `efficiency`, `rate` | A fraction of the component's nominal capacity |
| `p_nom`, `e_nom`, `s_nom` | `capital_cost` | An absolute capacity |

`Process.rate` names a multi-port family rather than a field. Process holds
`rate0` and `rate1` and grows the rest per network instance, so every numbered
member takes the family's curve.

## 4. The rules a curve must satisfy

Four come from PyPSA, which refuses the network when it builds its model. We
check them at save, so a network cannot be stored and then fail to reopen.

| Rule | Applies to | Why |
|---|---|---|
| Breakpoints start at x=0 | every curve | A curve starting higher bounds x from below without saying so. That belongs in `p_min_pu` or `p_nom_min` |
| Breakpoints reach x=1 | a per-unit axis | Stopping short caps the component below its capacity without saying so. That is `p_max_pu`'s job |
| The scaling capacity is fixed, positive and finite | a per-unit axis | The axis is a fraction of that capacity, so an extendable one has no fixed position for the breakpoints |
| The values keep one sign | `efficiency` and `rate` | A conversion curve crossing zero would run the component backwards partway along its own range |

Three more are structural, checked when the curve is written:

- At least two breakpoints. One point describes no line.
- Breakpoints strictly increase along x. A repeated coordinate is refused,
  including two spellings of one number such as `"0"` and `"0.0"`.
- Every y value is a finite number. A series may carry the extended-float
  sentinels for infinity and unset; a curve may not, and the published schema
  admits only JSON numbers for one.

## 5. Decisions

**A third `ValueKind`, not a separate curve store.** A curve then travels every
path a parameter already travels: the wire list, warehouse save and load,
component equality, and the one-slot-per-attribute rule. A separate store would
need each of those written again, and would be invisible to the solver's own
guards.

**The x axis is derived, not stored.** A stored curve holds coordinates and no
axis name. The axis is a property of the attribute, which the registry already
records, so storing it would be a second copy that can disagree.

**A curve shares the explicit-parameter slot with a constant.** The two then
exclude each other with no new rule. Writing either over a curve is refused
rather than silently dropping it, on every write path including
`model_copy(update=...)`.

**Breakpoints given out of order are sorted, not refused.** A curve arrives as a
JSON object, whose member order carries no meaning: a proxy or a serializer may
reorder one. This differs from #164's fourth scenario deliberately.

**A curve is never written to parquet.** The parquet table is indexed by
timestep, so a curve's values written there could not be told from a series of
the same attribute, and its breakpoints have no column at all. A curve carries
about five breakpoints, so there is nothing to gain. It stays in the JSON
document.

**One fold for multi-port names.** `efficiency2` shares `efficiency`'s axis,
scaling capacity and sign rule. A single `_curve_base` hook resolves the base and
all three rules read through it, so a rule added later cannot reach the declared
names and miss the expanded ones.

**A body the models accept whose network the framework cannot build is 422
`invalid-network-values`.** It was an unmapped 500 saying the server had failed.

## 6. What got built

In the order a curve travels.

| File | What it holds |
|---|---|
| `tz_ps_models/parameter.py` | `ValueKind.CURVE`, `x_values`, and the structural rules |
| `tz_ps_models/values.py` | `is_curve_value`, `coerce_curve`, `is_breakpoint` and `BREAKPOINT_PATTERN`, the one grammar a breakpoint key is read by |
| `tz_ps_models/component.py` | `curve_fields`, `curve_scaled_by`, `curve_one_sign`, the `_curve_base` fold, and the validators that read the written keys and lift a mapping into a `Parameter` |
| `tz_ps_models/network.py` | `_check_a_curve_can_be_solved` and the four rules under it |
| `tz_ps_models/errors.py` | `BreakpointOrderError` |
| `ci_scripts/generate_registry.py` | Fetches `piecewise.csv`, writes the `curves` block, and declares `ONE_SIGN_CURVES`, which a test checks against the installed PyPSA |
| `tz_ps_pypsa/registry/vocabulary.py` | `curve_capable_fields`, `curve_scaling_capacities`, `curve_sign_constrained`, shared by both projections |
| `ci_scripts/generate_pydantic_models.py` | Emits the three classvars and the multi-port fold |
| `ci_scripts/generate_openapi_components.py` | `_CURVE_SCHEMA`, published on the read, write and merge-patch schemas |
| `tz_ps_pypsa/piecewise.py` | `import_curves`, reading PyPSA's third container |
| `tz_ps_reader_pypsa/_projection.py` | `_CURVE_INFIX`, the `_pw_` frames in a NetCDF file |
| `tz_ps_solver_pypsa/statics.py` | `_exported`, which hands PyPSA the mapping rather than a list of y values |
| `tz_ps_datawarehouse/.../_series_codec.py` | Keeps a curve out of parquet |
| `tz_ps_http/app.py` | The 422 mapping |
| `ci_scripts/check_registry_narrowing.py` | `_curves_changed` and `_sign_rules_changed` |

The acceptance scenarios are in `backend/tests/features/`, not duplicated here.

## 7. Deliberately not built

- **Nothing reports a curve's x axis.** The registry names it and the models
  carry the capacity a per-unit curve is scaled by, but no accessor exposes
  `p_pu`. No caller needs one. This is #245.
- **A `Transformer` `capital_cost` curve has no reported unit price.** Upstream
  declares the curve and gives `Transformer` no `capital_cost_piecewise_opt`
  output, unlike `Line`. The solve is correct and picks `s_nom_opt`; only the
  effective price is unreadable. Not fixable here without inventing an output.
- **`aux_variable` and `allow_extendable`** from `piecewise.csv` are not carried
  into the registry. Both are read only when PyPSA builds a model.

## 8. How to check it

```
make -C backend coverage test-bdd
make -C backend registry-check models-check openapi-check
make -C backend registry-narrowing-check
```

The registry, models and schemas are generated. A change to a generator that is
not reflected in its committed output fails its check, and a bump that makes an
attribute accept less than before fails the narrowing check.
