from __future__ import annotations

from collections.abc import Sequence
from enum import StrEnum

import numpy as np
from tz_ps_models import ComponentModel
from tz_ps_models.float_array import FloatArray
from tz_ps_workflow import HourlySeries, step

from tz_ps_composer import ComponentHandle, Network
from tz_ps_workflow_cfe._buyer import BuyerPlan, BuyerSettings, NewComponent
from tz_ps_workflow_cfe._grid_share import CarrierSets, GridShare
from tz_ps_workflow_cfe._names import BuyerNames
from tz_ps_workflow_cfe._results import build_buyer_results
from tz_ps_workflow_cfe._templates import (
    BatteryTemplate,
    get_node_load,
    read_battery_template,
    read_generator_template,
)
from tz_ps_workflow_cfe.errors import (
    BuyerExistsError,
    BuyerNotFoundError,
    NodeComponentNotFoundError,
)


class Technology(StrEnum):
    """One clean technology the buyer may contract. The values are the carriers that
    `247-cfe`'s palette p1 names (`PyPSA/247-cfe@7d4c55f:scripts/solve_network.py:33-38`)."""

    ONWIND = "onwind"
    SOLAR = "solar"
    BATTERY = "battery"


@step(
    name="cfe.add_buyer",
    version=1,
    label="Add the buyer",
    group="CFE",
    description=(
        "Adds a clean energy buyer at a node, with its PPA, and the certificate bus that "
        "holds it to its hourly CFE target."
    ),
)
def add_buyer(
    net: Network,
    node: str,
    buyer: str,
    load_mw: float,
    target: float,
    technologies: list[Technology],
    ppa_cap_mw: float | None = None,
) -> Network:
    """The buyer's load is taken out of the node's own load, so the network carries the
    same total load as before."""
    settings = BuyerSettings(
        node=node,
        buyer=buyer,
        load_mw=load_mw,
        target=target,
        technologies=tuple(technologies),
        ppa_cap_mw=ppa_cap_mw,
    )
    _validate_buyer_is_new(net, settings)
    plan = _read_buyer_plan(net, settings)
    # Build before any write, so a refusal in the build leaves the network as it was.
    components = plan.build_components()
    constraints = plan.build_constraints()
    _set_node_load_without_the_buyer(net, plan)
    _add_components(net, components)
    net.constraints = [*net.constraints, *constraints]
    return net


@step(
    name="cfe.calculate_grid_cfe_share",
    version=1,
    label="Grid CFE share",
    group="Calculate",
    description=(
        "Works out the hourly clean share of the electricity that the buyer's node "
        "imports from the rest of the grid."
    ),
)
def calculate_grid_cfe_share(
    solved: Network,
    node: str,
    buyer: str,
    clean_carriers: list[str],
    emitting_carriers: list[str],
) -> HourlySeries:
    """``clean_carriers`` and ``emitting_carriers`` name the carriers of the grid that
    count as clean and as emitting, as `247-cfe` reads them from its config."""
    share = GridShare(solved, node, buyer, CarrierSets.build(clean_carriers, emitting_carriers))
    return HourlySeries(
        timesteps=solved.timesteps, values=tuple(float(value) for value in share.calculate_share())
    )


@step(
    name="cfe.calculate_buyer_results",
    version=1,
    label="Buyer results",
    group="Calculate",
    description=(
        "Works out the capacity the buyer built of each technology, and the cost premium "
        "it pays for its clean energy, in EUR for each MWh it takes."
    ),
)
def calculate_buyer_results(
    solved: Network, base_objective: float | None, buyer: str
) -> dict[str, float]:
    return build_buyer_results(solved, base_objective, buyer)


@step(
    name="cfe.set_grid_cfe_share",
    version=1,
    label="Set the grid CFE share",
    group="CFE",
    description="Writes the hourly clean share of the grid into the buyer's import link.",
)
def set_grid_cfe_share(net: Network, buyer: str, share: HourlySeries) -> Network:
    """The share reaches the solve as the third-port efficiency of the import link, which
    is what carries the import into the certificate bus."""
    share.validate_timesteps(net.timesteps)
    handle = _get_import_link(net, buyer)
    handle.set(efficiency2=list(share.values))
    return net


def _validate_buyer_is_new(net: Network, settings: BuyerSettings) -> None:
    names = BuyerNames(settings.buyer)
    if net.find_component("Bus", names.bus) is not None:
        raise BuyerExistsError(
            f"the network {net.name!r} already holds a Bus {names.bus!r}, so the buyer "
            f"{settings.buyer!r} is already on it"
        )


def _read_buyer_plan(net: Network, settings: BuyerSettings) -> BuyerPlan:
    generators = {
        technology.value: read_generator_template(net, settings.node, technology.value)
        for technology in settings.technologies
        if technology is not Technology.BATTERY
    }
    return BuyerPlan(
        settings=settings,
        generators=generators,
        battery=_find_battery_template(net, settings),
        timesteps=net.timesteps,
    )


def _find_battery_template(net: Network, settings: BuyerSettings) -> BatteryTemplate | None:
    if Technology.BATTERY not in settings.technologies:
        return None
    return read_battery_template(net, settings.node)


def _set_node_load_without_the_buyer(net: Network, plan: BuyerPlan) -> None:
    load = get_node_load(net, plan.settings.node)
    handle = net.get_component_handle("Load", load.name)
    kept = _build_node_load(load, handle.find_value("p_set"), plan.settings.load_mw, net)
    handle.set(p_set=kept)


def _build_node_load(
    load: ComponentModel, held: float | FloatArray | None, buyer_load_mw: float, net: Network
) -> list[float]:
    if held is None:
        raise NodeComponentNotFoundError(
            f"the Load {load.name!r} at the buyer's node holds no 'p_set', so the buyer's "
            "load cannot be taken out of it"
        )
    values = np.asarray(held, dtype=float)
    kept = np.broadcast_to(values, (len(net.timesteps),)) - buyer_load_mw
    return [float(value) for value in kept]


def _add_components(net: Network, components: Sequence[NewComponent]) -> None:
    for component in components:
        net.add_component(component.component_type, component.name, **component.attributes)


def _get_import_link(net: Network, buyer: str) -> ComponentHandle[ComponentModel]:
    names = BuyerNames(buyer)
    if net.find_component("Link", names.import_link) is None:
        raise BuyerNotFoundError(
            f"the network {net.name!r} has no Link {names.import_link!r}, so it holds no "
            f"buyer {buyer!r}"
        )
    return net.get_component_handle("Link", names.import_link)
