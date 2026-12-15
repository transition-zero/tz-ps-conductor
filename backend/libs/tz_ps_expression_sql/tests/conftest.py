"""One small solved version, and what each formula of this suite answers over it.

The version is held as the two tables a statement reads. The answers are the numbers the
numpy engine gave before it was deleted, filed in ``captured_answers.json``."""

from __future__ import annotations

import json
import math
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

import numpy as np
import pytest
from tz_ps_expression_sql import (
    ANSWER_COLUMN,
    COUNT_COLUMN,
    GROUP_COLUMN,
    HELD_COLUMN,
    NEGATIVE_COLUMN,
    TIMESTEP_COLUMN,
    AggregatePlan,
    UnsupportedPart,
    build_aggregate_plan,
    build_aggregate_statement,
)
from tz_ps_expressions import (
    parse_derived_value,
)
from tz_ps_models import ConstraintCheckError, DivisionByZeroError, Framework, Measure
from tz_ps_models.expressions import AttributeFacts, AttributeKind, Cells, Quantity, Selection
from tz_ps_pypsa import PyPSAFramework

if TYPE_CHECKING:
    import duckdb
    import numpy.typing as npt

GENERATORS = ("g0", "g1", "g2", "g3")

CARRIER_BY_GENERATOR = {"g0": "gas", "g1": "coal", "g2": "wind", "g3": "wind"}

# g3 names no bus, so a step from it reaches nothing and every cell of it is a gap.
BUS_BY_GENERATOR = {"g0": "north", "g1": "south", "g2": "north"}

TIMESTEPS = 4

ENERGY_WEIGHTING = "generators"

SNAPSHOT_WEIGHTINGS = {ENERGY_WEIGHTING: [1.0, 2.0, 1.0, 3.0], "objective": [4.0, 1.0, 2.0, 1.0]}
"""The two weightings hold different numbers, so a mean that divides money by the energy
weighting answers a different number from one that divides it by the objective's."""

OBJECTIVE = 4321.5

FACTS = {
    "Generator.p": AttributeFacts(AttributeKind.VARIABLE, True),
    "Generator.p_nom": AttributeFacts(AttributeKind.VARIABLE, False, solved_name="p_nom_opt"),
    "Generator.p_nom_opt": AttributeFacts(AttributeKind.RESULT, False),
    "Generator.p_max_pu": AttributeFacts(AttributeKind.INPUT, True),
    "Generator.efficiency": AttributeFacts(AttributeKind.INPUT, False),
    "Generator.capital_cost": AttributeFacts(AttributeKind.INPUT, False),
    "Generator.marginal_cost": AttributeFacts(AttributeKind.INPUT, False),
    "Generator.carrier": AttributeFacts(AttributeKind.INPUT, False, "Carrier"),
    "Carrier.co2_emissions": AttributeFacts(AttributeKind.INPUT, False),
    "Generator.bus": AttributeFacts(AttributeKind.INPUT, False, "Bus"),
    "Bus.marginal_price": AttributeFacts(AttributeKind.RESULT, True, is_money=True),
    "Generator.start_up": AttributeFacts(AttributeKind.RESULT, True),
    "Generator.start_up_cost": AttributeFacts(AttributeKind.INPUT, False),
    "Generator.shut_down": AttributeFacts(AttributeKind.RESULT, True),
    "Generator.shut_down_cost": AttributeFacts(AttributeKind.INPUT, False),
    "Link.p": AttributeFacts(AttributeKind.VARIABLE, True),
    "Link.p_nom": AttributeFacts(AttributeKind.VARIABLE, False, solved_name="p_nom_opt"),
    "Link.start_up": AttributeFacts(AttributeKind.RESULT, True),
    "Link.start_up_cost": AttributeFacts(AttributeKind.INPUT, False),
}

