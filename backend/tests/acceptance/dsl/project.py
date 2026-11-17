from __future__ import annotations

from typing import TYPE_CHECKING

from tests.acceptance.dsl.templates import TEMPLATES, BuiltTemplate, build_snapshots
from tests.acceptance.support.alias import optional
from tests.acceptance.support.warehouses import NETWORK, PROJECT, SERIES, WarehouseFromBefore

if TYPE_CHECKING:
    from collections.abc import Sequence

    from tests.acceptance.dsl.root import Dsl

_SPACING_HOURS = {"hourly": 1, "three-hourly": 3, "six-hourly": 6}
_PROJECT = "weightings"
_NETWORK = "baseline"
_FRAMEWORK = "PyPSA"
_BUS = "electricity"
_LOAD = "demand"


def parse_spacing_hours(spacing: str) -> int:
    return _SPACING_HOURS[spacing]


class ProjectDsl:
    def __init__(self, root: Dsl) -> None:
        self._root = root

    @property
    def name(self) -> str:
        return self._root.alias(_PROJECT)

    @property
    def network_name(self) -> str:
        return _NETWORK

    def has_project(self) -> None:
        self._root.drivers.project.has_project(self.name)

    def has_network(self, framework: str, snapshots: int, spacing: str | None = None) -> None:
        self._has_network(
            framework,
            snapshots,
            spacing,
            [
                ("Bus", _BUS, {}),
                ("Load", _LOAD, {"bus": _BUS, "p_set": 10.0}),
            ],
        )

    def has_empty_network(self, snapshots: int | None = None, spacing: str | None = None) -> None:
        self._has_network(_FRAMEWORK, optional(snapshots, default=1), spacing, [])

    def _has_network(
        self,
        framework: str,
        snapshots: int,
        spacing: str | None,
        components: Sequence[tuple[str, str, dict[str, object]]],
    ) -> None:
        hours = parse_spacing_hours(optional(spacing, default="hourly"))
        self.has_project()
        labels = build_snapshots(snapshots, hours)
        self._root.drivers.network.has_network(
            self._root.alias(_PROJECT), _NETWORK, framework, labels, components
        )
        self._root.network.hold_snapshots(snapshots)
        self._root.run.hold_framework(framework)
        self._root.run.hold_snapshots(labels)

    def has_network_from_template(self, template: str) -> None:
        chosen = TEMPLATES[template]
        self.has_project()
        self._root.drivers.network.has_network_from_template(
            self._root.alias(_PROJECT), _NETWORK, chosen
        )
        self._root.run.hold_template(chosen)
        if isinstance(chosen, BuiltTemplate):
            self._root.network.hold_snapshots(chosen.snapshots)

    def has_named_project(self, project: str, *, later: bool) -> None:
        raise NotImplementedError

    def has_other_network(
        self, project: str | None, network: str, description: str | None, *, later: bool
    ) -> None:
        """None for ``project`` is the scenario's project."""
        raise NotImplementedError

    def remake_network(self, network: str, template: str | None, *, later: bool) -> None:
        raise NotImplementedError

    def rename(self) -> None:
        raise NotImplementedError

    def confirm_listed_order(self, order: str, projects: Sequence[str | None]) -> None:
        raise NotImplementedError

    def confirm_counts(self, project: str | None, networks: int) -> None:
        raise NotImplementedError

    def has_warehouse_from_before(self, kind: str) -> None:
        self._root.start_own_server(self._root.restore_warehouse(WarehouseFromBefore(kind)))
        self._root.drivers.network.has_network_from_before(PROJECT, NETWORK, SERIES)
