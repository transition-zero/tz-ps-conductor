"""The three handovers against a real PostgreSQL server: the input a solve reads, the
version a solve's output becomes, and a person's series change. DuckDB crosses each one
between parquet and the tables, and no number becomes a Python object on the way."""

from __future__ import annotations

import json
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy.engine import URL
from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    PostgresqlLimits,
    SeriesChange,
    SeriesChangeRefusedError,
    SolveResult,
    StorageConfig,
    VersionNotFoundError,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound._handover_codec import read_topology
from tz_ps_datawarehouse.adapters.outbound._series_arrays import MisindexedSeriesError
from tz_ps_datawarehouse.adapters.outbound.postgresql import _changes as _postgresql_changes
from tz_ps_datawarehouse.adapters.outbound.postgresql import _crossings as _postgresql_crossings
from tz_ps_datawarehouse.adapters.outbound.postgresql import (
    network_warehouse as postgresql_network_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_datawarehouse.duckdb_limits import (
    DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES,
    DuckdbLimits,
)
from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    ExtendedFloat,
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
    SeriesSelection,
    SeriesSupport,
    ValueType,
    VersionId,
    VersionInfo,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import NetworkHandover, ObjectNotFoundError, StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.series_parquet import write_series_parquet
from tz_ps_testing.solved_handover import write_solved_handover
from tz_ps_testing.warehouses import build_warehouse_dependencies

FRAMEWORK = "postgresql_solving_fw"
KEY = NetworkKey(project="acme", name="baseline")
GAS = ComponentKey(name="gas", component_type="Generator")
GAS_P = SeriesIdentity("Generator", "gas", "p")
GAS_MAX = SeriesIdentity("Generator", "gas", "p_max_pu")
GAS_MIN = SeriesIdentity("Generator", "gas", "p_min_pu")
GHOST_P = SeriesIdentity("Generator", "ghost", "p")
CAPABLE = frozenset({"p", "p_max_pu", "p_min_pu"})
INPUTS = (0.1, 0.2)
TIMESTEPS = ("t0", "t1")
RUN = "run-1"
INPUT_PREFIX = "handover/job-1/0/input"


def _parameter_type(name: str, *, is_output: bool, support: SeriesSupport) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=support,
        display_name=name,
        is_output_field=is_output,
        kind=AttributeKind.RESULT if is_output else AttributeKind.INPUT,
    )


