"""The performance tests of design section 12. Each asserts how a time grows, never a
time itself, so it passes on any machine. ``make test-performance`` runs them; the
default run leaves them out, because together they take minutes."""

from __future__ import annotations

import asyncio
import json
import statistics
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from time import perf_counter
from typing import Any

import duckdb
import pytest
from sqlalchemy import text
from sqlalchemy.engine import URL
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import (
    SolveResult,
    StorageConfig,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._labels import KEYFRAME_NUMBER
from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import find_version
from tz_ps_datawarehouse.config import DEFAULT_KEYFRAME_INTERVAL
from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL, StoredObjectFileSystem
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    Framework,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    Parameter,
    ParameterType,
    ProjectModel,
    RunAttempt,
    SeriesSupport,
    ValueType,
    VersionId,
)
from tz_ps_ports import NetworkHandover
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

pytestmark = pytest.mark.performance

FRAMEWORK = "performance_fw"
PROJECT = "acme"
KEY = NetworkKey(project=PROJECT, name="baseline")
COMPONENTS = 1000
INPUT_SERIES = ("p_max_pu", "p_min_pu")
OUTPUT_SERIES = tuple(f"p_{index}" for index in range(8))
TIMESTEPS = tuple(f"t{index}" for index in range(24))
"""A day, not a year: every compared pair holds the same numbers, so the length moves both
sides alike, and a year would make the thousand saves take hours."""

EDITED = ComponentKey(name="g0000", component_type="Generator")
SLOWER_AT_MOST = 2.0
"""Design section 12: the larger history may take at most twice the smaller one."""
REPEATS = 5
SOLVES = 100


def _parameter_type(name: str, *, is_output: bool, support: SeriesSupport) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=support,
        display_name=name,
        is_output_field=is_output,
    )


class _PerformanceFramework(Framework):
    """A generator with one input scalar, two input series and eight output series."""

    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        optional = SeriesSupport.OPTIONAL
        inputs = tuple(
            _parameter_type(name, is_output=False, support=optional) for name in INPUT_SERIES
        )
        outputs = tuple(
            _parameter_type(name, is_output=True, support=optional) for name in OUTPUT_SERIES
        )
        scalar = _parameter_type("p_nom", is_output=False, support=SeriesSupport.NONE)
        generator = ComponentType(
            name="Generator",
            framework_name=FRAMEWORK,
            url_token="generators",
            parameter_types=(scalar, *inputs, *outputs),
        )
        return (generator,)

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture(scope="module", autouse=True)
def framework() -> Iterator[Framework]:
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr("tz_ps_models.framework._frameworks", {})
        yield Framework.register(_PerformanceFramework())


def _build_network(name: str = KEY.name) -> NetworkModel:
    """1,000 generators with 2,000 input series."""
    network = NetworkModel(
        project_name=PROJECT, name=name, framework_name=FRAMEWORK, timesteps=TIMESTEPS
    )
    capable = frozenset(INPUT_SERIES)
    numbers = tuple(float(index) / len(TIMESTEPS) for index in range(len(TIMESTEPS)))
    for index in range(COMPONENTS):
        generator = ComponentModel.model_validate(
            {"name": f"g{index:04d}", "component_type": "Generator", "p_nom": 100.0}
        )
        network.add_or_replace(generator)
        for attribute in INPUT_SERIES:
            generator.set_parameter(Parameter(attribute=attribute, values=numbers), capable=capable)
    return network


def _open_warehouse(url: str) -> Warehouse:
    warehouse = build_warehouse(
        StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=url)
    )
    warehouse.projects.create(ProjectModel(name=PROJECT))
    return warehouse


def _time(call: Callable[[], object]) -> float:
    """The median of several calls, so one slow call moves nothing."""
    durations = []
    for _ in range(REPEATS):
        started = perf_counter()
        call()
        durations.append(perf_counter() - started)
    return statistics.median(durations)


@dataclass(frozen=True)
class _Growth:
    smaller: float
    larger: float

    @property
    def ratio(self) -> float:
        return self.larger / self.smaller

    def print(self, name: str) -> None:
        print(f"{name}: {self.smaller:.4f} s, then {self.larger:.4f} s, ratio {self.ratio:.2f}")


