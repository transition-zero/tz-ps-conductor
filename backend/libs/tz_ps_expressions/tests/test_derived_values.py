from __future__ import annotations

import json

import pytest
from tz_ps_expressions import (
    build_derived_shape,
    parse_derived_value,
    validate_derived_measures,
)
from tz_ps_models import ConstraintCheckError, Framework
from tz_ps_models.expressions import (
    AttributeFacts,
    AttributeKind,
    Quantity,
    Selection,
)
from tz_ps_models.framework import ComponentModelFramework
from tz_ps_pypsa import PyPSAFramework
from tz_ps_testing.paths import REPOSITORY

_PYPSA = PyPSAFramework()
_CALLIOPE = ComponentModelFramework("calliope")
"""A framework that declares none of PyPSA's measures, as Calliope declares no price."""

CASES = REPOSITORY / "contracts" / "grammar" / "cases.json"


class _Lookup:
    def __init__(self, *, has_network: bool = False) -> None:
        held = json.loads(CASES.read_text(encoding="utf-8"))["checks"]["attributes"]
        self._facts = {
            name: AttributeFacts(
                AttributeKind(facts["kind"]),
                facts["over_time"],
                facts.get("references"),
                paired_input=facts.get("paired_input"),
            )
            for name, facts in held.items()
        }
        self._has_network = has_network

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        return self._facts.get(f"{component_type}.{attribute}")

    def has_network(self) -> bool:
        return self._has_network

    def list_matches(self, quantity: Quantity | Selection) -> list[str]:
        return list(quantity.filters[0].values) if quantity.filters else ["gas", "wind"]


def _refusal_of(text: str, framework: Framework = _PYPSA, *, has_network: bool = False) -> str:
    with pytest.raises(ConstraintCheckError) as raised:
        build_derived_shape(parse_derived_value(text), _Lookup(has_network=has_network), framework)
    return f"{raised.value.position}-{raised.value.end}: {raised.value.message}"


@pytest.mark.parametrize(
    "text",
    [
        "supply(Generator) + 2 * sum(Generator.p)",
        "sum(supply(Generator) * Generator.bus.marginal_price)",
        "sum(supply(Generator) / Generator.p_max_pu)",
        "sum(Generator.p * Generator.p_max_pu)",
        "max(supply(Generator) * supply(Generator))",
        "curtailment(Generator) - supply(Generator)",
        "count(Generator.p > 5)",
        "sum(where(Generator.p > 5, supply(Generator)))",
    ],
)
def test_a_derived_value_counts_the_hours_of_each_snapshot_consistently(text: str) -> None:
    # Act
    build_derived_shape(parse_derived_value(text), _Lookup(), _PYPSA)


@pytest.mark.parametrize(
    ("text", "position"),
    [
        ("supply(Generator) - Generator.p", 18),
        ("Generator.p + curtailment(Generator)", 12),
        ("sum(Generator.p) + supply(Generator) - Generator.p", 37),
    ],
)
def test_an_energy_and_a_power_cannot_be_added(text: str, position: int) -> None:
    # Act
    found = _refusal_of(text)

    # Assert
    assert found == (
        f"{position}-{position + 1}: This adds an energy to a power. A measure over time, "
        "such as `supply`, is read as an energy, and an attribute over time as a power."
    )


@pytest.mark.parametrize(
    ("text", "function"),
    [
        ("sum(supply(Generator) * supply(Generator))", "sum"),
        ("mean(Generator.p / supply(Generator), over=time)", "mean"),
        ("count(2 / supply(Generator))", "count"),
        ("sum(where(Generator.p > 5, supply(Generator) * supply(Generator)))", "sum"),
    ],
)
def test_a_reduction_over_time_refuses_what_is_neither_a_power_nor_an_energy(
    text: str, function: str
) -> None:
    # Act
    found = _refusal_of(text)

    # Assert
    assert found == (
        f"0-{len(text)}: `{function}` over time takes a power or an energy. Multiplying "
        "or dividing by a measure over time, such as `supply`, can give neither."
    )


@pytest.mark.usefixtures("registered_frameworks")
@pytest.mark.parametrize(
    ("text", "found"),
    [
        (
            "2 * curtailment(Generator)",
            "4-26: `curtailment` is not a function or a measure of a calliope network.",
        ),
        (
            "revenue(Generator) + market_value(Generator)",
            "0-18: `revenue` is not a function or a measure of a calliope network.",
        ),
    ],
)
def test_a_name_another_framework_declares_is_refused_as_none_of_this_framework(
    text: str, found: str
) -> None:
    # Act
    refused = _refusal_of(text, _CALLIOPE)

    # Assert
    assert refused == found


def test_a_measure_aligns_by_component_with_the_other_side() -> None:
    # Act
    found = _refusal_of(
        'supply(Generator[carrier="gas"]) / Generator[carrier="wind"].p_nom_opt',
        has_network=True,
    )

    # Assert
    assert found.startswith("33-34: The two sides share no component.")


def test_objective_is_read_on_any_framework() -> None:
    # Act
    validate_derived_measures(
        parse_derived_value("objective() / total_timestep_weight()"), _CALLIOPE
    )


def test_a_function_neither_the_language_nor_the_framework_declares_is_refused_unread() -> None:
    # Act
    with pytest.raises(ConstraintCheckError) as raised:
        validate_derived_measures(parse_derived_value("2 * sunshine_hours(Generator)"), _CALLIOPE)

    # Assert
    assert raised.value.message == (
        "`sunshine_hours` is not a function or a measure of a calliope network."
    )
