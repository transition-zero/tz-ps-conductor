from __future__ import annotations

from typing import ClassVar

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_expressions import (
    ConstraintCheckError,
    build_derived_shape,
    list_built_ins,
    list_derived_form_problems,
    parse_derived_value,
)
from tz_ps_models import BuiltIn, Framework
from tz_ps_models.expressions import ExpressionProblem, Quantity, Reference
from tz_ps_pypsa import PyPSAFramework
from tz_ps_pypsa.network_lookup import NetworkLookup


def _describe(framework: Framework) -> list[tuple[str, str, bool]]:
    return [
        (built_in.name, built_in.unit, built_in.is_over_time)
        for built_in in list_built_ins(framework)
    ]


def test_each_built_in_pypsa_has_checks_against_its_declarations() -> None:
    # Act
    described = _describe(PyPSAFramework())

    # Assert
    assert described == [
        ("capacity_factor", "p.u.", False),
        ("curtailment", "MWh", True),
        ("market_value", "currency/MWh", False),
    ]


def test_calliope_has_the_generic_capacity_factor_in_per_unit_and_no_market_value() -> None:
    # Act
    described = _describe(CalliopeFramework())

    # Assert
    assert described == [("capacity_factor", "p.u.", False)]


def test_pypsa_s_curtailment_is_declared_for_each_type_that_holds_what_it_reads() -> None:
    # Arrange
    framework = PyPSAFramework()
    holding = {
        component_type
        for component_type in ("Generator", "Link", "Store")
        if {"p_max_pu", "p_nom_opt", "p"}
        <= {held.name for held in framework.list_parameter_types(component_type)}
    }

    # Act
    curtailment = framework.find_built_in("curtailment")

    # Assert
    assert curtailment is not None
    assert curtailment.component_types == frozenset(holding)


@pytest.mark.parametrize(
    ("framework", "representative"),
    [(PyPSAFramework(), "Generator"), (CalliopeFramework(), "TechNode")],
)
def test_each_built_in_a_framework_has_passes_the_check_with_and_without_a_selection(
    framework: Framework, representative: str
) -> None:
    # Arrange
    lookup = framework.find_value_lookup(None)
    assert lookup is not None
    types = {held.name: held.component_types for held in list_built_ins(framework)} | {
        held.name: held.component_types for held in framework.built_ins
    }
    calls = [
        f"{name}({component_type})"
        for name, declared in types.items()
        for component_type in ("", *sorted(declared or {representative}))
    ]

    # Act
    refused = [
        (call, problem.message)
        for call in calls
        for problem in list_derived_form_problems(parse_derived_value(call), lookup, framework)
    ]

    # Assert
    assert calls
    assert refused == []


class _TotalSupplyFramework(PyPSAFramework):
    """PyPSA with a built-in whose formula sums away the component dimension."""

    @property
    def built_ins(self) -> tuple[BuiltIn, ...]:
        return (
            BuiltIn(
                name="total_supply",
                description="The supply of every component of a type, summed.",
                unit="MWh",
                formula="sum(supply({components}))",
                component_types=frozenset({"Generator", "Link"}),
            ),
        )


def test_a_built_in_whose_formula_keeps_no_component_is_refused_and_not_served() -> None:
    # Arrange
    framework = _TotalSupplyFramework()
    lookup = framework.find_value_lookup(None)
    assert lookup is not None

    # Act
    with pytest.raises(ConstraintCheckError) as raised:
        build_derived_shape(parse_derived_value("total_supply()"), lookup, framework)
    served = [built_in.name for built_in in list_built_ins(framework)]

    # Assert
    assert raised.value.message == "`total_supply` can't be used in a derived value yet."
    assert "total_supply" not in served


class _EnergyOfEnergyFramework(PyPSAFramework):
    """PyPSA with an ``is_energy`` built-in whose formula is already an energy."""

    @property
    def built_ins(self) -> tuple[BuiltIn, ...]:
        return (
            BuiltIn(
                name="doubled_supply",
                description="Twice each component's supply.",
                unit="MWh",
                formula="2 * supply({components})",
                component_types=frozenset({"Generator"}),
                is_energy=True,
            ),
        )


