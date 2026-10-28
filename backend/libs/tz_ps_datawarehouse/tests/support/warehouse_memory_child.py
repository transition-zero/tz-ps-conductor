"""Write or read one network through a ``NetworkWarehouse`` and print how far the RSS rose.

Usage: ``warehouse_memory_child.py <root> <warehouse kind> <series count> <timestep count>
<measured call>``, where the measured call is ``add`` or ``get_version``. A ``get_version``
reads what an ``add`` wrote to the same root, and ignores the two counts.
Prints one JSON object: ``rss_before``, ``rss_peak`` and ``values_held``.
"""

from __future__ import annotations

import gc
import json
import sys
import threading
import time
from enum import StrEnum
from pathlib import Path

import numpy as np
import psutil
from tz_ps_datawarehouse import StorageConfig, Warehouse, WarehouseKind, build_warehouse
from tz_ps_models import ComponentModel, NetworkKey, NetworkModel, Parameter, ProjectModel

_SAMPLE_SECONDS = 0.001

_WARM_UP = NetworkKey(project="acme", name="warm_up")

_MEASURED = NetworkKey(project="acme", name="measured")

_WARM_UP_SERIES = 2
"""Enough to open a DuckDB connection and write and read a partition before the
measurement, so a cost the process pays once is not counted."""


class MeasuredCall(StrEnum):
    ADD = "add"
    GET_VERSION = "get_version"


class _PeakSampler:
    """psutil reads the RSS at one moment and not its peak, so a thread reads it often."""

    def __init__(self) -> None:
        self._process = psutil.Process()
        self._is_stopped = threading.Event()
        self.peak = self.read_rss()
        self._thread = threading.Thread(target=self._sample, daemon=True)

    def read_rss(self) -> int:
        return int(self._process.memory_info().rss)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> int:
        self._is_stopped.set()
        self._thread.join()
        return self.peak

    def _sample(self) -> None:
        while not self._is_stopped.is_set():
            self.peak = max(self.peak, self.read_rss())
            time.sleep(_SAMPLE_SECONDS)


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


def main(
    root: Path, kind: WarehouseKind, series_count: int, timestep_count: int, call: MeasuredCall
) -> None:
    warehouse = build_warehouse(StorageConfig(root_path=str(root), warehouse_kind=kind))
    measured = (
        _MeasuredAdd(warehouse, series_count, timestep_count)
        if call is MeasuredCall.ADD
        else _MeasuredRead(warehouse)
    )
    gc.collect()
    sampler = _PeakSampler()
    rss_before = sampler.read_rss()
    sampler.start()
    measured.run()
    rss_peak = sampler.stop()
    held = measured.count_values_held()
    print(json.dumps({"rss_before": rss_before, "rss_peak": rss_peak, "values_held": held}))


if __name__ == "__main__":
    main(
        Path(sys.argv[1]),
        WarehouseKind(sys.argv[2]),
        int(sys.argv[3]),
        int(sys.argv[4]),
        MeasuredCall(sys.argv[5]),
    )
