"""The catalogue's cases, and the numbers the fixtures they run on declare.

A case carrying a ``reference`` is answered by the correctness suite as well as timed by
the benchmark. Every reference reads the declared numbers below, so a reviewer can check
one by hand.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass

from tz_ps_models import Aggregate, OverTime
from tz_ps_testing.expression_catalogue import (
    ANY,
    LOGICAL_NOT,
    NUMBER,
    REFERENCE_STEP,
    CellReference,
    ExpressionCase,
    Fixture,
    InventoryEntry,
    InventoryGroup,
    Reference,
    Request,
    build_arithmetic,
    build_comparison,
    build_filter,
    build_function,
    build_leaf,
    build_leaf_kind,
    build_logical,
)

SMALL_INPUTS_TIMESTEPS = ("s0", "s1", "s2", "s3")

SMALL_INPUTS_WEIGHTS = (2.0, 1.0, 3.0, 5.0)
"""Unequal on purpose: a mean that divides by the snapshot count answers a number that
looks like an availability, which is the fault #3131 and #3132 describe. These four
numbers are also chosen so that the weighted answer differs from the unweighted one for
every case that reads a weight."""

AVAILABILITY_DEFAULT = 1.0
"""The registry's static default for ``Generator.p_max_pu``. A component storing no series
reads this at every snapshot, and must not be expanded into stored cells."""


@dataclass(frozen=True)
class DeclaredGenerator:
    name: str
    carrier: str
    bus: str
    capital_cost: float
    marginal_cost: float
    """A different number from the generator's ``capital_cost`` and ``p_nom``, so a read of
    the wrong static attribute answers the wrong number rather than the right one."""
    p_nom: float
    availability: tuple[float | None, ...] | None
    """``p_max_pu``, with None for a gap, or None where the component stores no series."""


SMALL_INPUTS_GENERATORS = (
    DeclaredGenerator("g1", "gas", "b1", 10.0, 32.0, 100.0, (1.0, 0.5, 0.5, 0.0)),
    DeclaredGenerator("g2", "wind", "b1", 20.0, 12.0, 200.0, (0.5, 0.5, 1.0, 1.0)),
    DeclaredGenerator("g3", "wind", "b2", 30.0, 7.0, 300.0, (0.0, 0.2, 0.4, 1.0)),
    DeclaredGenerator("g4", "solar", "b2", 5.0, 45.0, 400.0, None),
    DeclaredGenerator("g5", "solar", "b1", 40.0, 18.0, 500.0, (0.6, None, 0.4, 0.2)),
    DeclaredGenerator("g6", "hydro", "b2", 50.0, 26.0, 600.0, (None, None, None, None)),
    DeclaredGenerator("g7", "offwind", "b1", 15.0, 60.0, 700.0, (0.3, 0.7, 0.1, 0.9)),
)
"""g4 stores no series, g5 stores one with a gap, and g6 stores one that is nothing but
gaps, so the carrier ``hydro`` is a group that holds no value. The carrier ``offwind``
holds the word ``wind`` and is not ``wind``, so a ``like`` that compares for equality
answers the wrong set.