@dataclass
class _History:
    """Times taken on one network with a short history and again with a long one."""

    warehouse: Warehouse
    url: str
    network: NetworkModel
    timings: dict[str, list[float]]
    changed_rows: list[int]
    """For the version before the current one: the rows its read applies past its keyframe."""

    def save_until(self, version_number: int) -> None:
        while self.current_number < version_number:
            self.save_one_attribute()

    def save_one_attribute(self) -> None:
        edited = self.network.find_component(EDITED)
        assert edited is not None
        edited.p_nom = float(self.current_number)
        self.warehouse.networks.update(KEY, self.network, "edit one attribute")

    @property
    def current_number(self) -> int:
        return self.warehouse.networks.get_record(KEY).version.version_number

    def read(self, version_number: int) -> None:
        self.warehouse.networks.get_version(KEY, version_id=VersionId(str(version_number)))

    def record(self, name: str, call: Callable[[], object]) -> None:
        call()
        self.timings.setdefault(name, []).append(_time(call))

    def count_changed_rows(self, version_number: int) -> None:
        changed = asyncio.run(_count_rows_past_the_keyframe(self.url, version_number))
        self.changed_rows.append(changed)

    def growth(self, name: str) -> _Growth:
        smaller, larger = self.timings[name]
        growth = _Growth(smaller, larger)
        growth.print(name)
        return growth


@pytest.fixture(scope="module")
def module_database(postgresql_server: URL) -> Iterator[str]:
    database = f"performance_{uuid.uuid4().hex}"
    _run_as_administrator(postgresql_server, f'CREATE DATABASE "{database}"')
    yield postgresql_server.set(database=database).render_as_string(hide_password=False)
    _run_as_administrator(postgresql_server, f'DROP DATABASE "{database}" WITH (FORCE)')


def _run_as_administrator(server: URL, statement: str) -> None:
    async def run() -> None:
        engine = create_async_engine(server, isolation_level="AUTOCOMMIT", poolclass=NullPool)
        try:
            async with engine.connect() as connection:
                await connection.exec_driver_sql(statement)
        finally:
            await engine.dispose()

    asyncio.run(run())


@pytest.fixture(scope="module")
def history(module_database: str, framework: Framework) -> Iterator[_History]:
    """Each time is taken twice: at about ten versions, and again at about a thousand."""
    warehouse = _open_warehouse(module_database)
    try:
        built = _History(warehouse, module_database, _build_network(), {}, [])
        warehouse.networks.add(built.network, "create network")
        for current, later in ((10, 20), (1000, 1010)):
            _take_the_times(built, current, later)
        yield built
    finally:
        warehouse.stop()


def _take_the_times(history: _History, current: int, later: int) -> None:
    history.save_until(current)
    history.record("a read of the current version", lambda: history.read(current))
    history.record("a person's save of one attribute", history.save_one_attribute)
    history.save_until(later)
    history.record("a read of version 10", lambda: history.read(10))
    history.record("a read of the version before the current one", lambda: history.read(later - 1))
    history.count_changed_rows(later - 1)


_NETWORK_ID = """
SELECT n.network_id FROM network n JOIN project p ON p.project_id = n.project_id
WHERE p.name = :project AND n.name = :name
"""

_ROWS_CHANGED_ON_THE_SEGMENT = """
SELECT (SELECT count(*) FROM component WHERE network_id = :network AND added_in = ANY(:segment))
     + (SELECT count(*) FROM value WHERE network_id = :network AND added_in = ANY(:segment))
     + (SELECT count(*) FROM component_removal
        WHERE network_id = :network AND removed_in = ANY(:segment))
     + (SELECT count(*) FROM value_removal
        WHERE network_id = :network AND removed_in = ANY(:segment))
"""


async def _count_rows_past_the_keyframe(url: str, version_number: int) -> int:
    """The rows the adapter's own lineage adds to and drops from the snapshot it starts
    from. Unlike a time, the count does not depend on the machine."""
    engine = create_async_engine(url, poolclass=NullPool)
    try:
        async with engine.connect() as connection:
            names = {"project": KEY.project, "name": KEY.name}
            network_id = (await connection.execute(text(_NETWORK_ID), names)).scalar_one()
            found = await find_version(connection, network_id, version_number)
            assert found is not None
            keyframe_number = found.row._mapping[KEYFRAME_NUMBER]
            numbers = [number for number in found.row.ancestors if number > keyframe_number]
            segment = {"network": network_id, "segment": numbers}
            changed = await connection.execute(text(_ROWS_CHANGED_ON_THE_SEGMENT), segment)
            return int(changed.scalar_one())
    finally:
        await engine.dispose()


def test_a_read_of_the_current_version_does_not_slow_with_history(history: _History) -> None:
    assert history.growth("a read of the current version").ratio <= SLOWER_AT_MOST


def test_a_read_of_an_old_version_does_not_slow_as_later_versions_are_saved(
    history: _History,
) -> None:
    assert history.growth("a read of version 10").ratio <= SLOWER_AT_MOST


def test_a_read_of_a_version_far_from_the_first_does_not_slow_with_history(
    history: _History,
) -> None:
    """Not current, so it reads its keyframe and the changes since."""
    assert history.growth("a read of the version before the current one").ratio <= SLOWER_AT_MOST


