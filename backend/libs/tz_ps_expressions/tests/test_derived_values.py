from __future__ import annotations

import json

import pytest
from tz_ps_expressions import (
    AttributeFacts,
    AttributeKind,
    ConstraintCheckError,
    Quantity,
    Selection,
    build_derived_shape,
    parse_derived_value,
    validate_derived_measures,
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


def _shape_of(text: str, framework: str = "pypsa") -> tuple[bool, bool]:
    shape = build_derived_shape(parse_derived_value(text), _Lookup(), framework)
    return shape.has_components, shape.has_time


def _refusal_of(text: str, framework: str = "pypsa", *, has_network: bool = False) -> str:
    with pytest.raises(ConstraintCheckError) as raised:
        build_derived_shape(parse_derived_value(text), _Lookup(has_network=has_network), framework)
    return f"{raised.value.position}-{raised.value.end}: {raised.value.message}"


@pytest.mark.parametrize(
    ("text", "shape"),
    [
        ("Bus.marginal_price", (True, True)),
        ("Generator.p_nom_opt", (True, False)),
        ("Generator.p * Generator.p_max_pu", (True, True)),
        ("Generator.p / Generator.p_nom", (True, True)),
        ("max(Generator.p)", (False, False)),
        ('supply(Generator[carrier="wind"])', (True, True)),
        ('optimal_capacity(Generator["gas"])', (False, False)),
        ("capex()", (True, False)),
        ("capacity_factor(Generator)", (True, False)),
        ('market_value(Generator["wind"])', (False, False)),
        ("curtailment()", (True, True)),
        ("count(Bus.marginal_price > 100)", (False, False)),
        ("count(Bus.marginal_price > 100, over=time)", (True, False)),
        (
            "mean(Bus.marginal_price < 0 or Bus.marginal_price > 100, over=components)",
            (False, True),
        ),
        ("where(Generator.p > 0, Generator.p_nom_opt)", (True, True)),
        ("where(Generator.p_nom_opt > 0, Generator.p_nom_opt, 0)", (True, False)),
        ("objective()", (False, False)),
        ("objective() / total_timestep_weight()", (False, False)),
        ("sum(supply(Generator), over=time)", (True, False)),
        ("sum(opex(), over=components)", (False, True)),
        (
            'sum(supply(Generator[carrier like "wind*"]) * Generator.bus.marginal_price)'
            ' / sum(supply(Generator[carrier like "wind*"]))',
            (False, False),
        ),
    ],
)
def test_a_derived_value_reads_results_and_measures_by_shape(
    text: str, shape: tuple[bool, bool]
) -> None:
    # Act
    found = _shape_of(text)

    # Assert
    assert found == shape


@pytest.mark.parametrize(
    ("text", "refusal"),
    [
        ("supply(Generator.p)", "0-19: `supply` takes components, or nothing for all of them."),
        ("supply(Generator, Link)", "0-23: `supply` takes one value."),
        ("supply(Generator, over=time)", "23-27: `supply` takes no `over=`."),
        ("objective(Generator)", "0-20: `objective` takes nothing."),
        ("total_timestep_weight(over=time)", "27-31: `total_timestep_weight` takes no `over=`."),
        (
            "(Bus.marginal_price > 100)",
            "1-25: A condition can be used only inside `count`, `mean` or `where`.",
        ),
        (
            "sum(Bus.marginal_price > 100)",
            "4-28: A condition can be used only inside `count`, `mean` or `where`.",
        ),
        (
            "2 * (Bus.marginal_price > 1 and Bus.marginal_price < 9)",
            "5-54: A condition can be used only inside `count`, `mean` or `where`.",
        ),
        (
            "count((Bus.marginal_price > 1) > 0)",
            "7-29: A condition can be used only inside `count`, `mean` or `where`.",
        ),
        (
            "where(Bus.marginal_price > 1, Bus.marginal_price < 9)",
            "30-52: A condition can be used only inside `count`, `mean` or `where`.",
        ),
        (
            "where(Bus.marginal_price, 1)",
            "6-24: `where` takes a condition, such as `Bus.marginal_price > 100`.",
        ),
        (
            "count(Bus.marginal_price > 1 and Bus.marginal_price)",
            "33-51: `and` takes a condition, such as `Bus.marginal_price > 100`.",
        ),
        (
            "count(not Bus.marginal_price)",
            "10-28: `not` takes a condition, such as `Bus.marginal_price > 100`.",
        ),
        (
            "where(Bus.marginal_price > 1)",
            "0-29: `where` takes a condition and one or two values.",
        ),
        (
            "where(Bus.marginal_price > 1, 1, 2, 3)",
            "0-38: `where` takes a condition and one or two values.",
        ),
        ("where(Bus.marginal_price > 1, 1, over=time)", "38-42: `where` takes no `over=`."),
        ("cost(Generator)", "0-15: There is no function `cost`."),
        ('Generator[carrier="x"]', "0-22: Name an attribute after `Generator`."),
        ("Generator.p_nim", "10-15: `Generator.p_nim` is not an attribute."),
    ],
)
def test_a_derived_value_refuses_what_it_cannot_read(text: str, refusal: str) -> None:
    # Act
    found = _refusal_of(text)

    # Assert
    assert found == refusal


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
