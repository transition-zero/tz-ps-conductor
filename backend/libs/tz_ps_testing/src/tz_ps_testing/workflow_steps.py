"""Steps for the workflow tests. A generated module imports each step by name, so they live
in an installed package."""

from __future__ import annotations

from enum import StrEnum

from tz_ps_models import NetworkRef
from tz_ps_workflow import LoopResult, Recovery, step

from tz_ps_composer import Network, Project


class Fuel(StrEnum):
    GAS = "gas"
    COAL = "coal"


@step(name="testing.load", version=1)
def load(version: NetworkRef) -> Network:
    project = Project.get(version.project)
    return project.get_network(version.name, version_id=version.version_id)


@step(name="testing.set_marginal_cost", version=1, recovery=Recovery.RECOMPUTE)
def set_marginal_cost(net: Network, generator: str, cost_per_mwh: float) -> Network:
    net.update_component("Generator", generator, set={"marginal_cost": cost_per_mwh})
    return net


@step(name="testing.set_fuel_cost", version=1, recovery=Recovery.RECOMPUTE)
def set_fuel_cost(net: Network, carrier: str, cost_per_mwh: float) -> Network:
    for generator in net.list_components("Generator"):
        if getattr(generator, "carrier", None) == carrier:
            net.update_component("Generator", generator.name, set={"marginal_cost": cost_per_mwh})
    return net


@step(name="testing.list_component_names", version=1, recovery=Recovery.RECOMPUTE)
def list_component_names(net: Network, component_type: str) -> tuple[str, ...]:
    return tuple(component.name for component in net.list_components(component_type))


@step(name="testing.get_fuel", version=1, recovery=Recovery.RECOMPUTE)
def get_fuel(net: Network, generator: str) -> Fuel:
    return Fuel(str(getattr(net.find_component("Generator", generator), "carrier", None)))


@step(name="testing.is_converged", version=1, recovery=Recovery.RECOMPUTE)
def is_converged(result: LoopResult[Network]) -> bool:
    return result.is_converged


@step(name="testing.set_carrier", version=1, recovery=Recovery.RECOMPUTE)
def set_carrier(net: Network, generators: tuple[str, ...], carrier: Fuel) -> Network:
    for generator in generators:
        net.update_component("Generator", generator, set={"carrier": carrier.value})
    return net


@step(name="testing.update_component", version=1, recovery=Recovery.RECOMPUTE)
def set_component_values(
    net: Network, component_type: str, name: str, **attributes: float | str | None
) -> Network:
    net.update_component(component_type, name, set=attributes)
    return net


@step(name="testing.remove_components", version=1, recovery=Recovery.RECOMPUTE)
def remove_components(net: Network, component_type: str, *names: str) -> Network:
    for name in names:
        net.remove_component(component_type, name)
    return net


@step(name="testing.set_description", version=1, recovery=Recovery.RECOMPUTE)
def set_description(net: Network, description: object) -> Network:
    net.description = str(description)
    return net


@step(name="testing.count_components", version=1, recovery=Recovery.RECOMPUTE)
def calculate_component_count(net: Network, component_type: str) -> int:
    return len(net.list_components(component_type))


@step(name="testing.save", version=1, label="Save", group="Storage")
def save(net: Network, title: str, description: str | None = None) -> None:
    net.save(title=title, description=description or "")


@step(name="testing.save_another_version", version=1, recovery=Recovery.RECOMPUTE)
def save_another_version(net: Network, title: str) -> Network:
    """Another writer saves a new version of the network while the run goes on."""
    held = Project.get(net.project_name).get_network(net.name)
    held.description = title
    held.save(title=title)
    return net


def build_unchanged_network(net: Network) -> Network:
    return net
