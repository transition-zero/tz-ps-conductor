"""A delete hides a network at once, and the scheduled job removes its rows later."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterator, Sequence
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import Connection
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import (
    ComponentsChange,
    NetworkNotFoundError,
    Persistence,
    StorageConfig,
    WarehouseKind,
    build_persistence,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql import _deleted_networks
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.postgresql.scheduled_jobs import DELETED_NETWORKS_JOB
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    NetworkKey,
    NetworkModel,
    Parameter,
    ProjectModel,
    View,
)
from tz_ps_ports import ScheduledJob, ScheduledJobs, UnknownScheduledJobError
from tz_ps_testing.warehouses import build_warehouse_dependencies

_VIEW = View(id="default", name="Overview", display={}, revision="first", panels=())
DELETED = NetworkKey(project="acme", name="baseline")
KEPT = NetworkKey(project="other", name="baseline")
CRON = "0 0 * * * *"
NETWORK_TABLES = (
    "version",
    "keyframe",
    "component",
    "component_removal",
    "value",
    "value_removal",
    "keyframe_component",
    "keyframe_value",
)
_TABLES_AT_HEAD = ("network", *NETWORK_TABLES, "network_views", "version_query_answer")
_TABLES_BEFORE_VIEWS = ("network", *NETWORK_TABLES)


@pytest.fixture()
def persistence(postgresql_url: str, tmp_path: Path) -> Iterator[Persistence]:
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(
            url=postgresql_url, keyframe_interval=1, deleted_networks_cron=CRON
        ),
        root_path=str(tmp_path),
    )
    built = build_persistence(build_warehouse_dependencies(storage))
    try:
        for key in (DELETED, KEPT):
            built.warehouse.projects.create(ProjectModel(name=key.project))
            _store_a_network_with_every_kind_of_row(built, key)
        yield built
    finally:
        built.stop()


@pytest.fixture()
def jobs(persistence: Persistence) -> ScheduledJobs:
    assert persistence.scheduled_jobs is not None
    return persistence.scheduled_jobs


@pytest.fixture()
def count_rows(
    postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> Callable[..., dict[str, int]]:
    def count(network_id: int, tables: tuple[str, ...] = _TABLES_AT_HEAD) -> dict[str, int]:
        return {
            table: read_postgresql(
                postgresql_url,
                f"SELECT count(*) FROM {table} WHERE network_id = :id",  # noqa: S608
                {"id": network_id},
            )[0][0]
            for table in tables
        }

    return count


@pytest.fixture()
def network_ids(
    persistence: Persistence, postgresql_url: str, read_postgresql: Callable[..., list[Any]]
) -> dict[NetworkKey, int]:
    rows = read_postgresql(
        postgresql_url,
        "SELECT p.name, n.name, n.network_id FROM network n JOIN project p USING (project_id)",
    )
    return {
        NetworkKey(project=project, name=name): network_id for project, name, network_id in rows
    }


def _store_a_network_with_every_kind_of_row(persistence: Persistence, key: NetworkKey) -> None:
    """A removal and a keyframe for each version, so every table holds rows of the network."""
    networks = persistence.warehouse.networks
    networks.add(_build_network(key), "create network")
    removed = ComponentKey(component_type="Generator", name="wind")
    networks.update(key, ComponentsChange(removed_components=frozenset({removed})), "remove")
    persistence.warehouse.views.save(key, lambda held: held, seed=(_VIEW,))
    version = networks.get_record(key).version.version_id
    networks.write_query_answers(key, {"first": "1", "second": "2"}, version_id=version)


def _build_network(key: NetworkKey) -> NetworkModel:
    network = NetworkModel(
        project_name=key.project, name=key.name, framework_name="pypsa", timesteps=("t0", "t1")
    )
    for name in ("gas", "wind"):
        component = ComponentModel(component_type="Generator", name=name)
        network.add_or_replace(component)
        series = Parameter(attribute="p_max_pu", values=np.array([0.5, 1.0]))
        component.set_parameter(series, check_capability=False)
    return network


def _run_until_nothing_is_left(jobs: ScheduledJobs) -> None:
    while jobs.run_scheduled_job(DELETED_NETWORKS_JOB):
        pass


def test_every_table_holds_rows_of_the_network(
    network_ids: dict[NetworkKey, int], count_rows: Callable[..., dict[str, int]]
) -> None:
    """Without this, a later test that finds no rows could pass on a network that had none."""
    assert all(count_rows(network_ids[DELETED]).values())


def test_a_deleted_project_keeps_the_rows_of_its_networks_until_the_job_runs(
    persistence: Persistence,
    network_ids: dict[NetworkKey, int],
    count_rows: Callable[..., dict[str, int]],
) -> None:
    # Arrange
    before = count_rows(network_ids[DELETED])

    # Act
    persistence.warehouse.projects.delete(DELETED.project, cascade=True)

    # Assert
    assert not persistence.warehouse.projects.exists(DELETED.project)
    assert persistence.warehouse.networks.list() == [KEPT]
    assert count_rows(network_ids[DELETED]) == before


def test_the_job_removes_every_row_of_a_deleted_project_and_none_of_another(
    persistence: Persistence,
    jobs: ScheduledJobs,
    network_ids: dict[NetworkKey, int],
    count_rows: Callable[..., dict[str, int]],
) -> None:
    # Arrange
    kept = count_rows(network_ids[KEPT])
    persistence.warehouse.projects.delete(DELETED.project, cascade=True)

    # Act
    _run_until_nothing_is_left(jobs)

    # Assert
    assert set(count_rows(network_ids[DELETED]).values()) == {0}
    assert count_rows(network_ids[KEPT]) == kept


def test_the_job_removes_a_network_deleted_alone(
    persistence: Persistence,
    jobs: ScheduledJobs,
    network_ids: dict[NetworkKey, int],
    count_rows: Callable[..., dict[str, int]],
) -> None:
    # Arrange
    persistence.warehouse.networks.delete(DELETED)

    # Act
    _run_until_nothing_is_left(jobs)

    # Assert
    assert set(count_rows(network_ids[DELETED]).values()) == {0}
    assert persistence.warehouse.projects.exists(DELETED.project)


def test_the_job_removes_one_part_of_the_rows_on_each_run(
    persistence: Persistence,
    jobs: ScheduledJobs,
    network_ids: dict[NetworkKey, int],
    count_rows: Callable[..., dict[str, int]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(_deleted_networks, "PART_ROW_COUNT", 1)
    before = count_rows(network_ids[DELETED])
    persistence.warehouse.networks.delete(DELETED)

    # Act
    is_more_left = jobs.run_scheduled_job(DELETED_NETWORKS_JOB)

    # Assert
    after = count_rows(network_ids[DELETED])
    assert is_more_left
    assert sum(before.values()) - sum(after.values()) == 1
    assert after["network"] == 1


def test_a_part_removes_no_more_than_its_limit_from_any_table(
    persistence: Persistence,
    jobs: ScheduledJobs,
    network_ids: dict[NetworkKey, int],
    count_rows: Callable[..., dict[str, int]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A row that each keyframe lists would otherwise take one keyframe row per keyframe, and
    the network row every version."""
    # Arrange
    monkeypatch.setattr(_deleted_networks, "PART_ROW_COUNT", 1)
    persistence.warehouse.networks.delete(DELETED)

    # Act
    removed: list[dict[str, int]] = []
    before = count_rows(network_ids[DELETED])
    for _ in range(sum(before.values())):
        jobs.run_scheduled_job(DELETED_NETWORKS_JOB)
        after = count_rows(network_ids[DELETED])
        removed.append({table: before[table] - after[table] for table in before})
        before = after
        if not after["network"]:
            break

    # Assert
    assert before["network"] == 0
    assert all(max(part.values()) == 1 for part in removed)


