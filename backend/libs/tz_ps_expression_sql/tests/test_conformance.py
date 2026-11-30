"""The readable contract: each formula answered both ways on one version, and the two
answers compared. A reviewer reads this table to see what the statement promises."""

from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_expressions import DivisionByZeroError

FORMULAS = [
    "sum(Generator.p)",
    "mean(Generator.p)",
    "max(Generator.p)",
    "min(Generator.p)",
    "sum(Generator.p * Generator.p_max_pu)",
    "sum(Generator.p * 2 - 1)",
    "sum(-Generator.p)",
    "sum(abs(Generator.p - 10))",
    "sum(Generator.p_nom)",
    "mean(Generator.p_nom)",
    "max(Generator.efficiency)",
    "min(Generator.efficiency)",
    "sum(Generator.marginal_cost)",
    "sum(Generator.carrier.co2_emissions)",
    "sum(supply(Generator))",
    "mean(supply(Generator))",
    "max(supply(Generator))",
    "sum(optimal_capacity(Generator))",
    "mean(optimal_capacity(Generator))",
    "sum(supply(Generator) * Generator.marginal_cost)",
    "sum(supply(Generator[carrier = 'wind']))",
    "sum(Generator.p / Generator.efficiency)",
    "sum(where(Generator.efficiency > 0, Generator.p))",
    "sum(where(Generator.p > 5, Generator.p))",
    "mean(where(Generator.p > 5, Generator.p))",
    "max(where(Generator.p > 100, Generator.p))",
    "min(where(Generator.p > 100, Generator.p))",
    "sum(where(Generator.p > 100, Generator.p))",
    "sum(where(Generator.efficiency > 0 and Generator.marginal_cost > 0, Generator.p))",
    "sum(where(Generator.efficiency > 0 or Generator.marginal_cost > 0, Generator.p))",
    "sum(where(not Generator.efficiency > 0.5, Generator.p))",
    "sum(where(Generator.efficiency > 0, Generator.p / Generator.efficiency))",
    "sum(where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency))",
    "sum(where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency "
    "* Generator.carrier.co2_emissions))",
]
"""The last one is the run summary's CO₂ figure, which is why this epic exists."""

REFUSED_BY_BOTH = [
    "sum(supply(Generator) / Generator.efficiency)",
    "mean(supply(Generator) / Generator.efficiency)",
    "max(supply(Generator) / Generator.efficiency)",
]
"""A zero divisor in a cell both sides hold. ``Generator.p / Generator.efficiency`` is not
one of these: the generator whose efficiency is zero holds no dispatch, so neither path
takes that cell and both answer a number."""


@pytest.mark.parametrize("text", FORMULAS)
def test_the_statement_answers_what_the_engine_answers(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


@pytest.mark.parametrize("text", REFUSED_BY_BOTH)
def test_a_zero_divisor_refuses_the_formula_both_ways(
    text: str,
    calculate_engine: Callable[[str], tuple[float | None, bool]],
    read_statement: Callable[[str], tuple[float | None, bool]],
) -> None:
    with pytest.raises(DivisionByZeroError):
        calculate_engine(text)

    with pytest.raises(DivisionByZeroError):
        read_statement(text)