# g1 holds no p series, g3 holds no efficiency and no p_nom_opt: each is a gap.
SERIES: dict[tuple[str, str, str], list[float]] = {
    ("Generator", "g0", "p"): [10.0, 30.0, 0.0, 5.0],
    ("Generator", "g2", "p"): [0.0, 20.0, 7.5, 1.0],
    ("Generator", "g3", "p"): [4.0, 4.0, 4.0, 4.0],
    ("Bus", "north", "marginal_price"): [30.0, 45.0, 0.0, 60.0],
    ("Bus", "south", "marginal_price"): [10.0, 20.0, 30.0, 40.0],
    ("Link", "g0", "p"): [2.0, 3.0, 4.0, 5.0],
    ("Generator", "g0", "p_max_pu"): [1.0, 1.0, 0.5, 1.0],
    ("Generator", "g1", "p_max_pu"): [math.nan, math.nan, math.nan, math.nan],
    ("Generator", "g2", "p_max_pu"): [0.25, 0.5, 1.0, 1.0],
    # A start-up and a shut-down are charged once, whatever their timestep stands for, so
    # a mean of opex divides that part by the number of cells. g2 counts a start-up it
    # holds no cost for, and holds a gap at the third timestep.
    ("Generator", "g0", "start_up"): [1.0, 0.0, 0.0, 1.0],
    ("Generator", "g2", "start_up"): [0.0, 1.0, math.nan, 0.0],
    ("Generator", "g0", "shut_down"): [0.0, 1.0, 0.0, 0.0],
    # A link declares a start-up too, so the link named g0 and the generator named g0 each
    # charge their own: a part read under one type must not reach the other type's row.
    ("Link", "g0", "start_up"): [0.0, 0.0, 1.0, 1.0],
    ("Link", "line", "start_up"): [1.0, 0.0, 0.0, 0.0],
}
"""Two components stand for the two ways a value that can vary over time is absent.

g3 holds no ``p_max_pu`` series, so it takes the one number below at every timestep, which
is how a framework default reaches such a value. g1 holds a ``p_max_pu`` series of nothing
but gaps, and holds a number below as well: a stored series is read as it is, so g1 holds
no cell and never reaches that number.
"""

# g3's solved capacity is an infinity, as a framework default such as p_nom_max is:
# arithmetic on it makes a NaN, which numpy and DuckDB do not compare or reduce alike. It
# sits on p_nom_opt, because that is the attribute a formula naming p_nom reads after a
# solve.
CONSTANTS: dict[tuple[str, str, str], float] = {
    ("Generator", "g3", "p_nom_opt"): math.inf,
    ("Generator", "g1", "p_max_pu"): 0.6,
    ("Generator", "g3", "p_max_pu"): 0.8,
    # capital_cost repeats the two numbers above, so the value every component of
    # p_max_pu falls back to and this value read on its own hold the same numbers.
    ("Generator", "g1", "capital_cost"): 0.6,
    ("Generator", "g3", "capital_cost"): 0.8,
    ("Generator", "g0", "efficiency"): 0.4,
    ("Generator", "g1", "efficiency"): 0.0,
    ("Generator", "g2", "efficiency"): 1.0,
    ("Link", "g0", "p_nom"): 7.0,
    ("Link", "line", "p_nom"): 11.0,
    ("Generator", "g0", "p_nom"): 100.0,
    ("Generator", "g1", "p_nom"): 50.0,
    ("Generator", "g0", "p_nom_opt"): 80.0,
    ("Generator", "g1", "p_nom_opt"): 40.0,
    ("Generator", "g2", "p_nom_opt"): 20.0,
    ("Generator", "g0", "marginal_cost"): 50.0,
    ("Generator", "g1", "marginal_cost"): 25.0,
    ("Generator", "g2", "marginal_cost"): 0.0,
    ("Generator", "g3", "marginal_cost"): 10.0,
    ("Generator", "g0", "start_up_cost"): 10.0,
    ("Generator", "g1", "start_up_cost"): 5.0,
    # g1 stores no start_up series, so it takes this one number at every timestep. The
    # link named g1 stores neither, and must take neither of the generator's two numbers.
    ("Generator", "g1", "start_up"): 1.0,
    ("Generator", "g0", "shut_down_cost"): 3.0,
    ("Link", "g0", "start_up_cost"): 7.0,
    ("Link", "line", "start_up_cost"): 2.0,
    ("Carrier", "gas", "co2_emissions"): 0.4,
    ("Carrier", "coal", "co2_emissions"): 0.9,
    ("Carrier", "wind", "co2_emissions"): 0.0,
}

