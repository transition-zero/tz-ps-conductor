"""Series as value rows (design sections 4.2 and 6), counted in the database itself."""

from __future__ import annotations

import asyncio
import importlib
import math
import random
import threading
from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.pool import NullPool
from sqlalchemy.sql.compiler import SQLCompiler
from sqlalchemy.sql.expression import ClauseElement, Executable
from tz_ps_datawarehouse import (
    ComponentsChange,
    PutComponent,
    SolveResult,
    StorageConfig,
    TimestepsChange,
    VersionConflictError,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql import _array_series
from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
    build_values_in_version_without_series_query,
    find_version,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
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
    SeriesAggregate,
    SeriesIdentity,
    SeriesSupport,
    ValueType,
    VersionId,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import NetworkHandover
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover
from tz_ps_testing.warehouses import build_warehouse_dependencies

FRAMEWORK = "series_rows_fw"
KEY = NetworkKey(project="acme", name="baseline")
RUN = "run-1"
GAS = ComponentKey(name="gas", component_type="Generator")
WIND = ComponentKey(name="wind", component_type="Generator")
GAS_OUTPUT = SeriesIdentity(GAS.component_type, GAS.name, "p")
GAS_INPUT = SeriesIdentity(GAS.component_type, GAS.name, "p_max_pu")
EVERY_AGGREGATE = (SeriesAggregate.MEAN, SeriesAggregate.MIN, SeriesAggregate.MAX)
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
        kind=AttributeKind.RESULT if is_output else AttributeKind.INPUT,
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
def storage(postgresql_url: str, tmp_path: Path) -> StorageConfig:
    return StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=postgresql_url),
        root_path=str(tmp_path),
    )


@pytest.fixture()
def warehouse(
    storage: StorageConfig, record_postgresql_run: Callable[[str], None]
) -> Iterator[Warehouse]:
    built = build_warehouse(build_warehouse_dependencies(storage))
    try:
        built.projects.create(ProjectModel(name=KEY.project))
        record_postgresql_run(RUN)
        yield built
    finally:
        built.stop()


def _network(
    gas: tuple[float, ...] = (0.5, -1.0, 2.0), wind: tuple[float, ...] = (0.1, 0.2, 0.3)
) -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=("t0", "t1", "t2"),
    )
    for key, values in ((GAS, gas), (WIND, wind)):
        generator = ComponentModel(name=key.name, component_type=key.component_type)
        network.add_or_replace(generator)
        generator.set_parameter(Parameter(attribute="p_max_pu", values=values), capable=CAPABLE)
    return network


def _solved_network(
    gas: tuple[float, ...] = (0.5, -1.0, 2.0), output: tuple[float, ...] = (1.0, 2.0, 3.0)
) -> NetworkModel:
    """The status goes on last: adding a component clears the results."""
    network = _network(gas)
    held = network.find_component(GAS)
    assert held is not None
    held.set_parameter(Parameter(attribute="p", values=output), capable=CAPABLE)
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
    outputs = {SeriesIdentity(key.component_type, key.name, "p"): (1.0, 2.0, 3.0) for key in solved}
    return _record_solve(warehouse, attempt, outputs)


