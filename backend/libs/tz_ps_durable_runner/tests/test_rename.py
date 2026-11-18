"""A system database written before the app was renamed holds rows of ``tz-ps-composer``,
and DBOS refuses to register a queue over them."""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterator
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
import sqlalchemy as sa
from dbos import DBOS, SetEnqueueOptions, SetWorkflowID
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import ImportStore, StorageConfig, WarehouseKind, build_import_store
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_durable_runner import (
    APP_NAME,
    DurableRuntime,
    build_workflows_url,
    start_durable_runtime,
    stop_durable_runtime,
    submit_stranded_imports,
)
from tz_ps_durable_runner.runtime import (
    IMPORT_QUEUE_NAME,
    QUEUE_NAME,
    RENAME_LOCK_KEY,
    SCHEDULED_JOB_QUEUE_NAME,
    import_durably,
    run_scheduled_job,
    write_missing_measures_durably,
)
from tz_ps_models import ImportOutcome, ImportRequest, ImportStatus, VersionId

FORMER_APP_NAME = "tz-ps-composer"
_FORMER_VERSION = "23"
_STRANDED_VERSION = "0"
_TABLES = (
    "workflow_status",
    "queues",
    "workflow_schedules",
    "application_versions",
    "operation_outputs",
)
_TIMEOUT_SECONDS = 30.0


class _ImportSteps:
    def __init__(self, store: ImportStore) -> None:
        self._store = store

    def mark_running(self, import_id: str) -> ImportStatus:
        return self._store.mark_running(import_id)

    def read_staged_file(self, import_id: str) -> ImportOutcome | None:
        return None

    def mark_saving(self, import_id: str) -> ImportStatus:
        return self._store.mark_saving(import_id)

    def save_read_network(self, import_id: str) -> ImportOutcome:
        return ImportOutcome.build_success(VersionId("v1"))

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> None:
        self._store.record_outcome(import_id, outcome)

    def discard_cancelled_network(self, import_id: str) -> None:
        return None


@pytest.fixture
def imports(tmp_path: Path) -> ImportStore:
    return build_import_store(StorageConfig(root_path=str(tmp_path)))


@pytest.fixture
def postgresql_workflows_url(postgresql_url: str, tmp_path: Path) -> str:
    return build_workflows_url(
        StorageConfig(
            root_path=str(tmp_path),
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_settings=PostgresqlSettings(url=postgresql_url),
        )
    )


@pytest.fixture
def start_renamed(
    imports: ImportStore, runtime_for: Callable[..., DurableRuntime], recording_work: Any
) -> Iterator[Callable[[str], _ImportSteps]]:
    def _start(url: str) -> _ImportSteps:
        steps = _ImportSteps(imports)
        start_durable_runtime(replace(runtime_for(recording_work(), url=url), imports=steps))
        return steps

    yield _start
    stop_durable_runtime()


def _write_as_the_former_app(url: str, imports: ImportStore) -> str:
    """Leaves a row of the former name in every table DBOS renames, and an import stranded
    on a version no process runs, as an upgrade finds them. Answers the import's id."""
    DBOS(
        config={
            "name": FORMER_APP_NAME,
            "system_database_url": url,
            "application_version": _FORMER_VERSION,
        }
    )
    DBOS.launch()
    try:
        DBOS.register_queue(QUEUE_NAME)
        DBOS.register_queue(IMPORT_QUEUE_NAME)
        DBOS.register_queue(SCHEDULED_JOB_QUEUE_NAME)
        DBOS.apply_schedules(
            [
                {
                    "schedule_name": "remove-deleted-networks",
                    "workflow_fn": run_scheduled_job,
                    "schedule": "0 0 0 1 1 *",
                    "context": "remove-deleted-networks",
                    "queue_name": SCHEDULED_JOB_QUEUE_NAME,
                }
            ]
        )
        # Ends in an error with a step recorded, as no measures are bound.
        handle = DBOS.start_workflow(write_missing_measures_durably)
        with pytest.raises(Exception):  # noqa: B017, PT011
            handle.get_result()
        import_id = imports.submit(
            ImportRequest(
                project="acme",
                name="iberia",
                framework="PyPSA",
                format="pypsa-netcdf",
                file_name="iberia.nc",
                staged_file="0123.nc",
            )
        ).import_id
        stranded = f"{import_id}:00000000"
        imports.record_dispatch(import_id, stranded)
        with SetWorkflowID(stranded), SetEnqueueOptions(app_version=_STRANDED_VERSION):
            DBOS.enqueue_workflow(IMPORT_QUEUE_NAME, import_durably, import_id)
    finally:
        DBOS.destroy()
    return import_id


