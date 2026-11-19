from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from tz_ps_models import ComponentModel

from tz_ps_workflow_supply.errors import (
    DuplicateNodeComponentError,
    NodeComponentNotFoundError,
    TimeVaryingCostError,
)

if TYPE_CHECKING:
    from tz_ps_conductor import Network

BATTERY_CARRIER = "battery"
CHARGER_SUFFIX = "battery charger"
DISCHARGER_SUFFIX = "battery discharger"

_DEFAULT_CHARGE_EFFICIENCY = 1.0


@dataclass(frozen=True)
class GeneratorTemplate:
    """What the consumer's copy of one technology takes from the node's own generator:
    the same hourly profile, and the same costs."""

    profile: object
    capital_cost: float
    marginal_cost: float


@dataclass(frozen=True)
class BatteryTemplate:
    store_capital_cost: float
    charger_efficiency: float
    charger_capital_cost: float
    discharger_efficiency: float
    discharger_marginal_cost: float


def read_generator_template(net: Network, node: str, carrier: str) -> GeneratorTemplate:
    generator = _get_one(net, "Generator", _list_at_node(net, "Generator", node, carrier), carrier)
    return GeneratorTemplate(
        profile=_read_value(net, "Generator", generator.name, "p_max_pu", default=1.0),
        capital_cost=_read_number(net, "Generator", generator.name, "capital_cost"),
        marginal_cost=_read_number(net, "Generator", generator.name, "marginal_cost"),
    )


def read_battery_template(net: Network, node: str) -> BatteryTemplate:
    store = f"{node} {BATTERY_CARRIER}"
    charger = f"{node} {CHARGER_SUFFIX}"
    discharger = f"{node} {DISCHARGER_SUFFIX}"
    for component_type, name in (("Store", store), ("Link", charger), ("Link", discharger)):
        _validate_named_component(net, component_type, name)
    return BatteryTemplate(
        store_capital_cost=_read_number(net, "Store", store, "capital_cost"),
        charger_efficiency=_read_number(
            net, "Link", charger, "efficiency", default=_DEFAULT_CHARGE_EFFICIENCY
        ),
        charger_capital_cost=_read_number(net, "Link", charger, "capital_cost"),
        discharger_efficiency=_read_number(
            net, "Link", discharger, "efficiency", default=_DEFAULT_CHARGE_EFFICIENCY
        ),
        discharger_marginal_cost=_read_number(net, "Link", discharger, "marginal_cost"),
    )


def get_node_load(net: Network, node: str) -> ComponentModel:
    loads = [load for load in net.list_components("Load") if getattr(load, "bus", None) == node]
    return _get_one(net, "Load", loads, None)


def _list_at_node(
    net: Network, component_type: str, node: str, carrier: str
) -> list[ComponentModel]:
    return [
        component
        for component in net.list_components(component_type)
        if getattr(component, "bus", None) == node
        and getattr(component, "carrier", None) == carrier
    ]


def _get_one(
    net: Network, component_type: str, found: list[ComponentModel], carrier: str | None
) -> ComponentModel:
    described = f"{component_type}" if carrier is None else f"{component_type} {carrier!r}"
    if not found:
        raise NodeComponentNotFoundError(
            f"the network {net.name!r} has no {described} on the node that add_consumer was "
            "given; the consumer copies the node's own load, cost and profile"
        )
    if len(found) > 1:
        names = ", ".join(sorted(component.name for component in found))
        raise DuplicateNodeComponentError(
            f"the node that add_consumer was given holds {len(found)} of {described} ({names}); "
            "nothing says which one the consumer copies"
        )
    return found[0]


def _validate_named_component(net: Network, component_type: str, name: str) -> None:
    if net.find_component(component_type, name) is None:
        raise NodeComponentNotFoundError(
            f"the network {net.name!r} has no {component_type} {name!r}; the consumer's battery "
            "copies the node's own battery"
        )


def _read_value(
    net: Network, component_type: str, name: str, attribute: str, *, default: float
) -> object:
    handle = net.get_component_handle(component_type, name)
    # find_value answers None for a curve as well as for an unset attribute, so a bare
    # default would copy a priced generator as a free one.
    if handle.find_curve(attribute) is not None:
        raise TimeVaryingCostError(
            f"{component_type} {name!r} holds a curve in {attribute!r}, and the consumer's "
            "copy takes one number"
        )
    held = handle.find_value(attribute)
    return default if held is None else held


def _read_number(
    net: Network, component_type: str, name: str, attribute: str, *, default: float = 0.0
) -> float:
    held = _read_value(net, component_type, name, attribute, default=default)
    if not isinstance(held, float | int):
        raise TimeVaryingCostError(
            f"{component_type} {name!r} holds a time series in {attribute!r}, and the consumer's "
            "copy takes one number"
        )
    return float(held)
