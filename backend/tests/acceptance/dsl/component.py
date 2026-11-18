from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

from tests.acceptance.drivers.interfaces import (
    ComponentDriver,
    ComponentEdit,
    ComponentRefusal,
    EditKind,
)

if TYPE_CHECKING:
    from tests.acceptance.dsl.root import Dsl

_COMPONENT_TYPES = {
    "bus": "Bus",
    "carrier": "Carrier",
    "generator": "Generator",
    "line": "Line",
    "link": "Link",
    "load": "Load",
    "shape": "Shape",
}
_DEFAULTS: dict[str, dict[str, object]] = {
    "Generator": {"p_nom": 100.0, "marginal_cost": 50.0},
}
_SLASHED_NAME = "north/south"
_REFUSALS: dict[str, ComponentRefusal] = {
    "the name is taken": "taken",
    "the network changed since it was read": "stale",
    "the network does not hold it": "not held",
    "a value is not one its attribute takes": "invalid value",
}
_COMPONENT = r'(\w+) "([^"]+)"'
_NEEDED = re.compile(rf"(?P<referrers>{_COMPONENT}(?:(?:, | and ){_COMPONENT})*) needs? it")
_UNRESOLVED = re.compile(
    rf'{_COMPONENT} names (?P<referred_type>\w+) "(?P<referred>[^"]+)", '
    r"which the network does not hold"
)


