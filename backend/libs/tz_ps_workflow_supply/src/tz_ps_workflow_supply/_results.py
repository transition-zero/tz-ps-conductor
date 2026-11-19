from __future__ import annotations

import math
from typing import TYPE_CHECKING, Final

import numpy as np
from tz_ps_models import ComponentModel

from tz_ps_workflow_supply._names import ConsumerNames
from tz_ps_workflow_supply.errors import ConsumerNotFoundError, UnreportablePremiumError

if TYPE_CHECKING:
    from tz_ps_conductor import Network

BUILT_CAPACITY: Final = "p_nom_opt"
BUILT_ENERGY: Final = "e_nom_opt"
PREMIUM_KEY: Final = "premium_eur_per_mwh"
BATTERY_KEY: Final = "battery_mwh"


def build_consumer_results(
    solved: Network, base_objective: float | None, consumer: str
) -> dict[str, float]:
    names = ConsumerNames(consumer)
    _validate_consumer_is_held(solved, names)
    results = {
        f"{_read_carrier(generator)}_mw": _read_number(solved, generator, BUILT_CAPACITY)
        for generator in _list_contracted_generators(solved, names)
    }
    battery = solved.find_component("Store", names.battery_store)
    if battery is not None:
        results[BATTERY_KEY] = _read_number(solved, battery, BUILT_ENERGY)
    results[PREMIUM_KEY] = _calculate_premium(solved, base_objective, names)
    return results


def _validate_consumer_is_held(solved: Network, names: ConsumerNames) -> None:
    if solved.find_component("Bus", names.bus) is None:
        raise ConsumerNotFoundError(
            f"the network {solved.name!r} has no Bus {names.bus!r}, so it holds no consumer "
            f"{names.consumer!r}"
        )


def _list_contracted_generators(solved: Network, names: ConsumerNames) -> list[ComponentModel]:
    return sorted(
        (
            generator
            for generator in solved.list_components("Generator")
            if getattr(generator, "bus", None) == names.contracted_bus
        ),
        key=lambda generator: generator.name,
    )


def _calculate_premium(
    solved: Network, base_objective: float | None, names: ConsumerNames
) -> float:
    """The system cost the consumer adds, over the energy it takes: the branch's objective
    less the base solve's, over the consumer's demand. ``add_consumer`` takes the consumer's load
    out of the node's, so both solves carry the same total load."""
    if base_objective is None or not math.isfinite(base_objective):
        raise UnreportablePremiumError(
            f"the base solve answered the objective {base_objective!r}, so the cost "
            f"premium of {names.consumer!r} cannot be worked out"
        )
    objective = float(solved.objective)
    demand = _calculate_demand(solved, names)
    if not math.isfinite(objective) or demand <= 0.0:
        raise UnreportablePremiumError(
            f"the solved network answers the objective {objective!r} and the demand "
            f"{demand!r} for {names.consumer!r}, and a premium needs a finite objective over "
            "a demand above zero"
        )
    return (objective - base_objective) / demand


def _calculate_demand(solved: Network, names: ConsumerNames) -> float:
    load = solved.find_component("Load", names.load)
    if load is None:
        raise ConsumerNotFoundError(
            f"the network {solved.name!r} has no Load {names.load!r}, so the consumer's "
            "demand cannot be read"
        )
    held = solved.get_component_handle("Load", load.name).find_value("p_set")
    if held is None:
        return 0.0
    hours = len(solved.timesteps)
    return float(np.broadcast_to(np.asarray(held, dtype=float), (hours,)).sum())


def _read_carrier(generator: ComponentModel) -> str:
    carrier = getattr(generator, "carrier", None)
    return str(carrier) if carrier else generator.name


def _read_number(solved: Network, component: ComponentModel, attribute: str) -> float:
    held = solved.get_component_handle(component.component_type, component.name).find_value(
        attribute
    )
    if held is None:
        raise UnreportablePremiumError(
            f"{component.component_type} {component.name!r} holds no {attribute!r}, so the "
            "solve built nothing that can be reported"
        )
    return float(np.asarray(held, dtype=float).reshape(-1)[0])