# g3 holds no supply at all, and g2 holds none at the third timestep: a measure holds the
# two kinds of gap a series holds.
MEASURES_OVER_TIME: dict[tuple[str, str, str], list[float]] = {
    ("supply", "Generator", "g0"): [12.0, 36.0, 0.0, 6.0],
    ("supply", "Generator", "g1"): [1.0, 2.0, 3.0, 4.0],
    ("supply", "Generator", "g2"): [0.0, 24.0, math.nan, 1.2],
    ("supply", "Link", "g0"): [5.0, 6.0, 7.0, 8.0],
    ("supply", "Link", "line"): [2.0, 0.0, math.nan, 3.0],
    ("opex", "Generator", "g0"): [600.0, 1800.0, 0.0, 300.0],
    ("opex", "Generator", "g1"): [25.0, 50.0, 75.0, 100.0],
    ("opex", "Link", "line"): [7.0, 8.0, 9.0, 10.0],
    ("opex", "Link", "g0"): [11.0, 12.0, 13.0, 14.0],
    ("opex", "Link", "g1"): [3.0, 4.0, 5.0, 6.0],
    ("revenue", "Generator", "g0"): [120.0, 360.0, 0.0, 60.0],
    ("revenue", "Generator", "g2"): [0.0, 240.0, 90.0, 12.0],
}
"""``revenue`` is money, so a reduction over time weighs it by the objective weighting and
not by the one that counts energy.

A link holds ``supply`` too, and one link carries a generator's name, so a measure with no
selection reads two types and must keep the two ``g0`` rows apart. The link named ``g0``
holds an ``opex`` as well, and a link declares no start-up: a mean of ``opex`` with no
selection must not charge that row the generator ``g0``'s start-up."""

MEASURE_TOTALS: dict[tuple[str, str, str], float] = {
    ("optimal_capacity", "Generator", "g0"): 80.0,
    ("optimal_capacity", "Generator", "g1"): 40.0,
    ("optimal_capacity", "Generator", "g2"): 20.0,
    ("optimal_capacity", "Link", "g0"): 9.0,
    ("optimal_capacity", "Link", "line"): 11.0,
}


class ConformanceSource:
    """``ValueSource`` and ``AggregateFacts`` over the numbers above."""

    first_timestep = 0

    @property
    def timestep_count(self) -> int:
        return TIMESTEPS

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        return FACTS.get(f"{component_type}.{attribute}")

    def has_network(self) -> bool:
        return True

    def list_matches(self, reference: Quantity | Selection) -> list[str]:
        held = self._list_names(reference.component_type)
        named = next((found for found in reference.filters if found.key == "name"), None)
        if named is not None:
            return [name for name in held if name in named.values]
        carrier = next((found for found in reference.filters if found.key == "carrier"), None)
        if carrier is not None:
            return [name for name in held if CARRIER_BY_GENERATOR.get(name) in carrier.values]
        return held

    def _list_names(self, component_type: str) -> list[str]:
        if component_type == "Carrier":
            return sorted(set(CARRIER_BY_GENERATOR.values()))
        if component_type == "Link":
            # One link shares a generator's name, which is the only pairing the engine makes
            # across two component types.
            return ["g0", "line"]
        if component_type == "Bus":
            return ["north", "south"]
        return list(GENERATORS)

    @property
    def framework(self) -> Framework:
        return FRAMEWORK

    @property
    def objective(self) -> float | None:
        return OBJECTIVE

    @property
    def energy_weighting_name(self) -> str | None:
        return ENERGY_WEIGHTING

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        if name is None or name not in SNAPSHOT_WEIGHTINGS:
            return np.ones(TIMESTEPS)
        return np.asarray(SNAPSHOT_WEIGHTINGS[name], dtype=np.float64)

    def read_values(
        self,
        component_type: str,
        attribute: str,
        names: Sequence[str | None],
        is_over_time: bool,
    ) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.bool_]]:
        width = TIMESTEPS if is_over_time else 1
        values = np.zeros((len(names), width))
        is_held = np.zeros((len(names), width), dtype=np.bool_)
        for row, name in enumerate(names):
            found = self._find_value(component_type, name, attribute, is_over_time)
            if found is None:
                continue
            values[row] = found
            is_held[row] = ~np.isnan(values[row])
        return values, is_held

    def _find_value(
        self, component_type: str, name: str | None, attribute: str, is_over_time: bool
    ) -> list[float] | float | None:
        """As ``VersionValues.read_values`` reads one: the series first, then the one
        number the component holds, then the framework's default."""
        if name is None:
            return None
        if is_over_time:
            found = SERIES.get((component_type, name, attribute))
            if found is not None:
                return found
        return CONSTANTS.get((component_type, name, attribute))

    def read_references(
        self, component_type: str, attribute: str, names: Sequence[str]
    ) -> list[str | None]:
        held = BUS_BY_GENERATOR if attribute == "bus" else CARRIER_BY_GENERATOR
        return [held.get(name) for name in names]

    def list_measure_components(self, measure: Measure) -> list[tuple[str, str]]:
        return self._list_holders(measure)

    def _list_holders(self, measure: Measure) -> list[tuple[str, str]]:
        """Only a component the version holds a row of the measure for, as a run values
        read with no selection answers."""
        held = MEASURES_OVER_TIME if measure.is_over_time else MEASURE_TOTALS
        return [
            (component_type, name)
            for measure_name, component_type, name in held
            if measure_name == measure.name
        ]

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        covered = (
            [(selection.component_type, name) for name in self.list_matches(selection)]
            if selection is not None
            else self._list_holders(measure)
        )
        width = TIMESTEPS if measure.is_over_time else 1
        values = np.zeros((len(covered), width))
        is_held = np.zeros((len(covered), width), dtype=np.bool_)
        for row, (component_type, name) in enumerate(covered):
            found = self._find_measure(measure, component_type, name)
            if found is None:
                continue
            values[row] = found
            is_held[row] = ~np.isnan(values[row])
        return Cells(
            values,
            is_held,
            tuple(name for _, name in covered),
            tuple(component_type for component_type, _ in covered),
            measure.is_over_time,
        )

    def _find_measure(
        self, measure: Measure, component_type: str, name: str
    ) -> list[float] | float | None:
        if measure.is_over_time:
            return MEASURES_OVER_TIME.get((measure.name, component_type, name))
        return MEASURE_TOTALS.get((measure.name, component_type, name))