class _SolvingFramework(Framework):
    """A generator with two input series, one output series and one output scalar."""

    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        optional = SeriesSupport.OPTIONAL
        return (
            ComponentType(
                name="Generator",
                framework_name=FRAMEWORK,
                url_token="generators",
                parameter_types=(
                    _parameter_type("p", is_output=True, support=optional),
                    _parameter_type("p_max_pu", is_output=False, support=optional),
                    _parameter_type("p_min_pu", is_output=False, support=optional),
                    _parameter_type("p_nom", is_output=False, support=SeriesSupport.NONE),
                    _parameter_type("p_nom_opt", is_output=True, support=SeriesSupport.NONE),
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
    return Framework.register(_SolvingFramework())


@pytest.fixture()
def warehouse(
    postgresql_url: str, tmp_path: Path, record_postgresql_run: Callable[[str], None]
) -> Iterator[Warehouse]:
    with _start_warehouse(postgresql_url, tmp_path, PostgresqlLimits()) as built:
        record_postgresql_run(RUN)
        yield built


@contextmanager
def _start_warehouse(url: str, root: Path, limits: PostgresqlLimits) -> Iterator[Warehouse]:
    built = build_warehouse(
        build_warehouse_dependencies(
            StorageConfig(
                warehouse_kind=WarehouseKind.POSTGRESQL,
                warehouse_settings=PostgresqlSettings(url=url, limits=limits),
                root_path=str(root),
            )
        )
    )
    try:
        built.projects.create(ProjectModel(name=KEY.project))
        built.networks.add(_input_network(), "create network")
        yield built
    finally:
        built.stop()


def _input_network(inputs: tuple[float, ...] = INPUTS) -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(len(inputs))),
    )
    generator = ComponentModel.model_validate(
        {"name": "gas", "component_type": "Generator", "p_nom": 100.0}
    )
    network.add_or_replace(generator)
    generator.set_parameter(Parameter(attribute="p_max_pu", values=inputs), capable=CAPABLE)
    return network


def _handover(
    prefix: str = INPUT_PREFIX, store: InMemoryObjectStore | None = None
) -> NetworkHandover:
    return NetworkHandover(
        store or InMemoryObjectStore(),
        topology=ObjectKey(f"{prefix}/topology.json"),
        series=ObjectKey(f"{prefix}/series.parquet"),
    )


def _solved_handover(
    series: dict[SeriesIdentity, tuple[float, ...]] | None = None,
    *,
    attempt: str = "job-1",
    **topology: Any,
) -> NetworkHandover:
    return write_solved_handover(
        _handover(f"handover/{attempt}/0/output"), series=series or {}, **topology
    )


def _publish(
    warehouse: Warehouse,
    handover: NetworkHandover,
    *,
    attempt: str = "job-1",
    parent: VersionId | None = None,
    key: NetworkKey = KEY,
) -> VersionInfo:
    return warehouse.networks.update(
        key,
        SolveResult(RunAttempt(run_id=RUN, attempt_id=attempt), handover),
        "results",
        parent_version_id=parent or _current(warehouse, key),
    )


def _current(warehouse: Warehouse, key: NetworkKey = KEY) -> VersionId:
    return warehouse.networks.get_record(key).version.version_id


def _series_of(
    warehouse: Warehouse, version_id: VersionId, attribute: str
) -> tuple[ExtendedFloat, ...] | None:
    held = warehouse.networks.get_version(KEY, version_id=version_id).network.find_component(GAS)
    assert held is not None
    found = {parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters}
    return found.get(attribute)


def _read_rows(parquet: StoredObject) -> list[tuple[Any, ...]]:
    import duckdb

    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=parquet))
        found = connection.execute(
            f"SELECT * FROM read_parquet('{SERIES_URL}') "
            "ORDER BY component_type, component_name, attribute, timestep_index"
        ).fetchall()
    return [tuple(row) for row in found]


def _change_object(series: dict[SeriesIdentity, tuple[float, ...]]) -> StoredObject:
    parquet = StoredObject(InMemoryObjectStore(), ObjectKey("upload/change-1/series.parquet"))
    write_series_parquet(parquet, series)
    return parquet


