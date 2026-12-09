# Frameworks declare their own measures

The design of epic #2883. Its decisions, with the owner's answers, are recorded there.

## Goal and scope

Each modelling framework declares its own measures and built-ins, so a third framework has them with no edit to a shared package, the grammar contract or `APPLICATION_VERSION`. This is area 1 of #2630.

In scope:

- the `Measure` type and each framework's declaration of its measures;
- built-ins as named formulas, generic ones in the core and a framework's own in its package;
- every backend reader of the catalogue, the grammar contract's `results` list, and the SDK's check;
- what a failed measures backfill is retried on.

Out of scope:

- The price attribute, the `_opt` rule and `opex`'s start-up and shut-down costs (#2630, area 2). `curtailment` is done here.
- The name of the weighting that money takes (#2630, area 5).
- The `bus` column and `_INHERITING_FRAMEWORKS` (#2630, area 3).
- A `label` on `MeasureDescription` and serving what a built-in reads (#2637, areas 3 and 4).

Links are pinned to `578e4c8d3`.

## Why this is not trivial

**The catalogue.** [`measures.py:69-176`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/libs/tz_ps_expressions/src/tz_ps_expressions/measures.py#L69-L176) is one tuple, `MEASURES`, of 13 measures. `BUILT_INS` (3) and `RUN_LEVEL_BUILT_INS` (2) follow it. Each `Measure` carries:

- `frameworks`, a hand-written `frozenset({PYPSA, CALLIOPE})` ([`measures.py:13-14`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/libs/tz_ps_expressions/src/tz_ps_expressions/measures.py#L13-L14));
- `unit`, which is PyPSA's (`MW`, `MWh`, `currency`), and `framework_units`, which holds Calliope's override by framework name;
- `component_types`, as PyPSA type names: `{"Store", "StorageUnit"}`, `{"Line"}`, `{"Bus"}`;
- `is_priced`, `is_over_time`, `is_per_component`, `grids_read`, `grids_read_in_mean`.

**Who reads it.** Every read goes to the global tuple, by name, and filters by the framework's name:

| Reader | Where | What it does |
|---|---|---|
| The PyPSA and Calliope solvers | [`_measures.py:92-96`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/libs/tz_ps_solver_pypsa/src/tz_ps_solver_pypsa/_measures.py#L92-L96), `tz_ps_solver_calliope/_measures.py:70-74` | Compute `list_framework_measures(FRAMEWORK_NAME)`, each by name through a table of their own |
| The checker | [`_checks.py:320-332`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/libs/tz_ps_expressions/src/tz_ps_expressions/_checks.py#L320-L332) | Finds the call in the global tuple, then refuses it if the framework is not on it |
| The evaluator | [`evaluation.py:381-390`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/libs/tz_ps_expressions/src/tz_ps_expressions/evaluation.py#L381-L390), [`evaluation.py:432-441`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/libs/tz_ps_expressions/src/tz_ps_expressions/evaluation.py#L432-L441) | `find_measure(name)`, and "is this money" as `measure.unit == CURRENCY` |
| `GET /frameworks/{framework}/measures` | [`routes.py:3723-3738`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/libs/tz_ps_http/src/tz_ps_http/routes.py#L3723-L3738) | Lists the catalogue filtered by name |
| `POST /runs/{id}/measures:query` | [`schemas.py:1530-1536`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/libs/tz_ps_http/src/tz_ps_http/schemas.py#L1530-L1536), [`measures.py:50-52`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/libs/tz_ps_http/src/tz_ps_http/measures.py#L50-L52) | Refuses a name not in the global tuple, before the run's framework is known |
| `POST /runs:compare` | [`comparisons.py:85-89`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/libs/tz_ps_http/src/tz_ps_http/comparisons.py#L85-L89), [`comparisons.py:99-118`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/libs/tz_ps_http/src/tz_ps_http/comparisons.py#L99-L118) | Orders by the global tuple; `absent_from` is read from `frameworks` |
| `values:query` | [`value_queries.py:227-228`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/src/tz_ps_conductor/value_queries.py#L227-L228), [`value_queries.py:355`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/src/tz_ps_conductor/value_queries.py#L355), [`value_queries.py:412-416`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/src/tz_ps_conductor/value_queries.py#L412-L416) | Finds the measure, picks its weighting by `unit == CURRENCY`, sizes the read from `grids_read` |
| The result check | [`expression_checks.py:140-147`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/src/tz_ps_conductor/expression_checks.py#L140-L147) | "Is this function a result" is "is it in the global tuple" |
| The backfill | [`measures_backfill.py:96-104`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/src/tz_ps_conductor/measures_backfill.py#L96-L104) | Lists what a version lacks, and retries a failure only when `APPLICATION_VERSION` moves |

**The grammar contract repeats the names.** `contracts/grammar/functions.json` has a `results` list of all 17 names. The Python checker ([`_checks.py:207-208`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/libs/tz_ps_expressions/src/tz_ps_expressions/_checks.py#L207-L208)) and the SDK's check ([`check.ts:341-354`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/frontend-sdk/src/expressions/check.ts#L341-L354)) use it to decide that a call is a measure. A test pins it to the tuple ([`test_function_table.py:62-71`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/libs/tz_ps_expressions/tests/test_function_table.py#L62-L71)). So a new measure is a contract change and an SDK regeneration.

**The version bump.** A failed backfill is stored with `application_version` ([`run_values.py:45-52`](https://github.com/transition-zero/tz-ps-conductor/blob/578e4c8d3883b276f2c98b647ae635af7da7699a/backend/libs/tz_ps_models/src/tz_ps_models/run_values.py#L45-L52)) and retried only under another one. `backend/CLAUDE.md:612` makes that a rule: bump `APPLICATION_VERSION` in `tz_ps_durable_runner` when a framework's measures change. Versions 18, 19 and 20 are that.

**What already fits.** The frameworks read already serves the catalogue per framework, and the SDK's check already takes a `findMeasure` from it. The OpenAPI shape of `MeasureDescription` need not change.

### Two constraints on the design

1. **A framework package may not import `tz_ps_expressions`** (the import-linter contract "a framework package does not know the expression grammar"), and `tz_ps_models` sits below both. So the `Measure` type a framework declares has to live in `tz_ps_models`, as `ConstraintVocabulary` and `RunMethod` do.
2. **A measure has two owners per framework**: the framework package would declare it, and the solver package computes it. The solver already imports its framework package, so it can read the declaration there.

## Changes by package

**`tz_ps_models`**
- A `measures` module holds `Measure` (no `frameworks`, no `framework_units`, with `is_money`) and `BuiltIn`, with the promise of the well-known names.
- `Framework.measures`, `Framework.built_ins`, `Framework.money_unit`, a `find_measure(name)`, and all of them in `revision`.

**`tz_ps_pypsa` and `tz_ps_calliope`**
- Each declares its own measures, with its own units. `MW` and `MWh` live in PyPSA; `power`, `energy`, `cost` and `unitless` in Calliope.
- PyPSA declares `curtailment` as a formula.
- PyPSA sets `component_types` on `optimal_capacity` and `installed_capacity` to leave out `Store`, which today is only in the solver's `_LEFT_OUT`. The frontend can then drop its copy of the rule (#2637, area 4).

**`tz_ps_solver_pypsa` and `tz_ps_solver_calliope`**
- Read the measures from their framework package, and declare a measures revision. A test in each pins that every declared measure has a calculation.

**`tz_ps_expressions`**
- `measures.py` goes, and `PYPSA` and `CALLIOPE` with it. The conductor's `_INHERITING_FRAMEWORKS` in `value_queries.py` imports `CALLIOPE` from here; it is area 3 of #2630 and needs another home for the name until then.
- `build_derived_shape`, `validate_derived_measures` and `calculate_derived_value` take the framework's measures and built-ins in place of its name.
- The two generic built-ins are declared here as formulas, which drive the check, the description and the memory estimate; the core works out their numbers in Python, as decision 3 allows, since in the language a zero divisor is refused and a component with no value counts as zero, where each answers a gap. `_build_curtailment`, `_CURTAILED_TYPES`, `"p_max_pu"`, `"p_nom_opt"` and `"p"` go.
- The evaluator reads `is_money`.

**`tz_ps_conductor`**
- `value_queries.py`, `expression_checks.py` and `measures_backfill.py` ask the network's framework. The memory estimate counts a built-in's formula.

**`tz_ps_http`**
- `MeasureQuery` no longer validates names in the schema; the route refuses an unknown name with the same 422 once it has the run's framework.
- `comparisons.py` follows decision 6.
- The frameworks read lists the framework's measures, and as built-ins the generic ones it qualifies for, its own, and the two language functions with their units, so the response keeps its shape.

**The contracts and the SDK**
- `contracts/grammar/functions.json` loses `results`, and `messages.json` loses `unavailable` and `no_prices` and rewords the unknown-function refusal, with `make grammar` and the SDK's generated tables.
- `frontend-sdk/src/expressions/check.ts` and `functions.ts` drop the `results` group and decide by `findMeasure`.
- The frontend's `BUILT_IN_READS` and `BUILT_IN_MEASURES` tables in `visualisation/utils.ts` copy what a built-in reads. Leave them here; serving it is #2637, area 3.
- `MeasureDescription` keeps its shape.

**The backfill**
- The solver port gains a measures revision, `measures_backfill.py` compares the retry key of decision 4, and the `backend/CLAUDE.md` rule goes.

**A guard**
- A test that fails when `tz_ps_expressions` holds a framework's name as a string, since import-linter cannot see one.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| A framework's measures are served from its own declaration | `GET /frameworks/{framework}/measures` for a stand-in third framework, registered in the test, lists a measure no other framework has, with its unit |
| A derived value may call a framework's own measure | The derived-value check and calculation routes accept and answer it for the stand-in, with a stand-in solver writing it |
| A measure another framework declares is refused | `measures:query` on a stand-in run answers 422 for a PyPSA-only name, and the check refuses it with the reworded unknown-function message |
| Runs of two frameworks compare | `/runs:compare` with a PyPSA run lists the stand-in's measure as absent from the PyPSA run, and a measure whose dimensions differ with totals only |
| A framework's formula built-in works | The stand-in declares one as a formula; it is checked and calculated. It has `capacity_factor` once it declares `supply` and `optimal_capacity`, and not before |
| PyPSA's and Calliope's numbers do not change | The existing measure, built-in and `values:query` tests pass with their assertions unchanged, apart from Calliope's `capacity_factor` unit, `curtailment(Load)`, and `optimal_capacity(Store)`, which a saved chart read as empty and the check now refuses |
| A declared measure has a calculation | One test in each solver package, over its framework's declaration |
| A declared formula is valid | One test for each framework in `tz_ps_expressions/tests`, whose new `dev` group holds both frameworks, so no package's wheel gains a dependency: each formula parses and passes the check against that framework's types |
| A failed backfill is retried when the solver's revision or the declarations change, and not otherwise | The backfill's own test, at `list_missing_measures` |
| The SDK's check agrees with the server's | The shared grammar cases in `contracts/grammar`, run by both |
| `tz_ps_expressions` names no framework | A test that fails on a framework's name as a string in the package |

## What a part leaves to later parts

- **A built-in a framework declares but cannot describe** (#2888). Python refuses it in a derived value as `not_yet`, and in a constraint as `measure`. The SDK never sees it, because the catalogue leaves it out, so it refuses it as `unknown_function`. Not taken: serving a built-in no derived value can use, which changes the catalogue.