def create_tables(connection: duckdb.DuckDBPyConnection) -> None:
    """The two tables a statement reads, holding the same numbers as the source above. The
    measures hold one row per component and timestep, as the declared table says: a
    warehouse adds a component's port rows up before a statement reads them."""
    connection.execute(
        "CREATE TABLE expression_series (component_type VARCHAR, component_name VARCHAR, "
        "attribute VARCHAR, timestep_index INTEGER, value DOUBLE)"
    )
    connection.execute(
        "CREATE TABLE expression_measures (component_type VARCHAR, component_name VARCHAR, "
        "name VARCHAR, timestep_index INTEGER, value DOUBLE)"
    )
    _insert(connection, "expression_series", _build_series_rows())
    _insert(connection, "expression_measures", _build_measure_rows())


def _insert(connection: duckdb.DuckDBPyConnection, table: str, rows: list[tuple[Any, ...]]) -> None:
    if not rows:
        return
    connection.executemany(f"INSERT INTO {table} VALUES (?, ?, ?, ?, ?)", rows)


def _build_series_rows() -> list[tuple[Any, ...]]:
    return [
        (component_type, name, attribute, step, value)
        for (component_type, name, attribute), values in SERIES.items()
        for step, value in enumerate(values)
    ]


def _build_measure_rows() -> list[tuple[Any, ...]]:
    rows: list[tuple[Any, ...]] = [
        (component_type, name, measure, step, value)
        for (measure, component_type, name), values in MEASURES_OVER_TIME.items()
        for step, value in enumerate(values)
    ]
    rows.extend(
        (component_type, name, measure, None, value)
        for (measure, component_type, name), value in MEASURE_TOTALS.items()
    )
    rows.extend(
        (component_type, name, measure, None, float(np.nansum(values)))
        for (measure, component_type, name), values in MEASURES_OVER_TIME.items()
    )
    return rows


FRAMEWORK = PyPSAFramework()

TOLERANCE = 1e-9


CAPTURED_ANSWERS: Final = json.loads((Path(__file__).parent / "captured_answers.json").read_text())
"""What the numpy engine answered for each formula of this suite, under each version it was
asked about, read once. The engine is deleted, so these numbers are the contract: a change
to one is a change to what the language means, never a fix.

A new formula therefore carries its own answer, worked out by hand from the version
``ConformanceSource`` describes, and added here under the version it is asked about.
"""