The two cost tables select different generators at every threshold a case compares
against: ``capital_cost`` above 15 holds g2, g3, g5 and g6, and ``marginal_cost`` above 15
holds g1, g4, g5, g6 and g7."""

SMALL_INPUTS_EMISSIONS = {
    "gas": 0.2,
    "wind": 0.05,
    "offwind": 0.07,
    "solar": 0.03,
    "hydro": 0.4,
}
"""One value for each carrier, and no two alike: the case that follows a generator's
reference to its carrier must answer the wrong number when it reads another carrier's
row."""

_BY_NAME = {held.name: held for held in SMALL_INPUTS_GENERATORS}

EVERY_GENERATOR = tuple(held.name for held in SMALL_INPUTS_GENERATORS)


def read_availability(name: str, step: int) -> float | None:
    """``Generator.p_max_pu``: the stored number, the gap it stores, or the static default
    where the component stores no series."""
    held = _BY_NAME[name].availability
    if held is None:
        return AVAILABILITY_DEFAULT
    return held[step]


def read_marginal_cost(name: str) -> float:
    return _BY_NAME[name].marginal_cost


def read_emissions(name: str) -> float:
    return SMALL_INPUTS_EMISSIONS[_BY_NAME[name].carrier]


def list_generator_names_by_capital_cost(
    *,
    at_least: float | None = None,
    above: float | None = None,
    at_most: float | None = None,
    below: float | None = None,
) -> list[str]:
    """A bound for each comparator a filter case uses, so no case states an exclusive
    bound by nudging the limit past the nearest declared cost."""
    return [
        held.name
        for held in SMALL_INPUTS_GENERATORS
        if (at_least is None or held.capital_cost >= at_least)
        and (above is None or held.capital_cost > above)
        and (at_most is None or held.capital_cost <= at_most)
        and (below is None or held.capital_cost < below)
    ]


CARRIER_OF = {held.name: held.carrier for held in SMALL_INPUTS_GENERATORS}


def _calculate_marginal_cost_times_availability(name: str, step: int) -> float | None:
    held = read_availability(name, step)
    return None if held is None else read_marginal_cost(name) * held


def _calculate_marginal_cost_minus_availability(name: str, step: int) -> float | None:
    held = read_availability(name, step)
    return None if held is None else read_marginal_cost(name) - held


def _calculate_availability_plus_two(name: str, step: int) -> float | None:
    held = read_availability(name, step)
    return None if held is None else held + 2.0


def _calculate_marginal_cost_over_availability_plus_one(name: str, step: int) -> float | None:
    held = read_availability(name, step)
    return None if held is None else read_marginal_cost(name) / (held + 1.0)


def _calculate_negated_availability(name: str, step: int) -> float | None:
    held = read_availability(name, step)
    return None if held is None else -held


def _calculate_absolute_offset(name: str, step: int) -> float | None:
    held = read_availability(name, step)
    return None if held is None else abs(held - 0.5)


def _calculate_emissions_of_availability(name: str, step: int) -> float | None:
    held = read_availability(name, step)
    return None if held is None else held * read_emissions(name)


def _read_capital_cost(name: str, step: int) -> float | None:
    return _BY_NAME[name].capital_cost


def _build_share(test: Callable[[str, float], bool]) -> CellReference:
    """A mean of a condition counts 1 where it holds and 0 where it does not, over the
    cells every value it reads holds."""

    def read(name: str, step: int) -> float | None:
        held = read_availability(name, step)
        if held is None:
            return None
        return 1.0 if test(name, held) else 0.0

    return read


_GREATER = _build_share(lambda name, held: held > 0.4)

_GREATER_EQUAL = _build_share(lambda name, held: held >= 0.5)

_LESS = _build_share(lambda name, held: held < 0.4)

_LESS_EQUAL = _build_share(lambda name, held: held <= 0.5)

_EQUAL = _build_share(lambda name, held: held == 1.0)

_NOT_EQUAL = _build_share(lambda name, held: held != 1.0)

_AND = _build_share(lambda name, held: held > 0.4 and read_marginal_cost(name) > 15.0)

_OR = _build_share(lambda name, held: held > 0.9 or read_marginal_cost(name) > 25.0)

_NOT = _build_share(lambda name, held: not held > 0.4)


def _calculate_conditional_marginal_cost(name: str, step: int) -> float | None:
    held = read_availability(name, step)
    if held is None or not held > 0.4:
        return None
    return read_marginal_cost(name) / held


def _calculate_counted_cell(name: str, step: int) -> float | None:
    """One where the condition holds and nothing where it does not, so a count over these
    cells answers the weight of the snapshots the condition held in."""
    held = read_availability(name, step)
    return 1.0 if held is not None and held > 0.4 else None


def _build_availability_of(names: Sequence[str]) -> CellReference:
    def read(name: str, step: int) -> float | None:
        return read_availability(name, step) if name in names else None

    return read


_WIND = tuple(name for name, carrier in CARRIER_OF.items() if carrier == "wind")

_LIKE_WIND = tuple(name for name, carrier in CARRIER_OF.items() if "wind" in carrier)

_NOT_WIND = tuple(name for name, carrier in CARRIER_OF.items() if carrier != "wind")

_WIND_OR_SOLAR = tuple(name for name, carrier in CARRIER_OF.items() if carrier in {"wind", "solar"})

_NEITHER = tuple(name for name, carrier in CARRIER_OF.items() if carrier not in {"wind", "solar"})


def _calculate_total_hours(name: str, step: int) -> float | None:
    return sum(SMALL_INPUTS_WEIGHTS)


SMALL_SOLVED_TIMESTEPS = ("t0", "t1", "t2")

SMALL_SOLVED_WEIGHTS = (1.0, 3.0, 2.0)

SMALL_SOLVED_OBJECTIVE = 1234.5
"""Declared, not solved, so the expected answer of ``objective()`` is a known number."""


@dataclass(frozen=True)
class DeclaredSolvedGenerator:
    name: str
    carrier: str
    bus: str
    capacity: float
    """``p_nom``. A read of it on a solved network answers ``optimal_capacity`` below,
    because the engine reads a variable's solved value from ``<variable>_opt``."""
    optimal_capacity: float
    """``p_nom_opt``, a result of no time axis."""
    dispatch: tuple[float, ...]
    """``Generator.p``, the variable the solve sets at every snapshot."""
    reactive: tuple[float, ...]
    """``Generator.q``, a result of one number for each snapshot."""
    supply: tuple[float, ...]
    """The ``supply`` measure rows the fixture stores, written out as numbers rather than
    worked out from ``dispatch``: ``calculate_supply`` below states the same numbers as
    arithmetic, and a fixture that shared that function would compare it against itself."""


