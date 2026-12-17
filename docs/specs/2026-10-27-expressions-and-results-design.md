# One expression language for constraints and derived values, with result measures stored at solve time

Owner: @jdunkerley

> The frontend's expression code, and its `make grammar`, moved from
> `frontend/src/lib/expressions/` to `frontend-sdk/src/expressions/` in #2312. The paths
> below are as they were when this was written.

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/2026-10-27-expressions-and-results-design.md`; after that the spec is, and
this body links to it.

## Goal and scope

A modeller writes one expression language in two modes:

- **Constraints** are linear and applied at solve time, as custom constraints are today, with
  more of the language: functions with `over=`, products with inputs, one step through a
  reference, more filter operators, a name shorthand, and constraints with one row per
  component and timestep.
- **Derived values** are formulas over a solved run's results, such as a capacity factor or a
  market value. Each may be a number, per component, per timestep, or both. They are stored
  on the network beside its constraints, and evaluated on request.

Every expression works on cells of component × timestep. `sum` and `mean` collapse
components, time or both (`over=`), and two sides align by component name and timestep
(decision 20).

Results are read through stored **measures**, written as functions over a selection:
`optimal_capacity`, `installed_capacity`, `supply`, `withdrawal`, `capex`, `opex` and
`revenue`. The worker computes them at solve time with the framework's own calculation and
writes them, with per-cell constraint duals, to a per-run `run_values` file. The run page
shows them, the derived values and the duals in tables. Any runs can be compared.

```
Link["charger"].p_nom == 0.95 * Link["discharger"].p_nom
sum(Generator[carrier="wind"].p, over=components) >= 0.3 * sum(Load.p_set, over=components)
Generator[bus.carrier="AC"].p <= Generator.p_max_pu * Generator.p_nom
sum(TechNode[techs="ccgt", carriers="electricity"].flow_out) <= 5000
mean(where(Bus.marginal_price < 0, Bus.marginal_price), over=time)
sum(supply(Generator[carrier like "wind*"]) * Generator.bus.marginal_price) / sum(supply(Generator[carrier like "wind*"]))
```

**Left out** (each is a follow-up outside this epic):

- **The PostgreSQL warehouse's `run_values` table.** Until it lands, a PostgreSQL warehouse
  reports measures and per-cell duals as unavailable (decision 29).
- **Charts.** The run page shows tables; a separate issue adds charts with a library the
  owner approves (decision 36).
- **Calliope prices:** system-balance shadow prices, and so `revenue()` and `market_value()`
  on Calliope (decision 26).
- **Mapping Calliope's word units,** when units are revisited (decisions 10, 26).
- **Migrating stored expressions,** and any hint for the old spelling (decisions 11, 34).
- **New variables, matrices, edits to built-in constraints and quadratic terms.** A rolling
  sum is first in line (decision 16).
- **Conditions in constraints** (decision 5).
- **Reference chains and references between derived values** (decisions 4, 22).
- **A project-level library of derived values** (decision 9).
- **Multi-run workflows,** which go with #956 and #967 (decision 19).
- **Snapshot weightings other than 1,** which wait for #1025.
- **Unit conversion on the server** (decision 18).

## Why this is not trivial

Line references are on `main` (d9766c992).

**The grammar.**

- **Today's grammar is Lark, in Python only** (`tz_ps_constraints/_parser.py:16-50`). The
  editor completes with regular expressions written for `sum(Name[…]` alone
  (`frontend/src/features/networks/constraint-expression.ts:13-55`), and checks by calling the
  server after a 400 ms pause (`constraint-check.ts:14-38`).
- **The friendly messages are tied to Lark's parser states.** `_EXPECTED` and
  `_AFTER_PREVIOUS` map Lark's terminal sets to sentences (`_parser.py:65-82`), and the
  sense refusals hang off the interactive parser (`_parser.py:118-125`). None of it survives
  a change of parser, so the refusals move to a table in `contracts/grammar/messages.json`.
- **Today every quantity is one number.** `sum(...)` collapses components and time, and the
  tree has no notion of a shape (`_tree.py:23-49`). Decision 20 gives every expression a
  component × time shape, which the checker and both compilers must agree on.
- **The vocabulary is hard-coded per framework.** PyPSA names three capacities, four dispatch
  quantities and one input (`tz_ps_pypsa/constraints.py:32-39`); Calliope names four
  variables (`tz_ps_calliope/constraints.py:35`). Decision 23 takes the kind of every
  attribute from metadata instead.
- **The metadata has no kind today.** `ParameterType` has only `is_output_field`
  (`tz_ps_models/parameter.py:175`). PyPSA's `p_nom` is an input field (`pypsa.gen.json`,
  "Input (optional)") and a variable when `p_nom_extendable` is set, found by pairing names
  (`tz_ps_pypsa/constraints.py:112-114`). `ComponentModel.capacities` mixes capacities with
  their bounds (`component.py:185-187`). Calliope already separates them: a variable or
  global expression is an output, a parameter or lookup an input
  (`tz_ps_calliope/component_types.py:164-174`).
- **References exist in metadata,** as `FieldReference` (`parameter.py:123-142`), exposed as
  `references` on `FieldDescription` (`core-api.yaml:1851-1859`). Two kinds have no fixed
  target type: one taken from another field (`type_from_field`,
  `tz_ps_pypsa/models/__init__.py:4013`), and one that may name a catalogue entry
  (`also_catalogue`, `tz_ps_pypsa/models/__init__.py:1377`).
- **Calliope's quantities sit on components only after placement.** Today a Calliope
  constraint names a bare variable filtered by its dimensions, `sum(flow_cap[techs="ccgt"])`
  (`tests/features/calliope_constraints.feature:40`; `tz_ps_calliope/constraints.py:101-114`).
  The solve places each result on a `TechNode`, or on a transmission `Tech` at both ends
  (`tz_ps_solver_calliope/placement.py:1-7`; `tz_ps_calliope/constraints.py:295-319`). A
  `TechNode`'s tech and node are in its metadata, not its fields
  (`tz_ps_calliope/constraints.py:304-305`). A carrier is part of the stored attribute's name,
  `family[carriers=label]` (`tz_ps_calliope/attribute_names.py:1-4`), so `carriers` as a
  filter key (decision 25) reads the name, not a value.
- **The solvers compile each constraint to one scalar row.** PyPSA sums each term over names
  and snapshots (`tz_ps_solver_pypsa/_custom_constraints.py:157-175`); Calliope over `nodes,
  techs, carriers` and `timesteps` (`tz_ps_solver_calliope/_custom_constraints.py:162-170`).
  One row per aligned cell keeps the dimensions, so a constraint has a dual per cell. The
  results contract has one number per constraint (`core-api.yaml:781-797`).
- **Every save checks every stored constraint** (`tz_ps_composer/network.py:261-275`;
  `project.py:660`), and a solve refuses one that does not resolve
  (`_custom_constraints.py:75-81`). The Lark grammar has shipped in the nightly pre-releases
  since #923 (2026-10-19). A network saved there with the old spelling cannot be saved or
  solved until it is respelled (decision 34).

**The results.**

- **Results are values on a version, not a store.** The solve writes two objects, a JSON
  topology and a long `series.parquet` (`tz_ps_solver_support/_output_handover.py:33-63`;
  columns at `tz_ps_models/series_table.py:12-18`). The handover's format is fixed at those
  two (`tz_ps_ports/network_handover.py:19-33`). Its record is a durable step's value, so a
  third file means a bump of `APPLICATION_VERSION` (`tz_ps_durable_runner/runtime.py:52`).
- **Only declared output fields are kept.** "The framework decides what an output is"
  (`tz_ps_solver_pypsa/statics.py:141-147`), and a stored result holds only output fields
  (`run_result.py:1-2`). A measure is not a field, so it gets `run_values` of its own. The
  file-backed warehouses keep a version's parquet on local disk
  (`tz_ps_datawarehouse/CLAUDE.md`, "The JSON adapters"). PostgreSQL has no per-run table:
  its values live in `value` rows keyed by component and attribute
  (`postgresql/_schema.py:184-212`).
- **Every edit clears results.** `clear_results` is "called by each edit the network owns"
  (`network.py:573-583`), and the git adapter clears the parent's results for every content
  but a solve (`git_json_network_warehouse.py:933-941`). A derived-value edit is the first
  edit that carries them forward (decision 27).
- **PyPSA's global-constraint duals are already stored.** `GlobalConstraint.mu` is a declared
  output (`pypsa.gen.json`, "Output"; `default_fields.py:133`), and every static output is
  read back after the solve (`statics.py:124-138`). Custom-constraint duals go into network
  metadata (`run_result.py:26-39`; `_custom_constraints.py:187-198`) and are folded into
  results (`tz_ps_runner/fold.py:36-52`).
- **The stored objective and the stored constant add up to the total.** Composer called
  `optimize(include_objective_constant=False)` when this design was written, which kept that
  capital cost inside `n.objective` and left `n.objective_constant` at 0. Issue #3255 decided
  on 2026-12-16 that the solve passes PyPSA's own current default, which is true for PyPSA 1.4
  and moves to false with the pin to PyPSA 2.0. Under true the stored objective leaves that
  capital cost out and the stored constant carries it. `objective()` is their
  sum, so it is the total either way, and the solve stores both.
- **Timesteps are weighted 1 today.** The network sets snapshots and no weightings
  (`statics.py:36-39`). Sums use the `generators` weighting (`_custom_constraints.py:33`) and
  Calliope `timestep_weights` (`tz_ps_solver_calliope/_custom_constraints.py:31`). Until
  #1025, `total_timestep_weight()` is the count of timesteps whatever their spacing.
- **Calliope has no `statistics` and no price.** It has global expressions for costs
  (`cost_investment_annualised`, `cost_operation_variable` in `calliope.gen.json`), but no
  `marginal_price` output, and `shadow_prices` is not an accepted solve option
  (`tz_ps_calliope/solve_options.py:13-15`). Its units are words such as `power` and
  `energy` (`calliope.gen.json`).
- **The API server reads results whole.** `GET …/results` returns every output of every
  component in one body (`core-api.yaml:745-779`). Reading only what an expression names is
  new.
- **Compare reads inputs only.** `versions:compare` compares two versions of one network and
  leaves results out (`core-api.yaml:3614-3627`).
- **The server says what it can do through capabilities.** Each is `{is_available, reason,
  detail}` with a fixed reason slug (root `CLAUDE.md`, "Capabilities";
  `tz_ps_composer/capabilities.py:7-11`). The PostgreSQL warehouse's missing `run_values` is
  one.

**The build.**

- **Generated code is committed and checked.** The SDK is regenerated in CI and diffed
  (`.github/workflows/frontend.yml:70-86`); the registries have drift jobs
  (`.github/workflows/backend.yml:116-145`). A grammar check follows the same pattern, but its
  Python half needs Java.
- **Generated code must be kept from the strict gates.** mypy runs strict over every member
  (`backend/pyproject.toml:124-154`), ruff checks `libs` (`.pre-commit-config.yaml:78-89`),
  the maintainability gate grades every member package A
  (`ci_scripts/maintainability_report.py:47-55`), and the whitespace fixers skip only the SDK
  (`.pre-commit-config.yaml:14-20`). The frontend's `tsc` includes every `.ts` file under
  strict flags (`frontend/tsconfig.json:2, 22-27`); Biome already skips generated folders
  (`frontend/biome.json:19-20`).
- **The parser sits under the domain models.** `tz_ps_models` depends on `tz-ps-constraints`
  (`tz_ps_models/pyproject.toml`), so the ANTLR runtime reaches every package, the API server
  and the desktop payload included. The rename touches the import-linter contract that keeps
  the grammar off the frameworks (`backend/pyproject.toml:397-403`) and the mypy path
  (`backend/pyproject.toml:153`).

## Decisions

### 1. How the grammar is shared — **Decided**

- **Option A: ANTLR 4, one `.g4` file.** The official tool generates Python; antlr-ng
  generates TypeScript with no Java; antlr4-c3 completes. The spike matched today's Lark
  grammar on 64 cases, with the same verdict and error position in both languages, and
  completed at four cursor contexts. Costs: about 55 KB gzipped, a message table in place of
  ANTLR's own text, a lexer catch-all token, and an `OPEN_STRING` token so completion works
  inside a quote.
- **Option B: keep Lark and complete on the server.** Rejected: a hosted version is coming,
  so the editor parses locally.
- **Option C: hand-written parsers in both languages.** Two grammars to keep in step.

**Decided:** A, by @jdunkerley in chat (2026-10-27). Generated code is committed and checked
against the grammar in CI. Friendly refusals come from one table in `contracts/` that both
sides read. Locations and the rename are decision 32; dependencies and exclusions are
decision 33.

### 2. Products — **Decided**

- **Option A: a product only where one factor is an input.** An input is never a decision
  variable (`efficiency`, `marginal_cost`, `p_max_pu`, `capital_cost`, `max_hours`). `p_nom`,
  `s_nom`, `e_nom` and the like always count as variables in a constraint, even when fixed.
  Division by an input is allowed, and refused at solve time when it is zero.
- **Option B: a number times a quantity only,** as today (`_parser.py:56-59`).

**Decided:** A, by @jdunkerley in chat (2026-10-27). The three kinds are decision 23.

### 3. Functions — **Decided**

- **Option A: any function over inputs** (`sum`, `mean`, `min`, `max`, `count`, `abs`),
  worked out before the model is built; **only `sum` and `mean` over variables.**
- **Option B: `sum` alone,** as today (`_parser.py:20`).

**Decided:** A, by @jdunkerley in chat (2026-10-27). What `sum` and `mean` collapse is
decision 20.

### 4. References — **Decided**

- **Option A: one step through a reference attribute,** in filters
  (`Generator[bus.carrier="AC"]`) and in values (`Generator.bus.marginal_price`), aligned to
  the starting component. No chains.
- **Option B: chains of any length.**
- **Option C: none.**

**Decided:** A, by @jdunkerley in chat (2026-10-27). An empty reference is refused at check,
naming the component. Completions show `bus → Bus` and then the bus's attributes; a hover
reads the expression in words; a preview shows the first values or the selected components.
The step follows `FieldReference` (`parameter.py:123-142`).

### 5. Conditions — **Decided**

- **Option A: a comparison is a condition, used only inside a function:** `count(condition)`,
  `mean(condition)`, `where(condition, value)` and `where(condition, a, b)`, joined with
  `and`, `or` and `not`. Derived values only; constraints refuse them for now.
- **Option B: conditions in constraints too,** which means binary variables.

**Decided:** A, by @jdunkerley in chat (2026-10-27). What a one-branch `where` leaves is
decision 24.

### 6. Run-level values — **Decided**

- **Option A: `objective()` and `total_timestep_weight()`.** `objective()` is the total including PyPSA's
  objective constant, in derived values only. `total_timestep_weight()` is the sum of the timestep weightings, in both modes.
- **Option B: none.**

**Decided:** A, by @jdunkerley in chat (2026-10-27). `total_timestep_weight()` sums the snapshot weightings
once they are stored (#1025); until then it is the count of timesteps. The solve stores the
constant beside the objective, so `objective()` is the total however the run calls
`optimize` (`_optimize_call.py:35`).

(2026-11-08): `hours()` was renamed `total_timestep_weight()`. It sums the timestep
weightings, which may be unit weights on daily steps, so "hours" was wrong, and so is the unit `h`: its unit is `unitless`. `hours()` stays as an
alias of `total_timestep_weight()`, in `aliases` in `functions.json`, so saved expressions
still check; completion offers only the new name.

### 7. Name shorthand — **Decided**

- **Option A: `Type["name"]` and `Type["a", "b"]` stand for the name filter.** The quotes are
  required, and the shorthand is never mixed with other filters. A string takes either quote.
  `\"`, `\'` and `\\` are its only escapes, and any other backslash is kept as written, so
  `"C:\path"` is `C:\path`.
- **Option B: `name=` only,** as today.

**Decided:** A, by @jdunkerley in chat (2026-10-27). An expression that names exactly one
component drops its component dimension (decision 20).

### 8. Filter operators — **Decided**

- **Option A: `!=`, `not in`, `like`** (glob `*` and `?`, ignoring case, on any text key),
  **and numeric `<`, `<=`, `>`, `>=`.** A filter reads input values only.
- **Option B: `=` and `in` only,** as today (`_parser.py:22-23`).

**Decided:** A, by @jdunkerley in chat (2026-10-27). Today a value compares as text, exactly
(`tz_ps_pypsa/constraints.py:177-180, 204-211`); the numeric operators need the value's type
from metadata. Calliope's `techs`, `nodes` and `carriers` keys are an exception (decision 25
and Claude's calls).

### 9. Where derived values live — **Decided**

- **Option A: on the network beside its constraints,** as `{name, expression, unit?,
  description?}`, versioned, compared and restored with it.
- **Option B: on the project, shared by its networks.**
- **Option C: on the run.**

**Decided:** A, by @jdunkerley in chat (2026-10-27). Editing a derived value does not clear
results (decision 27). A derived value's shape is decision 21; it cannot name another derived
value (decision 22). A project-level library may come later.

### 10. Units and weighting — **Decided**

- **Option A: a free-text unit label; time weighted throughout.** `sum` over time multiplies
  by step hours, `mean` is weighted, and `count` gives hours, as constraints already weight
  sums (`_custom_constraints.py:139-143`).
- **Option B: checked units.**

**Decided:** A, by @jdunkerley in chat (2026-10-27). Units are to be revisited.

### 11. Migration — **Decided**

- **Option A: none.** The Lark grammar is replaced. Tests and fixtures move to the new
  spelling. A reference becomes `Type[filters].attribute`, not `sum(Type.attribute[filters])`.
  A bare reference means each component at each timestep, which allows per-timestep
  constraints.
- **Option B: rewrite stored expressions on read.**

**Decided:** A, by @jdunkerley in chat (2026-10-27). About 170 uses of the old spelling move,
in the backend features and steps, the solver and grammar tests, and the frontend editor
tests. Calliope moves to its components (decision 25). An old-spelling constraint gets the
generic refusal (decision 34).

### 12. When measures are computed — **Decided**

- **Option A: at solve time, in the worker, with the framework's own calculation** (PyPSA
  `statistics`, Calliope its own). Stored per component: a row per measure, component and
  timestep, plus a total. A query's grouping and filters are a sum over those rows.
