"""Write a storage root holding one network of the published ``elec.nc`` shape, solved.

Usage: ``uv run python ci_scripts/build_elec_scale_fixture.py --root PATH [--buses N]
[--generators N] [--loads N] [--snapshots N] [--seed N] [--memory-limit-bytes N]``

No copy of ``elec.nc`` is needed and no credentials reach a workflow. The defaults are the
shape the release tracker records for that file: 5,392 buses, 26,803 generators, 3,000
loads and 8,760 hourly snapshots. Nothing here is committed.

The series come from ``ci_scripts/synthetic_inputs.py``, which answers the same values for
the same arguments, so a rerun writes the same network.

**Only a renewable carrier stores an availability series.** A generator on ``onwind``,
``offwind``, ``solar`` or ``ror`` stores an hourly ``p_max_pu``; one on ``CCGT``, ``OCGT``,
``coal``, ``lignite``, ``nuclear``, ``oil`` or ``biomass`` stores none, so a read of its
availability substitutes the registry's static default. A fixture where every generator
stored a series would hide the cost that the expanded defaults of #3131 and #3132 add.

The solve is made up, not run. No stored number becomes a Python object on either write
path: DuckDB holds the long tables and numpy holds each series, so the row count is bounded
by the disk and not by memory. ``Generator.p`` is the capacity times a fixed share times
the availability of the same cell, so no dispatch exceeds what its generator could reach.

The measures are not written here. ``run_measures_backfill`` writes every measure the
framework declares, which is the path a measure read takes.
"""

from __future__ import annotations

import argparse
import json
import os
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING, Any

import numpy as np
import numpy.typing as npt
import pandas as pd
from synthetic_inputs import load, solar, wind
from tz_ps_testing.expression_cases import AVAILABILITY_DEFAULT

if TYPE_CHECKING:
    from duckdb import DuckDBPyConnection
    from tz_ps_models import NetworkKey

ELEC_BUSES = 5_392

ELEC_GENERATORS = 26_803

ELEC_LOADS = 3_000

ELEC_SNAPSHOTS = 8_760

SEED = 20261207

BUILD_MEMORY_LIMIT_BYTES = 4 * 1024**3
"""What DuckDB may hold while it builds the fixture, which is not the limit the benchmark
reads it under."""

PROJECT = "Demo"

NETWORK = "elec"

FRAMEWORK = "pypsa"

_RENEWABLE_CARRIERS = ("wind", "onwind", "offwind", "solar", "ror")
"""``wind`` sits beside ``onwind`` and ``offwind`` because the catalogue's filters read
both ``carrier = 'wind'`` and ``carrier like '*wind*'``, which must select different parts
of the network and neither all of it nor none."""

_THERMAL_CARRIERS = ("CCGT", "OCGT", "coal", "lignite", "nuclear", "oil", "biomass")

CARRIERS = (*_RENEWABLE_CARRIERS, *_THERMAL_CARRIERS)

_EMISSIONS = {
    "wind": 0.0,
    "onwind": 0.0,
    "offwind": 0.0,
    "solar": 0.0,
    "ror": 0.0,
    "CCGT": 0.187,
    "OCGT": 0.187,
    "coal": 0.34,
    "lignite": 0.406,
    "nuclear": 0.0,
    "oil": 0.248,
    "biomass": 0.0,
}

_MARGINAL_COST = {
    "wind": 1.8,
    "onwind": 1.5,
    "offwind": 2.0,
    "solar": 0.01,
    "ror": 0.5,
    "CCGT": 45.0,
    "OCGT": 65.0,
    "coal": 30.0,
    "lignite": 25.0,
    "nuclear": 8.0,
    "oil": 90.0,
    "biomass": 40.0,
}