def test_an_energy_built_in_whose_formula_is_not_a_power_is_refused() -> None:
    # Arrange
    framework = _EnergyOfEnergyFramework()
    lookup = framework.find_value_lookup(None)
    assert lookup is not None
    text = "doubled_supply(Generator) / supply(Generator)"

    # Act
    with pytest.raises(ConstraintCheckError) as raised:
        build_derived_shape(parse_derived_value(text), lookup, framework)

    # Assert
    assert raised.value.message == "`doubled_supply` can't be used in a derived value yet."


@pytest.mark.parametrize(
    "text", ['curtailment(Generator[colour="x"])', "capacity_factor(Gnerator)"]
)
def test_an_error_in_the_selection_of_a_built_in_is_reported_once(text: str) -> None:
    # Arrange
    framework = PyPSAFramework()
    lookup = framework.find_value_lookup(None)
    assert lookup is not None

    # Act
    problems = list_derived_form_problems(parse_derived_value(text), lookup, framework)

    # Assert
    assert len(problems) == 1


class _ColouredFramework(PyPSAFramework):
    """PyPSA with a built-in whose formula filters on a key no generator holds."""

    @property
    def built_ins(self) -> tuple[BuiltIn, ...]:
        return (
            BuiltIn(
                name="coloured",
                description="The power of each component of one colour.",
                unit="MW",
                formula='{components}[colour="x"].p',
                component_types=frozenset({"Generator"}),
            ),
        )


def test_a_built_in_whose_formula_fails_its_own_references_is_refused_and_not_served() -> None:
    # Arrange
    framework = _ColouredFramework()
    lookup = framework.find_value_lookup(None)
    assert lookup is not None

    # Act
    problems = list_derived_form_problems(parse_derived_value("coloured()"), lookup, framework)
    served = [built_in.name for built_in in list_built_ins(framework)]

    # Assert
    assert [problem.message for problem in problems] == [
        "`coloured` can't be used in a derived value yet."
    ]
    assert "coloured" not in served


class _SetPowerFramework(PyPSAFramework):
    """PyPSA with a built-in that reads an input with no default."""

    @property
    def built_ins(self) -> tuple[BuiltIn, ...]:
        return (
            BuiltIn(
                name="set_power",
                description="The power each component is set to.",
                unit="MW",
                formula="{components}.p_set",
                component_types=frozenset({"Generator", "Link"}),
            ),
        )


class _GasSetLookup(NetworkLookup):
    """A network of generators gas and coal and link l1, where only gas sets ``p_set``."""

    _HELD: ClassVar[dict[str, tuple[str, ...]]] = {"Generator": ("coal", "gas"), "Link": ("l1",)}

    def __init__(self) -> None:
        super().__init__(None)

    def has_network(self) -> bool:
        return True

    def list_matches(self, reference: Reference) -> list[str]:
        named = {value for found in reference.filters for value in found.values}
        held = self._HELD.get(reference.component_type, ())
        return [name for name in held if not named or name in named]

    def list_matched_reference_problems(self, reference: Reference) -> list[ExpressionProblem]:
        if not isinstance(reference, Quantity) or reference.attribute != "p_set":
            return []
        return [
            ExpressionProblem(f"{reference.component_type} {name} sets no p_set", 0, 1)
            for name in self.list_matches(reference)
            if name != "gas"
        ]


@pytest.mark.parametrize("text", ['set_power(Generator["gas"])', 'Generator["gas"].p_set'])
def test_the_network_check_of_a_built_in_reads_only_what_its_call_selects(text: str) -> None:
    # Act
    problems = list_derived_form_problems(
        parse_derived_value(text), _GasSetLookup(), _SetPowerFramework()
    )

    # Assert
    assert problems == []


def test_the_network_check_of_a_built_in_with_no_selection_reads_each_declared_type() -> None:
    # Act
    problems = list_derived_form_problems(
        parse_derived_value("set_power()"), _GasSetLookup(), _SetPowerFramework()
    )

    # Assert
    assert [problem.message for problem in problems] == [
        "Generator coal sets no p_set",
        "Link l1 sets no p_set",
    ]
