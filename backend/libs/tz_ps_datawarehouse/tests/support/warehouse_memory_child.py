"""Write or read one network through a ``NetworkWarehouse`` and print how far the RSS rose.

Usage: ``warehouse_memory_child.py <root> <warehouse kind> <series count> <timestep count>
<measured call> [<warehouse url>]``, where the measured call is ``add``, ``get_version``,
``update`` or ``change``. Each call but ``add`` reads what an ``add`` wrote to the same root,
and ignores the two counts. A ``POSTGRESQL`` kind needs the url.
Prints one JSON object: ``rss_before``, ``rss_peak`` and ``values_held``.
"""

from __future__ import annotations

import gc
import json
import sys
from enum import StrEnum

import numpy as np
from tz_ps_datawarehouse import (
    ComponentsChange,
    PutComponent,
    StorageConfig,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import ComponentModel, NetworkKey, NetworkModel, Parameter, ProjectModel
from tz_ps_testing.rss_growth import PeakRssSampler

_WARM_UP = NetworkKey(project="acme", name="warm_up")

_MEASURED = NetworkKey(project="acme", name="measured")

_WARM_UP_SERIES = 2
"""Enough to open a DuckDB connection and write and read a partition before the
measurement, so a cost the process pays once is not counted."""


class MeasuredCall(StrEnum):
    ADD = "add"
    GET_VERSION = "get_version"
    UPDATE = "update"
    CHANGE = "change"


def _build_network(name: str, series_count: int, timestep_count: int) -> NetworkModel:
    network = NetworkModel(
        project_name=_MEASURED.project,
        name=name,
        framework_name="pypsa",
        timesteps=tuple(f"t{index}" for index in range(timestep_count)),
    )
    generator = np.random.default_rng(seed=1)
    for index in range(series_count):
        component = ComponentModel(component_type="Generator", name=f"gen_{index}")
        network.add_or_replace(component)
        component.set_parameter(
            Parameter(attribute="p_max_pu", values=generator.random(timestep_count)),
            check_capability=False,
        )
    return network


class _MeasuredAdd:
    def __init__(self, warehouse: Warehouse, series_count: int, timestep_count: int) -> None:
        warehouse.projects.create(ProjectModel(name=_MEASURED.project))
        warm_up = _build_network(_WARM_UP.name, _WARM_UP_SERIES, timestep_count)
        warehouse.networks.add(warm_up, "warm up")
        self._networks = warehouse.networks
        self._network = _build_network(_MEASURED.name, series_count, timestep_count)

    def run(self) -> None:
        self._networks.add(self._network, "create network")

    def count_values_held(self) -> int:
        return sum(series.length for series in self._networks.get_series_index(_MEASURED).series)


class _MeasuredRead:
    """Reads what a ``_MeasuredAdd`` wrote, in a process of its own, so the read does not
    reuse memory that the write released."""

    def __init__(self, warehouse: Warehouse) -> None:
        warehouse.networks.get_version(_WARM_UP)
        self._networks = warehouse.networks
        self._read: list[NetworkModel] = []

    def run(self) -> None:
        self._read.append(self._networks.get_version(_MEASURED).network)

    def count_values_held(self) -> int:
        (network,) = self._read
        return sum(values.size for _, values in network.iterate_series_values())


class _MeasuredUpdate:
    """Saves the whole network with one component added, as an edit of one cell does."""

    def __init__(self, warehouse: Warehouse) -> None:
        self._networks = warehouse.networks
        self._networks.update(_WARM_UP, self._build_edited(_WARM_UP), "warm up edit")
        self._network = self._build_edited(_MEASURED)

    def _build_edited(self, key: NetworkKey) -> NetworkModel:
        network = self._networks.get_version(key).network
        network.add_or_replace(ComponentModel(component_type="Bus", name="edited"))
        return network

    def run(self) -> None:
        self._networks.update(_MEASURED, self._network, "edit one component")

    def count_values_held(self) -> int:
        return sum(series.length for series in self._networks.get_series_index(_MEASURED).series)


class _MeasuredChange:
    """Adds one component as a change of components, as an edit route saves it."""

    def __init__(self, warehouse: Warehouse) -> None:
        self._networks = warehouse.networks
        self._networks.update(_WARM_UP, self._build_change(), "warm up change")

    @staticmethod
    def _build_change() -> ComponentsChange:
        added = PutComponent(ComponentModel(component_type="Bus", name="edited"))
        return ComponentsChange(put_components=(added,))

    def run(self) -> None:
        self._networks.update(_MEASURED, self._build_change(), "change one component")

    def count_values_held(self) -> int:
        return sum(series.length for series in self._networks.get_series_index(_MEASURED).series)


def _build_measured_call(
    warehouse: Warehouse, series_count: int, timestep_count: int, call: MeasuredCall
) -> _MeasuredAdd | _MeasuredRead | _MeasuredUpdate | _MeasuredChange:
    if call is MeasuredCall.ADD:
        return _MeasuredAdd(warehouse, series_count, timestep_count)
    if call is MeasuredCall.UPDATE:
        return _MeasuredUpdate(warehouse)
    if call is MeasuredCall.CHANGE:
        return _MeasuredChange(warehouse)
    return _MeasuredRead(warehouse)


def main(
    storage: StorageConfig, series_count: int, timestep_count: int, call: MeasuredCall
) -> None:
    warehouse = build_warehouse(storage)
    measured = _build_measured_call(warehouse, series_count, timestep_count, call)
    gc.collect()
    sampler = PeakRssSampler()
    rss_before = sampler.read_rss()
    sampler.start()
    measured.run()
    rss_peak = sampler.stop()
    held = measured.count_values_held()
    print(json.dumps({"rss_before": rss_before, "rss_peak": rss_peak, "values_held": held}))


def _build_storage(root: str, kind: WarehouseKind, urls: list[str]) -> StorageConfig:
    if not urls:
        return StorageConfig(root_path=root, warehouse_kind=kind)
    settings = PostgresqlSettings(url=urls[0])
    return StorageConfig(root_path=root, warehouse_kind=kind, warehouse_settings=settings)


if __name__ == "__main__":
    main(
        _build_storage(sys.argv[1], WarehouseKind(sys.argv[2]), sys.argv[6:]),
        int(sys.argv[3]),
        int(sys.argv[4]),
        MeasuredCall(sys.argv[5]),
    )