_CAPITAL_COST = {
    "wind": 14.0,
    "onwind": 12.0,
    "offwind": 24.0,
    "solar": 8.0,
    "ror": 18.0,
    "CCGT": 26.0,
    "OCGT": 20.0,
    "coal": 35.0,
    "lignite": 30.0,
    "nuclear": 60.0,
    "oil": 22.0,
    "biomass": 28.0,
}
"""The values sit on both sides of 20 and of 30, the two thresholds the catalogue's four
cost filters compare against, so each of those cases selects part of the generators and not
all or none. ``OCGT`` is exactly 20.0 and ``lignite`` exactly 30.0, so ``<= 20`` selects a
different set from ``< 20``, and ``>= 30`` from ``> 30``."""

_CAPACITY = {
    "wind": 150.0,
    "onwind": 120.0,
    "offwind": 300.0,
    "solar": 90.0,
    "ror": 40.0,
    "CCGT": 400.0,
    "OCGT": 150.0,
    "coal": 600.0,
    "lignite": 500.0,
    "nuclear": 1_000.0,
    "oil": 80.0,
    "biomass": 60.0,
}

_SERIES_PART_COMPONENTS = 250
"""How many components' whole year reaches DuckDB in one insert."""

_OBJECTIVE = 1.0e9

_STAGED_SERIES_KEY = "upload/elec-scale-fixture/series.parquet"

_HANDOVER_PREFIX = "handover/elec-scale-fixture/0/output"

_SELECT_INPUT_SERIES = """
    SELECT 'Generator' AS component_type, generators.component_name,
           'p_max_pu' AS attribute, availability.timestep_index, availability.value
    FROM availability JOIN generators USING (component_index)
    UNION ALL
    SELECT 'Load', loads.component_name, 'p_set', demand.timestep_index, demand.value
    FROM demand JOIN loads USING (component_index)
"""

REACTIVE_GENERATOR_STEP = 10
"""One generator in ten stores a reactive power, so the case that reads ``Generator.q``
selects part of the network. Storing it for every generator would add as many numbers again
as the dispatch holds."""

_REACTIVE_SHARE_OF_DISPATCH = 0.3

_SELECT_DISPATCH = """
    SELECT 'Generator' AS component_type, generators.component_name, 'p' AS attribute,
           CAST(steps.range AS INTEGER) AS timestep_index,
           generators.capacity * generators.share
               * coalesce(availability.value, {availability_default}) AS value
    FROM generators
    CROSS JOIN range({snapshots}) AS steps
    LEFT JOIN availability
        ON availability.component_index = generators.component_index
       AND availability.timestep_index = steps.range
    UNION ALL
    SELECT 'Generator', generators.component_name, 'q',
           CAST(steps.range AS INTEGER),
           generators.capacity * generators.share * {reactive_share}
               * coalesce(availability.value, {availability_default})
    FROM generators
    CROSS JOIN range({snapshots}) AS steps
    LEFT JOIN availability
        ON availability.component_index = generators.component_index
       AND availability.timestep_index = steps.range
    WHERE generators.component_index % {reactive_step} = 0
"""


@dataclass(frozen=True)
class Shape:
    buses: int = ELEC_BUSES
    generators: int = ELEC_GENERATORS
    loads: int = ELEC_LOADS
    snapshots: int = ELEC_SNAPSHOTS
    seed: int = SEED
    memory_limit_bytes: int = BUILD_MEMORY_LIMIT_BYTES

    def build_times(self) -> pd.DatetimeIndex:
        return pd.date_range("2030-01-01", periods=self.snapshots, freq="h")


@dataclass(frozen=True)
class FixtureReport:
    version_id: str
    input_values: int
    dispatch_values: int
    measures_by_version: dict[str, tuple[str, ...]]
    seconds: float

    def build_lines(self) -> list[str]:
        measures = ", ".join(
            f"{version}: {len(names)}"
            for version, names in sorted(self.measures_by_version.items())
        )
        return [
            f"version {self.version_id}",
            f"input series values {self.input_values:,}",
            f"dispatch values {self.dispatch_values:,}",
            f"measures written {measures or 'none'}",
            f"seconds {self.seconds:.1f}",
        ]