- **Option B: on request, on the API server,** which would then need the solver libraries.

**Decided:** A, by @jdunkerley in chat (2026-10-27). Derived values are evaluated on request
from stored outputs and measures by the grammar's evaluator (decision 31), so the API server
needs no solver library. The storage is `run_values` (decisions 29, 30). The backfill is a
durable job (decision 35).

**Amended** by @jdunkerley on #1228 (2026-11-05): the rows are per measure, component,
**bus** and timestep. A branch's flow is at a different bus at each port, so its `supply`,
`withdrawal` and `revenue` have one row per port, with the bus PyPSA's
`statistics(groupby=["bus"])` gives it. A grouping or filter by `bus` then matches PyPSA's
own by-bus figures, and a component's rows still sum to its per-component figure. A
component whose value is zero keeps its rows (`drop_zero=False`), so a unit that did not run
supplied 0. `optimal_capacity` and `installed_capacity` leave out `Store`, whose capacity is
`e_nom` in MWh; a storage energy capacity measure in MWh is #1539.

### 13. The first measures — **Decided**

- **Option A:** `optimal_capacity` and `installed_capacity` (static); `supply` and
  `withdrawal` (over time; energy balance is their difference); `capex` (static); `opex` and
  `revenue` (over time). Price is the stored `marginal_price` output (`pypsa.gen.json`, Bus).
  `capacity_factor`, `curtailment` and `market_value` are built-in derived values.

