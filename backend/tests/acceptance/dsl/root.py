from __future__ import annotations

from collections.abc import Callable, Mapping

from tz_ps_datawarehouse import WarehouseKind

from tests.acceptance.drivers.factory import Drivers
from tests.acceptance.dsl.capability import CapabilityDsl
from tests.acceptance.dsl.component import ComponentDsl
from tests.acceptance.dsl.framework import FrameworkDsl
from tests.acceptance.dsl.import_ import ImportDsl
from tests.acceptance.dsl.network import NetworkDsl
from tests.acceptance.dsl.network_object import NetworkObjectDsl
from tests.acceptance.dsl.project import ProjectDsl
from tests.acceptance.dsl.run import RunDsl
from tests.acceptance.dsl.series import SeriesDsl
from tests.acceptance.dsl.workflow import WorkflowDsl
from tests.acceptance.support.alias import Aliases
from tests.acceptance.support.warehouses import WarehouseFromBefore

StartOwnServer = Callable[[Mapping[str, str]], Drivers]
RestoreWarehouse = Callable[[WarehouseFromBefore], Mapping[str, str]]
WriteEmptyWarehouse = Callable[[WarehouseKind], Mapping[str, str]]


class Dsl:
    """A scenario tagged @own_server has no drivers until it starts its own server on a
    warehouse it names."""

    def __init__(
        self,
        aliases: Aliases,
        drivers: Drivers | None,
        start_own_server: StartOwnServer | None = None,
        restore_warehouse: RestoreWarehouse | None = None,
        write_empty_warehouse: WriteEmptyWarehouse | None = None,
    ) -> None:
        self._aliases = aliases
        self._drivers = drivers
        self._start_own_server = start_own_server
        self._restore_warehouse = restore_warehouse
        self._write_empty_warehouse = write_empty_warehouse
        self.project = ProjectDsl(self)
        self.network = NetworkDsl(self)
        self.component = ComponentDsl(self)
        self.network_object = NetworkObjectDsl(self)
        self.import_ = ImportDsl(self)
        self.run = RunDsl(self)
        self.series = SeriesDsl(self)
        self.workflow = WorkflowDsl(self)
        self.framework = FrameworkDsl(self)
        self.capability = CapabilityDsl(self)

    @property
    def drivers(self) -> Drivers:
        if self._drivers is None:
            raise RuntimeError("an @own_server scenario names its warehouse before anything else")
        return self._drivers

    def alias(self, name: str) -> str:
        return self._aliases.alias(name)

    def start_own_server(self, storage: Mapping[str, str]) -> None:
        if self._start_own_server is None:
            raise RuntimeError("only a scenario tagged @own_server starts its own server")
        self._drivers = self._start_own_server(storage)

    def restore_warehouse(self, kind: WarehouseFromBefore) -> Mapping[str, str]:
        if self._restore_warehouse is None:
            raise RuntimeError("only a scenario tagged @own_server restores a warehouse")
        return self._restore_warehouse(kind)

    def write_empty_warehouse(self, kind: WarehouseKind) -> Mapping[str, str]:
        if self._write_empty_warehouse is None:
            raise RuntimeError("only a scenario tagged @own_server writes its own warehouse")
        return self._write_empty_warehouse(kind)