def build_carrier_name(index: int) -> str:
    """Which carrier the generator at ``index`` is on, so the split between renewable and
    thermal is fixed and a rerun gives the same one."""
    return CARRIERS[index % len(CARRIERS)]


def is_renewable(carrier: str) -> bool:
    return carrier in _RENEWABLE_CARRIERS


def build_generator_name(index: int) -> str:
    return f"gen {index:06d}"


def build_bus_name(index: int) -> str:
    return f"bus {index:05d}"


def build_load_name(index: int) -> str:
    return f"load {index:05d}"


def calculate_availability(
    shape: Shape, index: int, times: pd.DatetimeIndex
) -> npt.NDArray[np.float64]:
    """One renewable generator's hourly availability, from the shared synthetic series: a
    solar profile on ``solar`` and a wind profile on the rest."""
    carrier = build_carrier_name(index)
    if carrier == "solar":
        return np.asarray(solar(times, shape.seed + index), dtype=np.float64)
    level = 1.5 if carrier == "offwind" else 0.0
    return np.asarray(wind(times, shape.seed + index, level=level), dtype=np.float64)


def calculate_demand(shape: Shape, index: int, times: pd.DatetimeIndex) -> npt.NDArray[np.float64]:
    return np.asarray(load(times, shape.seed + 1_000_000 + index, mean=120.0), dtype=np.float64)


def main(argv: Sequence[str] | None = None) -> int:
    arguments = _parse_arguments(argv)
    root = Path(arguments.root).resolve()
    _configure_storage(root)
    report = write_fixture(_build_shape(arguments))
    print(f"wrote {PROJECT}/{NETWORK} to {root}")
    for line in report.build_lines():
        print(f"  {line}")
    return 0


def _parse_arguments(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, help="the storage root to write")
    parser.add_argument("--buses", type=int, default=ELEC_BUSES)
    parser.add_argument("--generators", type=int, default=ELEC_GENERATORS)
    parser.add_argument("--loads", type=int, default=ELEC_LOADS)
    parser.add_argument("--snapshots", type=int, default=ELEC_SNAPSHOTS)
    parser.add_argument("--seed", type=int, default=SEED)
    parser.add_argument("--memory-limit-bytes", type=int, default=BUILD_MEMORY_LIMIT_BYTES)
    return parser.parse_args(argv)


def _build_shape(arguments: argparse.Namespace) -> Shape:
    return Shape(
        buses=arguments.buses,
        generators=arguments.generators,
        loads=arguments.loads,
        snapshots=arguments.snapshots,
        seed=arguments.seed,
        memory_limit_bytes=arguments.memory_limit_bytes,
    )


def _configure_storage(root: Path) -> None:
    """The config reaches the composition root through its one environment variable, so the
    backfill below runs against the root this write filled."""
    root.mkdir(parents=True, exist_ok=True)
    os.environ["TZ_PS_CONDUCTOR_CONFIG"] = json.dumps(
        {"storage": {"root_path": str(root), "warehouse_kind": "GIT"}}
    )


def write_fixture(shape: Shape) -> FixtureReport:
    from tz_ps_models import NetworkKey

    from tz_ps_conductor.dependencies import run_measures_backfill

    started = time.monotonic()
    key = NetworkKey(project=PROJECT, name=NETWORK)
    _create_network(key, shape)
    with _open_scratch_database(shape) as connection:
        _create_component_tables(connection, shape)
        input_values = _insert_input_series(connection, shape)
        _write_input_series(connection, key)
        version_id = _write_made_up_results(connection, key, shape)
    run_measures_backfill()
    written = _read_written_measures(key)
    return FixtureReport(
        version_id,
        input_values,
        _calculate_result_value_count(shape),
        written,
        time.monotonic() - started,
    )