class ComponentDsl:
    """``component_type`` is the modeller's word for the type, such as ``bus`` or
    ``generator``."""

    def __init__(self, root: Dsl) -> None:
        self._root = root
        self._planned: list[ComponentEdit] = []

    @property
    def _driver(self) -> ComponentDriver:
        return self._root.drivers.component

    @property
    def _network(self) -> tuple[str, str]:
        return self._root.project.name, self._root.project.network_name

    def has_component(
        self,
        component_type: str,
        name: str,
        bus: str | None = None,
        carrier: str | None = None,
    ) -> None:
        held_type = _COMPONENT_TYPES[component_type]
        attributes = dict(_DEFAULTS.get(held_type, {}))
        if bus is not None:
            attributes["bus"] = bus
        if carrier is not None:
            attributes["carrier"] = carrier
        self._driver.has_component(*self._network, held_type, name, attributes)

    def has_link(self, name: str, buses: Sequence[str]) -> None:
        attributes = {f"bus{port}": bus for port, bus in enumerate(buses)}
        self._driver.has_component(*self._network, "Link", name, attributes)

    def has_line(self, name: str, buses: Sequence[str]) -> None:
        attributes = {f"bus{port}": bus for port, bus in enumerate(buses)}
        self._driver.has_component(*self._network, "Line", name, attributes)

    def has_shape(self, name: str, component_type: str, component: str) -> None:
        attributes = {"component": _COMPONENT_TYPES[component_type], "idx": component}
        self._driver.has_component(*self._network, "Shape", name, attributes)

    def add(self, component_type: str, name: str, bus: str) -> None:
        self._driver.add(*self._network, _COMPONENT_TYPES[component_type], name, {"bus": bus})

    def change(
        self,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
        cleared: str | None = None,
    ) -> None:
        self._driver.change(
            *self._network,
            _COMPONENT_TYPES[component_type],
            name,
            attributes,
            () if cleared is None else (cleared,),
        )

    def remove(self, component_type: str, name: str, *, with_dependents: bool = False) -> None:
        self._driver.remove(
            *self._network,
            _COMPONENT_TYPES[component_type],
            name,
            with_dependents=with_dependents,
        )

    def read(self) -> None:
        self._driver.read(*self._network)

    def plan_add(
        self,
        component_type: str,
        name: str,
        bus: str | None = None,
        attributes: Mapping[str, object] | None = None,
    ) -> None:
        held_type = _COMPONENT_TYPES[component_type]
        added = dict(_DEFAULTS.get(held_type, {}))
        if bus is not None:
            added["bus"] = bus
        added.update(attributes or {})
        self._planned.append(ComponentEdit("add", held_type, name, added))

    def plan_change(self, component_type: str, name: str, attributes: Mapping[str, object]) -> None:
        self._planned.append(
            ComponentEdit("change", _COMPONENT_TYPES[component_type], name, dict(attributes))
        )

    def plan_series(
        self, component_type: str, name: str, attribute: str, values: Sequence[float]
    ) -> None:
        self.plan_change(component_type, name, {attribute: list(values)})

    def plan_rename(self, component_type: str, name: str, new_name: str) -> None:
        self._planned.append(
            ComponentEdit("rename", _COMPONENT_TYPES[component_type], name, {"name": new_name})
        )

    def plan_remove(self, component_type: str, name: str, *, with_dependents: bool = False) -> None:
        kind: EditKind = "remove with dependents" if with_dependents else "remove"
        self._planned.append(ComponentEdit(kind, _COMPONENT_TYPES[component_type], name))

    def save_planned(self) -> None:
        planned, self._planned = self._planned, []
        self._driver.save_edits(*self._network, planned)

    def confirm_addition_refused(
        self, component_type: str, name: str, referred_type: str, referred: str
    ) -> None:
        """The reference is the attribute named for the type it refers to, as ``bus``."""
        self._driver.confirm_refused_as_unresolved(
            f"{_COMPONENT_TYPES[component_type]}.{name}.{referred_type}", referred
        )

    def rename(self, component_type: str, name: str, new_name: str) -> None:
        self._driver.rename(*self._network, _COMPONENT_TYPES[component_type], name, new_name)

    def rename_to_slashed_name(self, component_type: str, name: str) -> None:
        self.rename(component_type, name, _SLASHED_NAME)

    def confirm_present(self, component_type: str, name: str) -> None:
        self._driver.confirm_present(*self._network, _COMPONENT_TYPES[component_type], name)

    def confirm_present_under_slashed_name(self, component_type: str) -> None:
        self.confirm_present(component_type, _SLASHED_NAME)

    def confirm_absent(self, component_type: str, name: str) -> None:
        self._driver.confirm_absent(*self._network, _COMPONENT_TYPES[component_type], name)

    def confirm_connected(
        self, component_type: str, name: str, bus: str, port: str | None = None
    ) -> None:
        self._driver.confirm_refers_to(
            *self._network, _COMPONENT_TYPES[component_type], name, port or "bus", bus
        )

    def confirm_carrier(self, component_type: str, name: str, carrier: str) -> None:
        self._driver.confirm_refers_to(
            *self._network, _COMPONENT_TYPES[component_type], name, "carrier", carrier
        )

    def confirm_shape_drawn_for(self, name: str, component_type: str, component: str) -> None:
        self._driver.confirm_refers_to(
            *self._network, "Shape", name, "component", _COMPONENT_TYPES[component_type]
        )
        self._driver.confirm_refers_to(*self._network, "Shape", name, "idx", component)

    def confirm_value(self, component_type: str, name: str, attribute: str, value: float) -> None:
        self._driver.confirm_refers_to(
            *self._network, _COMPONENT_TYPES[component_type], name, attribute, value
        )

    def confirm_new_version(self) -> None:
        self._driver.confirm_new_version()

    def confirm_no_new_version(self) -> None:
        self._driver.confirm_no_new_version()

    def confirm_refused(self, reason: str) -> None:
        """``reason`` is the modeller's words, such as ``the name is taken`` or ``generator
        "g" and link "l" need it``."""
        needed = _NEEDED.fullmatch(reason)
        if needed is not None:
            referrers = re.findall(_COMPONENT, needed["referrers"])
            self._driver.confirm_refused_as_needed(
                [(_COMPONENT_TYPES[component_type], name) for component_type, name in referrers]
            )
            return
        unresolved = _UNRESOLVED.fullmatch(reason)
        if unresolved is not None:
            component_type, name = unresolved.group(1, 2)
            self.confirm_addition_refused(
                component_type, name, unresolved["referred_type"], unresolved["referred"]
            )
            return
        self._driver.confirm_refused(_REFUSALS[reason])

    def confirm_warned_of_nothing(self) -> None:
        self._driver.confirm_warned([])

    def confirm_warned_names_nothing(self, attribute: str, component_type: str, name: str) -> None:
        self._driver.confirm_warned([f"{_COMPONENT_TYPES[component_type]}.{name}.{attribute}"])

    def confirm_present_in(
        self,
        network: str,
        project: str | None,
        component_type: str,
        name: str,
        bus: str | None = None,
    ) -> None:
        held_type = _COMPONENT_TYPES[component_type]
        located = (
            self._root.project.find_name(project),
            self._root.project.find_network_name(network, project),
        )
        self._driver.confirm_present(*located, held_type, name)
        if bus is not None:
            self._driver.confirm_refers_to(*located, held_type, name, "bus", bus)
