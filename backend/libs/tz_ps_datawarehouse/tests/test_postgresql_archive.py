"""The archive of design section 10 against a real PostgreSQL server: a content read
records when a version was last read, a job moves the numbers of output series that no
version reads any more to parquet in the object store, and a read of a version brings
them back."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import (
    ArchiveNotSupportedError,
    CorruptRecordError,
    SolveResult,
    StorageConfig,
    Warehouse,
    WarehouseKind,
    build_async_warehouse,
    build_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound import _postgresql_archive, postgresql_series_archive
from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem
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
from tz_ps_ports import NetworkHandover, StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

FRAMEWORK = "postgresql_archive_fw"
KEY = NetworkKey(project="acme", name="baseline")
GAS = ComponentKey(name="gas", component_type="Generator")
GAS_P = SeriesIdentity("Generator", "gas", "p")
CAPABLE = frozenset({"p", "p_max_pu"})
INPUTS = (0.1, 0.2)
EDITED_INPUTS = (0.3, 0.4)
FIRST_SOLVE = (10.0, 20.0)
SECOND_SOLVE = (30.0, 40.0)
ARCHIVE_PREFIX = "archive"
LONG_AGO = timedelta(days=100)
FIRST_SOLVE_VERSION = VersionId("2")
COPY_VERSION = VersionId("3")
SECOND_SOLVE_VERSION = VersionId("5")


def _parameter_type(name: str, *, is_output: bool, support: SeriesSupport) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=support,
        display_name=name,
        is_output_field=is_output,
    )


class _SolvingFramework(Framework):
    """A generator with one input series and one output series."""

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
                    _parameter_type("p_nom", is_output=False, support=SeriesSupport.NONE),
                ),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_SolvingFramework())


@pytest.fixture()
def object_store() -> InMemoryObjectStore:
    return InMemoryObjectStore()


@pytest.fixture()
def build_archiving_warehouse(
    postgresql_url: str, tmp_path: Path, object_store: InMemoryObjectStore
) -> Iterator[Callable[..., Warehouse]]:
    built: list[Warehouse] = []

    def build(**settings: Any) -> Warehouse:
        storage = StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_url=postgresql_url,
            root_path=str(tmp_path),
            **settings,
        )
        built.append(build_warehouse(storage, object_store=object_store))
        return built[-1]

    yield build
    for warehouse in built:
        warehouse.stop()


@pytest.fixture()
def warehouse(build_archiving_warehouse: Callable[..., Warehouse]) -> Warehouse:
    """Version 2 is a solve, version 3 an unedited copy of it, version 4 an edit of the input
    series, version 5 a second solve and version 6, the current version, a second edit."""
    built = build_archiving_warehouse()
    built.projects.create(ProjectModel(name=KEY.project))
    built.networks.add(_input_network(), "create network")
    _publish(built, FIRST_SOLVE, attempt="job-1")
    copied = built.networks.get_version(KEY, version_id=FIRST_SOLVE_VERSION).network
    built.networks.update(KEY, copied, "an unedited copy")
    built.networks.update(KEY, _input_network(EDITED_INPUTS), "an edit")
    _publish(built, SECOND_SOLVE, attempt="job-2")
    built.networks.update(KEY, _input_network(EDITED_INPUTS), "a second edit")
    return built


def _input_network(inputs: tuple[float, ...] = INPUTS) -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=("t0", "t1"),
    )
    generator = ComponentModel.model_validate(
        {"name": "gas", "component_type": "Generator", "p_nom": 100.0}
    )
    network.add_or_replace(generator)
    generator.set_parameter(Parameter(attribute="p_max_pu", values=inputs), capable=CAPABLE)
    return network


def _publish(warehouse: Warehouse, output: tuple[float, ...], *, attempt: str) -> None:
    store = InMemoryObjectStore()
    handover = NetworkHandover(
        store,
        topology=ObjectKey(f"handover/{attempt}/0/output/topology.json"),
        series=ObjectKey(f"handover/{attempt}/0/output/series.parquet"),
    )
    write_solved_handover(handover, series={GAS_P: output})
    warehouse.networks.update(
        KEY,
        SolveResult(RunAttempt(run_id=f"run-{attempt}", attempt_id=attempt), handover),
        "results",
        parent_version_id=warehouse.networks.get_record(KEY).version.version_id,
    )


def _write_postgresql(url: str, statement: str, parameters: dict[str, Any]) -> None:
    async def run() -> None:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                await connection.execute(text(statement), parameters)
        finally:
            await engine.dispose()

    asyncio.run(run())


def _set_last_read(url: str, when: datetime, *versions: VersionId) -> None:
    """Every version of the network when ``versions`` names none."""
    numbers = [int(version) for version in versions]
    _write_postgresql(
        url,
        "UPDATE version SET last_accessed_at = :when "
        "WHERE cardinality(CAST(:numbers AS int[])) = 0 "
        "OR version_number = ANY(CAST(:numbers AS int[]))",
        {"when": when, "numbers": numbers},
    )


def _read_last_read(
    read_postgresql: Callable[..., list[Any]], url: str, version: VersionId
) -> datetime:
    (row,) = read_postgresql(
        url,
        "SELECT last_accessed_at FROM version WHERE version_number = :number",
        {"number": int(version)},
    )
    found: datetime = row.last_accessed_at
    return found


def _list_held_rows(
    read_postgresql: Callable[..., list[Any]], url: str, attribute: str
) -> list[tuple[int, bool, str | None]]:
    """Each row of ``attribute`` as the version that added it, whether it holds its
    numbers, and the archive batch named on it."""
    rows = read_postgresql(
        url,
        'SELECT added_in, "values" IS NOT NULL AS has_numbers, archived_in FROM value '
        "WHERE attribute = :attribute ORDER BY added_in",
        {"attribute": attribute},
    )
    return [(row.added_in, row.has_numbers, row.archived_in) for row in rows]


def _list_archive_keys(store: InMemoryObjectStore) -> list[str]:
    return [str(key) for key in store.iterate_keys_under(ObjectKey(ARCHIVE_PREFIX))]


def _read_series(warehouse: Warehouse, version_id: VersionId) -> tuple[float, ...] | None:
    held = warehouse.networks.get_version(KEY, version_id=version_id).network.find_component(GAS)
    assert held is not None
    found = {parameter.attribute: parameter.values for parameter in held.parameters}
    values = found.get("p")
    return None if values is None else tuple(float(number) for number in values)


def _read_handover_rows(parquet: StoredObject) -> list[tuple[Any, ...]]:
    import duckdb

    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=parquet))
        found = connection.execute(
            f"SELECT attribute, timestep_index, value FROM read_parquet('{SERIES_URL}') "
            "ORDER BY attribute, timestep_index"
        ).fetchall()
    return [tuple(row) for row in found]


def _long_ago() -> datetime:
    return datetime.now(UTC) - LONG_AGO


class TestWhichSeriesTheJobMoves:
    def test_a_series_whose_every_holder_is_past_the_period_moves(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        _set_last_read(postgresql_url, _long_ago())

        # Act
        moved = warehouse.archive.archive_unread_series()

        # Assert
        assert moved == 1
        assert [held[:2] for held in _list_held_rows(read_postgresql, postgresql_url, "p")] == [
            (2, False),
            (5, True),
        ]

    def test_a_series_that_another_holder_read_within_the_period_stays(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        _set_last_read(postgresql_url, _long_ago())
        _set_last_read(postgresql_url, datetime.now(UTC), COPY_VERSION)

        # Act
        moved = warehouse.archive.archive_unread_series()

        # Assert
        assert moved == 0
        assert [held[:2] for held in _list_held_rows(read_postgresql, postgresql_url, "p")] == [
            (2, True),
            (5, True),
        ]

    def test_a_series_the_current_version_holds_stays(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        copied = warehouse.networks.get_version(KEY, version_id=FIRST_SOLVE_VERSION).network
        warehouse.networks.update(
            KEY,
            copied,
            "a copy that is not a solve",
            status=NetworkStatus.NOT_RUN,
            parent_version_id=FIRST_SOLVE_VERSION,
        )
        _set_last_read(postgresql_url, _long_ago())

        # Act
        moved = warehouse.archive.archive_unread_series()

        # Assert
        assert moved == 0
        assert [held[:2] for held in _list_held_rows(read_postgresql, postgresql_url, "p")] == [
            (2, True),
            (5, True),
        ]

    def test_the_most_recent_successful_solve_keeps_its_series(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        _set_last_read(postgresql_url, _long_ago())

        # Act
        warehouse.archive.archive_unread_series()

        # Assert
        assert (5, True) in [
            held[:2] for held in _list_held_rows(read_postgresql, postgresql_url, "p")
        ]

    def test_an_input_series_never_moves(
        self, warehouse: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Arrange
        _set_last_read(postgresql_url, _long_ago())

        # Act
        warehouse.archive.archive_unread_series()

        # Assert
        assert _list_held_rows(read_postgresql, postgresql_url, "p_max_pu") == [
            (1, True, None),
            (4, True, None),
        ]

    def test_the_period_comes_from_the_storage_config(
        self,
        warehouse: Warehouse,
        build_archiving_warehouse: Callable[..., Warehouse],
        postgresql_url: str,
    ) -> None:
        # Arrange
        _set_last_read(postgresql_url, datetime.now(UTC) - timedelta(days=35))
        patient = build_archiving_warehouse(archive_after_days=40)

        # Act
        moved = patient.archive.archive_unread_series()

        # Assert
        assert moved == 0
        assert warehouse.archive.archive_unread_series() == 1

    def test_a_second_run_moves_nothing_more(
        self, warehouse: Warehouse, postgresql_url: str
    ) -> None:
        # Arrange
        _set_last_read(postgresql_url, _long_ago())
        warehouse.archive.archive_unread_series()

        # Act
        moved = warehouse.archive.archive_unread_series()

        # Assert
        assert moved == 0


class TestWhereTheNumbersGo:
    def test_the_numbers_go_to_one_object_under_the_archive_prefix(
        self,
        warehouse: Warehouse,
        postgresql_url: str,
        object_store: InMemoryObjectStore,
        read_postgresql: Callable[..., list[Any]],
    ) -> None:
        # Arrange
        _set_last_read(postgresql_url, _long_ago())

        # Act
        warehouse.archive.archive_unread_series()

        # Assert
        (key,) = _list_archive_keys(object_store)
        (archived, _) = _list_held_rows(read_postgresql, postgresql_url, "p")
        (network_id,) = read_postgresql(postgresql_url, "SELECT network_id FROM network")
        assert key == f"{ARCHIVE_PREFIX}/{network_id.network_id}/{archived[2]}.parquet"

    def test_a_series_read_back_and_moved_again_writes_no_second_object(
        self, warehouse: Warehouse, postgresql_url: str, object_store: InMemoryObjectStore
    ) -> None:
        # Arrange
        _set_last_read(postgresql_url, _long_ago())
        warehouse.archive.archive_unread_series()
        warehouse.networks.get_version(KEY, version_id=FIRST_SOLVE_VERSION)
        _set_last_read(postgresql_url, _long_ago())

        # Act
        moved = warehouse.archive.archive_unread_series()

        # Assert
        assert moved == 1
        assert len(_list_archive_keys(object_store)) == 1


class _CommitFailure(Exception):
    pass


def test_an_archive_whose_transaction_fails_keeps_its_object(
    warehouse: Warehouse,
    postgresql_url: str,
    object_store: InMemoryObjectStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A commit that fails on the way back may have committed, and its rows then name the
    object, so the object must stay."""
    # Arrange
    _set_last_read(postgresql_url, _long_ago())
    archive_rows = _postgresql_archive.archive_rows

    async def archive_then_fail(*arguments: Any) -> Any:
        await archive_rows(*arguments)
        raise _CommitFailure

    monkeypatch.setattr(postgresql_series_archive, "archive_rows", archive_then_fail)

    # Act
    with pytest.raises(_CommitFailure):
        warehouse.archive.archive_unread_series()

    # Assert
    assert len(_list_archive_keys(object_store)) == 1


