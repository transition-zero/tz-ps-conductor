"""A derived value worked out by shape on a source of two timesteps: generators gas and
wind, and a bus north that only wind's ``bus`` names."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import replace

import numpy as np
import numpy.typing as npt
import pytest
from tz_ps_expressions import (
    build_derived_shape,
    calculate_cell_count,
    calculate_derived_value,
    list_built_ins,
    parse_derived_value,
)
from tz_ps_models import BuiltIn, ConstraintCheckError, DivisionByZeroError, Measure, OnceCharge
from tz_ps_models.expressions import (
    AttributeFacts,
    AttributeKind,
    Cells,
    Quantity,
    Selection,
)
from tz_ps_models.framework import Framework
from tz_ps_pypsa import PyPSAFramework

_PYPSA = PyPSAFramework()

_FACTS = {
    "Generator.p": AttributeFacts(AttributeKind.VARIABLE, True),
    "Generator.p_nom": AttributeFacts(AttributeKind.VARIABLE, False, solved_name="p_nom_opt"),
    "Generator.p_nom_opt": AttributeFacts(AttributeKind.RESULT, False),
    "Generator.p_max_pu": AttributeFacts(AttributeKind.INPUT, True),
    "Link.p": AttributeFacts(AttributeKind.VARIABLE, True),
    "Link.p_max_pu": AttributeFacts(AttributeKind.INPUT, True),
    "Link.p_nom_opt": AttributeFacts(AttributeKind.RESULT, False),
    "Generator.bus": AttributeFacts(AttributeKind.INPUT, False, "Bus"),
    "Generator.marginal_cost": AttributeFacts(AttributeKind.INPUT, False),
    "Bus.marginal_price": AttributeFacts(AttributeKind.RESULT, True, is_money=True),
}

_VALUES: dict[tuple[str, str, str], list[float]] = {
    ("Generator", "gas", "p"): [10.0, 30.0],
    ("Generator", "wind", "p"): [0.0, 20.0],
    ("Generator", "gas", "p_nom"): [999.0],
    ("Generator", "gas", "p_nom_opt"): [40.0],
    ("Generator", "wind", "p_nom_opt"): [20.0],
    ("Generator", "gas", "marginal_cost"): [50.0],
    ("Bus", "north", "marginal_price"): [7.0, 9.0],
    ("Generator", "gas", "p_max_pu"): [1.0, 1.0],
    ("Generator", "wind", "p_max_pu"): [0.5, 1.0],
    ("Link", "line", "p"): [2.0, -1.0],
    ("Link", "line", "p_max_pu"): [1.0, 1.0],
    ("Link", "line", "p_nom_opt"): [5.0],
}


class _Source:
    @property
    def framework(self) -> Framework:
        return PyPSAFramework()

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        return _FACTS.get(f"{component_type}.{attribute}")

    def has_network(self) -> bool:
        return True

    def list_matches(self, quantity: Quantity | Selection) -> list[str]:
        if quantity.component_type == "Link":
            return ["line"]
        if quantity.filters:
            return [name for name in quantity.filters[0].values if name in ("gas", "wind")]
        return ["gas", "wind"]

    @property
    def objective(self) -> float | None:
        return 1234.5

    @property
    def energy_weighting_name(self) -> str | None:
        return "generators"

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        return np.ones(2)

    def read_values(
        self,
        component_type: str,
        attribute: str,
        names: Sequence[str | None],
        is_over_time: bool,
    ) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.bool_]]:
        width = 2 if is_over_time else 1
        values = np.full((len(names), width), np.nan)
        is_held = np.zeros((len(names), width), dtype=np.bool_)
        for row, name in enumerate(names):
            found = _VALUES.get((component_type, name or "", attribute))
            if found is not None:
                values[row], is_held[row] = found, True
        return values, is_held

    def read_references(
        self, component_type: str, attribute: str, names: Sequence[str]
    ) -> list[str | None]:
        return ["north" if name == "wind" else None for name in names]

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        """Every measure over time holds 1 and 2 for gas, 3 and 4 for wind; the optimal
        capacity is 0 for gas and 10 for wind."""
        names = ("gas", "wind")
        values = [[1.0, 2.0], [3.0, 4.0]] if measure.is_over_time else [[0.0], [10.0]]
        return Cells(
            np.array(values),
            np.ones((2, len(values[0])), dtype=np.bool_),
            names,
            ("Generator",) * 2,
            has_time=measure.is_over_time,
        )


class _WeightedSource(_Source):
    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        return np.full(2, 3.0)


class _GeneratorsWeightedSource(_Source):
    """The generators weighting is 3 and 1, the objective weighting 1 and 3, and the
    measures are already weighted."""

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        if name == "generators":
            return np.array([3.0, 1.0])
        return np.array([1.0, 3.0]) if name == "objective" else np.ones(2)


class _MoneySource(_GeneratorsWeightedSource):
    """The generators weighting is 3 and 3, the objective weighting 1 and 3, so the two add
    up to 6 and 4 hours. Gas starts at the first timestep and stops at the second, so 0.5
    and 0.25 of its opex fall once, unweighted."""

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        return _ONCE_FACTS.get(f"{component_type}.{attribute}") or super().find_attribute(
            component_type, attribute
        )

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        if name == "generators":
            return np.array([3.0, 3.0])
        return np.array([1.0, 3.0]) if name == "objective" else np.ones(2)

    def read_values(
        self,
        component_type: str,
        attribute: str,
        names: Sequence[str | None],
        is_over_time: bool,
    ) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.bool_]]:
        width = 2 if is_over_time else 1
        values = np.zeros((len(names), width))
        is_held = np.zeros((len(names), width), dtype=np.bool_)
        for row, name in enumerate(names):
            found = _ONCE_VALUES.get((component_type, name or "", attribute))
            if found is not None:
                values[row], is_held[row] = found, True
        if is_held.any():
            return values, is_held
        return super().read_values(component_type, attribute, names, is_over_time)


_ONCE_FACTS = {
    "Generator.start_up": AttributeFacts(AttributeKind.RESULT, True),
    "Generator.shut_down": AttributeFacts(AttributeKind.RESULT, True),
    "Generator.start_up_cost": AttributeFacts(AttributeKind.INPUT, False),
    "Generator.shut_down_cost": AttributeFacts(AttributeKind.INPUT, False),
}

_ONCE_VALUES: dict[tuple[str, str, str], list[float]] = {
    ("Generator", "gas", "start_up"): [1.0, 0.0],
    ("Generator", "gas", "shut_down"): [0.0, 1.0],
    ("Generator", "gas", "start_up_cost"): [0.5],
    ("Generator", "gas", "shut_down_cost"): [0.25],
}


class _ZeroGeneratorsWeightedSource(_Source):
    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        return np.zeros(2) if name == "generators" else np.ones(2)


class _NoGasSupplySource(_Source):
    """Gas supplies nothing; every other measure over time is as ``_Source`` holds it."""

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        cells = super().read_measure(measure, selection)
        if measure.name != "supply":
            return cells
        values = cells.values.copy()
        values[0] = 0.0
        return replace(cells, values=values)


class _OtherEnergyWeightingSource(_GeneratorsWeightedSource):
    """A framework that counts energy by a weighting it names ``energy``, 2 and 5."""

    @property
    def energy_weighting_name(self) -> str | None:
        return "energy"

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        if name == "energy":
            return np.array([2.0, 5.0])
        return super().build_snapshot_weighting(name)


class _NoEnergyWeightingSource(_GeneratorsWeightedSource):
    @property
    def energy_weighting_name(self) -> str | None:
        return None


class _NoLinkSource(_Source):
    def list_matches(self, quantity: Quantity | Selection) -> list[str]:
        return [] if quantity.component_type == "Link" else super().list_matches(quantity)


class _LinkNamedGasSource(_Source):
    """A link named gas, beside the generator named gas, with an optimal capacity of 5."""

    def list_matches(self, quantity: Quantity | Selection) -> list[str]:
        return ["gas"] if quantity.component_type == "Link" else super().list_matches(quantity)

    def read_values(
        self,
        component_type: str,
        attribute: str,
        names: Sequence[str | None],
        is_over_time: bool,
    ) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.bool_]]:
        if component_type == "Link":
            names = ["line" if name == "gas" else name for name in names]
        return super().read_values(component_type, attribute, names, is_over_time)


class _OwnBuiltInFramework(PyPSAFramework):
    """PyPSA with one built-in of its own, declared for generators unless told others."""

    def __init__(self, formula: str, types: frozenset[str] = frozenset({"Generator"})) -> None:
        self._formula = formula
        self._types = types

    @property
    def built_ins(self) -> tuple[BuiltIn, ...]:
        return (
            BuiltIn(
                name="own",
                description="A built-in of the test's own.",
                unit="MW",
                formula=self._formula,
                component_types=self._types,
            ),
        )


def _calculate(
    text: str, source: _Source | None = None, framework: Framework = _PYPSA
) -> tuple[tuple[str, ...] | None, list[list[float | None]]]:
    cells = calculate_derived_value(parse_derived_value(text), source or _Source(), framework)
    rows = [
        [float(value) if held else None for value, held in zip(values, is_held, strict=True)]
        for values, is_held in zip(cells.values.tolist(), cells.is_held.tolist(), strict=True)
    ]
    return cells.components, rows


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("sum(Generator.p)", (None, [[60.0]])),
        ("sum(Generator.p, over=components)", (None, [[10.0, 50.0]])),
        ("mean(Generator.p, over=time)", (("gas", "wind"), [[20.0], [10.0]])),
        ("count(Generator.p, over=time)", (("gas", "wind"), [[2.0], [2.0]])),
        ("max(Generator.p)", (None, [[30.0]])),
        ("min(Generator.p, over=time)", (("gas", "wind"), [[10.0], [0.0]])),
        ("abs(-Generator.p_nom)", (("gas", "wind"), [[40.0], [20.0]])),
    ],
)
def test_a_function_collapses_what_over_names(
    text: str, expected: tuple[tuple[str, ...] | None, list[list[float | None]]]
) -> None:
    # Act
    found = _calculate(text)

    # Assert
    assert found == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("sum(Generator.p, over=components)", (None, [[10.0, 50.0]])),
        ("count(Generator.p, over=components)", (None, [[2.0, 2.0]])),
        ("sum(Generator.p, over=time)", (("gas", "wind"), [[120.0], [60.0]])),
        ("sum(Generator.p)", (None, [[180.0]])),
    ],
)
def test_a_weighting_applies_only_where_time_collapses(
    text: str, expected: tuple[tuple[str, ...] | None, list[list[float | None]]]
) -> None:
    # Act
    found = _calculate(text, _WeightedSource())

    # Assert
    assert found == expected


def test_a_variable_reads_its_solved_value() -> None:
    # Act
    found = _calculate("Generator.p_nom")

    # Assert
    assert found == (("gas", "wind"), [[40.0], [20.0]])


def test_two_sides_align_by_name_and_broadcast_time() -> None:
    # Act
    found = _calculate('Generator["gas", "wind"].p * Generator[name in ("gas")].marginal_cost')

    # Assert
    assert found == (("gas",), [[500.0, 1500.0]])


def test_a_component_with_no_value_is_a_gap_that_a_sum_leaves_out() -> None:
    # Act
    found = _calculate("Generator.marginal_cost + sum(Generator.marginal_cost)")

    # Assert
    assert found == (("gas", "wind"), [[100.0], [None]])


def test_a_division_by_a_held_zero_is_refused_at_the_operator() -> None:
    # Act
    with pytest.raises(DivisionByZeroError) as refused:
        _calculate("Generator.p_nom / Generator.p")

    # Assert
    assert refused.value.position == len("Generator.p_nom ")


def test_where_does_not_refuse_a_division_by_zero_in_a_cell_it_leaves_out() -> None:
    # Act
    found = _calculate("where(Generator.p > 0, Generator.p_nom_opt / Generator.p, 0)")

    # Assert
    assert found == (("gas", "wind"), [[4.0, 40.0 / 30.0], [0.0, 1.0]])


def test_where_refuses_a_division_by_zero_in_a_cell_it_takes() -> None:
    # Act
    with pytest.raises(DivisionByZeroError) as refused:
        _calculate("where(Generator.p >= 0, Generator.p_nom_opt / Generator.p, 0)")

    # Assert
    assert refused.value.position == len("where(Generator.p >= 0, Generator.p_nom_opt ")


def test_a_division_by_zero_in_the_other_value_is_refused_only_where_it_is_taken() -> None:
    # Act
    found = _calculate("where(Generator.p == 0, 0, Generator.p_nom_opt / Generator.p)")
    with pytest.raises(DivisionByZeroError):
        _calculate("where(Generator.p > 100, 0, Generator.p_nom_opt / Generator.p)")

    # Assert
    assert found == (("gas", "wind"), [[4.0, 40.0 / 30.0], [0.0, 1.0]])


def test_a_where_inside_a_where_takes_only_the_cells_both_conditions_take() -> None:
    # Act
    found = _calculate(
        "where(Generator.p > 0,"
        " where(total_timestep_weight() > 1, Generator.p_nom_opt / Generator.p, 0), 0)"
    )

    # Assert
    assert found == (("gas", "wind"), [[4.0, 40.0 / 30.0], [0.0, 1.0]])


def test_a_sum_inside_where_takes_every_cell_it_adds() -> None:
    # Act
    with pytest.raises(DivisionByZeroError):
        _calculate("where(Generator.p > 0, sum(Generator.p_nom_opt / Generator.p), 0)")


def test_a_division_by_a_cell_that_holds_no_value_is_a_gap() -> None:
    # Act
    found = _calculate("Generator.p_nom / Generator.marginal_cost")

    # Assert
    assert found == (("gas", "wind"), [[0.8], [None]])


def test_curtailment_of_no_selection_reads_each_type_that_holds_its_attributes() -> None:
    # Act
    found = _calculate("curtailment()")

    # Assert
    assert found == (("gas", "wind", "line"), [[30.0, 10.0], [10.0, 0.0], [3.0, 6.0]])


def test_a_mean_of_no_value_is_a_gap() -> None:
    # Act
    found = _calculate("mean(Generator.marginal_cost, over=time) + 0 * Generator.p_nom")

    # Assert
    assert found == (("gas", "wind"), [[50.0], [None]])


@pytest.mark.parametrize("function", ["min", "max"])
def test_an_extreme_over_a_selection_that_matches_nothing_is_a_gap(function: str) -> None:
    # Act
    found = _calculate(f'{function}(Generator[carrier="coal"].p_nom)')

    # Assert
    assert found == (None, [[None]])


def test_a_step_reads_the_referenced_component_s_value() -> None:
    # Act
    found = _calculate("Generator.bus.marginal_price")

    # Assert
    assert found == (("gas", "wind"), [[None, None], [7.0, 9.0]])


def test_one_name_drops_the_component_dimension_and_a_missing_one_is_a_gap() -> None:
    # Act
    held = _calculate('Generator["gas"].p')
    missing = _calculate('Generator["coal"].p_nom')

    # Assert
    assert (held, missing) == ((None, [[10.0, 30.0]]), (None, [[None]]))


def test_a_measure_is_read_by_component_and_time() -> None:
    # Act
    found = _calculate("sum(supply(Generator), over=time)")

    # Assert
    assert found == (("gas", "wind"), [[3.0], [7.0]])


def test_a_capacity_factor_over_a_capacity_of_zero_is_a_gap() -> None:
    # Act
    found = _calculate("capacity_factor(Generator)")

    # Assert
    assert found == (("gas", "wind"), [[None], [0.35]])


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("count(Generator.p > 5)", (None, [[3.0]])),
        ("count(Generator.p > 5, over=time)", (("gas", "wind"), [[2.0], [1.0]])),
        ("mean(Generator.p > 5, over=time)", (("gas", "wind"), [[1.0], [0.5]])),
        ("count(Generator.p > 5 and not Generator.p >= 30)", (None, [[2.0]])),
        ("count(Generator.p < 5 or Generator.p > 25)", (None, [[2.0]])),
        ("count(Generator.p == 0)", (None, [[1.0]])),
        ("count(Generator.p != 0)", (None, [[3.0]])),
        ("count(Generator.p <= 10, over=components)", (None, [[2.0, 0.0]])),
        ("count(Generator.p >= Generator.p_nom)", (None, [[1.0]])),
    ],
)
def test_a_condition_counts_the_cells_it_holds_for(
    text: str, expected: tuple[tuple[str, ...] | None, list[list[float | None]]]
) -> None:
    # Act
    found = _calculate(text)

    # Assert
    assert found == expected


def test_a_condition_on_a_gap_is_a_gap_that_a_count_leaves_out() -> None:
    # Act
    found = _calculate("count(Generator.marginal_cost > 0, over=time)")

    # Assert
    assert found == (("gas", "wind"), [[1.0], [0.0]])


def test_one_branch_where_leaves_out_the_cells_its_condition_does_not_hold_for() -> None:
    # Act
    kept = _calculate("where(Generator.p > 15, Generator.p)")
    summed = _calculate("sum(where(Generator.p > 15, Generator.p))")
    averaged = _calculate("mean(where(Generator.p > 15, Generator.p), over=time)")

    # Assert
    assert kept == (("gas", "wind"), [[None, 30.0], [None, 20.0]])
    assert summed == (None, [[50.0]])
    assert averaged == (("gas", "wind"), [[30.0], [20.0]])


def test_a_one_branch_mean_over_no_matching_cell_is_a_gap() -> None:
    # Act
    found = _calculate("mean(where(Generator.p > 100, Generator.p))")

    # Assert
    assert found == (None, [[None]])


def test_two_branch_where_takes_the_other_value_where_its_condition_does_not_hold() -> None:
    # Act
    found = _calculate("where(Generator.p > 15, Generator.p, -Generator.p_nom)")

    # Assert
    assert found == (("gas", "wind"), [[-40.0, 30.0], [-20.0, 20.0]])


def test_the_run_level_functions_read_the_objective_and_the_total_timestep_weight() -> None:
    # Act
    found = _calculate("objective() / total_timestep_weight()")

    # Assert
    assert found == (None, [[617.25]])


def test_where_s_two_values_align_by_name_with_each_other() -> None:
    # Act
    found = _calculate(
        'where(total_timestep_weight() > 1, Generator["gas", "wind"].p,'
        " Generator[name in (wind)].p_nom)"
    )

    # Assert
    assert found == (("wind",), [[0.0, 20.0]])


def test_a_capacity_factor_divides_by_the_hours_of_the_generators_weighting() -> None:
    # Act
    found = _calculate("capacity_factor(Generator)", _GeneratorsWeightedSource())

    # Assert
    assert found == (("gas", "wind"), [[None], [0.175]])


def test_a_capacity_factor_over_a_generators_weighting_of_zero_is_a_gap() -> None:
    # Act
    found = _calculate("capacity_factor(Generator)", _ZeroGeneratorsWeightedSource())

    # Assert
    assert found == (("gas", "wind"), [[None], [None]])


def test_a_market_value_over_a_supply_of_zero_is_a_gap() -> None:
    # Act
    found = _calculate("market_value(Generator)", _NoGasSupplySource())

    # Assert
    assert found == (("gas", "wind"), [[None], [1.0]])


def test_the_total_timestep_weight_sums_the_generators_weighting() -> None:
    # Act
    found = _calculate("total_timestep_weight()", _GeneratorsWeightedSource())

    # Assert
    assert found == (None, [[4.0]])


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("total_timestep_weight()", (None, [[7.0]])),
        ("capacity_factor(Generator)", (("gas", "wind"), [[None], [0.1]])),
        (
            "curtailment()",
            (("gas", "wind", "line"), [[60.0, 50.0], [20.0, 0.0], [6.0, 30.0]]),
        ),
        ("sum(Generator.p, over=time)", (("gas", "wind"), [[170.0], [100.0]])),
        ("count(supply(Generator), over=time)", (("gas", "wind"), [[7.0], [7.0]])),
    ],
)
def test_energy_counts_the_weighting_the_framework_names_for_it(
    text: str, expected: tuple[tuple[str, ...] | None, list[list[float | None]]]
) -> None:
    # Act
    found = _calculate(text, _OtherEnergyWeightingSource())

    # Assert
    assert found == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("total_timestep_weight()", (None, [[2.0]])),
        ("capacity_factor(Generator)", (("gas", "wind"), [[None], [0.35]])),
        ("curtailment()", (("gas", "wind", "line"), [[30.0, 10.0], [10.0, 0.0], [3.0, 6.0]])),
        ("sum(Generator.p, over=time)", (("gas", "wind"), [[40.0], [20.0]])),
        ("count(supply(Generator), over=time)", (("gas", "wind"), [[2.0], [2.0]])),
    ],
)
def test_energy_counts_each_timestep_1_where_the_framework_names_no_weighting_for_it(
    text: str, expected: tuple[tuple[str, ...] | None, list[list[float | None]]]
) -> None:
    # Act
    found = _calculate(text, _NoEnergyWeightingSource())

    # Assert
    assert found == expected


def test_curtailment_counts_each_snapshot_by_the_generators_weighting() -> None:
    # Act
    found = _calculate("curtailment()", _GeneratorsWeightedSource())

    # Assert
    assert found == (("gas", "wind", "line"), [[90.0, 10.0], [30.0, 0.0], [9.0, 6.0]])


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("sum(supply(Generator), over=time)", (("gas", "wind"), [[3.0], [7.0]])),
        ("mean(supply(Generator), over=time)", (("gas", "wind"), [[0.75], [1.75]])),
        ("count(supply(Generator), over=time)", (("gas", "wind"), [[4.0], [4.0]])),
        ("sum(curtailment(Generator), over=time)", (("gas", "wind"), [[100.0], [30.0]])),
    ],
)
def test_a_function_over_time_of_an_energy_does_not_weight_it_again(
    text: str, expected: tuple[tuple[str, ...] | None, list[list[float | None]]]
) -> None:
    # Act
    found = _calculate(text, _GeneratorsWeightedSource())

    # Assert
    assert found == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("sum(Generator.p, over=time)", (("gas", "wind"), [[60.0], [20.0]])),
        ("mean(Generator.p, over=time)", (("gas", "wind"), [[15.0], [5.0]])),
        ("count(Generator.p, over=time)", (("gas", "wind"), [[4.0], [4.0]])),
        ("sum(Generator.p / Generator.p_max_pu, over=time)", (("gas", "wind"), [[60.0], [20.0]])),
        ("max(Generator.p, over=time)", (("gas", "wind"), [[30.0], [20.0]])),
        ("min(Generator.p, over=time)", (("gas", "wind"), [[10.0], [0.0]])),
    ],
)
def test_a_function_over_time_of_a_power_counts_the_generators_weighting(
    text: str, expected: tuple[tuple[str, ...] | None, list[list[float | None]]]
) -> None:
    # Act
    found = _calculate(text, _GeneratorsWeightedSource())

    # Assert
    assert found == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("count(Generator.p > 5, over=time)", (("gas", "wind"), [[4.0], [1.0]])),
        ("mean(Generator.p > 5, over=time)", (("gas", "wind"), [[1.0], [0.25]])),
    ],
)
def test_a_condition_over_time_counts_the_hours_it_holds_for(
    text: str, expected: tuple[tuple[str, ...] | None, list[list[float | None]]]
) -> None:
    # Act
    found = _calculate(text, _GeneratorsWeightedSource())

    # Assert
    assert found == expected


def test_where_keeps_the_hours_of_the_value_it_chooses() -> None:
    # Act
    found = _calculate(
        "sum(where(Generator.p > 15, supply(Generator)), over=time)", _GeneratorsWeightedSource()
    )

    # Assert
    assert found == (("gas", "wind"), [[2.0], [4.0]])


def test_where_keeps_the_weighting_of_the_value_it_chooses() -> None:
    # Act
    found = _calculate(
        "mean(where(Generator.p > 5, Generator.p), over=time)", _GeneratorsWeightedSource()
    )

    # Assert
    assert found == (("gas", "wind"), [[15.0], [20.0]])


def test_where_over_values_with_no_time_counts_the_hours_its_condition_holds_for() -> None:
    # Act
    found = _calculate("sum(where(Generator.p > 5, 1), over=time)", _GeneratorsWeightedSource())

    # Assert
    assert found == (("gas", "wind"), [[4.0], [1.0]])


def test_a_where_row_s_total_counts_the_hours_its_condition_holds_for() -> None:
    # Arrange
    cells = calculate_derived_value(
        parse_derived_value('where(Generator["gas"].p > 5, Generator["gas"].p_nom_opt)'),
        _GeneratorsWeightedSource(),
        _PYPSA,
    )

    # Act
    found = cells.calculate_totals()

    # Assert
    assert found == [160.0]


def test_where_over_values_with_no_time_counts_the_condition_s_weighting() -> None:
    # Act
    chosen = _calculate(
        "mean(where(Generator.bus.marginal_price > 8, 1, 0), over=time)",
        _GeneratorsWeightedSource(),
    )
    condition = _calculate(
        "mean(Generator.bus.marginal_price > 8, over=time)", _GeneratorsWeightedSource()
    )

    # Assert
    assert chosen == condition == (("gas", "wind"), [[None], [0.75]])


def test_a_product_of_an_energy_and_a_power_is_weighted_once() -> None:
    # Act
    found = _calculate(
        "sum(supply(Generator) * Generator.p, over=time)", _GeneratorsWeightedSource()
    )

    # Assert
    assert found == (("gas", "wind"), [[70.0], [80.0]])


def test_a_mean_bus_price_over_time_counts_the_objective_weighting() -> None:
    # Act
    found = _calculate('mean(Generator["wind"].bus.marginal_price)', _GeneratorsWeightedSource())

    # Assert
    assert found == (None, [[8.5]])


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("mean(revenue(Generator), over=time)", (("gas", "wind"), [[0.75], [1.75]])),
        ("count(revenue(Generator), over=time)", (("gas", "wind"), [[4.0], [4.0]])),
        ("count(opex(Generator), over=time)", (("gas", "wind"), [[4.0], [4.0]])),
        ("mean(supply(Generator), over=time)", (("gas", "wind"), [[0.5], [7 / 6]])),
        ("count(supply(Generator), over=time)", (("gas", "wind"), [[6.0], [6.0]])),
    ],
)
def test_a_function_over_time_of_money_counts_the_objective_weighting(
    text: str, expected: tuple[tuple[str, ...] | None, list[list[float | None]]]
) -> None:
    # Act
    found = _calculate(text, _MoneySource())

    # Assert
    assert found == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        # gas: (2.25 weighted / 4 hours) + (0.75 once / 2 timesteps)
        ("mean(opex(Generator), over=time)", (("gas", "wind"), [[0.9375], [1.75]])),
        ("mean(2 * opex(Generator), over=time)", (("gas", "wind"), [[1.875], [3.5]])),
        ("mean(-opex(Generator), over=time)", (("gas", "wind"), [[-0.9375], [-1.75]])),
        (
            "mean(opex(Generator) - revenue(Generator), over=time)",
            (("gas", "wind"), [[0.1875], [0.0]]),
        ),
        (
            "mean(revenue(Generator) - opex(Generator), over=time)",
            (("gas", "wind"), [[-0.1875], [0.0]]),
        ),
        (
            "mean(opex(Generator) * Generator[carrier=gas].p_max_pu, over=time)",
            (("gas",), [[0.9375]]),
        ),
        (
            "mean(revenue(Generator) + opex(Generator), over=time)",
            (("gas", "wind"), [[1.6875], [3.5]]),
        ),
        ("mean(opex(Generator) / 2, over=time)", (("gas", "wind"), [[0.46875], [0.875]])),
        ("mean(abs(-opex(Generator)), over=time)", (("gas", "wind"), [[0.9375], [1.75]])),
        ("mean(sum(opex(Generator), over=components))", (None, [[2.6875]])),
        ("mean(mean(opex(Generator), over=components))", (None, [[1.34375]])),
        ("sum(opex(Generator), over=time)", (("gas", "wind"), [[3.0], [7.0]])),
        (
            "mean(where(Generator.p >= 0, opex(Generator)), over=time)",
            (("gas", "wind"), [[0.9375], [1.75]]),
        ),
    ],
)
def test_a_mean_over_time_of_opex_divides_a_start_up_or_shut_down_by_the_timesteps(
    text: str, expected: tuple[tuple[str, ...] | None, list[list[float | None]]]
) -> None:
    # Act
    found = _calculate(text, _MoneySource())

    # Assert
    assert found == expected


class _TollFramework(PyPSAFramework):
    def __init__(self, money_weighting_name: str | None) -> None:
        self._money_weighting_name = money_weighting_name

    @property
    def money_weighting_name(self) -> str | None:
        return self._money_weighting_name

    @property
    def measures(self) -> tuple[Measure, ...]:
        supply = Measure(name="supply", description="", unit="MWh", is_over_time=True)
        toll = Measure(
            name="toll",
            description="",
            unit="credits",
            is_over_time=True,
            is_money=True,
            once_charges=(OnceCharge("switch_on", "switch_fee"),),
        )
        return (supply, toll)


_TOLL_FACTS = {
    "Generator.tariff": AttributeFacts(AttributeKind.RESULT, True, is_money=True),
    "Generator.size": AttributeFacts(AttributeKind.VARIABLE, False, solved_name="chosen_size"),
    "Generator.chosen_size": AttributeFacts(AttributeKind.RESULT, False),
    "Generator.switch_on": AttributeFacts(AttributeKind.VARIABLE, True, solved_name="switched_on"),
    "Generator.switched_on": AttributeFacts(AttributeKind.RESULT, True),
    "Generator.switch_fee": AttributeFacts(AttributeKind.VARIABLE, False, solved_name="chosen_fee"),
    "Generator.chosen_fee": AttributeFacts(AttributeKind.RESULT, False),
}

_TOLL_VALUES: dict[tuple[str, str], list[float]] = {
    ("gas", "tariff"): [2.0, 6.0],
    ("gas", "size"): [999.0],
    ("gas", "chosen_size"): [40.0],
    ("gas", "switch_on"): [0.0, 0.0],
    ("gas", "switched_on"): [1.0, 0.0],
    ("gas", "switch_fee"): [999.0],
    ("gas", "chosen_fee"): [0.5],
}


class _TollSource(_Source):
    """The ``energy`` weighting is 3 and 3, the ``money`` weighting 1 and 3."""

    def __init__(self, money_weighting_name: str | None = "money") -> None:
        self._money_weighting_name = money_weighting_name

    @property
    def framework(self) -> Framework:
        return _TollFramework(self._money_weighting_name)

    @property
    def energy_weighting_name(self) -> str | None:
        return "energy"

    def build_snapshot_weighting(self, name: str | None) -> npt.NDArray[np.float64]:
        if name == "energy":
            return np.array([3.0, 3.0])
        return np.array([1.0, 3.0]) if name == "money" else np.ones(2)

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        return _TOLL_FACTS.get(f"{component_type}.{attribute}")

    def read_values(
        self,
        component_type: str,
        attribute: str,
        names: Sequence[str | None],
        is_over_time: bool,
    ) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.bool_]]:
        values = np.zeros((len(names), 2 if is_over_time else 1))
        is_held = np.zeros(values.shape, dtype=np.bool_)
        for row, name in enumerate(names):
            found = _TOLL_VALUES.get((name or "", attribute))
            if found is not None:
                values[row], is_held[row] = found, True
        return values, is_held


@pytest.mark.parametrize(
    ("text", "by_money_weighting", "by_snapshot"),
    [
        ("mean(Generator.tariff, over=time)", [[5.0], [None]], [[4.0], [None]]),
        (
            "mean(Generator.tariff * supply(Generator), over=time)",
            [[3.5], [None]],
            [[7.0], [None]],
        ),
        (
            "mean(supply(Generator) * Generator.tariff, over=time)",
            [[3.5], [None]],
            [[7.0], [None]],
        ),
        # gas: (2.5 weighted / the weighting's total) + (0.5 once / 2 timesteps)
        ("mean(toll(Generator), over=time)", [[0.875], [1.75]], [[1.5], [3.5]]),
    ],
)
def test_a_mean_of_money_reads_what_the_framework_of_the_source_declares(
    text: str, by_money_weighting: list[list[float | None]], by_snapshot: list[list[float | None]]
) -> None:
    # Arrange
    framework = _TollFramework("money")

    # Act
    named = _calculate(text, _TollSource("money"), framework)
    nameless = _calculate(text, _TollSource(None), framework)

    # Assert
    assert named == (("gas", "wind"), by_money_weighting)
    assert nameless == (("gas", "wind"), by_snapshot)


def test_a_mean_counts_two_more_grids_for_each_once_charge() -> None:
    # Act
    count = calculate_cell_count(
        parse_derived_value("mean(toll(Generator))"),
        _TollSource(),
        timestep_count=2,
        component_counts={"Generator": 2},
    )

    # Assert
    assert count == 12


def test_a_variable_reads_the_solved_value_its_facts_name() -> None:
    # Act
    found = _calculate("Generator.size", _TollSource(), _TollFramework("money"))

    # Assert
    assert found == (("gas", "wind"), [[40.0], [None]])


class _CountingMoneySource(_MoneySource):
    def __init__(self) -> None:
        self.read: list[str] = []

    def read_values(
        self,
        component_type: str,
        attribute: str,
        names: Sequence[str | None],
        is_over_time: bool,
    ) -> tuple[npt.NDArray[np.float64], npt.NDArray[np.bool_]]:
        self.read.append(attribute)
        return super().read_values(component_type, attribute, names, is_over_time)


@pytest.mark.parametrize(
    "text",
    [
        "opex(Generator)",
        "sum(opex(Generator))",
        "count(opex(Generator), over=time)",
        "mean(opex(Generator), over=components)",
    ],
)
def test_opex_reads_no_start_up_or_shut_down_outside_a_mean_over_time(text: str) -> None:
    # Arrange
    source = _CountingMoneySource()

    # Act
    _calculate(text, source)

    # Assert
    assert source.read == []


def test_a_mean_over_time_of_opex_reads_each_start_up_and_shut_down() -> None:
    # Arrange
    source = _CountingMoneySource()

    # Act
    _calculate("mean(sum(opex(Generator), over=components))", source)

    # Assert
    assert source.read == ["start_up", "start_up_cost", "shut_down", "shut_down_cost"]


def test_a_product_with_a_bus_price_keeps_the_price_s_weighting() -> None:
    # Act
    found = _calculate(
        'sum(Generator["wind"].p * Generator["wind"].bus.marginal_price)',
        _GeneratorsWeightedSource(),
    )

    # Assert
    assert found == (None, [[540.0]])


@pytest.mark.parametrize(
    ("text", "totals"),
    [
        ("Generator.p", [60.0, 20.0]),
        ("supply(Generator)", [3.0, 7.0]),
        ("Generator.p_nom_opt", [40.0, 20.0]),
        ('Generator["wind"].bus.marginal_price', [34.0]),
    ],
)
def test_a_row_s_total_adds_it_up_over_time_as_a_sum_does(
    text: str, totals: list[float | None]
) -> None:
    # Arrange
    cells = calculate_derived_value(parse_derived_value(text), _GeneratorsWeightedSource(), _PYPSA)

    # Act
    found = cells.calculate_totals()

    # Assert
    assert found == totals


def test_a_row_holding_no_cell_has_no_total() -> None:
    # Arrange
    cells = calculate_derived_value(
        parse_derived_value("Generator.bus.marginal_price"), _Source(), _PYPSA
    )

    # Act
    found = cells.calculate_totals()

    # Assert
    assert found == [None, 16.0]


def test_a_division_by_zero_inside_a_built_in_s_formula_is_marked_on_the_call() -> None:
    # Arrange
    framework = _OwnBuiltInFramework("{components}.p_nom_opt / {components}.p")
    text = "2 * own(Generator)"

    # Act
    with pytest.raises(DivisionByZeroError) as raised:
        calculate_derived_value(parse_derived_value(text), _Source(), framework)

    # Assert
    assert (raised.value.position, raised.value.end) == (4, len(text))


def test_curtailment_of_no_selection_skips_a_type_the_network_holds_none_of() -> None:
    # Act
    found = _calculate("curtailment()", _NoLinkSource())

    # Assert
    assert found == (("gas", "wind"), [[30.0, 10.0], [10.0, 0.0]])


def test_curtailment_of_a_selection_that_matches_nothing_has_no_row() -> None:
    # Act
    found = _calculate('curtailment(Generator["coal", "oil"])')

    # Assert
    assert found == ((), [])


def test_a_built_in_s_formula_over_two_sides_that_share_no_component_is_refused() -> None:
    # Arrange
    framework = _OwnBuiltInFramework("{components}.p_nom_opt - Link.p_nom_opt")

    # Act
    with pytest.raises(ConstraintCheckError) as raised:
        calculate_derived_value(parse_derived_value("own()"), _Source(), framework)

    # Assert
    assert raised.value.message.startswith("The two sides share no component.")


def test_a_mean_over_time_of_a_built_in_over_two_types_keeps_each_row_s_once_costs() -> None:
    # Arrange
    framework = _OwnBuiltInFramework("opex({components})", frozenset({"Generator", "Link"}))

    # Act
    _, rows = _calculate("mean(own(), over=time)", _MoneySource(), framework)

    # Assert
    assert rows[0] == [0.9375]


@pytest.mark.parametrize("text", ["own() + own()", "where(own() > 0, own() + own(), 0)"])
def test_rows_of_two_types_with_one_name_stay_apart(text: str) -> None:
    # Arrange
    framework = _OwnBuiltInFramework("{components}.p_nom_opt", frozenset({"Generator", "Link"}))

    # Act
    found = _calculate(text, _LinkNamedGasSource(), framework)

    # Assert
    assert found == (("gas", "wind", "gas"), [[80.0], [40.0], [10.0]])


def test_two_types_written_apart_pair_their_rows_by_name() -> None:
    # Act
    found = _calculate("Generator.p_nom_opt - Link.p_nom_opt", _LinkNamedGasSource())

    # Assert
    assert found == (("gas",), [[35.0]])


def test_a_where_takes_a_row_by_its_type_and_name() -> None:
    # Arrange
    framework = _OwnBuiltInFramework("{components}.p_nom_opt", frozenset({"Generator", "Link"}))

    # Act
    found = _calculate("where(own() < 10, 1 / (own() - 40), 0)", _LinkNamedGasSource(), framework)

    # Assert
    assert found == (("gas", "wind", "gas"), [[0.0], [0.0], [1 / (5.0 - 40.0)]])


def test_a_built_in_whose_formula_does_not_read_its_selection_is_refused_and_not_served() -> None:
    # Arrange
    framework = _OwnBuiltInFramework("optimal_capacity(Generator)")

    # Act
    with pytest.raises(ConstraintCheckError) as raised:
        _calculate('own(Generator["wind"])', _Source(), framework)

    # Assert
    assert raised.value.message == "`own` can't be used in a derived value yet."
    assert "own" not in [held.name for held in list_built_ins(framework)]


def test_a_built_in_of_one_named_component_has_no_component_dimension() -> None:
    # Arrange
    framework = _OwnBuiltInFramework('{components}[carrier="gas"].p_nom_opt')

    # Act
    found = _calculate('own(Generator["gas"])', _Source(), framework)

    # Assert
    assert found == (None, [[40.0]])


def test_the_check_of_a_built_in_of_one_named_component_has_no_component_dimension() -> None:
    # Arrange
    framework = _OwnBuiltInFramework('{components}[carrier="gas"].p_nom_opt')

    # Act
    shape = build_derived_shape(parse_derived_value('own(Generator["gas"])'), _Source(), framework)

    # Assert
    assert not shape.has_components
