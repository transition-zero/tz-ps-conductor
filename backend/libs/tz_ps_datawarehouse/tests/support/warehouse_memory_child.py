"""Write or read one network through a ``NetworkWarehouse`` and print how far the RSS rose.

Usage: ``warehouse_memory_child.py <root> <warehouse kind> <series count> <timestep count>
<measured call> [<warehouse url>]``, where the measured call is ``add``, ``get_version``,
``series_aggregates``, ``update``, ``change``, ``write_inputs_handover``, ``inputs_change``,
``write_fixed_solve_handover``, ``fixed_solve``, ``write_series_parquet``, ``series_write`` or
``combined_write``. Each call but ``add`` reads what an ``add`` wrote to the same root, and
only the three ``write_`` calls read the two counts again. ``inputs_change`` reads the
handover ``write_inputs_handover`` wrote, ``fixed_solve`` the one
``write_fixed_solve_handover`` wrote, and ``series_write`` and ``combined_write`` the parquet
``write_series_parquet`` wrote. A ``POSTGRESQL`` kind needs the url.
Prints one JSON object: ``rss_before``, ``rss_peak`` and ``values_held``.
"""

from __future__ import annotations

import asyncio
import gc
import json
import os
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from enum import StrEnum
from pathlib import Path
from typing import Any, BinaryIO

