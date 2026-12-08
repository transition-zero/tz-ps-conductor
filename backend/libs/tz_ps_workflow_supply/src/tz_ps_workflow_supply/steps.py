from __future__ import annotations

from collections.abc import Sequence
from enum import StrEnum

import numpy as np
from tz_ps_models import ComponentModel
from tz_ps_models.float_array import FloatArray
from tz_ps_workflow import HourlySeries, step

from tz_ps_composer import ComponentHandle, Network
from tz_ps_workflow_supply._consumer import ConsumerPlan, ConsumerSettings, NewComponent
from tz_ps_workflow_supply._names import ConsumerNames
from tz_ps_workflow_supply._templates import (
    BatteryTemplate,
    get_node_load,
    read_battery_template,
    read_generator_template,
)
from tz_ps_workflow_supply.errors import (
    ConsumerExistsError,
    ConsumerNotFoundError,
    NodeComponentNotFoundError,
)


class Technology(StrEnum):
    """One technology the consumer may contract. Each value is the carrier that names
    the technology in the network."""

    ONWIND = "onwind"
    SOLAR = "solar"
    BATTERY = "battery"


@step(
    name="supply.add_consumer",
    version=1,
    label="Add the consumer",
    group="Supply",
    description=(
        "Adds a consumer at a node, with its contracted supply, and the certificate bus "
        "that holds it to its hourly supply target."
    ),
)
def add_consumer(
    net: Network,
    node: str,
    consumer: str,
    load_mw: float,
    target: float,
    technologies: list[Technology],
    contracted_cap_mw: float | None = None,
) -> Network:
    """The consumer's load is taken out of the node's own load, so the network carries the
    same total load as before."""
    settings = ConsumerSettings(
        node=node,
        consumer=consumer,
        load_mw=load_mw,
        target=target,
        technologies=tuple(technologies),
        contracted_cap_mw=contracted_cap_mw,
    )
    _validate_consumer_is_new(net, settings)
    plan = _read_consumer_plan(net, settings)
    # Build before any write, so a refusal in the build leaves the network as it was.
    components = plan.build_components()
    constraints = plan.build_constraints()
    _set_node_load_without_the_consumer(net, plan)
    _add_components(net, components)
    net.constraints = [*net.constraints, *constraints]
    return net


@step(
    name="supply.set_import_share",
    version=1,
    label="Set the grid import share",
    group="Supply",
    description="Writes the hourly grid import share into the consumer's import link.",
)
def set_import_share(net: Network, consumer: str, share: HourlySeries) -> Network:
    """The share reaches the solve as the third-port efficiency of the import link, which
    is what carries the import into the certificate bus."""
    share.validate_timesteps(net.timesteps)
    handle = _get_import_link(net, consumer)
    handle.set(efficiency2=list(share.values))
    return net


def _validate_consumer_is_new(net: Network, settings: ConsumerSettings) -> None:
    names = ConsumerNames(settings.consumer)
    if net.find_component("Bus", names.bus) is not None:
        raise ConsumerExistsError(
            f"the network {net.name!r} already holds a Bus {names.bus!r}, so the consumer "
            f"{settings.consumer!r} is already on it"
        )


def _read_consumer_plan(net: Network, settings: ConsumerSettings) -> ConsumerPlan:
    generators = {
        technology.value: read_generator_template(net, settings.node, technology.value)
        for technology in settings.technologies
        if technology is not Technology.BATTERY
    }
    return ConsumerPlan(
        settings=settings,
        generators=generators,
        battery=_find_battery_template(net, settings),
        timesteps=net.timesteps,
    )


def _find_battery_template(net: Network, settings: ConsumerSettings) -> BatteryTemplate | None:
    if Technology.BATTERY not in settings.technologies:
        return None
    return read_battery_template(net, settings.node)


def _set_node_load_without_the_consumer(net: Network, plan: ConsumerPlan) -> None:
    load = get_node_load(net, plan.settings.node)
    handle = net.get_component_handle("Load", load.name)
    kept = _build_node_load(load, handle.find_value("p_set"), plan.settings.load_mw, net)
    handle.set(p_set=kept)


def _build_node_load(
    load: ComponentModel, held: float | FloatArray | None, consumer_load_mw: float, net: Network
) -> list[float]:
    if held is None:
        raise NodeComponentNotFoundError(
            f"the Load {load.name!r} at the consumer's node holds no 'p_set', so the consumer's "
            "load cannot be taken out of it"
        )
    values = np.asarray(held, dtype=float)
    kept = np.broadcast_to(values, (len(net.timesteps),)) - consumer_load_mw
    return [float(value) for value in kept]


def _add_components(net: Network, components: Sequence[NewComponent]) -> None:
    for component in components:
        net.add_component(component.component_type, component.name, **component.attributes)


def _get_import_link(net: Network, consumer: str) -> ComponentHandle[ComponentModel]:
    names = ConsumerNames(consumer)
    if net.find_component("Link", names.import_link) is None:
        raise ConsumerNotFoundError(
            f"the network {net.name!r} has no Link {names.import_link!r}, so it holds no "
            f"consumer {consumer!r}"
        )
    return net.get_component_handle("Link", names.import_link)