**Decided:** A, by @jdunkerley in chat (2026-10-27). Each measure is declared once (name,
unit, dimensions, static or over time, and the frameworks that provide it) with one
implementation per framework. Measures and the built-ins are functions (decision 22). On
Calliope, `revenue` and `market_value` are declared absent (decision 26).

### 14. What is kept from the solve — **Decided**

- **Option A: today's custom-constraint duals plus PyPSA's global-constraint duals,** with no
  `assign_all_duals`.
- **Option B: the whole linopy model.**

**Decided:** A, by @jdunkerley in chat (2026-10-27). The global-constraint duals are already
kept as `GlobalConstraint.mu` (`statics.py:124-138`; `default_fields.py:133`), so they need no
solver change; the run page shows them. `assign_all_duals` stays a run option the modeller may
set (`tz_ps_pypsa/solve_options.py:20`), and nothing reads the extra duals. Per-cell duals of
custom constraints are decision 28.

### 15. The derived-value language — **Decided**

**Decided:** the grammar of decisions 1–11, by @jdunkerley in chat (2026-10-27), with the
dimensions of decision 20 and the measures as functions of decision 22.

### 16. Constraint language growth — **Decided**

- **Option A: none in this design.** A rolling sum is first in line. New variables, matrices,
  edits to built-in constraints and quadratic terms wait for their own design.