SMALL_SOLVED_GENERATORS = (
    DeclaredSolvedGenerator(
        "vic_gas",
        "gas",
        "VIC",
        40.0,
        55.0,
        (30.0, 50.0, 10.0),
        (1.0, 2.0, 3.0),
        (30.0, 150.0, 20.0),
    ),
    DeclaredSolvedGenerator(
        "vic_wind",
        "wind",
        "VIC",
        20.0,
        25.0,
        (18.0, 2.0, 12.5),
        (0.5, 0.0, 1.5),
        (18.0, 6.0, 25.0),
    ),
    DeclaredSolvedGenerator(
        "sa_solar",
        "solar",
        "SA",
        10.0,
        30.0,
        (0.0, 24.0, 18.0),
        (0.0, 1.0, 2.0),
        (0.0, 72.0, 36.0),
    ),
)

_SOLVED_BY_NAME = {held.name: held for held in SMALL_SOLVED_GENERATORS}

EVERY_SOLVED_GENERATOR = tuple(held.name for held in SMALL_SOLVED_GENERATORS)

RUN_LEVEL_ROW = ("",)
"""The one row of a run-level read, which names no component."""


def read_dispatch(name: str, step: int) -> float | None:
    return _SOLVED_BY_NAME[name].dispatch[step]


def calculate_supply(name: str, step: int) -> float | None:
    """``supply(Generator)``: the energy a generator sent to its bus in one snapshot, which
    is its dispatch times the weight of that snapshot."""
    return _SOLVED_BY_NAME[name].dispatch[step] * SMALL_SOLVED_WEIGHTS[step]


def calculate_curtailment(name: str, step: int) -> float | None:
    """``curtailment(Generator)`` expands to ``p_max_pu * p_nom_opt - p``, and no generator
    of this fixture stores an availability, so each reads the static default of 1.0.

    The expansion is a power, so a sum over time weighs each snapshot, whatever the unit
    the built-in declares.
    """
    held = _SOLVED_BY_NAME[name]
    return AVAILABILITY_DEFAULT * held.optimal_capacity - held.dispatch[step]


def _read_chosen_capacity(name: str, step: int) -> float | None:
    """``Generator.p_nom`` on a solved network answers the capacity the solve chose, which
    PyPSA stores as ``p_nom_opt``, and not the capacity the component was given."""
    return _SOLVED_BY_NAME[name].optimal_capacity


