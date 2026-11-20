from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING

from tz_ps_datawarehouse import WarehouseKind

from tests.acceptance.drivers.interfaces import UNASSIGNED_PROJECT, ListingOrder
from tests.acceptance.dsl.templates import (
    CALLIOPE_NOTEBOOK,
    CALLIOPE_NOTEBOOK_DEMAND,
    TEMPLATES,
    BuiltTemplate,
    build_snapshots,
)
from tests.acceptance.support.alias import optional
from tests.acceptance.support.clock import wait_for_next_second
from tests.acceptance.support.warehouses import NETWORK, PROJECT, SERIES, WarehouseFromBefore

if TYPE_CHECKING:
    from collections.abc import Sequence

    from tests.acceptance.dsl.root import Dsl

_SPACING_HOURS = {"hourly": 1, "three-hourly": 3, "six-hourly": 6}
_PROJECT = "weightings"
_NETWORK = "baseline"
_FRAMEWORK = "PyPSA"
_CALLIOPE = "Calliope"
_CALLIOPE_GLOBAL = "Global"
_NOTEBOOK_SNAPSHOTS = 48
_NOTEBOOK_DEMAND = 1000.0
_BUS = "electricity"
_LOAD = "demand"
_BUILT_COMPONENTS: tuple[tuple[str, str, dict[str, object]], ...] = (
    ("Bus", _BUS, {}),
    ("Load", _LOAD, {"bus": _BUS, "p_set": 10.0}),
)
# Three buses; links "charger_a" and "charger_b" (extendable) and "charger_c" (fixed), all
# carrier "battery charger", from "zone_1", "zone_1" and "zone_3" to "zone_2"; link
# "discharger" (fixed, carrier "battery discharger") from "zone_2" to "zone_1"; generators
# "gas" (fixed, carrier "gas") and "wind" (extendable, carrier "wind"); and load "demand",
# which names no carrier. No Carrier is held.
_BATTERY_COMPONENTS: tuple[tuple[str, str, dict[str, object]], ...] = (
    ("Bus", "zone_1", {}),
    ("Bus", "zone_2", {}),
    ("Bus", "zone_3", {}),
    (
        "Link",
        "charger_a",
        {
            "bus0": "zone_1",
            "bus1": "zone_2",
            "carrier": "battery charger",
            "p_nom_extendable": True,
        },
    ),
    (
        "Link",
        "charger_b",
        {
            "bus0": "zone_1",
            "bus1": "zone_2",
            "carrier": "battery charger",
            "p_nom_extendable": True,
        },
    ),
    (
        "Link",
        "charger_c",
        {"bus0": "zone_3", "bus1": "zone_2", "carrier": "battery charger", "p_nom": 10.0},
    ),
    (
        "Link",
        "discharger",
        {"bus0": "zone_2", "bus1": "zone_1", "carrier": "battery discharger", "p_nom": 10.0},
    ),
    ("Generator", "gas", {"bus": "zone_1", "carrier": "gas", "p_nom": 100.0}),
    ("Generator", "wind", {"bus": "zone_1", "carrier": "wind", "p_nom_extendable": True}),
    ("Load", "demand", {"bus": "zone_1", "p_set": 30.0}),
)
_GRID_SNAPSHOTS = ("t0", "t1", "t2")
_CARRIED_LOAD = 50.0
_LOAD_BEYOND_THE_LINE = 5000.0
"""A load the grid's line cannot carry at any voltage, so the power flow finds no solution."""
_GRID_COMPONENTS: tuple[tuple[str, str, dict[str, object]], ...] = (
    ("Bus", "b0", {"v_nom": 110.0}),
    ("Bus", "b1", {"v_nom": 110.0}),
    ("Line", "l", {"bus0": "b0", "bus1": "b1", "x": 10.0, "r": 1.0, "s_nom": 100.0}),
    ("Generator", "slack", {"bus": "b0", "p_nom": 10000.0}),
)
_RENAMED_PROJECT = "renamed"
_UNASSIGNED = "the unassigned project"
_WAREHOUSE_KINDS = {"JSON": WarehouseKind.NON_VERSIONED, "git": WarehouseKind.GIT}
LISTING_ORDERS: Mapping[str, ListingOrder] = {
    "by name": "name",
    "with the last updated first": "last updated first",
    "with the last updated last": "last updated last",
}


def parse_spacing_hours(spacing: str) -> int:
    return _SPACING_HOURS[spacing]