**Decided:** A, by @jdunkerley in chat (2026-10-27).

### 17. Comparisons — **Decided**

- **Option A: any runs,** across versions, networks and projects. Derived values match by
  name. A missing component or derived value shows as a gap.
- **Option B: versions of one network,** as `versions:compare` does for inputs
  (`core-api.yaml:3614-3627`).

**Decided:** A, by @jdunkerley in chat (2026-10-27). Decision 21 refines what compares across
time axes: whatever is not per timestep. Each network's latest derived values are used
(decision 27). A measure a framework lacks is a gap (decision 26).

### 18. Units of measures — **Decided**

- **Option A: each measure declares a base unit** (MW, MWh, currency, currency/MWh), and an
  output takes its unit from the field metadata (`parameter.py:177`). The API returns units
  and never converts. The app scales with k, M, G or T per column, and columns of one unit in the built-in
  statistics table share one scale; exports keep base units.
  "currency" stays generic.

**Decided:** A, by @jdunkerley in chat (2026-10-27). Calliope's word units are shown as they
are and not scaled (decision 26). Scaling is per column until charts arrive (decision 36).

### 19. Multi-run workflows — **Decided**

**Decided:** out of scope, by @jdunkerley in chat (2026-10-27). They go with #956 and #967 and
reuse this design's measures and comparisons.

### 20. Dimensions and alignment — **Decided**

- **Option A: explicit collapse, alignment by name and timestep.** `sum` and `mean` take
  `over=components` (keep time), `over=time` (keep components), or neither (collapse both).
  Two sides align by component name and timestep; a dimension only one side has is
  broadcast across the other. A constraint is one row per aligned cell. An expression that
  names exactly one component (`Link["charger"]` or `Link[name="charger"]`) drops its
  component dimension, so `Link["charger"].p_nom == 0.95 * Link["discharger"].p_nom` works.
  Sides selecting different components use their intersection; an empty intersection is
  refused with a message.
- **Option B: collapse by default.** Hides per-timestep constraints.
- **Option C: refuse any mismatch.** Refuses the common filtered-against-unfiltered case.

