from __future__ import annotations

import json

import pytest
from tz_ps_expressions import (
    ConstraintCheckError,
    build_derived_shape,
    parse_derived_value,
    validate_derived_measures,
)
from tz_ps_models.expressions import (
    AttributeFacts,
    AttributeKind,
    Quantity,
    Selection,
)
from tz_ps_testing.paths import REPOSITORY

CASES = REPOSITORY / "contracts" / "grammar" / "cases.json"


class _Lookup:
    def __init__(self, *, has_network: bool = False) -> None:
        held = json.loads(CASES.read_text(encoding="utf-8"))["checks"]["attributes"]
        self._facts = {
            name: AttributeFacts(
                AttributeKind(facts["kind"]), facts["over_time"], facts.get("references")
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


def _refusal_of(text: str, framework: str = "pypsa", *, has_network: bool = False) -> str:
    with pytest.raises(ConstraintCheckError) as raised:
        build_derived_shape(parse_derived_value(text), _Lookup(has_network=has_network), framework)
    return f"{raised.value.position}-{raised.value.end}: {raised.value.message}"


def test_a_built_in_its_framework_does_not_provide_is_refused() -> None:
    # Act
    found = _refusal_of("2 * curtailment(Generator)", "calliope")

    # Assert
    assert found == "4-26: `curtailment` isn't available on calliope."


def test_a_priced_measure_on_a_framework_without_prices_is_refused_for_want_of_prices() -> None:
    # Act
    found = _refusal_of("revenue(Generator) + market_value(Generator)", "calliope")

    # Assert
    assert found == "0-18: calliope has no prices, so `revenue` isn't available."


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
        parse_derived_value("objective() / total_timestep_weight()"), "calliope"
    )