def _read_optimal_capacity(name: str, step: int) -> float | None:
    return _SOLVED_BY_NAME[name].optimal_capacity


def _read_reactive_power(name: str, step: int) -> float | None:
    return _SOLVED_BY_NAME[name].reactive[step]


def _read_objective(name: str, step: int) -> float | None:
    return SMALL_SOLVED_OBJECTIVE


_SCALAR_MEAN = Request(aggregate=Aggregate.MEAN)

_BY_CARRIER = Request(group_by=("carrier",), aggregate=Aggregate.MEAN, over_time=OverTime.MEAN)

_BY_TIME_AND_CARRIER = Request(
    group_by=("time", "carrier"), aggregate=Aggregate.MEAN, over_time=OverTime.MEAN
)

MEASURE_COMPONENT_TYPES = {
    "optimal_capacity": "Generator",
    "installed_capacity": "Generator",
    "optimal_energy_capacity": "StorageUnit",
    "installed_energy_capacity": "StorageUnit",
    "withdrawal": "Generator",
    "capex": "Generator",
    "opex": "Generator",
    "start_up_opex": "Generator",
    "shut_down_opex": "Generator",
    "revenue": "Generator",
    "congestion_rent": "Line",
    "load_weighted_price": "Bus",
}
"""The component type each measure case reads over. A measure that declares the types it
accepts refuses any other at the shape check, so a case naming ``Generator`` for all of
them would time that refusal and never read a measure. ``supply`` is left out: it has a
correctness case of its own, which the measure cases below follow."""


