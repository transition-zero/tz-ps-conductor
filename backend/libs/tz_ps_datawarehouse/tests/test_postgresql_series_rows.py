"""Series as value rows (design sections 4.2 and 6), counted in the database itself."""

from __future__ import annotations

import asyncio
import math
import random
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.pool import NullPool
from sqlalchemy.sql.compiler import SQLCompiler
from sqlalchemy.sql.expression import ClauseElement, Executable
from tz_ps_datawarehouse import (
    SolveResult,
    StorageConfig,
    TimestepsChange,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
    build_values_in_version_without_series_query,
    find_version,
)
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    Framework,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ObjectKey,
    Parameter,
    ParameterType,
    ProjectModel,
    RunAttempt,
    SeriesIdentity,
    SeriesSupport,
    ValueType,
    VersionId,
)
from tz_ps_ports import NetworkHandover
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

FRAMEWORK = "series_rows_fw"
KEY = NetworkKey(project="acme", name="baseline")
RUN = "run-1"
GAS = ComponentKey(name="gas", component_type="Generator")
WIND = ComponentKey(name="wind", component_type="Generator")
CAPABLE = frozenset({"p", "p_max_pu"})
LINEAGE_TABLES = ("version", "component", "component_removal", "value", "value_removal")


def _parameter_type(name: str, *, is_output: bool) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.OPTIONAL,
        display_name=name,
        is_output_field=is_output,
    )


class _SeriesFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name="Generator",
                framework_name=FRAMEWORK,
                url_token="generators",
                parameter_types=(
                    _parameter_type("p", is_output=True),
                    _parameter_type("p_max_pu", is_output=False),
                ),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_SeriesFramework())


@pytest.fixture()
def warehouse(
    postgresql_url: str, tmp_path: Path, record_postgresql_run: Callable[[str], None]
) -> Iterator[Warehouse]:
    built = build_warehouse(
        StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_url=postgresql_url,
            root_path=str(tmp_path),
        )
    )
    try:
        built.projects.create(ProjectModel(name=KEY.project))
        record_postgresql_run(RUN)
        yield built
    finally:
        built.stop()


def _network(gas: tuple[float, ...] = (0.5, -1.0, 2.0)) -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=("t0", "t1", "t2"),
    )
    for key, values in ((GAS, gas), (WIND, (0.1, 0.2, 0.3))):
        generator = ComponentModel(name=key.name, component_type=key.component_type)
        network.add_or_replace(generator)
        generator.set_parameter(Parameter(attribute="p_max_pu", values=values), capable=CAPABLE)
    return network


def _solved_network() -> NetworkModel:
    """The status goes on last: adding a component clears the results."""
    network = _network()
    held = network.find_component(GAS)
    assert held is not None
    held.set_parameter(Parameter(attribute="p", values=(1.0, 2.0, 3.0)), capable=CAPABLE)
    network.status = NetworkStatus.SUCCEEDED
    return network


def _series_of(warehouse: Warehouse, key: ComponentKey, attribute: str) -> Any:
    held = warehouse.networks.get_version(KEY).network.find_component(key)
    assert held is not None
    return {each.attribute: tuple(each.values.tolist()) for each in held.parameters}.get(attribute)


def _solve(
    warehouse: Warehouse, attempt: str, solved: tuple[ComponentKey, ...] = (GAS, WIND)
) -> VersionId:
    """Each component in ``solved`` gets an output series ``p``."""
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey(f"handover/{attempt}/0/output/topology.json"),
        series=ObjectKey(f"handover/{attempt}/0/output/series.parquet"),
    )
    outputs = {SeriesIdentity(key.component_type, key.name, "p"): (1.0, 2.0, 3.0) for key in solved}
    write_solved_handover(handover, series=outputs)
    parent = warehouse.networks.get_record(KEY).version.version_id
    return warehouse.networks.update(
        KEY,
        SolveResult(RunAttempt(run_id=RUN, attempt_id=attempt), handover),
        "results",
        parent_version_id=parent,
    ).version_id


def _count_rows(read_postgresql: Callable[..., list[Any]], url: str) -> dict[str, int]:
    return {
        table: read_postgresql(url, f"SELECT count(*) FROM {table}")[0][0]
        for table in LINEAGE_TABLES
    }


