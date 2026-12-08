from __future__ import annotations

from dataclasses import replace

import pytest
from tz_ps_expression_sql import find_unsupported_part
from tz_ps_expressions import parse_derived_value
from tz_ps_models import Measure, OnceCharge
from tz_ps_pypsa import PyPSAFramework

FRAMEWORK = PyPSAFramework()

COMPILED = [
    "sum(Generator.p)",
    "min(Generator.p)",
    "max(Generator.p_nom)",
    "mean(Generator.p * 2)",
    "sum(-Generator.p)",
    "sum(supply(Generator))",
    "sum(opex(Generator))",
    "sum(supply(Generator[carrier = 'gas']))",
    "sum(Generator.carrier.co2_emissions)",
    "sum(abs(Generator.p))",
    "sum(Generator.p / Generator.p_nom)",
    "sum(where(Generator.efficiency > 0, Generator.p))",
    "sum(where(not Generator.p > 0, Generator.p))",
    "sum(where(Generator.p > 0 and Generator.p_nom > 0, Generator.p))",
    "sum(where(Generator.p > 0 or Generator.p_nom > 0, Generator.p))",
    "mean(Generator.p > 5)",
    "mean(not Generator.p > 5)",
    "mean(Generator.p > 5 and Generator.p_nom > 0)",
    "mean(opex(Generator) > 0)",
    "mean(where(opex(Generator) > 0, Generator.p))",
    "mean(abs(where(opex(Generator) > 0, Generator.p)))",
    "mean(where(opex(Generator) > 0, Generator.p) * 2)",
    "sum(where(Generator.p / Generator.p_nom > 0, Generator.p))",
    "sum(where(abs(Generator.p / Generator.p_nom) > 0, Generator.p))",
    "sum(where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency "
    "* Generator.carrier.co2_emissions))",
]

REFUSED = [
    ("Generator.p", "answers one number only"),
    ("sum(Generator.p, over=components)", "over components"),
    ("mean(Generator.p, over=time)", "over time"),
    ("sum(Generator.p) + 1", "answers one number only"),
    ("objective()", "answers one number only"),
    ("count(Generator.p > 0)", "answers one number only"),
    ("sum(count(Generator.p > 0))", "a count inside a formula"),
    ("sum(sum(Generator.p))", "a sum inside a formula"),
    ("sum(curtailment(Generator))", "curtailment is worked out from other values"),
    ("sum(capacity_factor(Generator))", "capacity_factor is worked out from other values"),
    ("sum(market_value(Generator))", "market_value is worked out from other values"),
    ("mean(opex(Generator))", "a mean of opex, which charges a cost once"),
    ("mean(opex(Generator) / 2)", "a mean of opex, which charges a cost once"),
    (
        "mean(where(Generator.p > 0, opex(Generator)))",
        "a mean of opex, which charges a cost once",
    ),
    (
        "mean(abs(where(Generator.p > 0, opex(Generator))) * 2)",
        "a mean of opex, which charges a cost once",
    ),
    ("sum(where(Generator.p > 0, Generator.p, 0))", "a where with its own otherwise value"),
    ("sum(Generator.p / objective())", "objective is not compiled yet"),
    ("sum(Generator.p / total_timestep_weight())", "total_timestep_weight is not compiled yet"),
    ("sum(Generator['g0'].p)", "a reference naming one component"),
    (
        "sum(where(Generator.p and Generator.p_nom, Generator.p))",
        "and, or and not join conditions alone",
    ),
    ("sum(supply(Generator) + Generator.p > 0)", "a condition counted as a value"),
    ("sum(supply())", "a measure with no selection"),
    ("mean(supply() * 2)", "a measure with no selection"),
]


@pytest.mark.parametrize("text", COMPILED)
def test_a_scalar_reduction_of_references_and_measures_is_compiled(text: str) -> None:
    assert find_unsupported_part(parse_derived_value(text), FRAMEWORK) is None


@pytest.mark.parametrize(("text", "reason"), REFUSED)
def test_a_formula_outside_the_subset_names_what_stops_it(text: str, reason: str) -> None:
    found = find_unsupported_part(parse_derived_value(text), FRAMEWORK)

    assert found is not None
    assert reason in found.reason


class _OnceChargedSupplyFramework(PyPSAFramework):
    @property
    def measures(self) -> tuple[Measure, ...]:
        charges = {"supply": (OnceCharge("switch_on", "switch_fee"),)}
        return tuple(
            replace(measure, once_charges=charges.get(measure.name, ()))
            for measure in super().measures
        )


def test_a_mean_is_refused_for_the_measure_that_declares_a_once_charge() -> None:
    framework = _OnceChargedSupplyFramework()

    charged = find_unsupported_part(parse_derived_value("mean(supply(Generator))"), framework)
    uncharged = find_unsupported_part(parse_derived_value("mean(opex(Generator))"), framework)

    assert charged is not None
    assert "a mean of supply, which charges a cost once" in charged.reason
    assert uncharged is None


def test_the_refused_part_is_located_in_the_formula() -> None:
    text = "sum(curtailment(Generator))"

    found = find_unsupported_part(parse_derived_value(text), FRAMEWORK)

    assert found is not None
    assert text[found.position : found.end] == "curtailment(Generator)"


@pytest.mark.parametrize("text", ["sum()", "mean()", "max()", "min()"])
def test_a_reduction_with_no_argument_is_refused_rather_than_raising(text: str) -> None:
    """The parser accepts a reduction with no argument, and the gate is exported, so a
    caller that has not checked the count of arguments reaches it."""
    found = find_unsupported_part(parse_derived_value(text), FRAMEWORK)

    assert found is not None
    assert "no value to answer" in found.reason
    assert text[found.position : found.end] == text