def _calculate_result_value_count(shape: Shape) -> int:
    """The dispatch of every generator, and the reactive power of one in ten."""
    reactive = len(range(0, shape.generators, REACTIVE_GENERATOR_STEP))
    return (shape.generators + reactive) * shape.snapshots


def _read_written_measures(key: NetworkKey) -> dict[str, tuple[str, ...]]:
    """The measures each solved version holds once the backfill has run. A failed backfill
    leaves the measure rows a measure case reads absent, and every such case then refuses
    rather than answering, so the build fails here instead."""
    from tz_ps_models import RunValueKind

    from tz_ps_conductor.dependencies import get_warehouse
    from tz_ps_conductor.network_walk import list_succeeded_version_ids

    networks = get_warehouse().networks
    written = {
        str(version): tuple(
            held.name
            for held in networks.list_run_value_names(key, version_id=version)
            if held.kind is RunValueKind.MEASURE
        )
        for version in list_succeeded_version_ids(networks, key)
    }
    if not any(written.values()):
        raise RuntimeError("the measures backfill wrote no measure, so no measure case can answer")
    return written


def _create_network(key: NetworkKey, shape: Shape) -> None:
    from tz_ps_models import NetworkModel, ProjectModel

    from tz_ps_conductor.dependencies import get_warehouse

    warehouse = get_warehouse()
    if not warehouse.projects.exists(key.project):
        warehouse.projects.create(ProjectModel(name=key.project))
    network = NetworkModel(
        project_name=key.project,
        name=key.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(held.isoformat() for held in shape.build_times()),
    )
    for component in _iterate_components(shape):
        network.add_or_replace(component)
    warehouse.networks.add(network, "create")


def _iterate_components(shape: Shape) -> Iterator[Any]:
    from tz_ps_models import ComponentModel

    for index in range(shape.buses):
        yield ComponentModel(name=build_bus_name(index), component_type="Bus")
    for carrier in CARRIERS:
        yield _build_component(carrier, "Carrier", {"co2_emissions": _EMISSIONS[carrier]})
    for index in range(shape.generators):
        yield _build_generator(index, shape.buses)
    for index in range(shape.loads):
        yield _build_component(
            build_load_name(index), "Load", {"bus": build_bus_name(index % shape.buses)}
        )


def _build_generator(index: int, buses: int) -> Any:
    carrier = build_carrier_name(index)
    return _build_component(
        build_generator_name(index),
        "Generator",
        {
            "bus": build_bus_name(index % buses),
            "carrier": carrier,
            "p_nom": _CAPACITY[carrier],
            "marginal_cost": _MARGINAL_COST[carrier],
            "capital_cost": _CAPITAL_COST[carrier],
        },
    )


def _build_component(name: str, component_type: str, body: dict[str, Any]) -> Any:
    """The attributes go in as one mapping, because a framework's attribute is an extra
    field that ``ComponentModel`` does not declare."""
    from tz_ps_models import ComponentModel

    return ComponentModel(name=name, component_type=component_type, **body)


@contextmanager
def _open_scratch_database(shape: Shape) -> Iterator[DuckDBPyConnection]:
    """The long tables live in a database file, so a year of every generator never has to
    fit in memory."""
    import duckdb
    from tz_ps_duckdb_filesystem import build_connection_settings

    with TemporaryDirectory(prefix="elec-scale-") as scratch:
        settings = build_connection_settings(shape.memory_limit_bytes, Path(scratch) / "spill")
        with duckdb.connect(str(Path(scratch) / "fixture.duckdb")) as connection:
            for name, value in settings:
                connection.execute(f"SET {name} = '{value}'")
            yield connection