**Decided:** A, by @jdunkerley in chat (2026-10-27). Tightened by @jdunkerley in chat
(2026-10-27): the dimension is dropped only when one name is written. A selection by any other
filter keeps its component dimension, even when it matches one component, so a shape never
depends on the data. The checker, the PyPSA compiler, the Calliope compiler and the evaluator
each apply these rules, so they are written once in `tz_ps_expressions` and tested through the
shared cases. Calliope's carrier dimension aligns by the same rules (Claude's calls).

### 21. A derived value's shape — **Decided**

- **Option A: dimensions allowed.** A derived value may be a number, per component, per
  timestep, or both. The API returns it with its dimensions (component names and timestep
  labels). The run page shows it by shape: a number, a table by component, a series over
  time as rows by timestep, and for a grid a chosen component's series. Comparisons line up
  values of the same shape and never total anything themselves; per-timestep values compare
  only when runs share a time axis.
- **Option B: single numbers only.** A per-generator capacity factor could not be written.

**Decided:** A, by @jdunkerley in chat (2026-10-27). Refines decision 17: across different
time axes, what compares is whatever is not per timestep.

### 22. Naming measures — **Decided**

- **Option A: functions over a selection.** `supply(Generator[carrier="wind"])`; `capex()` for
  all components. The result has the measure's stored dimensions, and `over=` collapses it.
  The built-ins `capacity_factor()`, `curtailment()` and `market_value()` are functions too,
  defined in code and the same on every network; `curtailment()` with no selection reads
  every generator, link and store whose type declares the attributes it needs (a store
  declares none of them, so it adds no row); they never clash with derived-value names
  and are not compared or restored. No references between derived values in the first cut,
  so no name lookup or cycle detection.
- **Option B: pseudo-attributes** (`Generator.supply`), which share the field namespace.

**Decided:** A, by @jdunkerley in chat (2026-10-27). A measure is a result (decision 23), so a
constraint refuses it.

### 23. Attribute kinds — **Decided**

- **Option A: three kinds, input, variable and result,** in a new field on the framework's
  parameter metadata, set once in each registry, and exposed on `FieldDescription` so the
  editor checks locally.
  - **input** (`efficiency`, `marginal_cost`, `p_max_pu`): a number in a constraint, which
    may multiply a variable; its input value in a derived value.
  - **variable** (`p`, `p0`, `e`, and always `p_nom`, `s_nom`, `e_nom`): the decision
    variable in a constraint; the solved value in a derived value.
  - **result** (`marginal_price`, `mu`, `p_nom_opt`, every measure): refused in a constraint
    ("a result; write `p_nom`"); its solved value in a derived value.
- **Option B: each framework derives the kind at check time.** No contract change, but the
  editor repeats the logic.

**Decided:** A, by @jdunkerley in chat (2026-10-27). PyPSA sets it from the `*_extendable`
pairing (`tz_ps_pypsa/constraints.py:112-114`), Calliope from its input and variable split
(`tz_ps_calliope/component_types.py:164-174`). It sits beside `is_output_field`
(`parameter.py:175`).

### 24. `where` with one branch — **Decided**

- **Option A: non-matching cells drop out.** `sum` adds the matching cells, `mean` averages
  over them, `count` counts them. No matching cell makes a `mean` a gap, not 0 or an error.
  `where(condition, value, 0)` fills explicitly.
- **Option B: non-matching cells are zero.** A mean over every hour of a filtered value means
  little.

**Decided:** A, by @jdunkerley in chat (2026-10-27). The evaluator carries left-out cells as a
mask (decision 31).

A division by zero in a cell that `where` leaves out is not an error: only a cell that a
branch takes can raise, so `where(Generator.p > 0, Generator.p_nom_opt / Generator.p, 0)`
works (@jdunkerley, 2026-11-06).

### 25. Calliope's spelling — **Decided**

- **Option A: Calliope's components, as PyPSA's.** Calliope quantities are attributes of the
  components Composer already shows (`Node`, `Tech`, `TechNode`;
  `tz_ps_calliope/component_types.py:27-30`, `tz_ps_solver_calliope/placement.py`):
  `TechNode[techs="ccgt"].flow_cap`. A transmission tech's results sit on `Tech`, named with
  `nodes=`. `carriers` is a filter key like `techs`
  (`TechNode[techs="ccgt", carriers="electricity"].flow_out`), aligned by decision 20.
  Completions, the kinds, filters and reference steps work unchanged across frameworks.
- **Option B: the bare variable as the type** (`flow_cap[techs="ccgt"]`), a second naming
  model that differs from the grid.
- **Option C: Calliope keeps today's language,** which keeps Lark and gets no new syntax.

**Decided:** A, by @jdunkerley in chat (2026-10-27). Today's resolver already finds each
variable's placements (`tz_ps_calliope/constraints.py:133-153, 295-319`); it is respelled in
sub-issue 1. Calliope values gain a carrier dimension, and `techs`, `nodes` and `carriers`
are filter keys read from the component's identity and attribute name (Claude's calls).

### 26. Calliope's missing data — **Decided**

- **Option A: declared absent.** Each measure's declaration lists the frameworks that provide
  it. `revenue()`, `market_value()` and price references are refused at check on Calliope
  ("Calliope has no prices, so `revenue` isn't available"), and show as a gap in a comparison.
  Calliope's word units are shown as they are and not scaled.
- **Option B: add Calliope system-balance shadow prices.**

**Decided:** A, by @jdunkerley in chat (2026-10-27). Calliope is lower priority now. Shadow
prices get their own issue if needed; word units are mapped when units are revisited. Which
built-ins Calliope has is under Claude's calls.

### 27. Editing a derived value — **Decided**

- **Option A: results carried forward; the run page uses the latest list.** An edit to
  derived values alone makes a new version that carries its parent's outputs and measures
  unchanged, through a new update variant: PostgreSQL rows follow the lineage, and the git
  warehouse carries parquet by reference. Every other edit clears results as today
  (`network.py:573-583`; `git_json_network_warehouse.py:933-941`). The run page evaluates the
  network's latest derived values against the run's stored results, so a formula edit shows
  on every past run at once. Comparisons use each network's latest list, matched by name.
