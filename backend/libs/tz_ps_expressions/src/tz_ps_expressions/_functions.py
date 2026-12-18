from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from functools import cache
from importlib.resources import files
from typing import Any, cast

from tz_ps_models import Measure

_GROUP_FLAGS = {
    "collapsing": "over",
    "inputs_only": "inputs_only",
    "elementwise": "elementwise",
    "conditional": "condition",
    "run_level": "run_level",
}

_UNITLESS = "unitless"

OBJECTIVE = "objective"
"""The one language function that only a solve gives."""

_ARITY_MESSAGES = {(0, 0): "no_arguments", (1, 1): "arguments", (2, 3): "where_arguments"}


@dataclass(frozen=True)
class FunctionSignature:
    name: str
    arguments: tuple[str, ...]
    """A trailing ``?`` marks an optional argument."""
    description: str
    over: bool
    condition: bool
    inputs_only: bool
    elementwise: bool
    run_level: bool
    in_constraint: bool

    @property
    def min_arguments(self) -> int:
        return sum(not argument.endswith("?") for argument in self.arguments)

    @property
    def max_arguments(self) -> int:
        return len(self.arguments)

    @property
    def arity_message(self) -> str:
        """The ``checks`` message that refuses a call of the wrong number of arguments."""
        return _ARITY_MESSAGES[(self.min_arguments, self.max_arguments)]


@cache
def _load_table() -> Mapping[str, Any]:
    text = files("tz_ps_expressions._generated").joinpath("functions.json").read_text("utf-8")
    return cast(Mapping[str, Any], json.loads(text))


def read_grammar() -> str:
    return files("tz_ps_expressions._generated").joinpath("Expression.g4").read_text("utf-8")


def list_function_signatures() -> tuple[FunctionSignature, ...]:
    """Every function of the language, in the order the table declares them; no alias."""
    return tuple(
        signature
        for name in _load_table()["functions"]
        if (signature := find_function(name)) is not None
    )


def normalise_function_name(name: str) -> str:
    """An alias is a function's old name, kept so that saved expressions still read."""
    return cast(str, _load_table()["aliases"].get(name, name))


def find_function(name: str) -> FunctionSignature | None:
    held = _load_table()["functions"].get(name)
    if held is None:
        return None
    return FunctionSignature(name=name, **{**held, "arguments": tuple(held["arguments"])})


def list_functions(group: str) -> frozenset[str]:
    """``group`` is ``collapsing``, ``inputs_only``, ``elementwise``, ``conditional`` or
    ``run_level``."""
    flag = _GROUP_FLAGS[group]
    return frozenset(name for name, held in _load_table()["functions"].items() if held[flag])


def list_run_level_built_ins(money_unit: str | None) -> tuple[Measure, ...]:
    """``total_timestep_weight()`` and ``objective()`` described as built-ins, for their
    units, ``objective()`` only where there is a money unit; the check and the calculation
    read them as the language's functions."""
    total = _build_run_level("total_timestep_weight", _UNITLESS)
    if money_unit is None:
        return (total,)
    return (total, _build_run_level(OBJECTIVE, money_unit))


def _build_run_level(name: str, unit: str) -> Measure:
    signature = find_function(name)
    assert signature is not None
    return Measure(
        name=name,
        description=signature.description,
        unit=unit,
        is_over_time=False,
        is_per_component=False,
    )
