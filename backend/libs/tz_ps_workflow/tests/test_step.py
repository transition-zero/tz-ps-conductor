from __future__ import annotations

import pytest
from tz_ps_workflow import (
    MissingAnnotationError,
    NotAStepError,
    Recovery,
    ReservedNameError,
    step,
)

from tz_ps_composer import Network


def test_step_refuses_a_parameter_with_no_annotation() -> None:
    def set_cost(net: Network, cost) -> Network:  # type: ignore[no-untyped-def]
        return net

    with pytest.raises(MissingAnnotationError, match="'set_cost'.*'cost'"):
        step(name="testing.set_cost", version=1)(set_cost)


def test_step_refuses_a_return_value_with_no_annotation() -> None:
    def set_cost(net: Network, cost: float):  # type: ignore[no-untyped-def]
        return net

    with pytest.raises(MissingAnnotationError, match="'set_cost'.*return"):
        step(name="testing.set_cost", version=1)(set_cost)


def test_step_refuses_a_parameter_called_id() -> None:
    def set_cost(net: Network, id: str) -> Network:
        return net

    with pytest.raises(ReservedNameError, match="'set_cost'.*'id'"):
        step(name="testing.set_cost", version=1, recovery=Recovery.RECOMPUTE)(set_cost)


def test_step_refuses_a_callable_that_is_not_a_function() -> None:
    class SetCost:
        def __call__(self, net: Network, cost: float) -> Network:
            return net

    with pytest.raises(NotAStepError, match="SetCost"):
        step(name="testing.set_cost", version=1)(SetCost())
