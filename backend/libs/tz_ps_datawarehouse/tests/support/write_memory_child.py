"""Write one network through ``NetworkWarehouse.add`` and print how far the RSS rose.

Usage: ``write_memory_child.py <root> <warehouse kind> <series count> <timestep count>``.
Prints one JSON object: ``rss_before``, ``rss_peak`` and ``values_held``.
"""

from __future__ import annotations

import gc
import json
import sys
import threading
import time
from pathlib import Path

import numpy as np
import psutil
from tz_ps_datawarehouse import StorageConfig, WarehouseKind, build_warehouse
from tz_ps_models import ComponentModel, NetworkModel, Parameter, ProjectModel

_SAMPLE_SECONDS = 0.001

_WARM_UP_SERIES = 2
"""Enough to open a DuckDB connection and write a partition before the measurement, so a
cost the process pays once is not counted."""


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
        project_name="acme",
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


def main(root: Path, kind: WarehouseKind, series_count: int, timestep_count: int) -> None:
    warehouse = build_warehouse(StorageConfig(root_path=str(root), warehouse_kind=kind))
    warehouse.projects.create(ProjectModel(name="acme"))
    warm_up = _build_network("warm_up", _WARM_UP_SERIES, timestep_count)
    warehouse.networks.add(warm_up, "warm up")
    network = _build_network("measured", series_count, timestep_count)
    gc.collect()
    sampler = _PeakSampler()
    rss_before = sampler.read_rss()
    sampler.start()
    warehouse.networks.add(network, "create network")
    rss_peak = sampler.stop()
    index = warehouse.networks.get_series_index(network.network_key)
    held = sum(series.length for series in index.series)
    print(json.dumps({"rss_before": rss_before, "rss_peak": rss_peak, "values_held": held}))


if __name__ == "__main__":
    main(Path(sys.argv[1]), WarehouseKind(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]))