CASES: tuple[ExpressionCase, ...] = (
    ExpressionCase(
        case_id="scalar-mean-availability",
        expression="mean(Generator.p_max_pu)",
        covers=(build_function("mean"), build_leaf_kind("input", "optional")),
        reference=Reference(read_availability, EVERY_GENERATOR, reduction="mean"),
    ),
    ExpressionCase(
        case_id="scalar-sum-available-cost",
        expression="sum(Generator.marginal_cost * Generator.p_max_pu)",
        covers=(build_function("sum"), build_arithmetic("*")),
        reference=Reference(
            _calculate_marginal_cost_times_availability, EVERY_GENERATOR, reduction="sum"
        ),
    ),
    ExpressionCase(
        case_id="scalar-max-availability",
        expression="max(Generator.p_max_pu)",
        covers=(build_function("max"),),
        reference=Reference(read_availability, EVERY_GENERATOR, reduction="max"),
    ),
    ExpressionCase(
        case_id="scalar-min-availability",
        expression="min(Generator.p_max_pu)",
        covers=(build_function("min"),),
        reference=Reference(read_availability, EVERY_GENERATOR, reduction="min"),
    ),
    ExpressionCase(
        case_id="scalar-sum-cost-less-availability",
        expression="sum(Generator.marginal_cost - Generator.p_max_pu)",
        covers=(build_arithmetic("-"),),
        reference=Reference(
            _calculate_marginal_cost_minus_availability, EVERY_GENERATOR, reduction="sum"
        ),
    ),
    ExpressionCase(
        case_id="scalar-sum-availability-and-a-number",
        expression="sum(Generator.p_max_pu + 2)",
        covers=(build_arithmetic("+"), build_leaf(NUMBER)),
        reference=Reference(_calculate_availability_plus_two, EVERY_GENERATOR, reduction="sum"),
    ),
    ExpressionCase(
        case_id="scalar-sum-cost-over-availability",
        expression="sum(Generator.marginal_cost / (Generator.p_max_pu + 1))",
        covers=(build_arithmetic("/"),),
        reference=Reference(
            _calculate_marginal_cost_over_availability_plus_one, EVERY_GENERATOR, reduction="sum"
        ),
    ),
    ExpressionCase(
        case_id="scalar-sum-negated-availability",
        expression="sum(-Generator.p_max_pu)",
        covers=(build_arithmetic("negation"),),
        reference=Reference(_calculate_negated_availability, EVERY_GENERATOR, reduction="sum"),
    ),
    ExpressionCase(
        case_id="scalar-sum-absolute-offset",
        expression="sum(abs(Generator.p_max_pu - 0.5))",
        covers=(build_function("abs"),),
        reference=Reference(_calculate_absolute_offset, EVERY_GENERATOR, reduction="sum"),
    ),
    ExpressionCase(
        case_id="share-of-hours-above",
        expression="mean(Generator.p_max_pu > 0.4)",
        covers=(build_comparison(">"),),
        reference=Reference(_GREATER, EVERY_GENERATOR, reduction="mean"),
    ),
    ExpressionCase(
        case_id="share-of-hours-at-least",
        expression="mean(Generator.p_max_pu >= 0.5)",
        covers=(build_comparison(">="),),
        reference=Reference(_GREATER_EQUAL, EVERY_GENERATOR, reduction="mean"),
    ),
    ExpressionCase(
        case_id="share-of-hours-below",
        expression="mean(Generator.p_max_pu < 0.4)",
        covers=(build_comparison("<"),),
        reference=Reference(_LESS, EVERY_GENERATOR, reduction="mean"),
    ),
    ExpressionCase(
        case_id="share-of-hours-at-most",
        expression="mean(Generator.p_max_pu <= 0.5)",
        covers=(build_comparison("<="),),
        reference=Reference(_LESS_EQUAL, EVERY_GENERATOR, reduction="mean"),
    ),
    ExpressionCase(
        case_id="share-of-hours-exactly-one",
        expression="mean(Generator.p_max_pu == 1)",
        covers=(build_comparison("=="),),
        reference=Reference(_EQUAL, EVERY_GENERATOR, reduction="mean"),
    ),
    ExpressionCase(
        case_id="share-of-hours-not-one",
        expression="mean(Generator.p_max_pu != 1)",
        covers=(build_comparison("!="),),
        reference=Reference(_NOT_EQUAL, EVERY_GENERATOR, reduction="mean"),
    ),
    ExpressionCase(
        case_id="share-of-hours-above-and-dear",
        expression="mean(Generator.p_max_pu > 0.4 and Generator.marginal_cost > 15)",
        covers=(build_logical("and"),),
        reference=Reference(_AND, EVERY_GENERATOR, reduction="mean"),
    ),
    ExpressionCase(
        case_id="share-of-hours-high-or-dear",
        expression="mean(Generator.p_max_pu > 0.9 or Generator.marginal_cost > 25)",
        covers=(build_logical("or"),),
        reference=Reference(_OR, EVERY_GENERATOR, reduction="mean"),
    ),
    ExpressionCase(
        case_id="share-of-hours-not-above",
        expression="mean(not Generator.p_max_pu > 0.4)",
        covers=(build_logical(LOGICAL_NOT),),
        reference=Reference(_NOT, EVERY_GENERATOR, reduction="mean"),
    ),
    ExpressionCase(
        case_id="conditional-mean-cost-over-availability",
        expression=(
            "mean(where(Generator.p_max_pu > 0.4, Generator.marginal_cost / Generator.p_max_pu))"
        ),
        covers=(build_function("where"),),
        reference=Reference(
            _calculate_conditional_marginal_cost, EVERY_GENERATOR, reduction="mean"
        ),
    ),
    ExpressionCase(
        case_id="filter-carrier-equal",
        expression="sum(Generator[carrier = 'wind'].p_max_pu)",
        covers=(build_filter("="),),
        reference=Reference(_build_availability_of(_WIND), _WIND, reduction="sum"),
    ),
    ExpressionCase(
        case_id="filter-carrier-not-equal",
        expression="sum(Generator[carrier != 'wind'].p_max_pu)",
        covers=(build_filter("!="),),
        reference=Reference(_build_availability_of(_NOT_WIND), _NOT_WIND, reduction="sum"),
    ),
    ExpressionCase(
        case_id="filter-carrier-in",
        expression="sum(Generator[carrier in ('wind', 'solar')].p_max_pu)",
        covers=(build_filter("in"),),
        reference=Reference(
            _build_availability_of(_WIND_OR_SOLAR), _WIND_OR_SOLAR, reduction="sum"
        ),
    ),
    ExpressionCase(
        case_id="filter-carrier-not-in",
        expression="sum(Generator[carrier not in ('wind', 'solar')].p_max_pu)",
        covers=(build_filter("not in"),),
        reference=Reference(_build_availability_of(_NEITHER), _NEITHER, reduction="sum"),
    ),
    ExpressionCase(
        case_id="filter-carrier-like",
        expression="sum(Generator[carrier like '*wind*'].p_max_pu)",
        covers=(build_filter("like"),),
        reference=Reference(_build_availability_of(_LIKE_WIND), _LIKE_WIND, reduction="sum"),
    ),
    ExpressionCase(
        case_id="filter-cost-below",
        expression="sum(Generator[capital_cost < 30].p_max_pu)",
        covers=(build_filter("<"),),
        reference=Reference(
            _build_availability_of(list_generator_names_by_capital_cost(below=30.0)),
            list_generator_names_by_capital_cost(below=30.0),
            reduction="sum",
        ),
    ),
    ExpressionCase(
        case_id="filter-cost-at-most",
        expression="sum(Generator[capital_cost <= 20].p_max_pu)",
        covers=(build_filter("<="),),
        reference=Reference(
            _build_availability_of(list_generator_names_by_capital_cost(at_most=20.0)),
            list_generator_names_by_capital_cost(at_most=20.0),
            reduction="sum",
        ),
    ),
    ExpressionCase(
        case_id="filter-cost-above",
        expression="sum(Generator[capital_cost > 20].p_max_pu)",
        covers=(build_filter(">"),),
        reference=Reference(
            _build_availability_of(list_generator_names_by_capital_cost(above=20.0)),
            list_generator_names_by_capital_cost(above=20.0),
            reduction="sum",
        ),
    ),
    ExpressionCase(
        case_id="filter-cost-at-least",
        expression="sum(Generator[capital_cost >= 30].p_max_pu)",
        covers=(build_filter(">="),),
        reference=Reference(
            _build_availability_of(list_generator_names_by_capital_cost(at_least=30.0)),
            list_generator_names_by_capital_cost(at_least=30.0),
            reduction="sum",
        ),
    ),
    ExpressionCase(
        case_id="scalar-sum-capital-cost",
        expression="sum(Generator.capital_cost)",
        covers=(build_leaf_kind("input", "none"),),
        reference=Reference(_read_capital_cost, EVERY_GENERATOR, hours=None, reduction="sum"),
    ),
    ExpressionCase(
        case_id="scalar-count-available-cells",
        expression="count(Generator.p_max_pu > 0.4)",
        covers=(build_function("count"),),
        reference=Reference(_calculate_counted_cell, EVERY_GENERATOR, hours=1, reduction="count"),
    ),
    ExpressionCase(
        case_id="scalar-sum-carrier-emissions",
        expression="sum(Generator.p_max_pu * Generator.carrier.co2_emissions)",
        covers=(build_leaf(REFERENCE_STEP),),
        reference=Reference(_calculate_emissions_of_availability, EVERY_GENERATOR, reduction="sum"),
    ),
    ExpressionCase(
        case_id="total-timestep-weight",
        expression="total_timestep_weight()",
        covers=(build_function("total_timestep_weight"),),
        reference=Reference(_calculate_total_hours, RUN_LEVEL_ROW, hours=None),
    ),
    ExpressionCase(
        case_id="availability-by-carrier",
        expression="Generator.p_max_pu",
        covers=(),
        request=_BY_CARRIER,
        reference=Reference(read_availability, EVERY_GENERATOR),
    ),
    ExpressionCase(
        case_id="availability-by-time-and-carrier",
        expression="Generator.p_max_pu",
        covers=(),
        request=_BY_TIME_AND_CARRIER,
        reference=Reference(read_availability, EVERY_GENERATOR),
    ),
    ExpressionCase(
        case_id="available-cost-in-a-window",
        expression="Generator.marginal_cost * Generator.p_max_pu",
        covers=(),
        request=Request(aggregate=Aggregate.SUM, over_time=OverTime.SUM, offset=1, limit=2),
        reference=Reference(_calculate_marginal_cost_times_availability, EVERY_GENERATOR),
    ),
    ExpressionCase(
        case_id="availability-in-buckets",
        expression="Generator.p_max_pu",
        covers=(),
        request=Request(
            group_by=("time", "carrier"),
            aggregate=Aggregate.MEAN,
            over_time=OverTime.MEAN,
            bucket_starts=(0, 2),
        ),
        reference=Reference(read_availability, EVERY_GENERATOR),
    ),
    ExpressionCase(
        case_id="solved-mean-dispatch",
        expression="mean(Generator.p)",
        covers=(build_leaf_kind("variable", "required"),),
        fixture=Fixture.SMALL_SOLVED,
        reference=Reference(read_dispatch, EVERY_SOLVED_GENERATOR, reduction="mean"),
    ),
    ExpressionCase(
        case_id="solved-sum-capacity",
        expression="sum(Generator.p_nom)",
        covers=(build_leaf_kind("variable", "none"),),
        fixture=Fixture.SMALL_SOLVED,
        reference=Reference(
            _read_chosen_capacity, EVERY_SOLVED_GENERATOR, hours=None, reduction="sum"
        ),
    ),
    ExpressionCase(
        case_id="solved-sum-optimal-capacity",
        expression="sum(Generator.p_nom_opt)",
        covers=(build_leaf_kind("result", "none"),),
        fixture=Fixture.SMALL_SOLVED,
        reference=Reference(
            _read_optimal_capacity, EVERY_SOLVED_GENERATOR, hours=None, reduction="sum"
        ),
    ),
    ExpressionCase(
        case_id="solved-mean-reactive-power",
        expression="mean(Generator.q)",
        covers=(build_leaf_kind("result", "required"),),
        fixture=Fixture.SMALL_SOLVED,
        reference=Reference(_read_reactive_power, EVERY_SOLVED_GENERATOR, reduction="mean"),
    ),
    ExpressionCase(
        case_id="solved-objective",
        expression="objective()",
        covers=(build_function("objective"),),
        fixture=Fixture.SMALL_SOLVED,
        reference=Reference(_read_objective, RUN_LEVEL_ROW, hours=None),
    ),
    ExpressionCase(
        case_id="measure-supply",
        expression="sum(supply(Generator))",
        covers=(
            InventoryEntry(InventoryGroup.MEASURE, ANY),
            InventoryEntry(InventoryGroup.MEASURE, "supply"),
        ),
        fixture=Fixture.SMALL_SOLVED,
        reference=Reference(calculate_supply, EVERY_SOLVED_GENERATOR, hours=1, reduction="sum"),
    ),
    ExpressionCase(
        case_id="built-in-curtailment",
        expression="sum(curtailment(Generator))",
        covers=(
            InventoryEntry(InventoryGroup.BUILT_IN, ANY),
            InventoryEntry(InventoryGroup.BUILT_IN, "curtailment"),
        ),
        fixture=Fixture.SMALL_SOLVED,
        reference=Reference(calculate_curtailment, EVERY_SOLVED_GENERATOR, reduction="sum"),
    ),
    *(
        ExpressionCase(
            case_id=f"measure-{name}",
            expression=f"sum({name}({component_type}))",
            covers=(InventoryEntry(InventoryGroup.MEASURE, name),),
            fixture=Fixture.SMALL_SOLVED,
        )
        for name, component_type in MEASURE_COMPONENT_TYPES.items()
    ),
    *(
        # The hourly charts #3136 names by hand. They cover no atom another case does not,
        # and they carry no reference: a chart's cost is what the benchmark reads them for.
        ExpressionCase(
            case_id=f"chart-hourly-{window}",
            expression="Generator.p_max_pu",
            covers=(),
            request=Request(group_by=("time",), limit=limit),
        )
        for window, limit in (("day", 24), ("week", 168), ("year", None))
    ),
)
