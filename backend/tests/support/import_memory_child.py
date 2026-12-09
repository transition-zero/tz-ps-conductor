"""Write a synthetic PyPSA file, or import one through ``Project.import_network`` and print
how far the RSS rose.

Usage: ``import_memory_child.py write <file> <generator count> [<file> <generator count>
...]``, or
``import_memory_child.py import <warm-up file> <measured file>``. An import reads its
storage from ``TZ_PS_CONDUCTOR_CONFIG`` and prints one JSON object: ``rss_before``,
``rss_peak``, ``values_held`` and ``seconds``.
"""

from __future__ import annotations

import gc
import json
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
import pypsa
from tz_ps_models import NetworkKey
from tz_ps_testing.rss_growth import PeakRssSampler

from tz_ps_conductor.dependencies import get_warehouse
from tz_ps_conductor.project import Project

TIMESTEP_COUNT = 8_760
"""One year of hourly values, for the ``p_max_pu`` of each generator."""

_PROJECT = "acme"
_WARM_UP = "warm_up"
_MEASURED = "measured"
_FILE_FORMAT = "pypsa-netcdf"


def write_network_file(path: Path, generator_count: int) -> None:
    network = pypsa.Network()
    hours = pd.date_range("2013-01-01", periods=TIMESTEP_COUNT, freq="h")
    network.set_snapshots(hours.to_list())
    network.add("Bus", "bus")
    names = [f"gen_{index}" for index in range(generator_count)]
    values = np.random.default_rng(seed=1).random((TIMESTEP_COUNT, generator_count))
    p_max_pu = pd.DataFrame(values, index=network.snapshots, columns=names)
    network.add("Generator", names, bus="bus", p_nom=1.0, p_max_pu=p_max_pu)
    network.export_to_netcdf(path)


def import_network_file(warm_up: Path, measured: Path) -> None:
    """The warm-up import pays once for the imports, the reader and DuckDB."""
    project = Project.build_default_factory().create(_PROJECT)
    project.import_network(
        _WARM_UP, warm_up, file_format=_FILE_FORMAT, title="warm up", import_id=_WARM_UP
    )
    gc.collect()
    sampler = PeakRssSampler()
    rss_before = sampler.read_rss()
    sampler.start()
    started = time.perf_counter()
    project.import_network(
        _MEASURED, measured, file_format=_FILE_FORMAT, title="measured", import_id=_MEASURED
    )
    seconds = time.perf_counter() - started
    rss_peak = sampler.stop()
    printed = {
        "rss_before": rss_before,
        "rss_peak": rss_peak,
        "values_held": _count_values_held(),
        "seconds": seconds,
    }
    print(json.dumps(printed))


def _count_values_held() -> int:
    index = get_warehouse().networks.get_series_index(NetworkKey(project=_PROJECT, name=_MEASURED))
    return sum(series.length for series in index.series)


def write_network_files(arguments: list[str]) -> None:
    for path, generator_count in zip(arguments[::2], arguments[1::2], strict=True):
        write_network_file(Path(path), int(generator_count))


if __name__ == "__main__":
    if sys.argv[1] == "write":
        write_network_files(sys.argv[2:])
    else:
        import_network_file(Path(sys.argv[2]), Path(sys.argv[3]))
