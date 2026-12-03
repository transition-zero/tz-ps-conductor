from __future__ import annotations

import math
from collections.abc import Iterator
from typing import Final

from tz_ps_models import CarriedAsset, ComponentKey, ComponentModel, NetworkModel
from tz_ps_models.values import MetadataValue

_CAPACITY_BY_TYPE: Final[dict[str, str]] = {
    "Generator": "p_nom",
    "Line": "s_nom",
    "Link": "p_nom",
    "Process": "p_nom",
    "StorageUnit": "p_nom",
    "Store": "e_nom",
    "Transformer": "s_nom",
}
# A copy of a branch is a parallel branch of the same impedance, so it carries half the flow.
_PASSIVE_BRANCH_TYPES: Final = frozenset({"Line", "Transformer"})
_BUILD_YEAR: Final = "build_year"
_LIFETIME: Final = "lifetime"
_EXTENDABLE: Final = "{capacity}_extendable"
_SOLVED_CAPACITY: Final = "{capacity}_opt"


def list_retired_assets(network: NetworkModel, year: int) -> list[ComponentKey]:
    return [
        asset.component_key
        for asset, capacity in _iterate_assets(network)
        if not _is_extendable(asset, capacity) and not _is_available(asset, year)
    ]


def build_carried_assets(solved: NetworkModel, year: int) -> list[CarriedAsset]:
    return [
        CarriedAsset(source=asset.component_key, values=_build_fixed_values(capacity, built, year))
        for asset, capacity, built in _iterate_built_assets(solved)
    ]


def _iterate_assets(network: NetworkModel) -> Iterator[tuple[ComponentModel, str]]:
    for component in network.components:
        capacity = _CAPACITY_BY_TYPE.get(component.component_type)
        if capacity is not None:
            yield component, capacity


def _iterate_built_assets(network: NetworkModel) -> Iterator[tuple[ComponentModel, str, float]]:
    for asset, capacity in _iterate_assets_of_carried_types(network):
        built = _find_number(asset, _SOLVED_CAPACITY.format(capacity=capacity))
        if _is_extendable(asset, capacity) and built is not None and built > 0:
            yield asset, capacity, built


def _iterate_assets_of_carried_types(network: NetworkModel) -> Iterator[tuple[ComponentModel, str]]:
    for asset, capacity in _iterate_assets(network):
        if asset.component_type not in _PASSIVE_BRANCH_TYPES:
            yield asset, capacity


def _build_fixed_values(capacity: str, built: float, year: int) -> dict[str, MetadataValue]:
    return {capacity: built, _EXTENDABLE.format(capacity=capacity): False, _BUILD_YEAR: year}


def _is_extendable(asset: ComponentModel, capacity: str) -> bool:
    # A constant lives in the explicit parameter slot, and set_parameter empties the field
    # beside it, so a read of the field alone calls an extendable asset fixed.
    attribute = _EXTENDABLE.format(capacity=capacity)
    parameter = asset.find_parameter(attribute)
    if parameter is None:
        return getattr(asset, attribute, None) is True
    return bool(parameter.values[0])


def _is_available(asset: ComponentModel, year: int) -> bool:
    build_year = _find_number(asset, _BUILD_YEAR) or 0.0
    lifetime = _find_number(asset, _LIFETIME)
    return build_year <= year < build_year + (math.inf if lifetime is None else lifetime)


def _find_number(asset: ComponentModel, attribute: str) -> float | None:
    value = asset.find_value(attribute)
    return value if isinstance(value, float) else None
