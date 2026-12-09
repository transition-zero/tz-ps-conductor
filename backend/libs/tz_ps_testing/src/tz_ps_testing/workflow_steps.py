"""Steps for the workflow tests. A generated module imports each step by name, so they live
in an installed package."""

from __future__ import annotations

import json
import os
import time
from enum import Enum, StrEnum
from pathlib import Path

from pydantic import BaseModel, ConfigDict
from tz_ps_models import OBJECTIVE, NetworkModel, NetworkRef
from tz_ps_workflow import LoopResult, Recovery, step
from tz_ps_workflow.steps import ComponentId, SolveResult

from tz_ps_conductor import Network, Project
from tz_ps_conductor.save_refusal import set_save_refusal


class Fuel(StrEnum):
    GAS = "gas"
    COAL = "coal"


class Retirement(BaseModel):
    model_config = ConfigDict(frozen=True)

    components: list[ComponentId]
    fuel: Fuel = Fuel.COAL


class Estimate(BaseModel):
    """The shape of a solve's result, with a number for its objective, so that a condition can
    order on it."""

    model_config = ConfigDict(frozen=True, arbitrary_types_allowed=True)

    is_feasible: bool
    objective: float
    network: Network


class Reading(BaseModel):
    model_config = ConfigDict(frozen=True, arbitrary_types_allowed=True)

    label: str
    net: Network


class Readings(BaseModel):
    """A tuple of models, each holding a network, which decision 8 of #1437 makes an output
    type."""

    model_config = ConfigDict(frozen=True)

    readings: tuple[Reading, ...]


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
def list_component_names(net: Network, component_type: str) -> list[str]:
    return [component.name for component in net.list_components(component_type)]


@step(name="testing.list_amounts", version=1, recovery=Recovery.RECOMPUTE)
def list_amounts(net: Network, amounts: list[float]) -> tuple[float, ...]:
    """A step argument holds a list, and a loop over a list reads a tuple."""
    return tuple(amounts)


@step(name="testing.find_component_id", version=1, recovery=Recovery.RECOMPUTE)
def find_component_id(net: Network, component_type: str, name: str) -> ComponentId | None:
    if net.find_component(component_type, name) is None:
        return None
    return ComponentId(component_type=component_type, name=name)


@step(name="testing.get_fuel", version=1, recovery=Recovery.RECOMPUTE)
def get_fuel(net: Network, generator: str) -> Fuel:
    return Fuel(str(getattr(net.find_component("Generator", generator), "carrier", None)))


@step(name="testing.is_converged", version=1, recovery=Recovery.RECOMPUTE)
def is_converged(result: LoopResult[Network]) -> bool:
    return result.is_converged


@step(name="testing.set_carrier", version=1, recovery=Recovery.RECOMPUTE)
def set_carrier(net: Network, generators: list[str], carrier: Fuel) -> Network:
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


@step(name="testing.add_unmapped_name", version=1, recovery=Recovery.RECOMPUTE)
def add_unmapped_name(net: Network, component_type: str, name: str) -> Network:
    """A file may carry a column the framework declares nothing about, called anything."""
    held = net.find_component(component_type, name)
    assert held is not None, f"no {component_type} {name!r}"
    net.add_or_replace_component(held.model_copy(update={"unmapped": {"name": "from the file"}}))
    return net


@step(name="testing.list_limits", version=1, recovery=Recovery.RECOMPUTE)
def list_limits(net: Network) -> list[float]:
    """The three numbers JSON cannot hold, and one it can."""
    return [float("nan"), float("inf"), float("-inf"), 1.0]


class LimitGroup(Enum):
    """Two members whose values a preview must reach inside: a sequence longer than a
    preview keeps, and a number JSON cannot hold."""

    HOURLY = tuple(float(hour) for hour in range(12))
    UNBOUNDED = float("inf")


@step(name="testing.build_limit_group", version=1, recovery=Recovery.RECOMPUTE)
def build_limit_group(net: Network, name: str) -> LimitGroup:
    return LimitGroup[name]


@step(name="testing.remove_absent_component", version=1, recovery=Recovery.RECOMPUTE)
def remove_absent_component(net: Network, component_type: str) -> Network:
    """Fails, so a test can read what a failed step left behind."""
    net.remove_component(component_type, "no-such-component")
    return net


@step(name="testing.count_components", version=1, recovery=Recovery.RECOMPUTE)
def calculate_component_count(net: Network, component_type: str) -> int:
    return len(net.list_components(component_type))


@step(name="testing.save", version=1, label="Save", group="Persistence")
def save(net: Network, title: str, description: str | None = None) -> None:
    net.save(title=title, description=description or "")


