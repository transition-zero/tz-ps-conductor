"""Answer one formula over two series of a network held in memory and print how far the RSS
rose.

Usage: ``held_expression_memory_child.py <spill directory> <generator count>
<timestep count>``. Prints one JSON object: ``rss_before``, ``rss_peak``, ``values_held``
and ``seconds``.
"""

from __future__ import annotations

import gc
import json
import sys
import time
from pathlib import Path
from typing import Any

import duckdb
import numpy as np
import tz_ps_pypsa  # noqa: F401  # registers the framework whose attributes the formula reads
from tz_ps_datawarehouse import DuckdbLimits, build_held_aggregate_reader
from tz_ps_expression_sql import AggregatePlan, build_aggregate_plan
from tz_ps_expressions import VersionValues, build_version_values, parse_derived_value
from tz_ps_models import (
    ComponentModel,
    NetworkModel,
    Parameter,
    RunValuesQuery,
    RunValueTable,
    SeriesIdentity,
    SeriesSelection,
)
from tz_ps_testing.rss_growth import PeakRssSampler

FORMULA = "sum(Generator.p_max_pu - Generator.p_min_pu)"

ATTRIBUTES = ("p_max_pu", "p_min_pu")

_WARM_UP_GENERATORS = 2
"""Enough to open a DuckDB connection and answer the formula once before the measurement,
so a cost the process pays once is not counted."""

_DUCKDB_THREAD_COUNT = 2
"""What DuckDB's threads hold at the peak depends on the core count, so a fixed count makes
the measurement the same on a laptop as on a 2-core CI runner."""

_connect_duckdb = duckdb.connect


def _connect_with_fixed_threads(*arguments: Any, **options: Any) -> duckdb.DuckDBPyConnection:
    connection = _connect_duckdb(*arguments, **options)
    connection.execute(f"SET threads = {_DUCKDB_THREAD_COUNT}")
    return connection


duckdb.connect = _connect_with_fixed_threads


def _build_network(generator_count: int, timestep_count: int) -> NetworkModel:
    network = NetworkModel(
        project_name="acme",
        name="held",
        framework_name="pypsa",
        timesteps=tuple(f"t{index}" for index in range(timestep_count)),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name="north"))
    random = np.random.default_rng(seed=1)
    for index in range(generator_count):
        component = ComponentModel.model_validate(
            {"component_type": "Generator", "name": f"gen_{index}", "bus": "north"}
        )
        network.add_or_replace(component)
        for attribute in ATTRIBUTES:
            component.set_parameter(
                Parameter(attribute=attribute, values=random.random(timestep_count)),
                check_capability=False,
            )
    return network


def _build_values(network: NetworkModel) -> VersionValues:
    held = dict(network.iterate_series_values())

    def read_series(selection: SeriesSelection) -> dict[SeriesIdentity, Any]:
        return {
            identity: numbers
            for identity, numbers in held.items()
            if selection.is_selected(identity)
        }

    def read_no_run_values(query: RunValuesQuery) -> RunValueTable:
        return RunValueTable("", (), ())

    values = build_version_values(
        network.serialize_with_series_lengths(),
        read_series,
        read_no_run_values,
        is_solved=False,
        network=network,
    )
    assert values is not None
    return values


def _build_plan(values: VersionValues) -> AggregatePlan:
    plan = build_aggregate_plan(parse_derived_value(FORMULA), values)
    assert isinstance(plan, AggregatePlan), plan
    return plan


def _answer(spilling: Path, generator_count: int, timestep_count: int) -> None:
    values = _build_values(_build_network(generator_count, timestep_count))
    build_held_aggregate_reader(values, DuckdbLimits.build_default(spilling))(_build_plan(values))


def main(spilling: Path, generator_count: int, timestep_count: int) -> None:
    _answer(spilling, _WARM_UP_GENERATORS, timestep_count)
    values = _build_values(_build_network(generator_count, timestep_count))
    plan = _build_plan(values)
    read = build_held_aggregate_reader(values, DuckdbLimits.build_default(spilling))
    gc.collect()
    sampler = PeakRssSampler()
    rss_before = sampler.read_rss()
    sampler.start()
    started = time.perf_counter()
    read(plan)
    seconds = time.perf_counter() - started
    rss_peak = sampler.stop()
    held = generator_count * len(ATTRIBUTES) * timestep_count
    print(
        json.dumps(
            {
                "rss_before": rss_before,
                "rss_peak": rss_peak,
                "values_held": held,
                "seconds": seconds,
            }
        )
    )


if __name__ == "__main__":
    main(Path(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]))