@dataclass(frozen=True)
class BothPaths:
    """One version answered twice: by the statement now, and by the engine before it was
    deleted. A difference between the two is a fault in the statement."""

    source: ConformanceSource
    connection: duckdb.DuckDBPyConnection
    variant: str = "default"
    """Which version of ``CAPTURED_ANSWERS`` holds this path's numbers."""
    is_filtered: bool = False
    """Whether a query filter narrowed the formula, which lets its two sides line up on no
    component at all, as ``read_grouped_values`` allows."""

    def read_captured_answer(self, text: str) -> tuple[float | None, bool]:
        """Raises the refusal the engine raised for ``text``, so a caller reads this path
        as it read the engine."""
        held = CAPTURED_ANSWERS[self.variant].get(text)
        assert held is not None, (
            f"no answer is captured for {text!r} under {self.variant!r}; add the number it "
            "should answer to captured_answers.json"
        )
        if held.get("refusal") == "check":
            raise ConstraintCheckError(f"the language refuses {text}", 0, 0)
        if held.get("refusal") == "zero":
            raise DivisionByZeroError(held["position"], held["end"])
        return held["value"], held["is_held"]

    def read_statement(self, text: str) -> tuple[float | None, bool]:
        """Raises DivisionByZeroError where a cell the statement aggregated divided by
        zero, as the engine does, so the two refusals compare.

        The row is read as the warehouse reads it, and not through numpy, which answers a
        NaN for a NULL: a formula can answer a NaN of its own, and the two must not look
        alike here.
        """

        plan = build_aggregate_plan(parse_derived_value(text), self.source)
        assert not isinstance(plan, UnsupportedPart), plan
        ((_, _, value, is_held, _, _),) = self.read_rows(plan)
        return (float(value) if is_held and value is not None else None), bool(is_held)

    def read_rows(self, plan: AggregatePlan) -> list[tuple[Any, ...]]:
        """Each row the statement answers, less its divisor columns. Raises
        DivisionByZeroError where a cell the statement aggregated divided by zero, as the
        engine does, so the two refusals compare."""
        statement = build_aggregate_statement(plan)
        found = self.connection.execute(statement.sql, list(statement.parameters)).fetchall()
        columns = [
            GROUP_COLUMN,
            TIMESTEP_COLUMN,
            ANSWER_COLUMN,
            HELD_COLUMN,
            COUNT_COLUMN,
            NEGATIVE_COLUMN,
        ]
        for position, alias in enumerate(statement.divisor_columns, start=len(columns)):
            if any(bool(row[position]) for row in found):
                divisor = next(held for held in plan.divisors if held.alias == alias)
                raise DivisionByZeroError(divisor.position, divisor.end)
        return [tuple(row[: len(columns)]) for row in found]

    def validate_same_answer(self, text: str) -> None:
        """Raises AssertionError where the statement disagrees with what the engine
        answered for ``text``."""
        expected, expected_is_held = self.read_captured_answer(text)
        found, found_is_held = self.read_statement(text)
        assert found_is_held == expected_is_held, text
        if expected is None:
            assert found is None, text
            return
        assert found is not None, text
        assert found == pytest.approx(expected, rel=TOLERANCE, abs=TOLERANCE, nan_ok=True), text


@pytest.fixture(name="source")
def _source() -> ConformanceSource:
    return ConformanceSource()


@pytest.fixture(name="connection")
def _connection() -> Iterator[duckdb.DuckDBPyConnection]:
    import duckdb

    with duckdb.connect() as connection:
        create_tables(connection)
        yield connection


@pytest.fixture(name="build_plan")
def _build_plan(source: ConformanceSource) -> Callable[[str], AggregatePlan | UnsupportedPart]:
    return lambda text: build_aggregate_plan(parse_derived_value(text), source)