- **Option B: the run's own version's list.** Old runs never see a fixed formula without a
  re-solve.

**Decided:** A, by @jdunkerley in chat (2026-10-27).

### 28. Per-cell constraint duals — **Decided**

- **Option A: the same shape as a derived value.** A single-row constraint still reports one
  dual and binding flag; a per-cell constraint reports both with their dimensions
  (decision 21). `ConstraintResult.dual` (`core-api.yaml:781-797`) becomes a number or a
  value with dimensions. The run page shows a summary ("binding in 37 of 8,760 hours") and
  opens the detail like a derived value. Per-cell duals are stored like measures, per cell
  with the run (decision 29), not in the network document.
- **Option B: summary-only storage as a measure.**
- **Option C: no duals for per-cell constraints,** which loses, for example, the hourly shadow
  price of a wind-share constraint.

**Decided:** A, by @jdunkerley in chat (2026-10-27). A single-row dual stays where it is today,
in network metadata (`run_result.py:26-39`).

### 29. Where measures are stored — **Decided**

- **Option A: a per-run values file in the git warehouse; PostgreSQL later.** One store for
  measures and per-cell duals, which share a shape (name, kind, component or none, bus or
  none, values over time, total), named `run_values`. The git warehouse keeps `run_values.parquet` beside the
  version's `series.parquet`, carried by reference under decision 27. PostgreSQL's table is
  left to the PostgreSQL warehouse's own work.
- **Option B: reserved-attribute rows in today's value storage.** Breaks "the framework
  decides what an output is" (`statics.py:141-147`).
- **Option C: an object store for both.** New infrastructure, and results split.

**Decided:** A, by @jdunkerley in chat (2026-10-27). The file applies to both file-backed
warehouses, JSON and git. Claude's calls say how PostgreSQL reports measures and per-cell
duals meanwhile.

**Amended** by @jdunkerley on #1228 (2026-11-05): the shape gains a nullable `bus` column
(`RUN_VALUES_COLUMNS`), the bus a row's value is at (decision 12). A query by `bus` reads the
row's own bus, and the component's `bus` only for a row that has none, so a branch is no
longer read as its `bus0`. A file written before the column, such as every solve on `main`
before #1228, reads as if each row's bus were NULL.

**Amended** for #2630: the key that reads the column is the framework's `location_key`, `bus`
on PyPSA. The column keeps the name `bus` for every framework, because an older desktop app
must read a newer file.

### 30. The handover — **Decided**

- **Option A: a third file.** The worker's handover (`tz_ps_ports/network_handover.py:19-33`)
  gains `run_values.parquet` in decision 29's shape beside `topology.json` and
  `series.parquet`, with an `APPLICATION_VERSION` bump (`runtime.py:52`) so an older reader
  refuses a format it does not know.
- **Option B: measure rows in `series.parquet`, marked by a column.** Mixes outputs with
  Composer's calculations for every reader.

**Decided:** A, by @jdunkerley in chat (2026-10-27).

### 31. The evaluator's library — **Decided**

- **Option A: numpy, with DuckDB only for reading.** The warehouse reads just the attributes,
  components and measures an expression names (DuckDB over parquet, as today); the evaluator
  works on numpy arrays of component × time, with left-out cells as a mask.
  The evaluator's package declares `numpy>=2`, which the owner approved on 2026-10-28.
- **Option B: compile to DuckDB SQL now.** Alignment, weighting and masks are much harder to
  get right and to test.
- **Option C: pandas.** A new dependency on the API server (`tz_ps_http/pyproject.toml`).

**Decided:** A, by @jdunkerley in chat (2026-10-27). Compiling to SQL may come later behind the
same evaluator interface, if hosted networks outgrow memory.

### 32. Locations and the rename — **Decided**

- **Option A:**
  - `contracts/grammar/Expression.g4`, `contracts/grammar/messages.json` (the refusals both
    sides read) and `contracts/grammar/cases.json` (the cases both suites run).
  - Backend: `tz_ps_constraints` renamed `tz_ps_expressions`, with the generated parser in
    `_generated/`. The import-linter contracts and package lists follow in sub-issue 1.
  - Frontend: `src/lib/expressions/` with `generated/`, grammar-aware and domain-free, used
    from `features/`.
- **Option B: keep `tz_ps_constraints` with the grammar inside.** The name is wrong once
  derived values exist, and the frontend cannot read it from `contracts/`.

**Decided:** A, by @jdunkerley in chat (2026-10-27).

### 33. Dependencies and generated code — **Decided**

- **Backend:** add `antlr4-python3-runtime==4.13.2`; remove `lark`.
- **Frontend:** add `antlr4ng` 3.0.16 and `antlr4-c3` 3.4.4 at runtime (about 55 KB gzipped,
  pinned together), and `antlr-ng` 1.0.10 for development only.
- **Tooling:** the ANTLR 4.13.2 jar, pinned by checksum and fetched by a `make` target. Java is
  needed only to regenerate the Python parser. Generated code is committed, with a CI check
  that it matches the grammar.
