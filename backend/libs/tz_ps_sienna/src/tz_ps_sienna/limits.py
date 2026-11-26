"""The rules on values held as one leaf per field: a pair set whole, and limits in order."""

from __future__ import annotations

from collections.abc import Iterator
from functools import cache

from tz_ps_models import ComponentModel, NetworkModel
from tz_ps_models.errors import Inconsistency

from tz_ps_sienna.component_types import URL_TOKENS, list_pair_leaves
from tz_ps_sienna.registry import load_registry


def list_limit_problems(model: NetworkModel) -> list[Inconsistency]:
    return [
        problem
        for component in model.components
        if component.component_type in URL_TOKENS
        for problem in (
            *_iterate_component_problems(component),
            *_iterate_outside_limits(component),
        )
    ]


def _iterate_outside_limits(component: ComponentModel) -> Iterator[Inconsistency]:
    power = find_number(component, "active_power")
    low = find_number(component, "active_power_limits_min")
    high = find_number(component, "active_power_limits_max")
    scale = _find_megawatts_per_unit(component)
    if power is None or low is None or high is None or scale is None:
        return
    if low > high or low <= power <= high:
        # Unordered limits are reported as such, and no power lies within them.
        return
    if power == 0 and component.metadata.get("status") == "OFFLINE":
        # An OFFLINE unit produces nothing, so 0 MW below its minimum is its normal state.
        return
    yield _build_inconsistency(
        component,
        "active_power",
        f"is {power * scale:g} MW, outside active_power_limits of {low * scale:g} to "
        f"{high * scale:g} MW",
    )


def _find_megawatts_per_unit(component: ComponentModel) -> float | None:
    """1 for natural units, base_power for per unit, and None where base_power cannot
    convert, which the base-power rule reports instead."""
    if component.metadata.get("power_units") != "COMPONENT_BASE":
        return 1.0
    base = find_number(component, "base_power")
    return base if base is not None and base > 0 else None


def _iterate_component_problems(component: ComponentModel) -> Iterator[Inconsistency]:
    held = component.metadata
    for attribute, leaves in _list_pair_leaves(component.component_type).items():
        present = [leaf for leaf in leaves if held.get(leaf) is not None]
        if present and len(present) < len(leaves):
            for leaf in leaves:
                if leaf not in present:
                    yield _build_inconsistency(
                        component,
                        leaf,
                        f"is not set, but {present[0]} is, so {attribute} is incomplete",
                    )
        elif present:
            yield from _iterate_unordered(component, attribute)


def _iterate_unordered(component: ComponentModel, attribute: str) -> Iterator[Inconsistency]:
    low = find_number(component, f"{attribute}_min")
    high = find_number(component, f"{attribute}_max")
    if low is not None and high is not None and low > high:
        yield _build_inconsistency(
            component, f"{attribute}_min", f"is above {attribute}_max, so the limits are unordered"
        )


@cache
def _list_pair_leaves(type_name: str) -> dict[str, tuple[str, ...]]:
    return list_pair_leaves(load_registry(), type_name)


def find_number(component: ComponentModel, attribute: str) -> float | None:
    value = component.metadata.get(attribute)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _build_inconsistency(component: ComponentModel, attribute: str, message: str) -> Inconsistency:
    return Inconsistency(component.component_type, component.name, attribute, message)