def _create_component_tables(connection: DuckDBPyConnection, shape: Shape) -> None:
    connection.execute(
        "CREATE TABLE generators (component_index INTEGER, component_name VARCHAR, "
        "capacity DOUBLE, share DOUBLE)"
    )
    connection.executemany("INSERT INTO generators VALUES (?, ?, ?, ?)", _list_generators(shape))
    connection.execute("CREATE TABLE loads (component_index INTEGER, component_name VARCHAR)")
    connection.executemany(
        "INSERT INTO loads VALUES (?, ?)",
        [(index, build_load_name(index)) for index in range(shape.loads)],
    )
    for table in ("availability", "demand"):
        connection.execute(
            f"CREATE TABLE {table} (component_index INTEGER, timestep_index INTEGER, value DOUBLE)"
        )


def _list_generators(shape: Shape) -> list[tuple[int, str, float, float]]:
    shares = np.round(np.random.default_rng(shape.seed).uniform(0.2, 0.9, shape.generators), 4)
    return [
        (
            index,
            build_generator_name(index),
            _CAPACITY[build_carrier_name(index)],
            float(shares[index]),
        )
        for index in range(shape.generators)
    ]


def _insert_input_series(connection: DuckDBPyConnection, shape: Shape) -> int:
    times = shape.build_times()
    renewables = [
        index for index in range(shape.generators) if is_renewable(build_carrier_name(index))
    ]
    written = _insert_series_parts(
        connection,
        "availability",
        renewables,
        lambda index: calculate_availability(shape, index, times),
    )
    return written + _insert_series_parts(
        connection,
        "demand",
        list(range(shape.loads)),
        lambda index: calculate_demand(shape, index, times),
    )


def _insert_series_parts(
    connection: DuckDBPyConnection,
    table: str,
    indexes: Sequence[int],
    read_values: Callable[[int], npt.NDArray[np.float64]],
) -> int:
    written = 0
    for start in range(0, len(indexes), _SERIES_PART_COMPONENTS):
        part = indexes[start : start + _SERIES_PART_COMPONENTS]
        frame = _build_series_frame(part, [read_values(index) for index in part])
        connection.register("part", frame)
        connection.execute(f"INSERT INTO {table} SELECT * FROM part")
        connection.unregister("part")
        written += len(frame)
    return written


def _build_series_frame(
    indexes: Sequence[int], values: Sequence[npt.NDArray[np.float64]]
) -> pd.DataFrame:
    """Every column is one numpy array, so no stored number becomes a Python object."""
    steps = len(values[0])
    return pd.DataFrame(
        {
            "component_index": np.repeat(np.asarray(indexes, dtype=np.int32), steps),
            "timestep_index": np.tile(np.arange(steps, dtype=np.int32), len(indexes)),
            "value": np.concatenate(values),
        }
    )


def _write_input_series(connection: DuckDBPyConnection, key: NetworkKey) -> None:
    from tz_ps_datawarehouse import SeriesChange
    from tz_ps_models import ObjectKey
    from tz_ps_ports import StoredObject

    from tz_ps_conductor.dependencies import get_object_store, get_warehouse

    staged = StoredObject(get_object_store(), ObjectKey(_STAGED_SERIES_KEY))
    try:
        _copy_to_series(connection, staged, _SELECT_INPUT_SERIES)
        get_warehouse().networks.write_series(key, SeriesChange(staged), "input series")
    finally:
        staged.discard()


def _copy_to_series(connection: DuckDBPyConnection, target: Any, select: str) -> None:
    """DuckDB refuses a second filesystem under one name, so each target is unregistered
    again and this script writes two objects over one connection."""
    from tz_ps_duckdb_filesystem import (
        PARQUET_COPY_OPTIONS,
        PROTOCOL,
        SERIES_URL,
        StoredObjectFileSystem,
    )
    from tz_ps_models import SERIES_COLUMNS

    connection.register_filesystem(StoredObjectFileSystem(series=target))
    try:
        columns = ", ".join(SERIES_COLUMNS)
        connection.execute(
            f"COPY (SELECT {columns} FROM ({select})) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})"
        )
    finally:
        connection.unregister_filesystem(PROTOCOL)


