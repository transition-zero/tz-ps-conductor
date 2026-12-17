from __future__ import annotations

import dataclasses
import types
from collections.abc import Callable
from typing import Any, Literal

import pandas as pd
import pytest
from pydantic import BaseModel, ConfigDict
from tz_ps_models import NetworkRef
from tz_ps_testing.workflow_steps import Fuel, set_marginal_cost
from tz_ps_workflow import (
    MissingAnnotationError,
    NotAStepError,
    Recovery,
    ReservedNameError,
    UnsupportedReturnTypeError,
    Workflow,
    step,
)

from tz_ps_conductor import Network

_OWN_ENUM_STEPS = """\
from enum import Enum

from tz_ps_conductor import Network
from tz_ps_workflow import step


class Season(Enum):
    SUMMER = "summer"


@step(name="seasons.find", version=1)
def find_season(net: Network) -> Season:
    return Season.SUMMER
"""

_LATER_TYPE_STEPS = """\
from __future__ import annotations

import pandas as pd

from tz_ps_conductor import Network
from tz_ps_workflow import step


@step(name="later.frame", version=1)
def build_frame(net: Network) -> Frame:
    raise NotImplementedError


Frame = pd.DataFrame
"""


@dataclasses.dataclass(frozen=True)
class _Pair:
    left: float
    right: float


class _Unfrozen(BaseModel):
    cost: float


class _Solved(BaseModel):
    model_config = ConfigDict(frozen=True, arbitrary_types_allowed=True)

    is_feasible: bool
    network: Network


class _HoldingNetworks(BaseModel):
    model_config = ConfigDict(frozen=True, arbitrary_types_allowed=True)

    networks: list[Network]


class _HoldingAFrame(BaseModel):
    model_config = ConfigDict(frozen=True, arbitrary_types_allowed=True)

    frame: pd.DataFrame


def _build_step_returning(annotation: object) -> Callable[..., object]:
    def returning(net: Network) -> Any:
        return net

    returning.__annotations__["return"] = annotation
    return step(name="testing.returning", version=1)(returning)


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


@pytest.mark.parametrize(
    "annotation",
    [
        pd.DataFrame,
        object,
        Any,
        _Pair,
        _Unfrozen,
        _HoldingAFrame,
        list,
        list[pd.DataFrame],
        dict[str, object],
        list[Network],
        dict[str, Network],
        _HoldingNetworks,
    ],
    ids=[
        "dataframe",
        "object",
        "any",
        "dataclass",
        "model-not-frozen",
        "model-holding-a-dataframe",
        "list-of-anything",
        "list-of-dataframes",
        "dict-of-objects",
        "list-of-networks",
        "dict-of-networks",
        "model-holding-a-list-of-networks",
    ],
)
def test_step_refuses_a_return_type_that_is_not_a_step_output(annotation: object) -> None:
    with pytest.raises(UnsupportedReturnTypeError, match="'returning'"):
        _build_step_returning(annotation)


@pytest.mark.parametrize(
    "annotation",
    [
        Network,
        float,
        None,
        tuple[str, ...],
        tuple[Network, ...],
        tuple[_Solved, ...],
        dict[str, float],
        list[int],
        NetworkRef,
        _Solved,
        Network | None,
        Fuel,
        Literal["gas", "coal"],
        list[NetworkRef],
    ],
    ids=[
        "network",
        "float",
        "none",
        "tuple",
        "tuple-of-networks",
        "tuple-of-models",
        "dict",
        "list",
        "network-ref",
        "frozen-model",
        "optional-network",
        "enum-of-a-step-module",
        "literal",
        "list-of-network-refs",
    ],
)
def test_step_accepts_each_kind_of_step_output(annotation: object) -> None:
    _build_step_returning(annotation)


def test_step_accepts_an_enum_that_its_own_module_defines(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> None:
    seasons = build_step_module("season_steps", _OWN_ENUM_STEPS)

    assert seasons.find_season.__name__ == "find_season"


def test_add_step_refuses_a_return_type_that_resolves_only_after_the_step(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> None:
    later = build_step_module("later_steps", _LATER_TYPE_STEPS)

    with pytest.raises(UnsupportedReturnTypeError, match="'build_frame'.*DataFrame"):
        Workflow("frames").add_step("frame", later.build_frame)


def test_a_step_keeps_the_module_and_the_name_the_generated_module_imports_it_by() -> None:
    assert (set_marginal_cost.__module__, set_marginal_cost.__name__) == (
        "tz_ps_testing.workflow_steps",
        "set_marginal_cost",
    )