def test_a_read_of_a_version_far_from_the_first_applies_at_most_n_changes(
    history: _History,
) -> None:
    """The time above barely moves without keyframes, because building the model in Python
    takes most of it; this count is what keyframes bound."""
    smaller, larger = history.changed_rows
    print(f"rows past the keyframe: {smaller}, then {larger}")
    assert larger < DEFAULT_KEYFRAME_INTERVAL


def test_a_save_of_one_attribute_does_not_slow_with_history(history: _History) -> None:
    assert history.growth("a person's save of one attribute").ratio <= SLOWER_AT_MOST


def test_a_run_save_grows_no_faster_than_its_output_series(postgresql_url: str) -> None:
    """1,000 output series, then 8,000, each on a network of its own."""
    # Arrange
    warehouse = _open_warehouse(postgresql_url)
    try:
        # Act
        times = {
            attributes: statistics.median(
                _time_a_run(warehouse, f"n{attributes}-{index}", OUTPUT_SERIES[:attributes])
                for index in range(3)
            )
            for attributes in (1, len(OUTPUT_SERIES))
        }
    finally:
        warehouse.stop()

    # Assert
    growth = _Growth(times[1], times[len(OUTPUT_SERIES)])
    growth.print("a run's save")
    assert growth.ratio <= len(OUTPUT_SERIES)


def _time_a_run(warehouse: Warehouse, name: str, attributes: tuple[str, ...]) -> float:
    key = NetworkKey(project=PROJECT, name=name)
    first = warehouse.networks.add(_build_network(name), "create network")
    handover = _write_solved_handover(attributes)
    started = perf_counter()
    warehouse.networks.update(
        key,
        SolveResult(RunAttempt(run_id=f"run-{name}", attempt_id=f"job-{name}"), handover),
        "results",
        parent_version_id=first.version_id,
    )
    return perf_counter() - started


def _write_solved_handover(attributes: tuple[str, ...]) -> NetworkHandover:
    """The parquet is built inside DuckDB: eight thousand series through Python would
    take longer than the save under test."""
    prefix = f"handover/{uuid.uuid4().hex}/output"
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey(f"{prefix}/topology.json"),
        series=ObjectKey(f"{prefix}/series.parquet"),
    )
    document = {"status": "succeeded", "metadata": {}, "timesteps": list(TIMESTEPS)}
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps({**document, "parameters": []}).encode("utf-8"))
    names = ", ".join(f"('{attribute}')" for attribute in attributes)
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=handover.series))
        connection.execute(
            "COPY (SELECT 'Generator' AS component_type, printf('g%04d', component) "
            "AS component_name, attribute, CAST(timestep AS INTEGER) AS timestep_index, "
            "CAST(timestep AS DOUBLE) AS value "
            f"FROM range({COMPONENTS}) AS c(component), (VALUES {names}) AS a(attribute), "
            f"range({len(TIMESTEPS)}) AS t(timestep)) "
            f"TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})"
        )
    return handover


_INPUT_BYTES = """
SELECT CAST(coalesce(sum(pg_column_size(v.*)), 0) AS bigint) FROM value v WHERE NOT is_output
"""

_TABLE_BYTES = """
SELECT CAST(coalesce(sum(pg_total_relation_size(c.oid)), 0) AS bigint) FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r'
"""

INPUTS_AT_MOST = 10 * 1024 * 1024


def test_a_hundred_solves_copy_no_input_and_grow_the_database_linearly(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    """Design section 12 asks that nothing but the outputs grow. Each solve here passes
    the keyframe interval, so each also writes a keyframe; that grows linearly too."""
    # Arrange
    warehouse = _open_warehouse(postgresql_url)
    handover = _write_solved_handover(OUTPUT_SERIES[:1])
    try:
        warehouse.networks.add(_build_network(), "create network")
        inputs = [read_postgresql(postgresql_url, _INPUT_BYTES)[0][0]]
        sizes = [read_postgresql(postgresql_url, _TABLE_BYTES)[0][0]]

        # Act
        for half in range(2):
            for index in range(SOLVES // 2):
                _solve_the_current_version(warehouse, handover, f"{half}-{index}")
            inputs.append(read_postgresql(postgresql_url, _INPUT_BYTES)[0][0])
            sizes.append(read_postgresql(postgresql_url, _TABLE_BYTES)[0][0])
    finally:
        warehouse.stop()

    # Assert
    first_half, second_half = sizes[1] - sizes[0], sizes[2] - sizes[1]
    print(f"input bytes {inputs}; table bytes {sizes}")
    assert inputs[0] == inputs[-1] <= INPUTS_AT_MOST
    assert second_half <= 1.25 * first_half


def _solve_the_current_version(warehouse: Warehouse, handover: NetworkHandover, name: str) -> None:
    current = warehouse.networks.get_record(KEY).version.version_id
    warehouse.networks.update(
        KEY,
        SolveResult(RunAttempt(run_id=f"run-{name}", attempt_id=f"job-{name}"), handover),
        "results",
        parent_version_id=current,
    )