def _build_engine(url: str) -> sa.Engine:
    parsed = sa.make_url(url)
    if parsed.get_backend_name() == "postgresql":
        parsed = parsed.set(drivername="postgresql+psycopg")
    return sa.create_engine(parsed, poolclass=NullPool)


def _schema(engine: sa.Engine) -> str | None:
    return "dbos" if engine.dialect.name == "postgresql" else None


def _count_rows_by_table(url: str, application_name: str) -> dict[str, int]:
    engine = _build_engine(url)
    try:
        with engine.connect() as connection:
            counts: dict[str, int] = {}
            for name in _TABLES:
                table = sa.table(name, sa.column("application_name"), schema=_schema(engine))
                counts[name] = connection.execute(
                    sa.select(sa.func.count())
                    .select_from(table)
                    .where(table.c.application_name == application_name)
                ).scalar_one()
            return counts
    finally:
        engine.dispose()


def _rename_all_but_the_step_outputs(url: str) -> None:
    """The state a rename leaves when it stops in its last batch."""
    engine = _build_engine(url)
    try:
        with engine.begin() as connection:
            for name in _TABLES[:-1]:
                table = sa.table(name, sa.column("application_name"), schema=_schema(engine))
                connection.execute(
                    sa.update(table)
                    .where(table.c.application_name == FORMER_APP_NAME)
                    .values(application_name=APP_NAME)
                )
    finally:
        engine.dispose()


def _wait_until(condition: Callable[[], bool], waiting_for: str) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if condition():
            return
        time.sleep(0.02)
    raise AssertionError(f"{waiting_for} did not hold in {_TIMEOUT_SECONDS:.0f} seconds")


def test_a_root_written_under_the_former_name_starts_and_recovers_its_stranded_import(
    build_workflows_url: str,
    imports: ImportStore,
    start_renamed: Callable[[str], _ImportSteps],
) -> None:
    # Arrange
    import_id = _write_as_the_former_app(build_workflows_url, imports)
    assert all(_count_rows_by_table(build_workflows_url, FORMER_APP_NAME).values())

    # Act
    steps = start_renamed(build_workflows_url)
    submitted = submit_stranded_imports(imports, steps)

    # Assert
    assert submitted == [import_id]
    _wait_until(
        lambda: imports.get(import_id).status is ImportStatus.SUCCEEDED, "the import's success"
    )
    assert not any(_count_rows_by_table(build_workflows_url, FORMER_APP_NAME).values())


def test_a_start_after_a_rename_that_stopped_part_way_finishes_it(
    build_workflows_url: str,
    imports: ImportStore,
    start_renamed: Callable[[str], _ImportSteps],
) -> None:
    # Arrange
    _write_as_the_former_app(build_workflows_url, imports)
    _rename_all_but_the_step_outputs(build_workflows_url)
    assert _count_rows_by_table(build_workflows_url, FORMER_APP_NAME)["operation_outputs"]

    # Act
    start_renamed(build_workflows_url)

    # Assert
    assert not any(_count_rows_by_table(build_workflows_url, FORMER_APP_NAME).values())


def test_on_postgresql_the_rename_waits_for_the_advisory_lock(
    postgresql_workflows_url: str,
    imports: ImportStore,
    start_renamed: Callable[[str], _ImportSteps],
) -> None:
    # Arrange
    _write_as_the_former_app(postgresql_workflows_url, imports)
    holder = _build_engine(postgresql_workflows_url)
    failures: list[BaseException] = []

    def _start() -> None:
        try:
            start_renamed(postgresql_workflows_url)
        except BaseException as error:  # noqa: BLE001
            failures.append(error)

    starter = threading.Thread(target=_start)
    with holder.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
        connection.execute(sa.select(sa.func.pg_advisory_lock(RENAME_LOCK_KEY)))

        # Act
        starter.start()
        _wait_until(
            lambda: _count_waiting_advisory_locks(connection) == 1, "the start waiting on the lock"
        )
        rows_while_held = _count_rows_by_table(postgresql_workflows_url, FORMER_APP_NAME)
    starter.join(timeout=_TIMEOUT_SECONDS)
    holder.dispose()

    # Assert
    assert all(rows_while_held.values())
    assert (starter.is_alive(), failures) == (False, [])
    assert not any(_count_rows_by_table(postgresql_workflows_url, FORMER_APP_NAME).values())


def _count_waiting_advisory_locks(connection: sa.Connection) -> int:
    waiting = connection.execute(
        sa.text("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted")
    ).scalar_one()
    return int(waiting)