def _record_solve(
    warehouse: Warehouse, attempt: str, outputs: Mapping[SeriesIdentity, Sequence[float | None]]
) -> VersionId:
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey(f"handover/{attempt}/0/output/topology.json"),
        series=ObjectKey(f"handover/{attempt}/0/output/series.parquet"),
    )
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

    def test_a_nan_saved_over_a_stored_null_writes_no_value_row(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        warehouse.networks.add(_network(), "create network")
        _record_solve(warehouse, "job-1", {GAS_OUTPUT: (1.0, None, 3.0)})
        incoming = _solved_network(output=(1.0, math.nan, 3.0))

        # Act
        written = _count_written(
            read_postgresql,
            postgresql_url,
            lambda: warehouse.networks.update(KEY, incoming, "copy"),
        )

        # Assert
        assert (written["value"], written["value_removal"]) == (0, 0)

    def test_a_changed_series_writes_one_row_and_removes_its_old_one(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        warehouse.networks.add(_network(), "create network")

        # Act
        written = _count_written(
            read_postgresql,
            postgresql_url,
            lambda: warehouse.networks.update(KEY, _network(gas=(0.5, -1.0, 3.0)), "edit"),
        )

        # Assert
        assert (written["value"], written["value_removal"]) == (1, 1)
        assert _series_of(warehouse, GAS, "p_max_pu") == (0.5, -1.0, 3.0)
        assert _series_of(warehouse, WIND, "p_max_pu") == (0.1, 0.2, 0.3)

    def test_a_series_whose_zero_changes_sign_is_not_written_again(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        warehouse.networks.add(_network(gas=(0.0, 1.0, 2.0)), "create network")

        # Act
        written = _count_written(
            read_postgresql,
            postgresql_url,
            lambda: warehouse.networks.update(KEY, _network(gas=(-0.0, 1.0, 2.0)), "edit"),
        )

        # Assert
        assert (written["value"], written["value_removal"]) == (0, 0)


def test_a_version_that_never_ran_reads_without_the_outputs_it_was_saved_with(
    warehouse: Warehouse,
) -> None:
    # Arrange
    network = _network()
    held = network.find_component(GAS)
    assert held is not None
    held.set_parameter(Parameter(attribute="p", values=(1.0, 2.0, 3.0)), capable=CAPABLE)

    # Act
    warehouse.networks.add(network, "create network")

    # Assert
    assert warehouse.networks.get_record(KEY).version.status is NetworkStatus.NOT_RUN
    assert _series_of(warehouse, GAS, "p") is None
    assert _series_of(warehouse, GAS, "p_max_pu") == (0.5, -1.0, 2.0)


def test_a_stored_null_reads_as_nan(warehouse: Warehouse) -> None:
    # Arrange
    warehouse.networks.add(_network(), "create network")

    # Act
    _record_solve(warehouse, "job-1", {GAS_OUTPUT: (1.0, None, 3.0)})

    # Assert
    first, middle, last = _series_of(warehouse, GAS, "p")
    assert (first, math.isnan(middle), last) == (1.0, True, 3.0)


def _slice(warehouse: Warehouse) -> None:
    warehouse.networks.update(KEY, TimestepsChange((0, 2)), "slice timesteps")


def _build_gas(**body: Any) -> ComponentModel:
    return ComponentModel(name=GAS.name, component_type=GAS.component_type, **body)


def _gas_series() -> frozenset[SeriesIdentity]:
    return frozenset({SeriesIdentity(GAS.component_type, GAS.name, "p_max_pu")})


def _change_one_scalar(warehouse: Warehouse) -> None:
    put = PutComponent(_build_gas(marginal_cost=10.0), _gas_series())
    warehouse.networks.update(KEY, ComponentsChange(put_components=(put,)), "change gas")


def _rename_gas(warehouse: Warehouse) -> None:
    renamed = PutComponent(
        ComponentModel(name="gas2", component_type=GAS.component_type), _gas_series()
    )
    change = ComponentsChange(removed_components=frozenset({GAS}), put_components=(renamed,))
    warehouse.networks.update(KEY, change, "rename gas")


def test_a_change_that_adds_one_scalar_writes_one_value_row_and_no_series(
    warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    warehouse.networks.add(_network(), "create network")

    # Act
    written = _count_written(read_postgresql, postgresql_url, lambda: _change_one_scalar(warehouse))

    # Assert
    assert written == {
        "version": 1,
        "component": 0,
        "component_removal": 0,
        "value": 1,
        "value_removal": 0,
    }


def test_a_renamed_component_copies_its_series_row_under_its_new_name(
    warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> None:
    # Arrange
    warehouse.networks.add(_network(), "create network")

    # Act
    written = _count_written(read_postgresql, postgresql_url, lambda: _rename_gas(warehouse))

    # Assert
    assert (written["component"], written["value"], written["component_removal"]) == (1, 1, 1)
    renamed = ComponentKey(name="gas2", component_type=GAS.component_type)
    assert _series_of(warehouse, renamed, "p_max_pu") == (0.5, -1.0, 2.0)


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


@pytest.mark.parametrize(
    "save", [_slice, _save_no_content, _list_the_input_series, _change_one_scalar, _rename_gas]
)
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


_LOOP_THREAD = "tz-ps-warehouse-loop"
_POSTGRESQL_ADAPTER = "tz_ps_datawarehouse.adapters.outbound.postgresql"


def _record_threads(monkeypatch: pytest.MonkeyPatch, targets: list[str]) -> list[str]:
    """The name of each thread that calls one of ``targets``, each a module and a function
    of the PostgreSQL adapter."""
    threads: list[str] = []
    for target in targets:
        module_name, function_name = target.split(".")
        module = importlib.import_module(f"{_POSTGRESQL_ADAPTER}.{module_name}")
        original = getattr(module, function_name)

        def recorded(*args: Any, original: Any = original, **kwargs: Any) -> Any:
            threads.append(threading.current_thread().name)
            return original(*args, **kwargs)

        monkeypatch.setattr(module, function_name, recorded)
    return threads


def _add(warehouse: Warehouse) -> None:
    warehouse.networks.add(_network(), "create network")


def _load(warehouse: Warehouse) -> None:
    warehouse.networks.get_version(KEY)


def _save_an_edit(warehouse: Warehouse) -> None:
    warehouse.networks.update(KEY, _network(gas=(0.5, -1.0, 3.0)), "edit")


@pytest.mark.parametrize(
    ("act", "targets"),
    [
        (_add, ["network_warehouse.build_incoming_model", "_array_series._iterate_row_pieces"]),
        (
            _load,
            [
                "network_warehouse.build_document_without_series",
                "network_warehouse.parse_stored_network_awaiting_series",
                "network_warehouse._add_series_part",
            ],
        ),
        (
            _save_an_edit,
            [
                "_changes.build_incoming_model",
                "_changes.build_change",
                "_array_series._list_unchanged_in_part",
            ],
        ),
    ],
    ids=["add", "full-load", "whole-model-save"],
)
def test_the_work_on_each_value_runs_off_the_warehouse_loop(
    warehouse: Warehouse,
    monkeypatch: pytest.MonkeyPatch,
    act: Callable[[Warehouse], None],
    targets: list[str],
) -> None:
    """Every other call of the warehouse waits for work on its loop thread."""
    # Arrange
    if act is not _add:
        _add(warehouse)
    threads = _record_threads(monkeypatch, targets)

    # Act
    act(warehouse)

    # Assert
    assert threads
    assert _LOOP_THREAD not in threads


async def _can_lock_the_network_at_once(url: str) -> bool:
    engine = create_async_engine(url, poolclass=NullPool)
    try:
        async with engine.begin() as connection:
            await connection.execute(text("SELECT network_id FROM network FOR UPDATE NOWAIT"))
        return True
    except DBAPIError:
        return False
    finally:
        await engine.dispose()


def _run_before_each_comparison(
    monkeypatch: pytest.MonkeyPatch, before: Callable[[int], Awaitable[None]]
) -> list[int]:
    """Counts the comparisons of a whole model's series with its parent's, and runs
    ``before`` with the count ahead of each."""
    calls: list[int] = []
    original = _array_series.list_unchanged_series

    async def compared(*args: Any) -> Any:
        calls.append(len(calls) + 1)
        await before(len(calls))
        return await original(*args)

    monkeypatch.setattr(f"{_POSTGRESQL_ADAPTER}._changes.list_unchanged_series", compared)
    return calls


def test_a_whole_model_save_compares_its_series_with_no_lock_on_the_network(
    warehouse: Warehouse, postgresql_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse.networks.add(_network(), "create network")
    could_lock: list[bool] = []

    async def probe(call: int) -> None:
        could_lock.append(await _can_lock_the_network_at_once(postgresql_url))

    _run_before_each_comparison(monkeypatch, probe)

    # Act
    _save_an_edit(warehouse)

    # Assert
    assert could_lock == [True]


def test_a_whole_model_save_whose_parent_moved_meanwhile_builds_its_change_again(
    warehouse: Warehouse, storage: StorageConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The other writer drops the outputs, so a change built against the first parent would
    leave the output series out."""
    # Arrange
    warehouse.networks.add(_solved_network(), "create network")
    other = build_warehouse(build_warehouse_dependencies(storage))

    async def drop_the_outputs_first(call: int) -> None:
        if call == 1:
            await asyncio.to_thread(
                other.networks.update, KEY, None, "invalid", status=NetworkStatus.INVALID
            )

    calls = _run_before_each_comparison(monkeypatch, drop_the_outputs_first)

    # Act
    try:
        info = warehouse.networks.update(KEY, _solved_network(gas=(0.5, -1.0, 3.0)), "edit")
    finally:
        other.stop()

    # Assert
    assert calls == [1, 2]
    assert info.parent_version_id == VersionId("2")
    assert _series_of(warehouse, GAS, "p_max_pu") == (0.5, -1.0, 3.0)
    assert _series_of(warehouse, GAS, "p") == (1.0, 2.0, 3.0)


def test_a_stale_guarded_save_is_refused_before_it_reads_the_parents_series(
    warehouse: Warehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse.networks.add(_network(), "create network")
    warehouse.networks.update(KEY, None, "invalid", status=NetworkStatus.INVALID)

    async def nothing(call: int) -> None:
        return None

    calls = _run_before_each_comparison(monkeypatch, nothing)

    # Act
    with pytest.raises(VersionConflictError):
        warehouse.networks.update(
            KEY, _network(gas=(0.5, -1.0, 3.0)), "edit", expected_version_id=VersionId("1")
        )

    # Assert
    assert calls == []


def test_an_aggregate_reads_a_stored_null_as_the_values_read_does(
    warehouse: Warehouse, postgresql_url: str
) -> None:
    """A NULL element means NaN, as the read of the same row's values has it. Left as NULL
    every aggregate would skip it and answer a finite number for a series the values read
    answers as NaN."""
    # Arrange
    warehouse.networks.add(_network(), "create network")
    _write_a_null_into_a_stored_series(postgresql_url)

    # Act
    read = warehouse.networks.read_series_aggregates(KEY, EVERY_AGGREGATE)
    values = _series_of(warehouse, GAS, "p_max_pu")

    # Assert: the same answers the git and JSON path gives, which holds a NaN to be larger
    # than every other value, so only the minimum is a number.
    assert values is not None
    assert math.isnan(values[1])
    assert read.aggregates[GAS_INPUT] == {
        SeriesAggregate.MEAN: None,
        SeriesAggregate.MIN: pytest.approx(0.5),
        SeriesAggregate.MAX: None,
    }


def test_one_aggregate_named_twice_answers_it_once(warehouse: Warehouse) -> None:
    """The route drops a repeat, and a Python caller of the port need not."""
    # Arrange
    warehouse.networks.add(_network(), "create network")

    # Act
    read = warehouse.networks.read_series_aggregates(
        KEY, [SeriesAggregate.MEAN, SeriesAggregate.MEAN]
    )

    # Assert
    assert read.aggregates[GAS_INPUT] == {SeriesAggregate.MEAN: pytest.approx(0.5)}


def _write_a_null_into_a_stored_series(postgresql_url: str) -> None:
    """A stored array no write path of ours can make today, so the read's own guard is what
    the test reaches."""

    async def write() -> None:
        engine = create_async_engine(postgresql_url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                await connection.execute(
                    text(
                        'UPDATE value SET "values" = ARRAY[0.5, NULL, 2.0]::double precision[] '
                        "WHERE component_name = :name AND attribute = 'p_max_pu'"
                    ),
                    {"name": GAS.name},
                )
        finally:
            await engine.dispose()

    asyncio.run(write())