class TestWritingTheInputHandover:
    def test_it_writes_both_objects(self, warehouse: Warehouse) -> None:
        # Arrange
        store = InMemoryObjectStore()

        # Act
        warehouse.networks.write_handover(KEY, _handover(store=store), version_id=VersionId.LATEST)

        # Assert
        assert store.exists(ObjectKey(f"{INPUT_PREFIX}/topology.json"))
        assert store.exists(ObjectKey(f"{INPUT_PREFIX}/series.parquet"))

    def test_the_topology_keeps_the_structure_and_loses_the_series(
        self, warehouse: Warehouse
    ) -> None:
        # Arrange
        handover = _handover()

        # Act
        warehouse.networks.write_handover(KEY, handover, version_id=VersionId.LATEST)

        # Assert
        document = read_topology(handover)
        assert document["components"] == [
            {"component_type": "Generator", "name": "gas", "p_nom": 100.0}
        ]
        (series,) = document["parameters"]
        assert (series["attribute"], series["form"], series["length"]) == ("p_max_pu", "parquet", 2)
        assert "values" not in series

    def test_every_input_number_reaches_the_handover(self, warehouse: Warehouse) -> None:
        # Arrange
        long = tuple(float(index) for index in range(600))
        warehouse.networks.update(KEY, _input_network(long), "a long input")
        handover = _handover()

        # Act
        warehouse.networks.write_handover(KEY, handover, version_id=VersionId.LATEST)

        # Assert
        assert _read_rows(handover.series) == [
            ("Generator", "gas", "p_max_pu", index, value) for index, value in enumerate(long)
        ]

    def test_it_writes_the_version_it_was_given_and_not_the_current_one(
        self, warehouse: Warehouse
    ) -> None:
        # Arrange
        first = _current(warehouse)
        warehouse.networks.update(KEY, _input_network((0.7, 0.8)), "edit")
        handover = _handover()

        # Act
        warehouse.networks.write_handover(KEY, handover, version_id=first)

        # Assert
        assert [row[-1] for row in _read_rows(handover.series)] == list(INPUTS)

    def test_the_outputs_of_a_solved_version_reach_it_too(self, warehouse: Warehouse) -> None:
        # Arrange
        solved = _publish(warehouse, _solved_handover({GAS_P: (5.0, 6.0)}))
        handover = _handover()

        # Act
        warehouse.networks.write_handover(KEY, handover, version_id=solved.version_id)

        # Assert
        assert {row[2] for row in _read_rows(handover.series)} == {"p", "p_max_pu"}

    def test_an_unknown_network_is_refused(self, warehouse: Warehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            warehouse.networks.write_handover(
                NetworkKey(project="acme", name="gone"), _handover(), version_id=VersionId.LATEST
            )

    def test_an_unknown_version_is_refused(self, warehouse: Warehouse) -> None:
        with pytest.raises(VersionNotFoundError):
            warehouse.networks.write_handover(KEY, _handover(), version_id=VersionId("9"))

    def test_a_write_that_raises_leaves_no_object_behind(
        self, warehouse: Warehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A write through a handover commits when its stream closes, so a series object
        written before the failure would otherwise read as a whole one."""

        # Arrange
        def _fail_once_the_series_is_written(*args: Any) -> None:
            with handover.series.open_for_write() as stream:
                stream.write(b"half a parquet file")
            raise RuntimeError("the disk went away")

        store = InMemoryObjectStore()
        handover = _handover(store=store)
        monkeypatch.setattr(_postgresql_crossings, "copy_series", _fail_once_the_series_is_written)

        # Act
        with pytest.raises(RuntimeError):
            warehouse.networks.write_handover(KEY, handover, version_id=VersionId.LATEST)

        # Assert
        assert not store.exists(ObjectKey(f"{INPUT_PREFIX}/topology.json"))
        assert not store.exists(ObjectKey(f"{INPUT_PREFIX}/series.parquet"))


class TestAuthoringTheVersionASolveProduced:
    def test_the_solved_series_reads_back_whole(self, warehouse: Warehouse) -> None:
        # Act
        info = _publish(warehouse, _solved_handover({GAS_P: (5.0, 6.0)}))

        # Assert
        assert _series_of(warehouse, info.version_id, "p") == (5.0, 6.0)

    def test_the_input_series_survives(self, warehouse: Warehouse) -> None:
        # Act
        info = _publish(warehouse, _solved_handover({GAS_P: (5.0, 6.0)}))

        # Assert
        assert _series_of(warehouse, info.version_id, "p_max_pu") == INPUTS

    def test_it_does_not_hold_the_outputs_of_the_parent_version(self, warehouse: Warehouse) -> None:
        # Arrange
        _publish(warehouse, _solved_handover({GAS_P: (1.0, 2.0)}))

        # Act
        info = _publish(warehouse, _solved_handover({}, attempt="job-2"), attempt="job-2")

        # Assert
        assert _series_of(warehouse, info.version_id, "p") is None

    def test_the_status_and_the_metadata_come_from_the_handover(self, warehouse: Warehouse) -> None:
        # Act
        info = _publish(
            warehouse,
            _solved_handover(status=NetworkStatus.INFEASIBLE, metadata={"objective": 1234.5}),
        )

        # Assert
        read = warehouse.networks.get_version(KEY, version_id=info.version_id).network
        assert (info.status, read.metadata) == (NetworkStatus.INFEASIBLE, {"objective": 1234.5})

    def test_an_output_scalar_the_handover_holds_is_stored(self, warehouse: Warehouse) -> None:
        # Arrange
        optimum = {
            "component_type": "Generator",
            "component_name": "gas",
            "attribute": "p_nom_opt",
            "value_kind": "constant",
            "values": [150.0],
        }
        handover = _solved_handover(statics=[optimum])
        _rewrite_topology(handover, framework_name=FRAMEWORK)

        # Act
        info = _publish(warehouse, handover)

        # Assert
        assert _series_of(warehouse, info.version_id, "p_nom_opt") == (150.0,)

    def test_a_status_the_handover_invented_is_refused_before_anything_is_written(
        self, warehouse: Warehouse
    ) -> None:
        # Arrange
        handover = _solved_handover({GAS_P: (5.0, 6.0)})
        _rewrite_topology(handover, status="a status no enum holds")
        current = _current(warehouse)

        # Act
        with pytest.raises(ValueError):
            _publish(warehouse, handover)

        # Assert
        assert _current(warehouse) == current

    def test_a_misindexed_series_is_refused_before_anything_is_written(
        self, warehouse: Warehouse
    ) -> None:
        # Arrange
        handover = _handover("handover/job-1/0/output")
        write_solved_handover(handover)
        _write_misindexed_series(handover.series)
        current = _current(warehouse)

        # Act
        with pytest.raises(MisindexedSeriesError):
            _publish(warehouse, handover)

        # Assert
        assert _current(warehouse) == current

    def test_a_series_for_a_component_the_network_does_not_hold_is_left_out(
        self, warehouse: Warehouse
    ) -> None:
        # Act
        info = _publish(warehouse, _solved_handover({GHOST_P: (9.0, 9.0), GAS_P: (5.0, 6.0)}))

        # Assert
        read = warehouse.networks.get_version(KEY, version_id=info.version_id).network
        assert [component.name for component in read.components] == ["gas"]
        assert _series_of(warehouse, info.version_id, "p") == (5.0, 6.0)

    def test_a_publish_that_takes_several_staging_batches_keeps_every_series(
        self, warehouse: Warehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A cost of one value for every byte puts each series in a batch of its own, so
        this publish runs the staging statement three times instead of once."""
        # Arrange
        monkeypatch.setattr(
            "tz_ps_datawarehouse.adapters.outbound.postgresql._crossings.BYTES_PER_STAGED_VALUE",
            DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES,
        )
        series: dict[SeriesIdentity, tuple[float, ...]] = {
            GAS_P: (5.0, 6.0),
            GAS_MAX: (0.5, 0.6),
            GAS_MIN: (0.1, 0.2),
        }

        # Act
        info = _publish(warehouse, _solved_handover(series))

        # Assert
        assert _series_of(warehouse, info.version_id, "p") == (5.0, 6.0)
        assert _series_of(warehouse, info.version_id, "p_max_pu") == (0.5, 0.6)
        assert _series_of(warehouse, info.version_id, "p_min_pu") == (0.1, 0.2)

    def test_an_input_the_handover_also_supplies_is_held_once(self, warehouse: Warehouse) -> None:
        # Act
        info = _publish(warehouse, _solved_handover({GAS_MAX: (0.5, 0.6)}))

        # Assert
        assert _series_of(warehouse, info.version_id, "p_max_pu") == (0.5, 0.6)

    def test_a_failed_publish_leaves_the_handover_for_a_retry(self, warehouse: Warehouse) -> None:
        # Arrange
        handover = _solved_handover({GAS_P: (5.0, 6.0)})
        with pytest.raises(NetworkNotFoundError):
            _publish(
                warehouse,
                handover,
                parent=_current(warehouse),
                key=NetworkKey(project="acme", name="gone"),
            )

        # Act
        info = _publish(warehouse, handover)

        # Assert
        assert _series_of(warehouse, info.version_id, "p") == (5.0, 6.0)

    def test_a_handover_with_no_topology_is_refused(self, warehouse: Warehouse) -> None:
        with pytest.raises(ObjectNotFoundError):
            _publish(warehouse, _handover("handover/job-1/0/output"))

    def test_a_replay_answers_the_first_version_and_writes_nothing(
        self, warehouse: Warehouse
    ) -> None:
        # Arrange
        handover = _solved_handover({GAS_P: (5.0, 6.0)})
        parent = _current(warehouse)
        first = _publish(warehouse, handover, parent=parent)

        # Act
        second = _publish(warehouse, handover, parent=parent)

        # Assert
        assert second == first
        assert len(warehouse.networks.list_versions(KEY)) == 2

    def test_one_attempt_id_writes_a_version_on_each_of_two_networks(
        self, warehouse: Warehouse
    ) -> None:
        # Arrange
        other = NetworkKey(project=KEY.project, name="other")
        warehouse.networks.add(_input_network().model_copy(update={"name": other.name}), "add")

        # Act
        written = [
            _publish(warehouse, _solved_handover({GAS_P: (5.0, 6.0)}), key=key)
            for key in (KEY, other)
        ]

        # Assert
        assert [info.authoring_run_id for info in written] == [RUN, RUN]
        assert [len(warehouse.networks.list_versions(key)) for key in (KEY, other)] == [2, 2]


def _rewrite_topology(handover: NetworkHandover, **changed: Any) -> None:
    document = {**read_topology(handover), **changed}
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(document).encode("utf-8"))


def _write_misindexed_series(parquet: StoredObject) -> None:
    import duckdb
    from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS

    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=parquet))
        connection.execute(
            "COPY (SELECT 'Generator' AS component_type, 'gas' AS component_name, "
            "'p' AS attribute, CAST(index AS INTEGER) AS timestep_index, 1.0 AS value "
            f"FROM (VALUES (0), (2)) AS held(index)) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})"
        )