def test_the_job_answers_false_once_no_deleted_network_is_left(
    persistence: Persistence, jobs: ScheduledJobs
) -> None:
    # Arrange
    persistence.warehouse.networks.delete(DELETED)
    _run_until_nothing_is_left(jobs)

    # Act / Assert
    assert not jobs.run_scheduled_job(DELETED_NETWORKS_JOB)


def test_the_job_answers_false_when_nothing_was_deleted(jobs: ScheduledJobs) -> None:
    assert not jobs.run_scheduled_job(DELETED_NETWORKS_JOB)


def test_the_name_of_a_deleted_network_takes_a_new_network_before_the_job_runs(
    persistence: Persistence,
) -> None:
    # Arrange
    networks = persistence.warehouse.networks
    networks.delete(DELETED)

    # Act
    info = networks.add(_build_network(DELETED), "create network again")

    # Assert
    assert info.version_number == 1
    assert networks.get_record(DELETED).version.version_id == info.version_id


def test_a_deleted_network_is_refused_to_every_read_before_the_job_runs(
    persistence: Persistence,
) -> None:
    # Arrange
    networks = persistence.warehouse.networks
    networks.delete(DELETED)

    # Act / Assert
    assert not networks.exists(DELETED)
    with pytest.raises(NetworkNotFoundError):
        networks.get_version(DELETED)
    with pytest.raises(NetworkNotFoundError):
        networks.delete(DELETED)


