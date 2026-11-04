from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_workflow import (
    All,
    Any,
    Equal,
    LoopInput,
    Not,
    NotEqual,
    Output,
    UnsupportedConditionError,
    Var,
)


def test_equality_on_a_reference_keeps_its_python_meaning() -> None:
    references = {Var("cost"): 1, Output("solve").is_feasible: 2}

    assert Var("cost") == Var("cost")
    assert Var("cost") != Var("price")
    assert Output("solve").is_feasible == Output("solve").is_feasible
    assert Output("solve").is_feasible != Output("solve").objective
    assert references[Output("solve").is_feasible] == 2


def test_an_order_operator_on_a_reference_builds_a_comparison_of_its_two_sides() -> None:
    assert (Var("cost") < 3) == (Var("cost") < 3)
    assert (Var("cost") < 3) != (Var("cost") <= 3)
    assert (Var("cost") > 3) == (Var("cost") > 3)
    assert (Var("cost") >= Output("solve").objective) != (Var("cost") > Output("solve").objective)


def test_a_chained_comparison_has_no_truth_value() -> None:
    with pytest.raises(UnsupportedConditionError, match="All"):
        0 < Var("cost") < 10  # noqa: B015


@pytest.mark.parametrize(
    "reference",
    [Var("is_strict"), Output("solve").is_feasible, LoopInput()],
    ids=["variable", "output", "loop-input"],
)
def test_a_reference_has_no_truth_value(reference: object) -> None:
    with pytest.raises(UnsupportedConditionError, match="All"):
        reference and Var("is_late")  # noqa: B018


@pytest.mark.parametrize("join", [All, Any], ids=["all", "any"])
@pytest.mark.parametrize("count", [0, 1])
def test_all_and_any_refuse_fewer_than_two_conditions(
    join: Callable[..., object], count: int
) -> None:
    with pytest.raises(UnsupportedConditionError, match="two"):
        join(*[Var("is_strict")] * count)


@pytest.mark.parametrize(
    "build",
    [
        lambda: All(Var("is_strict"), True),  # type: ignore[arg-type]
        lambda: Any("gas", Var("is_strict")),  # type: ignore[arg-type]
        lambda: Not(3),  # type: ignore[arg-type]
    ],
    ids=["all", "any", "not"],
)
def test_a_join_refuses_an_operand_that_is_neither_a_reference_nor_a_condition(
    build: Callable[[], object],
) -> None:
    with pytest.raises(UnsupportedConditionError, match="neither"):
        build()


@pytest.mark.parametrize("compare", [Equal, NotEqual], ids=["equal", "not-equal"])
def test_an_equality_refuses_two_plain_values(compare: Callable[[object, object], object]) -> None:
    with pytest.raises(UnsupportedConditionError, match="reference"):
        compare(2030, 2030)
