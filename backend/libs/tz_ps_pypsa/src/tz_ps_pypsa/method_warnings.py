from __future__ import annotations

import math
from typing import Final

from tz_ps_models import MethodWarning, NetworkModel, RunMethod

from tz_ps_pypsa.methods import OPTIMIZE

DISPATCH_FIXED: Final = MethodWarning(
    type="dispatch_fixed",
    detail="This version holds dispatch set points (p_set), and an optimise keeps them.",
)

# PyPSA's optimise keeps a held p_set of each of these. A Load always holds one, which is
# its demand rather than a set point.
_SET_POINT_HOLDERS: Final = ("Generator", "StorageUnit", "Store", "Link", "Process")


def list_method_warnings(method: RunMethod, model: NetworkModel) -> tuple[MethodWarning, ...]:
    if method.name == OPTIMIZE and _holds_a_set_point(model):
        return (DISPATCH_FIXED,)
    return ()


def _holds_a_set_point(model: NetworkModel) -> bool:
    return any(
        _is_held(getattr(component, "p_set", None))
        for component_type in _SET_POINT_HOLDERS
        for component in model.list_components(component_type)
    )


# A series counts by its presence alone, because a network read without its series' values
# holds a stand-in for each.
def _is_held(value: object) -> bool:
    return value is not None and not (isinstance(value, float) and math.isnan(value))