class ProjectDsl:
    def __init__(self, root: Dsl) -> None:
        self._root = root
        self._project = _PROJECT
        self._names_before: list[str] = []
        self._network = _NETWORK

    @property
    def name(self) -> str:
        return self._root.alias(self._project)

    @property
    def name_before_rename(self) -> str:
        if not self._names_before:
            raise ValueError("the scenario renamed no project")
        return self._names_before[-1]

    @property
    def network_name(self) -> str:
        """The network the scenario made or last renamed."""
        return self._network

    def hold_network_name(self, network: str) -> None:
        self._network = network

    def find_name(self, project: str | None) -> str:
        """None is the scenario's own project. The unassigned project is one for every
        scenario, so it has no alias."""
        if project is None:
            return self.name
        if project == _UNASSIGNED:
            return UNASSIGNED_PROJECT
        return self._root.alias(project)

    def find_network_name(self, network: str, project: str | None) -> str:
        """Every scenario shares the unassigned project, so a network there has an alias."""
        return self._root.alias(network) if project == _UNASSIGNED else network

    def has_empty_warehouse(self, kind: str) -> None:
        self._root.start_own_server(self._root.write_empty_warehouse(_WAREHOUSE_KINDS[kind]))

    def has_project(self) -> None:
        self._root.drivers.project.has_project(self.name)

    def has_network(self, framework: str, snapshots: int, spacing: str | None = None) -> None:
        self._has_network(framework, snapshots, spacing, _BUILT_COMPONENTS)

    def has_battery_network(self) -> None:
        self._has_network(_FRAMEWORK, 2, None, _BATTERY_COMPONENTS)

    def has_network_over(self, framework: str, snapshots: Sequence[str]) -> None:
        """The network of ``has_network``, over snapshots of these labels."""
        self.has_project()
        self._save_network(framework, snapshots, _BUILT_COMPONENTS)

    def has_empty_network(
        self,
        snapshots: int | None = None,
        spacing: str | None = None,
        framework: str | None = None,
    ) -> None:
        self._has_network(
            optional(framework, default=_FRAMEWORK), optional(snapshots, default=1), spacing, []
        )

    def has_grid(self, not_carried: Sequence[str]) -> None:
        """The grid's line cannot carry its load at the snapshots ``not_carried`` names."""
        load = [
            _LOAD_BEYOND_THE_LINE if snapshot in not_carried else _CARRIED_LOAD
            for snapshot in _GRID_SNAPSHOTS
        ]
        self.has_project()
        self._save_network(
            _FRAMEWORK,
            _GRID_SNAPSHOTS,
            (*_GRID_COMPONENTS, ("Load", "demand", {"bus": "b1", "p_set": load})),
        )

    def has_grid_carrying_nowhere(self) -> None:
        self.has_grid(_GRID_SNAPSHOTS)

    def has_calliope_notebook_network(self, *, with_global: bool = True) -> None:
        components = [
            component
            for component in CALLIOPE_NOTEBOOK
            if with_global or component[0] != _CALLIOPE_GLOBAL
        ]
        self._has_network(_CALLIOPE, _NOTEBOOK_SNAPSHOTS, None, components)
        self._root.drivers.network.has_series(
            *CALLIOPE_NOTEBOOK_DEMAND, [_NOTEBOOK_DEMAND] * _NOTEBOOK_SNAPSHOTS
        )

    def _has_network(
        self,
        framework: str,
        snapshots: int,
        spacing: str | None,
        components: Sequence[tuple[str, str, dict[str, object]]],
    ) -> None:
        self.has_project()
        self._make_network(framework, snapshots, spacing, components)

    def _make_network(
        self,
        framework: str,
        snapshots: int,
        spacing: str | None,
        components: Sequence[tuple[str, str, dict[str, object]]],
    ) -> None:
        hours = parse_spacing_hours(optional(spacing, default="hourly"))
        self._save_network(framework, build_snapshots(snapshots, hours), components)

    def _save_network(
        self,
        framework: str,
        labels: Sequence[str],
        components: Sequence[tuple[str, str, dict[str, object]]],
    ) -> None:
        self._root.drivers.network.has_network(
            self.name, self._network, framework, labels, components
        )
        self._root.network.hold_snapshots(labels)
        self._root.run.hold_framework(framework)
        self._root.run.hold_snapshots(labels)

    def has_network_from_template(self, template: str) -> None:
        self.has_project()
        self._make_network_from_template(template)

    def _make_network_from_template(self, template: str) -> None:
        chosen = TEMPLATES[template]
        self._root.drivers.network.has_network_from_template(self.name, self._network, chosen)
        self._root.run.hold_template(chosen)
        if isinstance(chosen, BuiltTemplate):
            self._root.network.hold_snapshots(
                build_snapshots(chosen.snapshots, chosen.spacing_hours)
            )

    def has_named_project(self, project: str, *, later: bool) -> None:
        if later:
            wait_for_next_second()
        self._root.drivers.project.has_project(self._root.alias(project))

    def has_other_network(
        self, project: str | None, network: str, description: str | None, *, later: bool
    ) -> None:
        """None for ``project`` is the scenario's project."""
        if later:
            wait_for_next_second()
        self._root.drivers.network.has_other_network(
            self.find_name(project),
            self.find_network_name(network, project),
            _FRAMEWORK,
            optional(description, default=""),
        )

    def remake_network(self, network: str, template: str | None, *, later: bool) -> None:
        if later:
            wait_for_next_second()
        self._network = network
        if template is None:
            self._make_network(_FRAMEWORK, 1, None, [])
            return
        self._make_network_from_template(template)

    def rename(self) -> None:
        before = self.name
        self._names_before.append(before)
        self._project = _RENAMED_PROJECT
        self._root.drivers.project.rename(before, self.name)

    def confirm_listed_order(self, order: str, projects: Sequence[str | None]) -> None:
        self._root.drivers.project.confirm_listed_order(
            LISTING_ORDERS[order], [self.find_name(project) for project in projects]
        )

    def confirm_counts(self, project: str | None, networks: int) -> None:
        self._root.drivers.project.confirm_counts(self.find_name(project), networks)

    def has_warehouse_from_before(self, kind: str) -> None:
        self._root.start_own_server(self._root.restore_warehouse(WarehouseFromBefore(kind)))
        self._root.drivers.network.has_network_from_before(PROJECT, NETWORK, SERIES)