def _count_written(
    read_postgresql: Callable[..., list[Any]], url: str, save: Callable[[], Any]
) -> dict[str, int]:
    before = _count_rows(read_postgresql, url)
    save()
    after = _count_rows(read_postgresql, url)
    return {table: after[table] - before[table] for table in LINEAGE_TABLES}


class TestAVersionWritesOnlyWhatChanged:
    def test_a_solve_writes_one_removal_row_for_each_output_of_its_parent(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        warehouse.networks.add(_network(), "create network")
        _solve(warehouse, "job-1")

        # Act
        written = _count_written(
            read_postgresql, postgresql_url, lambda: _solve(warehouse, "job-2", solved=(GAS,))
        )

        # Assert
        assert written == {
            "version": 1,
            "component": 0,
            "component_removal": 0,
            "value": 1,
            "value_removal": 2,
        }
        removed = read_postgresql(
            postgresql_url,
            "SELECT x.component_name, x.attribute FROM value_removal r JOIN value x USING (row_id) "
            "WHERE r.removed_in = 3 ORDER BY x.component_name",
        )
        assert [tuple(row) for row in removed] == [("gas", "p"), ("wind", "p")]

    def test_an_unedited_copy_of_a_solved_version_writes_one_version_row(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        warehouse.networks.add(_network(), "create network")
        solved = _solve(warehouse, "job-1")
        copy = warehouse.networks.get_version(KEY, version_id=solved).network

        # Act
        written = _count_written(
            read_postgresql, postgresql_url, lambda: warehouse.networks.update(KEY, copy, "copy")
        )

        # Assert
        assert written == {
            "version": 1,
            "component": 0,
            "component_removal": 0,
            "value": 0,
            "value_removal": 0,
        }
        read = warehouse.networks.get_version(KEY).network.find_component(GAS)
        assert read is not None
        values = {parameter.attribute: parameter.values for parameter in read.parameters}["p"]
        assert tuple(values.tolist()) == (1.0, 2.0, 3.0)

    def test_an_unedited_copy_of_a_version_holding_output_series_writes_one_version_row(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        warehouse.networks.add(_solved_network(), "create network")

        # Act
        written = _count_written(
            read_postgresql,
            postgresql_url,
            lambda: warehouse.networks.update(KEY, _solved_network(), "copy"),
        )

        # Assert
        assert (written["version"], written["value"], written["value_removal"]) == (1, 0, 0)
        assert _series_of(warehouse, GAS, "p") == (1.0, 2.0, 3.0)

    def test_a_series_holding_a_nan_is_not_written_again(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        warehouse.networks.add(_network((math.nan, 1.0, 2.0)), "create network")
        copy = warehouse.networks.get_version(KEY).network

        # Act
        written = _count_written(
            read_postgresql, postgresql_url, lambda: warehouse.networks.update(KEY, copy, "copy")
        )

        # Assert
        assert (written["value"], written["value_removal"]) == (0, 0)


def _slice(warehouse: Warehouse) -> None:
    warehouse.networks.update(KEY, TimestepsChange((0, 2)), "slice timesteps")


_ROWS_IN_THE_CURRENT_VERSION = """
SELECT x.row_id FROM {table} x
JOIN network n ON n.network_id = x.network_id
JOIN version v ON v.network_id = n.network_id AND v.version_number = n.current_version_number
WHERE x.added_in = ANY(v.ancestors)
  AND NOT EXISTS (
    SELECT 1 FROM {table}_removal r WHERE r.row_id = x.row_id AND r.removed_in = ANY(v.ancestors)
  )
"""


class TestASliceCutsEachInputSeries:
    @pytest.fixture()
    def sliced(self, warehouse: Warehouse) -> Warehouse:
        warehouse.networks.add(_solved_network(), "create network")
        warehouse.networks.update(KEY, TimestepsChange((0, 2)), "slice timesteps")
        return warehouse

    def test_each_input_keeps_the_numbers_at_the_kept_timesteps(self, sliced: Warehouse) -> None:
        # Act
        read = sliced.networks.get_version(KEY).network

        # Assert
        assert read.timesteps == ("t0", "t2")
        assert [_series_of(sliced, key, "p_max_pu") for key in (GAS, WIND)] == [
            (0.5, 2.0),
            (0.1, 0.3),
        ]

    def test_the_outputs_are_dropped(
        self, sliced: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        """Counted in the rows, because a model read as never run drops its outputs itself."""
        # Act
        outputs = read_postgresql(
            postgresql_url, _ROWS_IN_THE_CURRENT_VERSION.format(table="value") + "AND is_output"
        )

        # Assert
        assert sliced.networks.get_record(KEY).version.status is NetworkStatus.NOT_RUN
        assert outputs == []


def test_a_slice_past_the_end_of_a_short_series_is_refused_and_writes_no_version(
    warehouse: Warehouse,
) -> None:
    # Arrange
    warehouse.networks.add(_network(gas=(0.5, -1.0)), "create network")
    current = warehouse.networks.get_record(KEY).version.version_id

    # Act
    with pytest.raises(ValueError, match="shorter than the slice"):
        _slice(warehouse)

    # Assert
    assert warehouse.networks.get_record(KEY).version.version_id == current
    assert _series_of(warehouse, GAS, "p_max_pu") == (0.5, -1.0)


def test_the_index_lists_each_input_series_with_its_length(warehouse: Warehouse) -> None:
    # Arrange
    warehouse.networks.add(_solved_network(), "create network")

    # Act
    index = warehouse.networks.get_series_index(KEY)

    # Assert
    assert sorted(index.series) == [
        (SeriesIdentity("Generator", "gas", "p_max_pu"), 3),
        (SeriesIdentity("Generator", "wind", "p_max_pu"), 3),
    ]


# A series past this many bytes leaves its row for TOAST, so 2,048 doubles always do.
_TOASTED_LENGTH = 2048
_TOASTED_SERIES_COUNT = 100


def _network_of_toasted_series() -> NetworkModel:
    numbers = random.Random(0)
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{step}" for step in range(_TOASTED_LENGTH)),
    )
    for number in range(_TOASTED_SERIES_COUNT):
        generator = ComponentModel(name=f"gen{number}", component_type="Generator")
        network.add_or_replace(generator)
        values = tuple(numbers.random() for _ in range(_TOASTED_LENGTH))
        generator.set_parameter(Parameter(attribute="p_max_pu", values=values), capable=CAPABLE)
    return network


class _Explain(Executable, ClauseElement):
    inherit_cache = False

    def __init__(self, statement: Any) -> None:
        self.statement = statement


@compiles(_Explain)
def _compile_explain(element: _Explain, compiler: SQLCompiler, **kw: Any) -> str:
    return "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + compiler.process(element.statement, **kw)


def _count_buffers_of_the_index_read(url: str) -> int:
    async def run() -> int:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.connect() as connection:
                found = await find_version(connection, 1, 1)
                assert found is not None
                query = build_values_in_version_without_series_query(found.lineage)
                (plan,) = (await connection.execute(_Explain(query))).scalar_one()
                return int(plan["Plan"]["Shared Hit Blocks"] + plan["Plan"]["Shared Read Blocks"])
        finally:
            await engine.dispose()

    return asyncio.run(run())


def test_the_index_reads_no_series_out_of_toast(warehouse: Warehouse, postgresql_url: str) -> None:
    """Each toasted series takes at least one page, so a read of them all passes the count."""
    # Arrange
    warehouse.networks.add(_network_of_toasted_series(), "create network")

    # Act
    buffers = _count_buffers_of_the_index_read(postgresql_url)

    # Assert
    assert buffers < _TOASTED_SERIES_COUNT


def _save_no_content(warehouse: Warehouse) -> None:
    warehouse.networks.update(KEY, None, "invalid", status=NetworkStatus.INVALID)


def _list_the_input_series(warehouse: Warehouse) -> None:
    warehouse.networks.get_series_index(KEY)


@pytest.mark.parametrize("save", [_slice, _save_no_content, _list_the_input_series])
def test_no_number_becomes_a_python_object(
    warehouse: Warehouse, answered_numbers: list[str], save: Callable[[Warehouse], None]
) -> None:
    # Arrange
    warehouse.networks.add(_solved_network(), "create network")
    answered_numbers.clear()

    # Act
    save(warehouse)

    # Assert
    assert answered_numbers == []


def test_the_listener_sees_a_read_that_answers_numbers(
    warehouse: Warehouse, answered_numbers: list[str]
) -> None:
    """Guards the test above, which a listener that never fired would also pass."""
    # Arrange
    warehouse.networks.add(_solved_network(), "create network")

    # Act
    warehouse.networks.get_version(KEY)

    # Assert
    assert answered_numbers != []
