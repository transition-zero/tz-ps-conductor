from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

from tests.acceptance.drivers.interfaces import ComponentDriver, RenameRefusal

if TYPE_CHECKING:
    from tests.acceptance.dsl.root import Dsl

_COMPONENT_TYPES = {
    "bus": "Bus",
    "carrier": "Carrier",
    "generator": "Generator",
    "link": "Link",
    "load": "Load",
    "shape": "Shape",
}
_DEFAULTS: dict[str, dict[str, object]] = {
    "Generator": {"p_nom": 100.0, "marginal_cost": 50.0},
}
_SLASHED_NAME = "north/south"
_REFUSALS: dict[str, RenameRefusal] = {
    "the name is taken": "taken",
}


class ComponentDsl:
    """``component_type`` is the modeller's word for the type, such as ``bus`` or
    ``generator``."""

    def __init__(self, root: Dsl) -> None:
        self._root = root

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

    def remove(self, component_type: str, name: str) -> None:
        self._driver.remove(*self._network, _COMPONENT_TYPES[component_type], name)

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

    def confirm_no_new_version(self) -> None:
        self._driver.confirm_no_new_version()

    def confirm_refused(self, reason: str) -> None:
        """``reason`` is the modeller's words, such as ``the name is taken``."""
        self._driver.confirm_refused(_REFUSALS[reason])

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