@step(name="testing.save_another_version", version=1, recovery=Recovery.RECOMPUTE)
def save_another_version(net: Network, title: str) -> Network:
    """Another writer saves a new version of the network while the run goes on.

    It stands in for a second process, which no step's save refusal reaches, so it lifts
    the refusal that the engine sets around every step. A study's own step must not.
    """
    held = Project.get(net.project_name).get_network(net.name)
    held.description = title
    with set_save_refusal(None):
        held.save(title=title)
    return net


@step(name="testing.build_network_ref", version=1, recovery=Recovery.RECOMPUTE)
def build_network_ref(net: Network) -> NetworkRef:
    return NetworkRef(project=net.project_name, name=net.name)


@step(name="testing.estimate", version=1, recovery=Recovery.RECOMPUTE)
def build_estimate(net: Network) -> Estimate:
    return Estimate(is_feasible=True, objective=0.0, network=net)


@step(name="testing.read_each_label", version=1)
def read_each_label(net: Network, *labels: str) -> Readings:
    """One reading for each label, each holding a network of its own under that name."""
    return Readings(readings=tuple(_build_reading(net, label) for label in labels))


def _build_reading(net: Network, label: str) -> Reading:
    copy = Network(name=label, framework=net.framework_name)
    copy.timesteps = net.timesteps
    for component in net.list_components("Bus"):
        copy.add_component("Bus", component.name)
    return Reading(label=label, net=copy)


@step(name="testing.group_each_label", version=1)
def build_label_groups(net: Network, *labels: str) -> tuple[tuple[Network, ...], ...]:
    """A tuple of tuples of networks, which the output check accepts."""
    return tuple((_build_reading(net, label).net,) for label in labels)


@step(name="testing.find_each_label", version=1)
def find_each_label(net: Network, *labels: str) -> tuple[Network, ...] | None:
    """Declares the union of a tuple of networks and None, which the output check accepts."""
    return tuple(_build_reading(net, label).net for label in labels) or None


@step(name="testing.start_at_zero", version=1, recovery=Recovery.RECOMPUTE)
def start_at_zero() -> float:
    return 0.0


@step(name="testing.tally_price", version=1)
def tally_price(value: float, price: float, path: str) -> float:
    """Appends one line for each call, with the process that ran it. The process is read from
    the process itself and never from a value, because a run keeps the values it started
    with, so the process that continues it would write the first process's name."""
    _append_tally(path, f"{os.getpid()} tally {price}")
    return value + price


@step(name="testing.run_until_released", version=1)
def run_until_released(
    value: float,
    price: float,
    path: str,
    sentinel: str,
    release: str,
    blocked_price: float,
    seconds: float,
) -> float:
    """Blocks in the branch of ``blocked_price`` until the file ``release`` is there, so a
    parent can kill this process there and then let the step through. The block is released by
    a file and not by a value, because a run keeps the values it started with, so a value
    would block the process that continues the run too. ``seconds`` bounds the wait."""
    _append_tally(path, f"{os.getpid()} block {price}")
    if price == blocked_price:
        Path(sentinel).write_text("blocking", encoding="utf-8")
        _run_until_the_release_file(Path(release), seconds)
    return value + price


def _run_until_the_release_file(release: Path, seconds: float) -> None:
    deadline = time.monotonic() + seconds
    while not release.exists() and time.monotonic() < deadline:
        time.sleep(0.05)


@step(name="testing.keep_solve_result", version=1)
def append_solve_result(result: SolveResult, path: str) -> None:
    """Appends one JSON line of every field, the network as its status and objective, because
    a run in this process keeps no step output a test could read."""
    line = result.model_dump(mode="json", exclude={"network"})
    line["network"] = _build_network_summary(result.network.model)
    with Path(path).open("a", encoding="utf-8") as kept:
        kept.write(json.dumps(line) + "\n")


def _build_network_summary(model: NetworkModel) -> dict[str, object]:
    return {"status": model.status.value, "objective": model.metadata.get(OBJECTIVE)}


@step(name="testing.tally_recorded", version=1)
def tally_recorded(net: Network, path: str) -> Network:
    """Appends one line for each call, so a test counts the calls across processes."""
    _append_tally(path, "recorded")
    return net


@step(name="testing.tally_recomputed", version=1, recovery=Recovery.RECOMPUTE)
def tally_recomputed(net: Network, path: str) -> Network:
    _append_tally(path, "recomputed")
    return net


def _append_tally(path: str, name: str) -> None:
    with Path(path).open("a", encoding="utf-8") as tally:
        tally.write(name + "\n")


def build_unchanged_network(net: Network) -> Network:
    return net
