# Custom constraints as linear expressions

Owner: @jdunkerley

This epic holds the design. It is the source of the design until the first sub-issue's PR
commits it to `docs/specs/2026-10-16-custom-constraints-design.md`; after that the spec is, and
this body links to it.

## Goal and scope

A modeller can add **custom constraints** to a network as linear expressions, and have them applied when the network is solved, for both PyPSA and Calliope networks. This is what PyPSA examples do with `extra_functionality` (for example the battery charger and discharger ratio in [3-node capacity expansion](https://github.com/PyPSA/PyPSA/blob/master/docs/examples/3-node-cem.ipynb)). Composer does it without running user code.

> **Note (2026-11-08):** the expression language has changed since this design. A filter now
> goes in a selection before the attribute, `sum(Link[carrier="wind"].p_nom)`, not after it,
> `sum(Link.p_nom[carrier="wind"])`. The examples below use the current spelling. The grammar
> block under them records the first version as it was designed; the grammar today is
> `contracts/grammar/Expression.g4`, and the change is decision 11 of
> `2026-10-27-expressions-and-results-design.md`.

```
sum(Link[carrier="battery charger", bus="VIC"].p_nom) == 0.95 * sum(Link[carrier="battery discharger", bus="VIC battery"].p_nom)
sum(Generator[carrier="wind"].p) >= 0.3 * sum(Load.p_set)
sum(Generator[carrier="solar", bus="SA"].p_nom) <= 5000
```

- **The grammar is shared, and each framework supplies its own names.**

  ```
  constraint  := expr sense expr            sense := "==" | "<=" | ">="
  expr        := term (("+" | "-") term)*
  term        := ["-"] (number | number "*" quantity | quantity)
  quantity    := "sum(" name ["[" filter ("," filter)* "]"] ")"
  filter      := key "=" value | key "in" "(" value ("," value)* ")"
  value       := word | number | '"' text '"' | "'" text "'"
  ```

  - The parser is a [Lark](https://github.com/lark-parser/lark) LALR grammar in `tz_ps_constraints`. Each error keeps its character position and a message naming what was expected.
  - A leading `-` negates the term after it, so `-sum(x)` is `-1 * sum(x)`.
  - A quoted value may escape a quote or a backslash with `\"`, `\'` and `\\`. Any other backslash is kept as written.
  - `name` and the filter keys belong to the framework:
    - PyPSA uses `Type.attr` (`Link.p_nom`, `Store.e_nom`, `Generator.p`, `Load.p_set`), filtered by `name`, `carrier` or `bus`. `bus` reads `bus0` on a two-ended type (Line, Link, Transformer, Process), which also takes `bus0` and `bus1`.
    - Calliope uses its variable names (`flow_cap`, `storage_cap`, `flow_out`, `flow_in`), filtered by `techs`, `nodes` or `carriers`.
  - `sum(...)` adds over every match: all matching components, and every timestep for a dispatch quantity. Timesteps are weighted by the snapshot weightings, which are 1 today.
  - Filters are evaluated at solve, so a new component with a matching carrier joins on its own. `name=` pins specific components.
  - Expressions are linear: a number times a quantity. A quantity times a quantity is refused. Terms may stand on either side, and the compiler moves them to the left.
  - `>` and `<` are refused with the message: "Use `>=`. An optimiser can't hold a strict inequality, so the value at the boundary is allowed."
  - A fixed (non-extendable) capacity and an input series such as `Load.p_set` are constants.
- **First-version quantities:**
  - PyPSA: `p_nom`, `s_nom` and `e_nom` on any type that has them; `Generator.p`, `Link.p0`, `Link.p1` and `StorageUnit.p_dispatch`; the input constants `Load.p_set` and fixed `*.p_nom`.
  - Calliope: `flow_cap`, `storage_cap`, `flow_out` and `flow_in`.
- **Stored on the network.** `NetworkModel` gains `constraints: list[{name, expression, description?}]`.
  - It is versioned with the network, compared and restored with it.
  - Editing it makes a new version and clears results.
- **Edited on the network page.** A "Constraints" section has an add, edit and delete dialog. The expression box has autocomplete and a live check against the network.
- **Reported with the run.** Results gain each constraint's dual and whether it was binding. The run page shows them.
- **Imported from PyPSA `.nc` files** when the file's `meta` has a `composer.constraints` key. Otherwise the import summary says that custom constraints are not carried by `.nc` files.

**Left out:**
- Per-timestep constraints.
- `for each bus` (or any other group) expansion. The first version writes one constraint per bus.
- Both of the above extend the Lark grammar when they come, with a new production for the `for each` or per-timestep form.
- Python `extra_functionality`.
- `.nc` export, which does not exist yet.
- Snapshot weightings: dispatch sums use them, but they stay 1 until weightings are stored.

## Why this is not trivial

Line references are on `main`.

- **There is no network-level input field besides `timesteps` and `description`** (`tz_ps_models/network.py:129-197`). `metadata` holds solve outputs and is wiped on every edit by `clear_results` (`network.py:512-530`), so constraints need a new field. That field has to go through both warehouse adapters, the contract, compare and restore.
- **The solve runs in the API process.** It is a DBOS queue thread (`tz_ps_durable_runner/runtime.py:159-205`) inside the single container (`Dockerfile:34-58`), with no auth (`frontend/CLAUDE.md`). User Python would therefore be remote code execution. Even HiGHS options are allow-listed so that "none names a file, the log, the clock or the process" (`tz_ps_pypsa/solve_options.py:23-37`). Hence the declarative grammar.
- **PyPSA 1.3 has no declarative custom-constraint API.**
  - The only hook is `extra_functionality`, called after `create_model` and before `solve` (`pypsa/optimization/optimize.py:539, 669-670`).
  - Nominal variables exist only for extendable, active assets (`pypsa/optimization/variables.py:353-360`), so a fixed capacity has to become a constant.
  - Weighted time sums follow `global_constraints.py:580, 631`.
- **GlobalConstraint cannot express these.** Its PyPSA 1.3 types (`primary_energy`, `operational_limit`, `tech_capacity_expansion_limit`, the transmission limits; `pypsa/optimization/global_constraints.py`) cover carrier caps and budgets. They do not cover ratios between assets, A ≥ k × B, minimum shares, or named sums.
- **Calliope already has declarative maths.** It is held as the Composer-owned setting `Global.math` (`calliope.gen.json:1232-1238`), checked by `rules.py:175`, and written at solve (`tz_ps_solver_calliope/solve.py:97-99`). This epic compiles to Calliope maths and merges it in.
- **The `Framework` protocol** (`tz_ps_models/framework.py:37-280`) has `list_network_problems` (:195) for whole-network checks at save. It gains the constraint check.
- **Duals.** `assign_duals` writes only `GlobalConstraint-<name>` duals into `GlobalConstraint.mu` (`optimize.py:1168-1233`). Custom constraints need their own read, by name, from the solved model. A MILP has no duals.
- **Results** today carry `objective`, `snapshots` and `outputs` (`core-api.yaml:1694-1728`). They gain a `constraints` section.
- **`.nc` import** reads only `dataset.attrs["network_name"]` (`tz_ps_reader_pypsa/_projection.py:55`). PyPSA stores `n.meta` as JSON in `ds.attrs["meta"]` (`pypsa/network/io.py:1081-1083, 1191-1193`), which is where `composer.constraints` would live.

## Decisions

### 1. Representation — **Decided**

- **Option A: ready-made templates** (ratio, share, sum ≤ c). Safe, but limited.
- **Option B: a small linear-expression language.** It is flexible, runs no code, and can be validated.
- **Option C: Python `extra_functionality`.** Unlimited, but it is remote code execution in the API process.

**Decided:** B, written by modellers, by @jdunkerley in the design session (2026-10-16).

### 2. Quantities in the first version — **Decided**

- **Option A: capacities and energy totals over the horizon.**
- **Option B: capacities only.**
- **Option C: per-timestep as well.**

**Decided:** A, by @jdunkerley in the design session (2026-10-16).

### 3. Where constraints are stored — **Decided**

- **Option A: a pseudo component type** (as Calliope's `Global.math`).
- **Option B: a network-level `constraints` field.**
- **Option C: a separate resource,** which loses the pairing of a version with its results.

**Decided:** B, by @jdunkerley in the design session (2026-10-16).

### 4. Framework scope — **Decided**

- **Option A: a neutral field, PyPSA first,** with Calliope refusing it.
- **Option B: a PyPSA-only field.**
- **Option C: a neutral field, with Calliope compiled too.**

**Decided:** C, by @jdunkerley in the design session (2026-10-16).

Calliope declares `supports_constraints` from #922, the rung that lands its check and solve. On the rungs below it a Calliope network refuses constraints with `constraints-not-supported`, so a save cannot accept a constraint that a solve would ignore.

### 5. Vocabulary — **Decided**

- **Option A: a shared grammar with each framework's native names.**
- **Option B: neutral words** (`capacity(...)`, `energy(...)`), mapped per framework.
- **Option C: both.**

**Decided:** A, by @jdunkerley in the design session (2026-10-16).

### 6. Editor — **Decided**

- **Option A: a text box with autocomplete and a live check.**
- **Option B: a term builder.**
- **Option C: a builder that writes text.**

**Decided:** A, by @jdunkerley in the design session (2026-10-16).

### 7. Duals in run results — **Decided**

- **Option A: yes.** Results gain `constraints: [{name, dual, binding}]`, shown on the run page.
- **Option B: not yet.**

**Decided:** A, by @jdunkerley in the design session (2026-10-16). A MILP reports `dual: null` with `binding` only.

### 8. `.nc` import — **Decided**

- **Option A: read `composer.constraints` from `meta`, else none, with a note in the summary.**
- **Option B: always none.**

**Decided:** A, by @jdunkerley in the design session (2026-10-16).

### 9. Strict inequalities — **Decided**

- **Option A: refuse `>` and `<` with a helpful message.**
- **Option B: accept them as aliases for `>=` and `<=`, with a warning.**

**Decided:** A, by @jdunkerley in the design session (2026-10-16). An optimiser cannot hold a strict inequality.

### 10. Per-group constraints — **Decided**

- **Option A: one constraint per bus in the first version.**
- **Option B: a `for each bus` form.**

**Decided:** A, by @jdunkerley in the design session (2026-10-16). A `for each` form can come later without changing what is stored.

### 11. API shape, validation and solving — **Decided**

These were approved together as section 2 of the design, by @jdunkerley in the design session (2026-10-16).

- **Writing.** `PUT …/networks/{name}/constraints` replaces the whole list as a new version, with `If-Match`, as `PUT …/timesteps` does.
- **Checking.** `POST …/networks/{name}/constraints:check` returns, per constraint, parse errors with their character position, each quantity's match counts and warnings.
- **The grammar** lives in a new framework-neutral library. The `Framework` protocol gains `check_constraints(network, constraints)`.
- **Saving:**
  - A syntax error, an unknown name or filter key, or a framework that does not support constraints is refused with a 422.
  - A constraint name already used on the network is refused with a 422. Names are compared ignoring case, as network names are, so `Battery` and `battery` cannot both be saved.
  - A filter with no matches is a warning.
- **PyPSA solve:**
  - Constraints compile to linopy terms through `extra_functionality`, each named `Composer-<name>`.
  - A constraint that is all constants fails the run as `invalid`.
- **Calliope solve:** constraints compile to maths entries merged with `Global.math`.

### 12. Duals on Calliope — **Decided**

It is not yet checked whether Calliope's backend exposes constraint duals as linopy does for PyPSA.

- **Option A: report the dual when Calliope's backend exposes it, else `dual: null` with `binding` only.** The results shape stays the same for both frameworks.
- **Option B: binding only on Calliope, always.** Simpler, but it throws away duals that may be available.

**Recommendation:** A. Sub-issue 9 checks what Calliope exposes and reports it.

**Decided:** A, by @jdunkerley in the design session (2026-10-16).

## Changes by package

- New `backend/libs/tz_ps_constraints` (the name is decided in rung 1): the grammar, the parser, the tree and the errors.
- `tz_ps_models`:
  - `NetworkModel.constraints`;
  - the `Framework` protocol's `check_constraints` and its supports flag;
  - versions and compare.
- Both warehouse adapters: storing and versioning the field.
- `contracts/openapi/core-api.yaml`: the network body, `PUT …/constraints`, `:check`, compare, and run results `constraints`.
- `tz_ps_http`: the routes and the problem mapping.
- `tz_ps_pypsa` and `tz_ps_solver_pypsa`: the check, the compile to linopy, and reading duals.
- `tz_ps_reader_pypsa`: `meta` on import.
- `tz_ps_calliope` and `tz_ps_solver_calliope`: the check, the compile to maths, and duals.
- `frontend/src/features/networks`: the Constraints section, the dialog, and the expression editor.
- `frontend/src/features/runs`: the Constraints table.

## Test plan

| Acceptance criterion | Test (public boundary) |
| --- | --- |
| The grammar parses each production. `>` and `<` are refused with the message, a product of quantities is refused, and errors give their position. | Parser unit tests (logic that warrants pinning) |
| PUT stores the list as a new version, with If-Match. Compare shows constraints added, removed and changed. Restore brings them back. | Backend BDD at the HTTP boundary |
| Save refuses a syntax error, an unknown name or key, and an unsupported framework, each with a 422. A filter with no matches is a warning. | Backend BDD |
| `:check` returns match counts and positions. | Backend BDD |
| On a small 3-node PyPSA network, the battery ratio holds in `p_nom_opt`, a wind share holds in energy, and the duals come back by name. | Solver-level test |
| A constraint that is all constants fails the run as `invalid`, naming it. | Solver-level test |
| A `.nc` file with `composer.constraints` in `meta` imports them. One without it shows the summary note. | Import BDD |
| A Calliope network solves with a custom constraint applied, and duals follow decision 12. | Calliope solver-level test |
| The Constraints section lists, adds, edits and deletes. The editor autocompletes and shows the live check. | Frontend `renderWithRouter` tests |
| The run page shows each constraint's dual (or "—") and a binding badge. | Frontend test |

Each test that pins a behaviour is shown to fail by breaking the code (`prove-the-test`).
