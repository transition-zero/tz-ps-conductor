"""Formulas nobody thought of, built from the subset's own grammar, each against the
number the numpy engine answered for it. The table in test_conformance.py is the readable
contract; this is the net under it.

The generator takes a fixed seed, so these 300 formulas are the same ones every run, and
``captured_answers.json`` holds the answer to each."""

from __future__ import annotations

import random
from collections.abc import Callable

import pytest
from tz_ps_expression_sql import AggregatePlan, UnsupportedPart, find_unsupported_part
from tz_ps_expressions import (
    parse_derived_value,
)
from tz_ps_models import ConstraintCheckError, DivisionByZeroError
from tz_ps_pypsa import PyPSAFramework

FRAMEWORK = PyPSAFramework()

FORMULA_COUNT = 300

SEED = 20261130

LEAVES = (
    "Generator.p",
    "Generator.p_max_pu",
    "Generator.p_nom",
    "Generator.efficiency",
    "Generator.marginal_cost",
    "Generator.carrier.co2_emissions",
    "supply(Generator)",
    "opex(Generator)",
    "optimal_capacity(Generator)",
    "Generator[name in ('g0', 'g2')].p",
    "Generator[carrier = 'wind'].p_nom_opt",
    "supply(Generator[carrier = 'wind'])",
    "2",
    "0.5",
)
"""A filtered leaf matches components that the rest of the formula does not, which is what
the engine's alignment and each division's own refusal read differently."""

OPERATORS = ("+", "-", "*", "/")

CONDITIONS = (
    "Generator.p > 5",
    "Generator.efficiency > 0",
    "Generator.marginal_cost > 0",
    "Generator.p_max_pu > 0.4",
    "supply(Generator) > 1",
    "Generator.p_nom / Generator.efficiency > 1",
    "Generator.p_nom - Generator.p_nom > 0",
)
"""The last two hold a rule of their own: a division inside a condition is refused over
that division's own cells, and arithmetic on g3's infinite capacity makes a NaN."""

REDUCTIONS = ("sum", "mean", "max", "min")

_LEAF_CHANCE = 0.35

_ABSOLUTE_CHANCE = 0.12

_JOIN_CHANCE = 0.4

_NOT_CHANCE = 0.2

_WHERE_CHANCE = 0.5

_NESTED_WHERE_CHANCE = 0.15
"""A ``where`` inside a value leaves a cell out of the part of the formula around it, a
division's own two sides included."""

_DEPTH = 3


def _build_value(choose: random.Random, depth: int) -> str:
    if depth == 0 or choose.random() < _LEAF_CHANCE:
        return choose.choice(LEAVES)
    left = _build_value(choose, depth - 1)
    if choose.random() < _ABSOLUTE_CHANCE:
        return f"abs({left})"
    if choose.random() < _NESTED_WHERE_CHANCE:
        return f"where({_build_condition(choose)}, {left})"
    return f"({left} {choose.choice(OPERATORS)} {_build_value(choose, depth - 1)})"


def _build_condition(choose: random.Random) -> str:
    first = choose.choice(CONDITIONS)
    if choose.random() < _JOIN_CHANCE:
        return f"({first} {choose.choice(('and', 'or'))} {choose.choice(CONDITIONS)})"
    if choose.random() < _NOT_CHANCE:
        return f"not {first}"
    return first


def _build_formula(choose: random.Random) -> str:
    value = _build_value(choose, _DEPTH)
    if choose.random() < _WHERE_CHANCE:
        value = f"where({_build_condition(choose)}, {value})"
    return f"{choose.choice(REDUCTIONS)}({value})"


_ATTEMPT_LIMIT = FORMULA_COUNT * 20
"""A gate that refuses every candidate would otherwise loop here for ever, and pytest
would stall in collection rather than report the regression."""


def _list_generated_formulas() -> list[str]:
    choose = random.Random(SEED)
    formulas: list[str] = []
    for _ in range(_ATTEMPT_LIMIT):
        text = _build_formula(choose)
        if find_unsupported_part(parse_derived_value(text), FRAMEWORK) is None:
            formulas.append(text)
            if len(formulas) == FORMULA_COUNT:
                return formulas
    raise AssertionError(
        f"seed {SEED} gave {len(formulas)} formulas the gate accepts "
        f"of {_ATTEMPT_LIMIT} tries, where {FORMULA_COUNT} are wanted"
    )


GENERATED = _list_generated_formulas()


@pytest.mark.parametrize("text", GENERATED, ids=range(len(GENERATED)))
def test_a_generated_formula_answers_what_the_engine_answered(
    text: str,
    build_plan: Callable[[str], AggregatePlan | UnsupportedPart],
    validate_same_answer: Callable[[str], None],
    read_captured_answer: Callable[[str], tuple[float | None, bool]],
    read_statement: Callable[[str], tuple[float | None, bool]],
) -> None:
    plan = build_plan(text)
    if isinstance(plan, UnsupportedPart):
        pytest.skip(f"no plan answers {text}: {plan.reason}")
    try:
        read_captured_answer(text)
    except ConstraintCheckError:
        pytest.skip(f"the language refuses {text}, so no caller reaches a plan for it")
    except DivisionByZeroError as refused:
        with pytest.raises(DivisionByZeroError) as held:
            read_statement(text)
        # The place matters as much as the refusal: a plan that flagged another division
        # would refuse the formula and mark the wrong operator in the client's text.
        assert (held.value.position, held.value.end) == (refused.position, refused.end), text
        return

    validate_same_answer(text)


def test_the_generator_builds_a_formula_of_every_reduction() -> None:
    assert {text.split("(", 1)[0] for text in GENERATED} == set(REDUCTIONS)


def test_the_generator_builds_formulas_that_hold_a_where() -> None:
    assert sum("where(" in text for text in GENERATED) > FORMULA_COUNT // 4


def test_the_generator_builds_formulas_that_hold_a_where_inside_a_value() -> None:
    assert sum(text.count("where(") > 1 for text in GENERATED) > 0


def test_the_generator_builds_formulas_that_read_a_filtered_reference() -> None:
    assert sum("[" in text for text in GENERATED) > FORMULA_COUNT // 4


def test_most_of_the_generated_formulas_are_answered_both_ways(
    build_plan: Callable[[str], AggregatePlan | UnsupportedPart],
    read_captured_answer: Callable[[str], tuple[float | None, bool]],
) -> None:
    """The shape gate admits every one of these. The planner then refuses some on what only
    the network says, such as a sum of two measures multiplied, and the language refuses a
    few more. This counts the ones that reach a statement and an answer alike, so that
    share cannot fall away unnoticed."""
    answered = 0
    for text in GENERATED:
        if isinstance(build_plan(text), UnsupportedPart):
            continue
        try:
            read_captured_answer(text)
        except ConstraintCheckError:
            continue
        except DivisionByZeroError:
            pass
        answered += 1

    assert answered > FORMULA_COUNT * 3 // 4