@pytest.fixture(name="validate_same_answer")
def _validate_same_answer(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> Callable[[str], None]:
    return BothPaths(source, connection).validate_same_answer


@pytest.fixture(name="validate_same_answer_under_a_filter")
def _validate_same_answer_under_a_filter(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> Callable[[str], None]:
    return BothPaths(source, connection, "default-filtered", is_filtered=True).validate_same_answer


@pytest.fixture(name="read_captured_answer")
def _read_captured_answer(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> Callable[[str], tuple[float | None, bool]]:
    return BothPaths(source, connection).read_captured_answer


class _NamelessEnergySource(ConformanceSource):
    """A framework that names no weighting for energy, so an energy counts 1 at every
    timestep. A value of its own still carries that weighting, where money carries the
    objective's."""

    @property
    def energy_weighting_name(self) -> str | None:
        return None


@pytest.fixture(name="validate_same_answer_without_an_energy_weighting")
def _validate_same_answer_without_an_energy_weighting(
    connection: duckdb.DuckDBPyConnection,
) -> Callable[[str], None]:
    return BothPaths(
        _NamelessEnergySource(), connection, "no_energy_weighting"
    ).validate_same_answer


class _UnsolvedObjectiveSource(ConformanceSource):
    """A version that holds no objective, which makes every cell of a formula reading one a
    gap."""

    @property
    def objective(self) -> float | None:
        return None


@pytest.fixture(name="validate_same_answer_without_an_objective")
def _validate_same_answer_without_an_objective(
    connection: duckdb.DuckDBPyConnection,
) -> Callable[[str], None]:
    return BothPaths(_UnsolvedObjectiveSource(), connection, "no_objective").validate_same_answer


class _OtherMoneyFramework(PyPSAFramework):
    def __init__(self, money_weighting_name: str | None) -> None:
        self._money_weighting_name = money_weighting_name

    @property
    def money_weighting_name(self) -> str | None:
        return self._money_weighting_name


class _OtherMoneySource(ConformanceSource):
    """A framework that counts money by a weighting it names ``money``, or by none, and
    whose one price is ``Generator.p_max_pu``."""

    def __init__(self, money_weighting_name: str | None) -> None:
        self._framework = _OtherMoneyFramework(money_weighting_name)

    @property
    def framework(self) -> Framework:
        return self._framework

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        facts = super().find_attribute(component_type, attribute)
        if facts is None:
            return None
        return replace(facts, is_money=(component_type, attribute) == ("Generator", "p_max_pu"))

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        if name == "money":
            return np.array([2.0, 5.0, 1.0, 1.0])
        return super().build_snapshot_weighting(name)


@pytest.fixture(name="validate_same_answer_of_other_money", params=["money", None])
def _validate_same_answer_of_other_money(
    request: pytest.FixtureRequest, connection: duckdb.DuckDBPyConnection
) -> Callable[[str], None]:
    variant = "no_money_weighting" if request.param is None else "money_weighting"
    return BothPaths(_OtherMoneySource(request.param), connection, variant).validate_same_answer


class _UnweightedSource(ConformanceSource):
    """Every timestep weighs nothing, which is what a mean divides by."""

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        return np.zeros(TIMESTEPS)


@pytest.fixture(name="validate_same_answer_at_zero_weight")
def _validate_same_answer_at_zero_weight(
    connection: duckdb.DuckDBPyConnection,
) -> Callable[[str], None]:
    return BothPaths(_UnweightedSource(), connection, "zero_weight").validate_same_answer


class _CurtailedLinkSource(ConformanceSource):
    """Links declare the two attributes ``curtailment`` reads besides ``p``, so the
    built-in with no selection reads a generator part and a link part. The link named g0
    shares a generator's name and must read its own numbers. The link named ``line``
    stores no ``p`` series, so each of its cells is a gap."""

    _LINK_FACTS: Final = {
        "Link.p_max_pu": AttributeFacts(AttributeKind.INPUT, True),
        "Link.p_nom_opt": AttributeFacts(AttributeKind.RESULT, False),
    }
    _LINK_CONSTANTS: Final = {
        ("Link", "g0", "p_max_pu"): 0.5,
        ("Link", "g0", "p_nom_opt"): 1.0,
        ("Link", "line", "p_max_pu"): 1.0,
        ("Link", "line", "p_nom_opt"): 11.0,
    }

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        found = self._LINK_FACTS.get(f"{component_type}.{attribute}")
        return found if found is not None else super().find_attribute(component_type, attribute)

    def _find_value(
        self, component_type: str, name: str | None, attribute: str, is_over_time: bool
    ) -> list[float] | float | None:
        found = self._LINK_CONSTANTS.get((component_type, name or "", attribute))
        if found is not None:
            return found
        return super()._find_value(component_type, name, attribute, is_over_time)


@pytest.fixture(name="validate_same_answer_with_curtailed_links")
def _validate_same_answer_with_curtailed_links(
    connection: duckdb.DuckDBPyConnection,
) -> Callable[[str], None]:
    return BothPaths(_CurtailedLinkSource(), connection, "curtailed_links").validate_same_answer


@pytest.fixture(name="read_statement")
def _read_statement(
    source: ConformanceSource, connection: duckdb.DuckDBPyConnection
) -> Callable[[str], tuple[float | None, bool]]:
    return BothPaths(source, connection).read_statement