class TestAPersonsSeriesChange:
    def test_the_written_series_reads_back(self, warehouse: Warehouse) -> None:
        # Act
        info = warehouse.networks.write_series(
            KEY, SeriesChange(_change_object({GAS_MIN: (0.3, 0.4)})), "write series"
        ).version

        # Assert
        assert _series_of(warehouse, info.version_id, "p_min_pu") == (0.3, 0.4)
        assert _series_of(warehouse, info.version_id, "p_max_pu") == INPUTS

    def test_a_written_series_replaces_the_one_it_names(self, warehouse: Warehouse) -> None:
        # Act
        info = warehouse.networks.write_series(
            KEY, SeriesChange(_change_object({GAS_MAX: (0.5, 0.6)})), "write series"
        ).version

        # Assert
        assert _series_of(warehouse, info.version_id, "p_max_pu") == (0.5, 0.6)

    def test_a_removed_series_is_gone(self, warehouse: Warehouse) -> None:
        # Act
        info = warehouse.networks.write_series(
            KEY,
            SeriesChange(_change_object({GAS_MIN: (0.3, 0.4)}), frozenset({GAS_MAX})),
            "write series",
        ).version

        # Assert
        assert _series_of(warehouse, info.version_id, "p_max_pu") is None

    def test_a_change_drops_the_outputs(self, warehouse: Warehouse) -> None:
        # Arrange
        _publish(warehouse, _solved_handover({GAS_P: (5.0, 6.0)}))

        # Act
        info = warehouse.networks.write_series(
            KEY, SeriesChange(_change_object({GAS_MIN: (0.3, 0.4)})), "write series"
        ).version

        # Assert
        assert (info.status, _series_of(warehouse, info.version_id, "p")) == (
            NetworkStatus.NOT_RUN,
            None,
        )

    def test_a_change_the_network_cannot_take_writes_nothing(self, warehouse: Warehouse) -> None:
        # Arrange
        current = _current(warehouse)

        # Act
        with pytest.raises(SeriesChangeRefusedError):
            warehouse.networks.write_series(
                KEY, SeriesChange(_change_object({GAS_MIN: (0.3,)})), "write series"
            )

        # Assert
        assert _current(warehouse) == current