def test_the_job_is_listed_under_the_configured_schedule(jobs: ScheduledJobs) -> None:
    assert jobs.list_scheduled_jobs() == [ScheduledJob(DELETED_NETWORKS_JOB, CRON)]


def test_an_unknown_job_is_refused(jobs: ScheduledJobs) -> None:
    with pytest.raises(UnknownScheduledJobError):
        jobs.run_scheduled_job("no-such-job")


def test_a_view_save_whose_network_is_purged_under_it_says_the_network_is_gone(
    persistence: Persistence, postgresql_url: str, tmp_path: Path
) -> None:
    """The purge lands between the save's read and its write, which a second warehouse
    over the same database makes happen inside the save's own change."""
    # Arrange
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=postgresql_url, deleted_networks_cron=CRON),
        root_path=str(tmp_path),
    )
    other = build_persistence(build_warehouse_dependencies(storage))

    def purge_the_network(held: Sequence[View]) -> Sequence[View]:
        assert other.scheduled_jobs is not None
        other.warehouse.networks.delete(DELETED)
        _run_until_nothing_is_left(other.scheduled_jobs)
        return held

    # Act
    try:
        with pytest.raises(NetworkNotFoundError):
            persistence.warehouse.views.save(DELETED, purge_the_network, seed=(_VIEW,))
    finally:
        other.stop()

    # Assert
    assert persistence.warehouse.views.find(KEPT) == (_VIEW,)


def test_a_view_save_that_starts_again_never_writes_to_a_network_that_took_the_name(
    persistence: Persistence, postgresql_url: str, tmp_path: Path
) -> None:
    """Inside the save's first change another save moves the row on, so the save starts
    again, and by then the network is deleted and another holds its name."""
    # Arrange
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=postgresql_url, deleted_networks_cron=CRON),
        root_path=str(tmp_path),
    )
    other = build_persistence(build_warehouse_dependencies(storage))
    edited = _VIEW.model_copy(update={"name": "Edited"})
    attempts: list[int] = []

    def edit_while_the_name_changes_hands(held: Sequence[View]) -> Sequence[View]:
        attempts.append(len(attempts))
        if len(attempts) == 1:
            other.warehouse.views.save(DELETED, lambda theirs: theirs, seed=(_VIEW,))
            other.warehouse.networks.delete(DELETED)
            other.warehouse.networks.add(_build_network(DELETED), "create network again")
        return (edited,)

    # Act
    try:
        with pytest.raises(NetworkNotFoundError):
            persistence.warehouse.views.save(
                DELETED, edit_while_the_name_changes_hands, seed=(_VIEW,)
            )
    finally:
        other.stop()

    # Assert
    assert persistence.warehouse.views.find(DELETED) is None


def test_a_downgrade_past_the_hide_removes_every_row_of_a_deleted_network(
    persistence: Persistence,
    postgresql_url: str,
    network_ids: dict[NetworkKey, int],
    count_rows: Callable[..., dict[str, int]],
) -> None:
    """The older schema holds no network without a project."""
    # Arrange
    persistence.warehouse.networks.delete(DELETED)

    # Act
    _run_alembic(postgresql_url, lambda config: command.downgrade(config, "0009"))

    # Assert
    assert sum(count_rows(network_ids[DELETED], _TABLES_BEFORE_VIEWS).values()) == 0
    assert count_rows(network_ids[KEPT], _TABLES_BEFORE_VIEWS)["network"] == 1


def _run_alembic(url: str, work: Callable[[Config], None]) -> None:
    async def run() -> None:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                await connection.run_sync(_run_with_the_connection, work)
        finally:
            await engine.dispose()

    asyncio.run(run())


def _run_with_the_connection(connection: Connection, work: Callable[[Config], None]) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    work(configuration)