class TestAReadOfAnArchivedVersion:
    @pytest.fixture()
    def archived(self, warehouse: Warehouse, postgresql_url: str) -> Warehouse:
        _set_last_read(postgresql_url, _long_ago())
        assert warehouse.archive.archive_unread_series() == 1
        return warehouse

    def test_it_answers_the_numbers(self, archived: Warehouse) -> None:
        # Act
        found = _read_series(archived, FIRST_SOLVE_VERSION)

        # Assert
        assert found == FIRST_SOLVE

    def test_it_puts_the_numbers_back_in_the_database(
        self, archived: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Act
        archived.networks.get_version(KEY, version_id=COPY_VERSION)

        # Assert
        assert [held[:2] for held in _list_held_rows(read_postgresql, postgresql_url, "p")] == [
            (2, True),
            (5, True),
        ]

    def test_it_answers_the_numbers_after_a_second_archive(
        self, archived: Warehouse, postgresql_url: str
    ) -> None:
        # Arrange
        archived.networks.get_version(KEY, version_id=FIRST_SOLVE_VERSION)
        _set_last_read(postgresql_url, _long_ago())
        archived.archive.archive_unread_series()

        # Act
        found = _read_series(archived, FIRST_SOLVE_VERSION)

        # Assert
        assert found == FIRST_SOLVE

    def test_its_handover_holds_every_series(self, archived: Warehouse) -> None:
        # Arrange
        handover = NetworkHandover(
            InMemoryObjectStore(),
            topology=ObjectKey("handover/job-3/0/input/topology.json"),
            series=ObjectKey("handover/job-3/0/input/series.parquet"),
        )

        # Act
        archived.networks.write_handover(KEY, handover, FIRST_SOLVE_VERSION)

        # Assert
        assert _read_handover_rows(handover.series) == [
            ("p", 0, FIRST_SOLVE[0]),
            ("p", 1, FIRST_SOLVE[1]),
            ("p_max_pu", 0, INPUTS[0]),
            ("p_max_pu", 1, INPUTS[1]),
        ]

    def test_it_raises_when_the_archive_object_is_gone(
        self, archived: Warehouse, object_store: InMemoryObjectStore
    ) -> None:
        # Arrange
        for key in _list_archive_keys(object_store):
            object_store.discard(ObjectKey(key))

        # Act / Assert
        with pytest.raises(CorruptRecordError, match=ARCHIVE_PREFIX):
            archived.networks.get_version(KEY, version_id=FIRST_SOLVE_VERSION)

    def test_it_leaves_nothing_in_the_staging_table(
        self, archived: Warehouse, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
    ) -> None:
        # Act
        archived.networks.get_version(KEY, version_id=FIRST_SOLVE_VERSION)

        # Assert
        assert read_postgresql(postgresql_url, "SELECT staging_key FROM staging_value") == []


_CONTENT_READS: dict[str, Callable[[Warehouse, VersionId], object]] = {
    "get_version": lambda warehouse, version: warehouse.networks.get_version(
        KEY, version_id=version
    ),
    "write_handover": lambda warehouse, version: warehouse.networks.write_handover(
        KEY,
        NetworkHandover(
            InMemoryObjectStore(),
            topology=ObjectKey("handover/job-9/0/input/topology.json"),
            series=ObjectKey("handover/job-9/0/input/series.parquet"),
        ),
        version,
    ),
}

_METADATA_READS: dict[str, Callable[[Warehouse, VersionId], object]] = {
    "get_record": lambda warehouse, version: warehouse.networks.get_record(KEY, version_id=version),
    "list_versions": lambda warehouse, version: warehouse.networks.list_versions(KEY),
    "list_records": lambda warehouse, version: warehouse.networks.list_records(KEY.project),
}


class TestTheTimeOfTheLastRead:
    @pytest.mark.parametrize("read", _CONTENT_READS.values(), ids=_CONTENT_READS.keys())
    def test_a_content_read_sets_a_time_older_than_a_day(
        self,
        warehouse: Warehouse,
        postgresql_url: str,
        read_postgresql: Callable[..., list[Any]],
        read: Callable[[Warehouse, VersionId], object],
    ) -> None:
        # Arrange
        _set_last_read(postgresql_url, datetime.now(UTC) - timedelta(days=2))
        started = datetime.now(UTC)

        # Act
        read(warehouse, FIRST_SOLVE_VERSION)

        # Assert
        assert _read_last_read(read_postgresql, postgresql_url, FIRST_SOLVE_VERSION) >= started

    @pytest.mark.parametrize("read", _CONTENT_READS.values(), ids=_CONTENT_READS.keys())
    def test_a_content_read_keeps_a_time_less_than_a_day_old(
        self,
        warehouse: Warehouse,
        postgresql_url: str,
        read_postgresql: Callable[..., list[Any]],
        read: Callable[[Warehouse, VersionId], object],
    ) -> None:
        # Arrange
        earlier = datetime.now(UTC) - timedelta(hours=23)
        _set_last_read(postgresql_url, earlier)

        # Act
        read(warehouse, FIRST_SOLVE_VERSION)

        # Assert
        assert _read_last_read(read_postgresql, postgresql_url, FIRST_SOLVE_VERSION) == earlier

    @pytest.mark.parametrize("read", _METADATA_READS.values(), ids=_METADATA_READS.keys())
    def test_a_metadata_read_never_sets_it(
        self,
        warehouse: Warehouse,
        postgresql_url: str,
        read_postgresql: Callable[..., list[Any]],
        read: Callable[[Warehouse, VersionId], object],
    ) -> None:
        # Arrange
        earlier = datetime.now(UTC) - timedelta(days=2)
        _set_last_read(postgresql_url, earlier)

        # Act
        read(warehouse, FIRST_SOLVE_VERSION)

        # Assert
        assert _read_last_read(read_postgresql, postgresql_url, FIRST_SOLVE_VERSION) == earlier


def test_the_async_form_archives(
    warehouse: Warehouse, postgresql_url: str, object_store: InMemoryObjectStore
) -> None:
    # Arrange
    _set_last_read(postgresql_url, _long_ago())
    storage = StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=postgresql_url)
    archiving = build_async_warehouse(storage, object_store=object_store)

    async def archive() -> int:
        try:
            return await archiving.archive.archive_unread_series()
        finally:
            await archiving.stop()

    # Act
    moved = asyncio.run(archive())

    # Assert
    assert moved == 1


@pytest.mark.parametrize("kind", [WarehouseKind.GIT, WarehouseKind.NON_VERSIONED])
class TestABackendWithoutAnArchive:
    def test_the_job_raises(self, tmp_path: Path, kind: WarehouseKind) -> None:
        # Arrange
        archive = build_warehouse(StorageConfig(root_path=str(tmp_path), warehouse_kind=kind))

        # Act and Assert
        with pytest.raises(ArchiveNotSupportedError):
            archive.archive.archive_unread_series()

    def test_the_job_of_the_async_form_raises(self, tmp_path: Path, kind: WarehouseKind) -> None:
        # Arrange
        storage = StorageConfig(root_path=str(tmp_path), warehouse_kind=kind)
        archive = build_async_warehouse(storage).archive

        # Act and Assert
        with pytest.raises(ArchiveNotSupportedError):
            asyncio.run(archive.archive_unread_series())