- **Exclusions:** the backend's generated code is kept from mypy strict, ruff, the radon
  grade-A gate and the whitespace hooks. On the frontend, Biome already skips generated
  folders (`frontend/biome.json:19-20`). The generate step always prepends `// @ts-nocheck`
  to the generated parser (Claude's calls).

**Decided:** approved, by @jdunkerley in chat (2026-10-27).

### 34. Old-spelling constraints from nightly builds — **Decided**

- **Option A: no migration, no hint.** An old-spelling constraint gets the generic syntax
  refusal, and the network cannot be saved or solved until it is respelled, because every save
  re-checks every constraint (`tz_ps_composer/network.py:261-275`). The message table has no
  entry for the old shape.
- **Option B: a hint recognising the old spelling.**
- **Option C: rewrite on read,** which keeps Lark.

**Decided:** A, by @jdunkerley in chat (2026-10-27).

### 35. The backfill — **Decided**

- **Option A: a durable background job queued at start-up.** At start-up the server finds runs
  missing a declared measure and queues a DBOS workflow, as runs already use
  (`tz_ps_durable_runner/runtime.py:203-204`). Which measures a run holds is read from its
  `run_values.parquet`, so the job computes only what is missing and resumes after a
  restart. The same job can be
  started by hand from a command. The run page shows "measures still being computed" for a run
  the job has not reached.
- **Option B: a command only.** A desktop user cannot run one after an app update brings a new
  measure.
- **Option C: compute on first read.** Seconds per old run, so comparing many old runs crawls.

**Decided:** A, by @jdunkerley in chat (2026-10-27). A new workflow is a change of the durable
runtime's steps, so it bumps `APPLICATION_VERSION` (backend `CLAUDE.md`, "Runs &
durability"). Where it computes is under Claude's calls.

### 36. Charts — **Decided**

- **Option A: tables first; charts as a follow-up issue.** The run page shows measures,
  derived values and duals in tables, scaled per column, and a series as rows by timestep. A
  separate issue adds charts (stacked energy balance, bars by carrier, a price-duration
  curve, line series, a map) with a library the owner approves. AG Charts Community is the
  natural candidate: the grid's maker, MIT, and already anticipated by `frontend/CLAUDE.md`,
  which confines `ag-charts-*` imports to `src/lib/data-grid/`.
- **Option B: charts in this epic.**

**Decided:** A, by @jdunkerley in chat (2026-10-27).

### Claude's calls

Minor choices, recorded for the owner to review:

- **The run page's "Objective" stays as today;** `objective()` adds PyPSA's constant, and
  so does every reader that publishes one objective number (#3255).
- **Until PostgreSQL gains `run_values`, it reports measures as unavailable rather than
  failing** (decision 29). The server says so through a capability named for what the user can
  do, such as `run_measures`, with its own reason slug (root `CLAUDE.md`, "Capabilities").
- **Generated TypeScript** (decision 33): the generate step always prepends `// @ts-nocheck`.
  `skipLibCheck` covers only `.d.ts` files, so without it every strict setting would apply to
  the parser (`frontend/tsconfig.json:2, 22-27`).
- **Calliope carriers** (decisions 20, 25):
  - A carrier is part of a stored Calliope attribute's name (`attribute_names.py:1-4`), and
    one `TechNode` can carry several (`tz_ps_calliope/constraints.py:40-44, 321-333`).
    Calliope values therefore gain a carrier dimension, aligned like components under
    decision 20.
  - `techs`, `nodes` and `carriers` are filter keys read from the component's identity and
    attribute name, as `name` is (`tz_ps_calliope/constraints.py:304-305`). They are allowed
    as an exception to "a filter reads input values only" (decision 8).
- **Built-ins on Calliope** (decision 26):
  - `capacity_factor()` is available, since Calliope has the measures it is built from.
  - `curtailment()` is declared absent unless Calliope reports available output.
- **Storage** (decision 29): `run_values.parquet` applies to the JSON and git warehouses. On
  PostgreSQL, per-cell duals are unavailable too. Single-row duals still work there, through
  network metadata (`run_result.py:26-39`).
- **Which measures a run holds** (decision 35) is read from its `run_values.parquet`. There is
  no run-store migration.
- **The backfill** (decision 35) computes in a worker child process, as the solve does. The
  desktop app cannot backfill Calliope runs, since it has no Calliope, just as it cannot solve
  them.
- **A derived-values-only update counts as "no change to the inputs"** (decision 27), so
  `GET …/results` without `version` keeps answering the last solve (`core-api.yaml:4053-4058`).
  The update variant sits beside `ConstraintsChange` (`tz_ps_datawarehouse/warehouse.py:119-130`).
- **Conditions** (decisions 5, 24):
  - The grammar takes a condition wherever a value may stand, and the check refuses one
    outside `count`, `mean` and `where`, so the refusal says where a condition belongs.
  - `and` and `or` are keywords that stay usable as names, as `in` and `like` are. `not`
    cannot start a reference, since `not (a > b)` would also read as a call of `not`.
  - A comparison with a gap on either side is a gap, as is `and` or `or` over one.
    `count(condition)` counts the cells it holds for, and `mean(condition)` is the share
    of its cells it holds for, both weighted by step hours.

## Changes by package

- `contracts/grammar/`: `Expression.g4`, `messages.json`, `cases.json`.
- `contracts/openapi/core-api.yaml`:
  - the attribute kind on `FieldDescription`;
  - the network's `derived_values` and `PUT …/derived-values`, with compare;
  - the check and preview in both modes;
  - the measures query and derived-value evaluation, returning values with dimensions;
  - `ConstraintResult.dual` and `binding` as a number or a value with dimensions;
  - run comparison;
  - the `run_measures` capability.
- `backend/libs/tz_ps_expressions` (renamed from `tz_ps_constraints`):
  - the generated parser in `_generated/`, the tree and the message-table reader;
  - the shape and alignment rules of decision 20, and the kind rules in both modes;
  - the measure declarations;
  - the numpy evaluator with masks.
  - `lark` goes; `antlr4-python3-runtime==4.13.2` comes.
- `tz_ps_models`:
  - the kind field on `ParameterType`;
  - `NetworkModel.derived_values`;
  - per-cell constraint results;
  - the Framework protocol's hooks for the new forms and for measures.
- `tz_ps_pypsa`, `tz_ps_calliope`:
  - each attribute's kind in the registry;
  - the vocabulary from metadata, not the lists at `tz_ps_pypsa/constraints.py:32-39` and
    `tz_ps_calliope/constraints.py:35`;
  - Calliope respelled onto its components, with `techs`, `nodes` and `carriers` keys.
- `tz_ps_solver_pypsa`, `tz_ps_solver_calliope`: compile the new forms one row per aligned
  cell; per-cell duals; measures; the objective constant.
- `tz_ps_ports`, `tz_ps_solver_support`: `run_values.parquet` in the handover.
- `tz_ps_durable_runner`: the backfill workflow, queued at start-up; `APPLICATION_VERSION`
  bumps.
- `tz_ps_datawarehouse`:
  - `run_values.parquet` in the JSON and git warehouses, read through DuckDB;
  - `derived_values` in all three, with a PostgreSQL migration beside
    `0003_the_constraints.py`;
  - a derived-values change that carries results forward;
  - PostgreSQL reporting measures and per-cell duals unavailable;
  - which measures a run holds, read from its `run_values.parquet`, with no run-store
    migration.
- `tz_ps_http`, `tz_ps_composer`: the routes, the problem mapping and the capability.
- `backend/Makefile`, `backend/pyproject.toml`, `.pre-commit-config.yaml`,
  `.github/workflows/backend.yml`:
  - `make grammar` and `make grammar-check`, which fetch the checksummed jar;
  - a drift job that sets up Java;
  - the mypy, ruff, radon and whitespace exclusions;
  - the renamed package in the mypy path and import-linter.
- `frontend/`:
  - `src/lib/expressions/` with `generated/`;
  - antlr4ng, antlr4-c3 and antlr-ng;
  - the regeneration diff in `frontend.yml`;
  - the shared editor (local parse, completion, hover, preview) replacing
    `constraint-expression.ts`;
  - a Derived values section on the network page;
  - run-page tables for measures, derived values and duals;
  - a run comparison page.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The Python and TypeScript parsers give the same verdict, error position and refusal from `messages.json` on every case. | `contracts/grammar/cases.json`, run by a pytest suite and a vitest suite |
| The committed parsers match the grammar. | CI drift jobs (`make grammar-check`, the frontend regeneration diff) |
| Today's constraints, respelled (Calliope onto `TechNode`), check, save and solve as before. | Existing BDD (`network_constraints`, `pypsa_constraint_check`, `pypsa_constraint_solve`, `calliope_constraints`), moved to the new spelling |
| An old-spelling constraint gets the generic refusal. | Shared case |
| `over=` keeps the right dimension; sides align by name and timestep and broadcast; one named component (`Link["charger"]`, `Link[name="charger"]`) drops its dimension, while a filter that matches one component keeps it; an empty intersection is refused. | Shared cases for the shape; backend BDD at `constraints:check` |
| A product with an input, division by one, a function over inputs, a reference step, each filter operator and the name shorthand check and solve. A product of variables, a variable in `min`, a result, a measure, a condition and `objective()` are refused with their messages, and an empty reference names the component. | Backend BDD at `constraints:check` and PUT; solver-level tests on the 3-node network |
| A constraint with one row per cell reports a dual and binding per cell, with dimensions. | PyPSA solver-level test; BDD at the results route |
| Division by a zero input fails the run as `invalid`, naming the constraint. | Solver-level test |
| A solve writes `run_values.parquet`; each measure's total matches `n.statistics`; a grouped, filtered query sums the rows. | Solver-level test; backend BDD at the measures route, on the JSON and git warehouses |
| A PostgreSQL warehouse reports `run_measures` unavailable, and a solve on it still succeeds. | Backend BDD under `make test-bdd-postgresql` |
| At start-up the backfill queues old runs, fills only missing measures, and resumes after a restart. | Backend test at the durable runtime's entry point |
| PUT derived values makes a new version that keeps outputs and measures; compare and restore. | Backend BDD |
| A derived value evaluates by shape, weighted over time; one-branch `where` drops cells and an empty `mean` is a gap; the built-ins give known numbers on the 3-node network. On Calliope, `capacity_factor()` evaluates, and `revenue()`, `market_value()` and `curtailment()` are refused. | Backend BDD at the evaluation route |
| After a derived-values-only edit, `GET …/results` with no `version` still answers the last solve. | Backend BDD at the results route |
| Calliope values align by carrier as by component. | Calliope solver-level test |
| Comparing runs matches derived values by name, shows gaps, and leaves per-timestep values out across time axes. | Backend BDD at the comparison route |
| The editor completes `bus → Bus` then its attributes, reads a hover in words, and shows a preview. | Frontend `renderWithRouter` tests |
| The run page shows measures, derived values by shape, duals with a binding summary and `GlobalConstraint.mu`, scaled per column. It says when measures are still being computed or unavailable. An export keeps base units. | Frontend tests |

Each test that pins a behaviour is shown to fail by breaking the code (`prove-the-test`).

## Sub-issues


There are two lanes:

- **The language:** #1198 → #1199 → #1200 → #1202.
- **The results store:** #1201, which needs only the spec from #1198.

They meet at #1202 (per-cell duals go into `run_values`) and at #1204 (the evaluator). Calliope's new
forms and measures come last (#1209), since Calliope is lower priority. Until then, a Calliope
network refuses the new forms at check, so a save cannot accept what its solve would ignore.

Global-constraint duals need no rung: they are already stored (`statics.py:124-138`), and rung
#1207 shows them.

**Outside this epic:** the PostgreSQL warehouse's `run_values` table, charts, and Calliope
prices each get an issue of their own.

1. #1198 The ANTLR grammar replaces Lark, with the new spelling
2. #1199 The editor parses locally and completes with antlr4-c3
3. #1200 Attribute kinds and the checker for the new syntax
4. #1201 `run_values` and the PyPSA measures
5. #1202 PyPSA solves the new constraint forms, with per-cell duals
6. #1203 Derived values on the network
7. #1204 The evaluator and the built-ins
8. #1205 The network page's Derived values section and the preview
9. #1206 The measures backfill
10. #1207 The run page shows measures, derived values and duals
11. #1208 Conditions and run-level functions
12. #1209 Calliope: the new forms and its measures
13. #1210 Comparisons