class TestTheInputSeriesOfAVersion:
    @pytest.fixture()
    def solved(self, warehouse: Warehouse) -> Warehouse:
        warehouse.networks.write_series(
            KEY, SeriesChange(_change_object({GAS_MIN: (0.3, 0.4)})), "write series"
        )
        _publish(warehouse, _solved_handover({GAS_P: (5.0, 6.0)}))
        return warehouse

    def test_the_index_lists_each_input_series_with_its_length(self, solved: Warehouse) -> None:
        # Act
        index = solved.networks.get_series_index(KEY)

        # Assert
        assert sorted(index.series) == [(GAS_MAX, 2), (GAS_MIN, 2)]
        assert index.record.version.version_id == _current(solved)

    def test_the_export_holds_every_input_number_and_no_output(self, solved: Warehouse) -> None:
        # Arrange
        target = StoredObject(InMemoryObjectStore(), ObjectKey("export/series.parquet"))

        # Act
        index = solved.networks.write_input_series(KEY, target)

        # Assert
        assert _read_rows(target) == [
            ("Generator", "gas", "p_max_pu", 0, 0.1),
            ("Generator", "gas", "p_max_pu", 1, 0.2),
            ("Generator", "gas", "p_min_pu", 0, 0.3),
            ("Generator", "gas", "p_min_pu", 1, 0.4),
        ]
        assert index.record.version.version_id == _current(solved)

    def test_the_export_keeps_only_the_selected_series(self, solved: Warehouse) -> None:
        # Arrange
        target = StoredObject(InMemoryObjectStore(), ObjectKey("export/series.parquet"))

        # Act
        solved.networks.write_input_series(
            KEY, target, selection=SeriesSelection(attributes=frozenset({"p_min_pu"}))
        )

        # Assert
        assert {row[2] for row in _read_rows(target)} == {"p_min_pu"}

    def test_a_version_holding_no_input_series_exports_an_empty_object(
        self, solved: Warehouse
    ) -> None:
        # Arrange
        target = StoredObject(InMemoryObjectStore(), ObjectKey("export/series.parquet"))

        # Act
        solved.networks.write_input_series(
            KEY, target, selection=SeriesSelection(attributes=frozenset({"nothing"}))
        )

        # Assert
        assert _read_rows(target) == []

    def test_an_export_that_raises_leaves_no_object_behind(
        self, solved: Warehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        store = InMemoryObjectStore()
        target = StoredObject(store, ObjectKey("export/series.parquet"))

        def _fail_once_written(attachment: Any, written: StoredObject, *args: Any) -> None:
            with written.open_for_write() as stream:
                stream.write(b"half a parquet file")
            raise RuntimeError("the disk went away")

        monkeypatch.setattr(postgresql_network_warehouse, "copy_series", _fail_once_written)

        # Act
        with pytest.raises(RuntimeError):
            solved.networks.write_input_series(KEY, target)

        # Assert
        assert not store.exists(ObjectKey("export/series.parquet"))


def _publish_a_solve(warehouse: Warehouse) -> None:
    _publish(warehouse, _solved_handover({GAS_P: (5.0, 6.0)}))


def _publish_onto_a_missing_parent(warehouse: Warehouse) -> None:
    with pytest.raises(VersionNotFoundError):
        _publish(warehouse, _solved_handover({GAS_P: (5.0, 6.0)}), parent=VersionId("9"))


def _write_a_series_change(warehouse: Warehouse) -> None:
    warehouse.networks.write_series(
        KEY, SeriesChange(_change_object({GAS_MIN: (0.3, 0.4)})), "write series"
    )


def _write_a_series_change_that_conflicts(warehouse: Warehouse) -> None:
    from tz_ps_datawarehouse import VersionConflictError

    with pytest.raises(VersionConflictError):
        warehouse.networks.write_series(
            KEY,
            SeriesChange(_change_object({GAS_MIN: (0.3, 0.4)})),
            "write series",
            expected_version_id=VersionId("9"),
        )


@pytest.mark.parametrize(
    "crossing",
    [
        _publish_a_solve,
        _publish_onto_a_missing_parent,
        _write_a_series_change,
        _write_a_series_change_that_conflicts,
    ],
)
def test_the_staging_table_is_empty_after_each_crossing(
    warehouse: Warehouse,
    postgresql_url: str,
    read_postgresql: Callable[..., list[Any]],
    crossing: Callable[[Warehouse], None],
) -> None:
    # Act
    crossing(warehouse)

    # Assert
    assert read_postgresql(postgresql_url, "SELECT count(*) FROM staging_value")[0][0] == 0


def _write_the_input_handover(warehouse: Warehouse) -> None:
    warehouse.networks.write_handover(KEY, _handover(), version_id=VersionId.LATEST)


def _export_the_input_series(warehouse: Warehouse) -> None:
    target = StoredObject(InMemoryObjectStore(), ObjectKey("export/series.parquet"))
    warehouse.networks.write_input_series(KEY, target)


@pytest.mark.parametrize(
    "crossing",
    [
        _publish_a_solve,
        _write_a_series_change,
        _write_the_input_handover,
        _export_the_input_series,
    ],
)
def test_no_number_becomes_a_python_object(
    warehouse: Warehouse,
    answered_numbers: list[str],
    crossing: Callable[[Warehouse], None],
) -> None:
    # Arrange
    _publish(warehouse, _solved_handover({GAS_P: (1.0, 2.0)}, attempt="job-0"), attempt="job-0")
    answered_numbers.clear()

    # Act
    crossing(warehouse)

    # Assert
    assert answered_numbers == []


CONCURRENT_PUBLISHES = 6


def test_concurrent_publishes_of_one_attempt_all_answer_its_one_version(
    warehouse: Warehouse,
) -> None:
    """They stage under one key, so unserialized they replaced and deleted each other's rows."""
    # Arrange
    handover = _solved_handover({GAS_P: (5.0, 6.0)})
    parent = _current(warehouse)
    together = threading.Barrier(CONCURRENT_PUBLISHES, timeout=10)
    answers: list[VersionId | Exception] = []

    def publish() -> None:
        together.wait()
        try:
            answers.append(_publish(warehouse, handover, parent=parent).version_id)
        except Exception as error:
            answers.append(error)

    publishers = [threading.Thread(target=publish) for _ in range(CONCURRENT_PUBLISHES)]

    # Act
    for publisher in publishers:
        publisher.start()
    for publisher in publishers:
        publisher.join(timeout=60)

    # Assert
    assert len(answers) == CONCURRENT_PUBLISHES
    assert set(answers) == {VersionId("2")}


_LOCK_HOLDERS = """
SELECT activity.state FROM pg_locks AS held JOIN pg_stat_activity AS activity USING (pid)
WHERE held.locktype = 'advisory' AND held.granted
"""


def test_the_attempt_lock_holds_no_transaction_open_while_the_publish_stages(
    warehouse: Warehouse,
    postgresql_url: str,
    read_postgresql: Callable[..., list[Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An idle transaction can meet ``idle_in_transaction_session_timeout``, which would
    end the session and release the lock while the publish still runs."""
    # Arrange
    write_staged_content = _postgresql_changes.write_staged_content
    states: list[str] = []

    def stage_and_look(*arguments: Any) -> Any:
        states.extend(row.state for row in read_postgresql(postgresql_url, _LOCK_HOLDERS))
        return write_staged_content(*arguments)

    monkeypatch.setattr(postgresql_network_warehouse, "write_staged_content", stage_and_look)

    # Act
    _publish(warehouse, _solved_handover({GAS_P: (5.0, 6.0)}))

    # Assert
    assert states == ["idle"]


class TestAVersionDeletedDuringACopy:
    """The copy runs in DuckDB after the read's transaction ends, so a delete in between
    takes rows the parquet would then lack."""

    def test_the_input_handover_is_refused(
        self, warehouse: Warehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The run's version loses its race to an edit, so it can be deleted."""
        # Arrange
        root = _current(warehouse)
        warehouse.networks.update(KEY, _input_network((0.7, 0.8)), "edit")
        lost = _publish(warehouse, _solved_handover({GAS_P: (5.0, 6.0)}), parent=root)
        store = InMemoryObjectStore()
        _delete_before_the_copy(warehouse, lost.version_id, monkeypatch, _postgresql_crossings)

        # Act
        with pytest.raises(VersionNotFoundError):
            warehouse.networks.write_handover(
                KEY, _handover(store=store), version_id=lost.version_id
            )

        # Assert
        assert not store.exists(ObjectKey(f"{INPUT_PREFIX}/topology.json"))
        assert not store.exists(ObjectKey(f"{INPUT_PREFIX}/series.parquet"))

    def test_the_export_of_its_input_series_is_refused(
        self, warehouse: Warehouse, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The series change is left behind by a save onto version 1."""
        # Arrange
        root = _current(warehouse)
        changed = warehouse.networks.write_series(
            KEY, SeriesChange(_change_object({GAS_MIN: (0.3, 0.4)})), "write series"
        ).version
        warehouse.networks.update(KEY, _input_network((0.7, 0.8)), "edit", parent_version_id=root)
        store = InMemoryObjectStore()
        target = StoredObject(store, ObjectKey("export/series.parquet"))
        module = postgresql_network_warehouse
        _delete_before_the_copy(warehouse, changed.version_id, monkeypatch, module)

        # Act
        with pytest.raises(VersionNotFoundError):
            warehouse.networks.write_input_series(KEY, target, version_id=changed.version_id)

        # Assert
        assert not store.exists(ObjectKey("export/series.parquet"))


def test_the_input_handover_of_a_network_deleted_during_the_copy_is_refused(
    warehouse: Warehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A delete only hides the network, so every row the copy reads is still there."""
    # Arrange
    store = InMemoryObjectStore()
    copy_series = _postgresql_crossings.copy_series

    def delete_the_network_then_copy(*args: Any) -> None:
        warehouse.networks.delete(KEY)
        copy_series(*args)

    monkeypatch.setattr(_postgresql_crossings, "copy_series", delete_the_network_then_copy)

    # Act
    with pytest.raises(VersionNotFoundError):
        warehouse.networks.write_handover(KEY, _handover(store=store), version_id=VersionId("1"))

    # Assert
    assert not store.exists(ObjectKey(f"{INPUT_PREFIX}/series.parquet"))


def _delete_before_the_copy(
    warehouse: Warehouse, version_id: VersionId, monkeypatch: pytest.MonkeyPatch, module: Any
) -> None:
    """The copy runs in a worker thread, so the delete can run on the event loop."""
    copy_series = module.copy_series

    def delete_then_copy(*args: Any) -> None:
        warehouse.networks.delete_version(KEY, version_id)
        copy_series(*args)

    monkeypatch.setattr(module, "copy_series", delete_then_copy)


ONE_CONNECTION = PostgresqlLimits(pool_size=1, max_overflow=0, call_timeout_seconds=10.0)
"""The call timeout ends a publish that waits on the pool sooner than the pool's own 30
seconds."""


def test_a_publish_succeeds_on_a_pool_of_one_connection(
    postgresql_url: str, tmp_path: Path, record_postgresql_run: Callable[[str], None]
) -> None:
    # Arrange
    with _start_warehouse(postgresql_url, tmp_path, ONE_CONNECTION) as warehouse:
        record_postgresql_run(RUN)

        # Act
        published = _publish(warehouse, _solved_handover({GAS_P: (5.0, 6.0)}))

    # Assert
    assert published.version_id == VersionId("2")


PASSWORD = "S3cretPassw0rd"
CLOSED_PORT = 1


def test_a_failed_attach_keeps_the_password_out_of_the_error(tmp_path: Path) -> None:
    import duckdb

    # Arrange
    url = URL.create(
        "postgresql+asyncpg",
        username="composer",
        password=PASSWORD,
        host="127.0.0.1",
        port=CLOSED_PORT,
        database="composer",
    )
    attachment = _postgresql_crossings.PostgresqlAttachment.build(
        url, DuckdbLimits.build_default(tmp_path)
    )
    target = StoredObject(InMemoryObjectStore(), ObjectKey("export/series.parquet"))

    # Act
    with pytest.raises(duckdb.Error) as raised:
        _postgresql_crossings.copy_series(attachment, target, [1])

    # Assert
    assert PASSWORD not in str(raised.value)