def _write_made_up_results(connection: DuckDBPyConnection, key: NetworkKey, shape: Shape) -> str:
    from tz_ps_datawarehouse import SolveResult

    from tz_ps_conductor.dependencies import get_warehouse

    handover = _build_solved_handover(shape)
    try:
        _copy_to_series(connection, handover.series, _build_dispatch_select(shape))
        attempt = _submit_the_run(key)
        networks = get_warehouse().networks
        written = networks.update(
            key,
            SolveResult(attempt, handover),
            "made-up results",
            parent_version_id=networks.get_record(key).version.version_id,
        )
        _record_the_outcome(attempt.attempt_id, written.version_id)
    finally:
        # The warehouse keeps its own copy, so the handover would otherwise double the
        # bytes of the root the benchmark ships.
        handover.discard()
    return written.version_id


def _build_dispatch_select(shape: Shape) -> str:
    return _SELECT_DISPATCH.format(
        snapshots=shape.snapshots,
        reactive_share=_REACTIVE_SHARE_OF_DISPATCH,
        reactive_step=REACTIVE_GENERATOR_STEP,
        availability_default=AVAILABILITY_DEFAULT,
    )


def _build_solved_handover(shape: Shape) -> Any:
    from tz_ps_models import ObjectKey
    from tz_ps_ports import NetworkHandover
    from tz_ps_testing.solved_handover import write_solved_handover

    from tz_ps_conductor.dependencies import get_object_store

    # The store on disk, never an in-memory one: the dispatch of the published shape is
    # about 258 million rows, and an in-memory store holds the whole parquet as bytes.
    handover = NetworkHandover(
        get_object_store(),
        topology=ObjectKey(f"{_HANDOVER_PREFIX}/topology.json"),
        series=ObjectKey(f"{_HANDOVER_PREFIX}/series.parquet"),
    )
    return write_solved_handover(
        handover,
        timesteps=tuple(held.isoformat() for held in shape.build_times()),
        metadata={"objective": _OBJECTIVE},
        statics=_list_optimal_capacities(shape),
        framework_name=FRAMEWORK,
    )


def _list_optimal_capacities(shape: Shape) -> list[dict[str, Any]]:
    from tz_ps_models import Parameter, ValueKind

    return [
        {
            "component_type": "Generator",
            "component_name": build_generator_name(index),
            **Parameter(
                attribute="p_nom_opt",
                values=(_CAPACITY[build_carrier_name(index)],),
                value_kind=ValueKind.CONSTANT,
            ).model_dump(mode="json"),
        }
        for index in range(shape.generators)
    ]


def _submit_the_run(key: NetworkKey) -> Any:
    """The run the version names. The measures backfill lists the succeeded runs, so a
    version whose run no store holds gains no measure."""
    from tz_ps_datawarehouse import RunRequest
    from tz_ps_models import NetworkRef, NewVersionTarget, RunAttempt, StoredVersionInput

    from tz_ps_conductor.dependencies import get_persistence, get_warehouse

    version_id = get_warehouse().networks.get_record(key).version.version_id
    store = get_persistence().run_store
    submission = store.submit(
        RunRequest(
            method="optimize",
            input=StoredVersionInput(
                network=NetworkRef(project=key.project, name=key.name, version_id=version_id)
            ),
            target=NewVersionTarget(),
        )
    )
    store.mark_running(submission.job_id)
    return RunAttempt(run_id=submission.run_id, attempt_id=submission.job_id)


def _record_the_outcome(job_id: str, version_id: str) -> None:
    from tz_ps_models import Outcome, VersionId

    from tz_ps_conductor.dependencies import get_persistence

    get_persistence().run_store.record_outcome(
        job_id, Outcome.build_success(), output_version_id=VersionId(version_id)
    )


if __name__ == "__main__":
    raise SystemExit(main())
