# Frameworks declare how their values are read

The design for area 2 of #2630.

## Goal and scope

The shared packages work a derived value out by rules that are PyPSA's. Each framework declares them instead, so a third framework gets right numbers with no edit to a shared package. Every PyPSA and Calliope number stays as it is, but for floating-point rounding in Calliope's mean of `opex`.

#2937 moved `curtailment` out. Four rules are left, in the numpy engine (`tz_ps_expressions/evaluation.py`), the SQL planner (`tz_ps_expression_sql`) and the grouped measure read (`value_queries.py`):

| Rule | What a third framework gets |
|---|---|
| Money is averaged by the weighting named `objective` | A weighting of another name is not read, so money counts 1 at every timestep |
| `Bus.marginal_price` is averaged as money | Its price is averaged by its energy weighting |
| A variable's solved value is `<variable>_opt` | A solved value of another name is not read, and the variable's own is |
| A mean of `opex` divides start-up and shut-down costs by the number of snapshots | A cost it charges once is divided by the weighting |

Out of scope:

- **The part-year charge and the zero-weighting refusal** in `network.py`, `snapshot_weightings.py` and `project.py` (#2630, area 5). They can read `money_weighting_name` when that area is built.
- **The `_opt` in the constraint check's "is a result" message,** in `_checks.py` and the SDK's `check.ts`. It chooses the wording of a refusal, never a number. Serving the pair to the SDK is a contract change. A third framework gets the plainer `result` message.
- **A value query with `over_time: mean` on a bare measure.** Only a `mean(...)` written in the formula divides a once charge by the number of snapshots, so the two answer PyPSA's `opex` differently. That is so before this change, and a fix changes a PyPSA number.

## Decisions

Taken by @jdunkerley on 2026-12-07.

1. **Base: `main`.** Both engines change, and #3041, which replaces them, ports the change when it next takes `main`. Not taken: waiting for #3041, or stacking on it while it is in review.
2. **The weighting goes on `Framework`, and the price and solved name on `AttributeFacts`.** Not taken: all on `Framework`, which puts tables of types and attributes apart from the lookup that describes them; and all on `ValueLookup`, which area 5's rules cannot reach.
3. **A charge made once is a pair of attribute names on the measure.** Not taken: reading the stored `start_up_opex` and `shut_down_opex`, because a run stored without them would answer another mean until the backfill reaches it.

## Declarations

In `tz_ps_models`:

```python
class Framework:
    @property
    def money_weighting_name(self) -> str | None:
        """The snapshot weighting that counts money. A mean or a count over time of an
        ``is_money`` measure or attribute reads it, and so does a sum over time of such an
        attribute. It must be one of ``snapshot_weighting_names``, or None to count each
        snapshot 1."""
        return None


@dataclass(frozen=True)
class AttributeFacts:
    kind: AttributeKind
    is_over_time: bool
    references: str | None = None
    is_money: bool = False
    """Weighted over time as money is, as a price is, rather than as energy."""
    solved_name: str | None = None
    """The result that holds a variable's solved value, where the variable does not hold
    it itself. The type must declare it, with the variable's own ``is_over_time``, which
    the check and the cell limit read. A solved version takes ``is_money`` from the
    result."""


class OnceCharge(NamedTuple):
    """The attributes that hold how many events a timestep has, and what each one costs.
    A variable is read through its ``solved_name``."""

    event: str
    cost: str


class Measure:
    once_charges: tuple[OnceCharge, ...] = ()
    """The part of a measure over time charged once for each event, however many hours its
    snapshot stands for. The solver stores that part unweighted, and a mean over time
    divides it by the number of values it reads, unweighted. A component type that lacks
    either attribute charges none."""
```

| | PyPSA | Calliope |
|---|---|---|
| `money_weighting_name` | `objective` | None: it declares no weightings, so money counts 1, as now |
| `is_money` attributes | `Bus.marginal_price` | none |
| `solved_name` | `p_nom_opt`, `s_nom_opt` or `e_nom_opt`, for the variable each type declares | none |
| `once_charges` | on `opex`: `start_up` × `start_up_cost`, `shut_down` × `shut_down_cost` | none |

`NetworkLookup.find_attribute` fills PyPSA's two facts in. It takes `solved_name` from the registry by today's rule: a variable whose type declares a result named `<variable>_opt`. No list of capacities is written by hand.

## What reads them

- Both engines and the grouped measure read take the money weighting's name from the framework. The engines read `facts.is_money` in place of `PRICE`.
- The numpy engine reads `measure.once_charges` in place of the name `opex`. The SQL planner refuses a mean of any measure that declares one, so the numpy engine answers it. Calliope's mean of `opex` declares none, so the planner now answers it, as it answers every other mean: the same number but for floating-point rounding.
- `find_solved_attribute` answers `facts.solved_name`. It answers the variable where the source hides its results, as the figures of an unsolved network do.
- **A weighting carries whether it is money, not only a name.** A product of a price and an energy keeps the price's weighting, and the engines found the price by the name `objective`. A declared name can be None, so `Weighting` and the planner's own type gain `is_money`.
- `Measure.grids_read_in_mean` goes. The cell count works it out as `1 + 2 * len(once_charges)`, which is PyPSA's 5. Calliope's `opex` declared 5 too but charges nothing once, so its count falls to one grid, and a larger mean of it is allowed.
- `SOLVED_SUFFIX`, `OBJECTIVE_WEIGHTING` and `PRICE` leave `tz_ps_expressions`.

## Effects

- `Measure.serialize` changes. `Framework.revision` digests it, so each framework read's `ETag` moves once, and so does the measures backfill's retry key, so a measure that failed to backfill is tried once more where its solver is installed.
- No HTTP contract, grammar contract, stored format or `APPLICATION_VERSION` changes.

## Tests

- **Each rule under names PyPSA does not use,** on the numpy engine, with a money weighting and with none: the mean of a price that is not a bus's, a price times an energy in both orders, a measure that charges once, and a solved value not named `_opt`.
- **The SQL planner against the numpy engine,** for the same money rules.
- **Over HTTP,** a third framework's values query that averages money, grouped in storage and by the engine (`backend/tests/contract/third_framework_measures.py`).
- **PyPSA's declarations against its registry:** `solved_name` is set for exactly the capacity of `Generator`, `Link`, `Line`, `Transformer`, `Store`, `StorageUnit` and `Process`, and `is_money` for `Bus.marginal_price` alone.
- **No number moves:** every expected number in the existing suites is unchanged.
- **The guard tests** keep `Bus`, `marginal_price`, `opex`, `start_up` and `shut_down` out of both expression packages.
