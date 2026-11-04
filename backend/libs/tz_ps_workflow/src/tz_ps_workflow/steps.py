from __future__ import annotations

import math
import operator
from collections.abc import Callable
from dataclasses import dataclass
from typing import ClassVar, Final

from tz_ps_models import AuthoringStep, ComponentModel, NetworkRef, UnpinnedNetworkError
from tz_ps_models.values import is_series_value

from tz_ps_composer import ComponentHandle, Network, Project
from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._engine import get_current_step
from tz_ps_workflow._step import step
from tz_ps_workflow._step_definition import Recovery
from tz_ps_workflow.errors import (
    AttributeHasSeriesError,
    CheckFailedError,
    InvalidOperandError,
    MissingArgumentError,
    SaveTargetError,
    UnsetAttributeError,
)

_SAVE_TITLE: Final = "workflow save"


@dataclass(frozen=True)
class Set(AttributeChange):
    """Works on an unset attribute too."""

    operand_type: ClassVar[object] = bool | int | float | str | None


@dataclass(frozen=True)
class Add(AttributeChange):
    operand_type: ClassVar[object] = float


@dataclass(frozen=True)
class Scale(AttributeChange):
    operand_type: ClassVar[object] = float


_OPERATIONS: Final[dict[type[AttributeChange], Callable[[float, float], float]]] = {
    Add: operator.add,
    Scale: operator.mul,
}


@step(name="workflow.load", version=1, label="Load", group="Storage")
def load(version: NetworkRef) -> Network:
    """A run pins a ``NetworkRef`` variable when it starts, so a reference with no version is
    one written inline, which would read whatever is current when this step runs."""
    if version.version_id is None:
        raise UnpinnedNetworkError(
            f"load names {version.name!r} with no version; give it a version, or pass it in a "
            "NetworkRef variable, which a run pins when it starts"
        )
    return Project.get(version.project).get_network(version.name, version_id=version.version_id)


@step(name="workflow.check", version=1, recovery=Recovery.RECOMPUTE, label="Check", group="Model")
def check_predicate(net: Network, has_component: tuple[str, str]) -> Network:
    component_type, name = has_component
    if net.find_component(component_type, name) is None:
        raise CheckFailedError(f"the network {net.name!r} has no {component_type} {name!r}")
    return net


@step(name="workflow.change", version=1, recovery=Recovery.RECOMPUTE, label="Change", group="Model")
def update_component(
    net: Network, component_type: str, name: str, **attributes: Set | Add | Scale
) -> Network:
    """Changes static values only. An unset attribute takes Set, and never Add or Scale."""
    if not attributes:
        raise MissingArgumentError(f"the change of {component_type} {name!r} names no attribute")
    handle = net.get_component_handle(component_type, name)
    handle.set(
        **{
            attribute: _build_changed_value(handle, attribute, changed)
            for attribute, changed in attributes.items()
        }
    )
    return net


@step(name="workflow.save", version=1, label="Save", group="Storage")
def save(
    net: Network,
    *,
    as_new_version_of: NetworkRef | None = None,
    as_new_network: NetworkRef | None = None,
    title: str = _SAVE_TITLE,
) -> NetworkRef:
    """``as_new_version_of`` follows the rule of a run's save: the version becomes current
    only while the version it names is still current. Answers the version it saved."""
    current = get_current_step()
    authored_by = AuthoringStep(workflow_run_id=current.workflow_run_id, step_key=current.step_key)
    if as_new_version_of is not None and as_new_network is None:
        return _save_as_new_version(net, as_new_version_of, title, authored_by)
    if as_new_network is not None and as_new_version_of is None:
        return _save_as_new_network(net, as_new_network, title, authored_by)
    raise SaveTargetError("save takes exactly one of as_new_version_of and as_new_network")


def _build_changed_value(
    handle: ComponentHandle[ComponentModel], attribute: str, changed: AttributeChange
) -> object:
    held = handle.find_value(attribute)
    component = handle.component
    if is_series_value(held):
        raise AttributeHasSeriesError(
            f"{component.component_type} {component.name!r} holds a time series in "
            f"{attribute!r}, and change changes static values only"
        )
    # handle.set refuses an attribute that the component type does not declare.
    if isinstance(changed, Set) or not type(component).can_hold_attribute(attribute):
        return changed.value
    if not (isinstance(held, float | int) and math.isfinite(held)):
        raise UnsetAttributeError(
            f"{component.component_type} {component.name!r} holds no finite number in "
            f"{attribute!r} for {type(changed).__name__} to change; give it one with Set"
        )
    return _OPERATIONS[type(changed)](held, _get_operand(changed))


def _get_operand(changed: AttributeChange) -> float:
    operand = changed.value
    if (
        isinstance(operand, bool)
        or not isinstance(operand, int | float)
        or not math.isfinite(operand)
    ):
        raise InvalidOperandError(f"{changed!r} holds no finite number")
    return float(operand)


def _save_as_new_version(
    net: Network, base: NetworkRef, title: str, authored_by: AuthoringStep
) -> NetworkRef:
    if base.version_id is None:
        raise UnpinnedNetworkError(
            f"as_new_version_of names {base.name!r} with no version, so the save has no version "
            "to build on"
        )
    info = Project.get(base.project).save_step_version(
        net, base.name, parent_version_id=base.version_id, title=title, authored_by=authored_by
    )
    return base.model_copy(update={"version_id": info.version_id})


def _save_as_new_network(
    net: Network, target: NetworkRef, title: str, authored_by: AuthoringStep
) -> NetworkRef:
    if target.version_id is not None:
        raise SaveTargetError(
            f"as_new_network names the version {target.version_id!r}, and a new network has none"
        )
    info = Project.get(target.project).save_network_as(
        net, target.name, title=title, authored_by=authored_by
    )
    return target.model_copy(update={"version_id": info.version_id})
