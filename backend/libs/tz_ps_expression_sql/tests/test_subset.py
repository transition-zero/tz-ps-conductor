from __future__ import annotations

import pytest
from tz_ps_expression_sql import find_unsupported_part
from tz_ps_expressions import parse_derived_value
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
    "sum(Generator.p / objective())",
    "sum(Generator.p / total_timestep_weight())",
    "sum(where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency "
    "* Generator.carrier.co2_emissions))",
    "sum(Generator['g0'].p)",
    "sum(Generator.p / Generator['g0'].p_nom)",
    "sum(supply(Generator['g0']))",
    "sum(supply())",
    "sum(where(Generator.p > 0, Generator.p, 0))",
    "sum(where(Generator.p > 0, Generator.p, -Generator.p))",
    "sum(curtailment(Generator))",
    "mean(curtailment(Generator[carrier = 'wind']))",
    "sum(curtailment(Generator['g0']))",
    "mean(supply() * 2)",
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
    ("sum(curtailment())", "curtailment with no selection reads 2 component types"),
    ("sum(capacity_factor(Generator))", "capacity_factor adds a value up over the horizon"),
    ("sum(market_value(Generator))", "market_value adds a value up over the horizon"),
    ("mean(opex(Generator))", "a mean of opex, which charges a start-up once"),
    ("mean(opex(Generator) / 2)", "a mean of opex, which charges a start-up once"),
    (
        "mean(where(Generator.p > 0, opex(Generator)))",
        "a mean of opex, which charges a start-up once",
    ),
    (
        "mean(abs(where(Generator.p > 0, opex(Generator))) * 2)",
        "a mean of opex, which charges a start-up once",
    ),
    (
        "sum(where(Generator.p > 0, Generator.p, where(Generator.p_nom > 0, 1)))",
        "a where inside the values of another where",
    ),
    (
        "sum(where(Generator.p and Generator.p_nom, Generator.p))",
        "and, or and not join conditions alone",
    ),
    ("sum(supply(Generator) + Generator.p > 0)", "a condition counted as a value"),
]


@pytest.mark.parametrize("text", COMPILED)
def test_a_scalar_reduction_of_references_and_measures_is_compiled(text: str) -> None:
    assert find_unsupported_part(parse_derived_value(text), FRAMEWORK) is None


@pytest.mark.parametrize(("text", "reason"), REFUSED)
def test_a_formula_outside_the_subset_names_what_stops_it(text: str, reason: str) -> None:
    found = find_unsupported_part(parse_derived_value(text), FRAMEWORK)

    assert found is not None
    assert reason in found.reason


def test_the_refused_part_is_located_in_the_formula() -> None:
    text = "sum(capacity_factor(Generator))"

    found = find_unsupported_part(parse_derived_value(text), FRAMEWORK)

    assert found is not None
    assert text[found.position : found.end] == "capacity_factor(Generator)"


@pytest.mark.parametrize("text", ["sum()", "mean()", "max()", "min()"])
def test_a_reduction_with_no_argument_is_refused_rather_than_raising(text: str) -> None:
    """The parser accepts a reduction with no argument, and the gate is exported, so a
    caller that has not checked the count of arguments reaches it."""
    found = find_unsupported_part(parse_derived_value(text), FRAMEWORK)

    assert found is not None
    assert "no value to answer" in found.reason
    assert text[found.position : found.end] == text
