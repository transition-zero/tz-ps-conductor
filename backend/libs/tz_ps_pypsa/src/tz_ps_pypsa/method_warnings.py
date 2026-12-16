from __future__ import annotations

import math
from typing import Final

from tz_ps_models import ComponentModel, MethodWarning, NetworkModel, RunMethod, ValueKind

from tz_ps_pypsa.methods import OPTIMIZE
from tz_ps_pypsa.stochastic_scenarios import (
    find_scenario_member,
    list_stochastic_method_warnings,
)

_SET_POINT: Final = "p_set"

DISPATCH_FIXED: Final = MethodWarning(
    type="dispatch_fixed",
    detail="This version holds dispatch set points (p_set), and an optimise keeps them.",
)

# PyPSA's optimise keeps a held p_set of each of these. A Load always holds one, which is
# its demand rather than a set point.
_SET_POINT_HOLDERS: Final = ("Generator", "StorageUnit", "Store", "Link", "Process")


def list_method_warnings(method: RunMethod, model: NetworkModel) -> list[MethodWarning]:
    if method.name != OPTIMIZE:
        return []
    warnings = [DISPATCH_FIXED] if _holds_a_set_point(model) else []
    return [*warnings, *list_stochastic_method_warnings(model)]


def _holds_a_set_point(model: NetworkModel) -> bool:
    return any(
        _is_held(_find_set_point(component)) or _holds_a_member_set_point(component)
        for component_type in _SET_POINT_HOLDERS
        for component in model.list_components(component_type)
    )


# A constant set point is held as a parameter, with the field empty.
def _find_set_point(component: ComponentModel) -> object:
    parameter = component.find_parameter(_SET_POINT)
    if parameter is not None and parameter.value_kind is ValueKind.CONSTANT:
        return float(parameter.values[0])
    return getattr(component, _SET_POINT, None)


def _holds_a_member_set_point(component: ComponentModel) -> bool:
    return any(
        (member := find_scenario_member(held.attribute)) is not None
        and member.family == _SET_POINT
        and (held.value_kind is not ValueKind.CONSTANT or _is_held(float(held.values[0])))
        for held in component.parameters
    )


# A series counts by its presence alone, because a network read without its series' values
# holds a stand-in for each.
def _is_held(value: object) -> bool:
    return value is not None and not (isinstance(value, float) and math.isnan(value))