import duckdb
import numpy as np
from sqlalchemy import NullPool, text
from sqlalchemy.ext.asyncio import create_async_engine
from tz_ps_datawarehouse import (
    ComponentsChange,
    InputsChange,
    PutComponent,
    SeriesChange,
    SolveResult,
    StorageConfig,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL, StoredObjectFileSystem
from tz_ps_models import (
    SERIES_COLUMNS,
    ComponentKey,
    ComponentModel,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    Parameter,
    ProjectModel,
    RunAttempt,
    SeriesAggregate,
    SeriesAggregates,
    SeriesIdentity,
    build_fix_applied_key,
)
from tz_ps_ports import NetworkHandover, ObjectNotFoundError, StoredObject
from tz_ps_testing.rss_growth import PeakRssSampler
from tz_ps_testing.warehouses import build_warehouse_dependencies

_WARM_UP = NetworkKey(project="acme", name="warm_up")

_MEASURED = NetworkKey(project="acme", name="measured")

_WARM_UP_SERIES = 2
"""Enough to open a DuckDB connection and write and read a partition before the
measurement, so a cost the process pays once is not counted."""

_DUCKDB_THREAD_COUNT = 2
"""DuckDB starts one thread for each core, and what those threads hold at the peak depends
on the core count and on how busy the machine is. On a 14-core Mac under load a write
measured up to 22.8 bytes for each value. A fixed count makes the measurement the same on
a laptop as on a 2-core CI runner."""

_connect_duckdb = duckdb.connect


def _connect_with_fixed_threads(*arguments: Any, **options: Any) -> duckdb.DuckDBPyConnection:
    connection = _connect_duckdb(*arguments, **options)
    connection.execute(f"SET threads = {_DUCKDB_THREAD_COUNT}")
    return connection


# The warehouse looks up ``duckdb.connect`` each time it opens a connection and has no
# thread setting, so replacing it here covers every connection the child opens.
duckdb.connect = _connect_with_fixed_threads


_RUN = "fix-run"

_CHANGED_ATTRIBUTE = "p_set"
"""What a fix of the optimal dispatch writes: one series for each component."""

_SOLVED_ATTRIBUTE = "p"
"""The dispatch a solve writes, from which a fix of the optimal dispatch takes each set
point."""

_RECORD_RUN = (
    "INSERT INTO runs (run_id, input_kind, input_framework, input_topology_key, "
    "input_series_key, target_kind, solve_params_json, created_at) "
    "VALUES (:run_id, 'handover', 'pypsa', 'load/topology.json', 'load/series.parquet', "
    "'new-version', '{}', now()) ON CONFLICT (run_id) DO NOTHING"
)
"""A PostgreSQL warehouse refuses a run's version naming a run its run store does not hold."""


_EVERY_AGGREGATE = (SeriesAggregate.MEAN, SeriesAggregate.MIN, SeriesAggregate.MAX)


class MeasuredCall(StrEnum):
    ADD = "add"
    GET_VERSION = "get_version"
    SERIES_AGGREGATES = "series_aggregates"
    UPDATE = "update"
    CHANGE = "change"
    WRITE_INPUTS_HANDOVER = "write_inputs_handover"
    INPUTS_CHANGE = "inputs_change"
    WRITE_FIXED_SOLVE_HANDOVER = "write_fixed_solve_handover"
    FIXED_SOLVE = "fixed_solve"
    WRITE_SERIES_PARQUET = "write_series_parquet"
    SERIES_WRITE = "series_write"
    COMBINED_WRITE = "combined_write"


class _DiskObjectStore:
    """Keeps the handover on disk between the child that writes it and the child that
    measures the change, so the measured child holds none of it before it starts."""

    def __init__(self, root: Path) -> None:
        self._root = root

    def open_for_read_seekable(self, key: ObjectKey) -> BinaryIO:
        try:
            return (self._root / key).open("rb")
        except FileNotFoundError:
            raise ObjectNotFoundError(key) from None

    @contextmanager
    def open_for_write(self, key: ObjectKey) -> Iterator[BinaryIO]:
        path = self._root / key
        path.parent.mkdir(parents=True, exist_ok=True)
        written = path.with_name(f"{path.name}.writing")
        with written.open("wb") as stream:
            yield stream
        os.replace(written, path)

    def exists(self, key: ObjectKey) -> bool:
        return (self._root / key).exists()

    def discard(self, key: ObjectKey) -> None:
        (self._root / key).unlink(missing_ok=True)

    def iterate_keys_under(self, prefix: ObjectKey) -> Iterator[ObjectKey]:
        base = self._root / prefix
        if base.is_file():
            yield prefix
        elif base.is_dir():
            yield from sorted(
                ObjectKey(path.relative_to(self._root).as_posix())
                for path in base.rglob("*")
                if path.is_file()
            )


def _build_inputs_handover(root: Path) -> NetworkHandover:
    return NetworkHandover(
        _DiskObjectStore(root / "inputs-handover"),
        topology=ObjectKey("output/topology.json"),
        series=ObjectKey("output/series.parquet"),
    )


def _build_fixed_solve_handover(root: Path) -> NetworkHandover:
    return NetworkHandover(
        _DiskObjectStore(root / "fixed-solve-handover"),
        topology=ObjectKey("output/topology.json"),
        series=ObjectKey("output/series.parquet"),
    )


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


class _MeasuredSeriesAggregates:
    """Reads the aggregates of what a ``_MeasuredAdd`` wrote, in a process of its own, so
    the read does not reuse memory that the write released."""

    def __init__(self, warehouse: Warehouse) -> None:
        self._networks = warehouse.networks
        self._networks.read_series_aggregates(_WARM_UP, _EVERY_AGGREGATE)
        self._read: list[SeriesAggregates] = []

    def run(self) -> None:
        self._read.append(self._networks.read_series_aggregates(_MEASURED, _EVERY_AGGREGATE))

    def count_values_held(self) -> int:
        return sum(series.length for series in self._networks.get_series_index(_MEASURED).series)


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


class _WrittenInputsHandover:
    """Writes, in DuckDB alone, the handover a fix of the optimal dispatch leaves: a series
    of the changed attribute for each generator, and a topology holding no parameter."""

    _ATTRIBUTES: tuple[str, ...] = (_CHANGED_ATTRIBUTE,)

    _METADATA: dict[str, str] = {}

    def __init__(self, storage: StorageConfig, series_count: int, timestep_count: int) -> None:
        self._handover = self._build_handover(Path(storage.root_path))
        self._series_count = series_count
        self._timestep_count = timestep_count
        if isinstance(storage.warehouse_settings, PostgresqlSettings):
            _record_run(storage.warehouse_settings.url)

    @staticmethod
    def _build_handover(root: Path) -> NetworkHandover:
        return _build_inputs_handover(root)

    def run(self) -> None:
        topology = {
            "framework_name": "pypsa",
            "status": "succeeded",
            "metadata": self._METADATA,
            "timesteps": [f"t{index}" for index in range(self._timestep_count)],
            "parameters": [],
        }
        with self._handover.open_topology_for_write() as stream:
            stream.write(json.dumps(topology).encode("utf-8"))
        attributes = ", ".join(f"('{attribute}')" for attribute in self._ATTRIBUTES)
        rows = (
            f"SELECT 'Generator' AS {SERIES_COLUMNS[0]}, 'gen_' || series AS {SERIES_COLUMNS[1]}, "
            f"attribute AS {SERIES_COLUMNS[2]}, "
            f"timestep::INTEGER AS {SERIES_COLUMNS[3]}, random() AS {SERIES_COLUMNS[4]} "
            f"FROM range({self._series_count}) s(series), "
            f"range({self._timestep_count}) t(timestep), (VALUES {attributes}) a(attribute)"
        )
        with duckdb.connect() as connection:
            connection.register_filesystem(StoredObjectFileSystem(series=self._handover.series))
            connection.execute(f"COPY ({rows}) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})")

    def count_values_held(self) -> int:
        return self._series_count * self._timestep_count


class _WrittenFixedSolveHandover(_WrittenInputsHandover):
    """Writes the handover an optimise that fixed its optimal dispatch leaves: its dispatch
    and the set point taken from it, for each generator, and the record of the fix."""

    _ATTRIBUTES = (_SOLVED_ATTRIBUTE, _CHANGED_ATTRIBUTE)

    _METADATA = {build_fix_applied_key("fix_optimal_dispatch"): "dispatch"}

    @staticmethod
    def _build_handover(root: Path) -> NetworkHandover:
        return _build_fixed_solve_handover(root)


def _record_run(warehouse_url: str) -> None:
    async def record() -> None:
        engine = create_async_engine(warehouse_url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                await connection.execute(text(_RECORD_RUN), {"run_id": _RUN})
        finally:
            await engine.dispose()

    asyncio.run(record())


class _MeasuredInputsChange:
    """Lays the handover ``_WrittenInputsHandover`` wrote over the network, as the publish
    of a fix of the optimal dispatch does."""

    def __init__(self, warehouse: Warehouse, storage: StorageConfig) -> None:
        self._networks = warehouse.networks
        self._handover = _build_inputs_handover(Path(storage.root_path))
        self._parent = self._networks.get_record(_MEASURED).version.version_id

    def run(self) -> None:
        self._networks.update(
            _MEASURED,
            InputsChange(RunAttempt(run_id=_RUN, attempt_id="fix-job"), self._handover),
            "fixed by run",
            parent_version_id=self._parent,
        )

    def count_values_held(self) -> int:
        return sum(
            series.length
            for series in self._networks.get_series_index(_MEASURED).series
            if series.identity.attribute == _CHANGED_ATTRIBUTE
        )


class _MeasuredFixedSolve(_MeasuredInputsChange):
    """Publishes the handover ``_WrittenFixedSolveHandover`` wrote as a solve's results
    beside the inputs it changed, as the publish of an optimise that fixed its optimal
    dispatch does. It copies the dispatch as well as the set points, so it holds twice the
    values it counts."""

    def __init__(self, warehouse: Warehouse, storage: StorageConfig) -> None:
        super().__init__(warehouse, storage)
        self._handover = _build_fixed_solve_handover(Path(storage.root_path))

    def run(self) -> None:
        self._networks.update(
            _MEASURED,
            SolveResult(
                RunAttempt(run_id=_RUN, attempt_id="fix-job"),
                self._handover,
                takes_changed_inputs=True,
            ),
            "solved and fixed by run",
            parent_version_id=self._parent,
        )


_WRITTEN_ATTRIBUTE = "p_min_pu"

_FIRST = "gen_0"

_RENAMED = "gen_renamed"


def _build_series_parquet(root: Path, network: NetworkKey, first_name: str) -> StoredObject:
    return StoredObject(
        _DiskObjectStore(root / "series-change"),
        ObjectKey(f"upload/{network.name}/{first_name}.parquet"),
    )


class _WrittenSeriesParquet:
    """Writes, in DuckDB alone, a series of a new attribute for each generator, for the
    measured network and the warm-up network: once with the first generator under its own
    name, and once under the name the combined write renames it to."""

    def __init__(self, storage: StorageConfig, series_count: int, timestep_count: int) -> None:
        self._root = Path(storage.root_path)
        self._series_count = series_count
        self._timestep_count = timestep_count

    def run(self) -> None:
        for network, count in ((_MEASURED, self._series_count), (_WARM_UP, _WARM_UP_SERIES)):
            for first_name in (_FIRST, _RENAMED):
                self._write(
                    _build_series_parquet(self._root, network, first_name), count, first_name
                )

    def _write(self, parquet: StoredObject, series_count: int, first_name: str) -> None:
        rows = (
            f"SELECT 'Generator' AS {SERIES_COLUMNS[0]}, "
            f"CASE WHEN series = 0 THEN '{first_name}' ELSE 'gen_' || series END "
            f"AS {SERIES_COLUMNS[1]}, '{_WRITTEN_ATTRIBUTE}' AS {SERIES_COLUMNS[2]}, "
            f"timestep::INTEGER AS {SERIES_COLUMNS[3]}, random() AS {SERIES_COLUMNS[4]} "
            f"FROM range({series_count}) s(series), range({self._timestep_count}) t(timestep)"
        )
        with duckdb.connect() as connection:
            connection.register_filesystem(StoredObjectFileSystem(series=parquet))
            connection.execute(f"COPY ({rows}) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})")

    def count_values_held(self) -> int:
        return self._series_count * self._timestep_count


class _MeasuredSeriesWrite:
    """Writes the parquet ``_WrittenSeriesParquet`` wrote, with no components change: what
    ``_MeasuredCombinedWrite`` adds to a series write is the difference."""

    def __init__(self, warehouse: Warehouse, storage: StorageConfig) -> None:
        self._networks = warehouse.networks
        self._root = Path(storage.root_path)
        self._write(_WARM_UP, "warm up series write")

    def _write(self, network: NetworkKey, title: str) -> None:
        parquet = _build_series_parquet(self._root, network, _FIRST)
        self._networks.write_series(network, SeriesChange(parquet), title)

    def run(self) -> None:
        self._write(_MEASURED, "write series")

    def count_values_held(self) -> int:
        return sum(
            series.length
            for series in self._networks.get_series_index(_MEASURED).series
            if series.identity.attribute == _WRITTEN_ATTRIBUTE
        )


class _MeasuredCombinedWrite(_MeasuredSeriesWrite):
    """Renames one generator, adds a bus and writes the parquet ``_WrittenSeriesParquet``
    wrote, as one version, as a save of a draft does."""

    def _write(self, network: NetworkKey, title: str) -> None:
        renamed = PutComponent(
            ComponentModel(component_type="Generator", name=_RENAMED),
            frozenset({SeriesIdentity("Generator", "gen_0", "p_max_pu")}),
        )
        added = PutComponent(ComponentModel(component_type="Bus", name="edited"))
        change = ComponentsChange(
            removed_components=frozenset({ComponentKey(name="gen_0", component_type="Generator")}),
            put_components=(renamed, added),
        )
        self._networks.write_series(
            network,
            SeriesChange(_build_series_parquet(self._root, network, _RENAMED)),
            title,
            components_change=change,
        )


def _build_measured_call(
    warehouse: Warehouse,
    storage: StorageConfig,
    series_count: int,
    timestep_count: int,
    call: MeasuredCall,
) -> (
    _MeasuredAdd
    | _MeasuredRead
    | _MeasuredSeriesAggregates
    | _MeasuredUpdate
    | _MeasuredChange
    | _WrittenInputsHandover
    | _MeasuredInputsChange
    | _WrittenSeriesParquet
    | _MeasuredSeriesWrite
):
    if call is MeasuredCall.ADD:
        return _MeasuredAdd(warehouse, series_count, timestep_count)
    if call is MeasuredCall.SERIES_AGGREGATES:
        return _MeasuredSeriesAggregates(warehouse)
    if call is MeasuredCall.UPDATE:
        return _MeasuredUpdate(warehouse)
    if call is MeasuredCall.CHANGE:
        return _MeasuredChange(warehouse)
    if call is MeasuredCall.WRITE_INPUTS_HANDOVER:
        return _WrittenInputsHandover(storage, series_count, timestep_count)
    if call is MeasuredCall.INPUTS_CHANGE:
        return _MeasuredInputsChange(warehouse, storage)
    if call is MeasuredCall.WRITE_FIXED_SOLVE_HANDOVER:
        return _WrittenFixedSolveHandover(storage, series_count, timestep_count)
    if call is MeasuredCall.FIXED_SOLVE:
        return _MeasuredFixedSolve(warehouse, storage)
    if call is MeasuredCall.WRITE_SERIES_PARQUET:
        return _WrittenSeriesParquet(storage, series_count, timestep_count)
    if call is MeasuredCall.SERIES_WRITE:
        return _MeasuredSeriesWrite(warehouse, storage)
    if call is MeasuredCall.COMBINED_WRITE:
        return _MeasuredCombinedWrite(warehouse, storage)
    return _MeasuredRead(warehouse)


def main(
    storage: StorageConfig, series_count: int, timestep_count: int, call: MeasuredCall
) -> None:
    warehouse = build_warehouse(build_warehouse_dependencies(storage))
    measured = _build_measured_call(warehouse, storage, series_count, timestep_count, call)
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
