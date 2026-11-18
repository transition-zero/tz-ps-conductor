"""A system database written before the app was renamed holds rows of ``tz-ps-composer``,
and DBOS refuses to register a queue over them."""

from __future__ import annotations

import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from collections.abc import Callable, Iterator
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
import sqlalchemy as sa
from dbos import DBOS, SetEnqueueOptions, SetWorkflowID
from sqlalchemy.engine import URL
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
_WRITE_HELD_SECONDS = 7.0
_RENAME_CHILD = Path(__file__).parent / "support" / "rename_child.py"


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
def missing_database_workflows_url(postgresql_server: URL, tmp_path: Path) -> Iterator[str]:
    database = f"test_{uuid.uuid4().hex}"
    yield build_workflows_url(
        StorageConfig(
            root_path=str(tmp_path),
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_settings=PostgresqlSettings(
                url=postgresql_server.set(database=database).render_as_string(hide_password=False)
            ),
        )
    )
    administrator = _build_engine(
        postgresql_server.set(database="postgres").render_as_string(hide_password=False)
    )
    try:
        with administrator.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
            connection.execute(sa.text(f'DROP DATABASE IF EXISTS "{database}" WITH (FORCE)'))
    finally:
        administrator.dispose()


@pytest.fixture(params=["sqlite", "postgresql"])
def system_database_url(request: pytest.FixtureRequest) -> str:
    fixture = "build_workflows_url" if request.param == "sqlite" else "postgresql_workflows_url"
    url: str = request.getfixturevalue(fixture)
    return url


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
    on a version no process runs, as an upgrade finds them."""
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
    system_database_url: str,
    imports: ImportStore,
    start_renamed: Callable[[str], _ImportSteps],
) -> None:
    # Arrange
    import_id = _write_as_the_former_app(system_database_url, imports)
    assert all(_count_rows_by_table(system_database_url, FORMER_APP_NAME).values())

    # Act
    steps = start_renamed(system_database_url)
    submitted = submit_stranded_imports(imports, steps)

    # Assert
    assert submitted == [import_id]
    _wait_until(
        lambda: imports.get(import_id).status is ImportStatus.SUCCEEDED, "the import's success"
    )
    assert not any(_count_rows_by_table(system_database_url, FORMER_APP_NAME).values())


def test_a_start_after_a_rename_that_stopped_part_way_finishes_it(
    system_database_url: str,
    imports: ImportStore,
    start_renamed: Callable[[str], _ImportSteps],
) -> None:
    # Arrange
    _write_as_the_former_app(system_database_url, imports)
    _rename_all_but_the_step_outputs(system_database_url)
    assert _count_rows_by_table(system_database_url, FORMER_APP_NAME)["operation_outputs"]

    # Act
    start_renamed(system_database_url)

    # Assert
    assert not any(_count_rows_by_table(system_database_url, FORMER_APP_NAME).values())


def test_on_postgresql_a_first_start_creates_the_missing_database(
    missing_database_workflows_url: str,
    start_renamed: Callable[[str], _ImportSteps],
) -> None:
    # Act
    start_renamed(missing_database_workflows_url)

    # Assert
    assert not any(_count_rows_by_table(missing_database_workflows_url, FORMER_APP_NAME).values())


def test_on_postgresql_the_rename_waits_for_the_advisory_lock(
    postgresql_workflows_url: str, imports: ImportStore, tmp_path: Path
) -> None:
    # Arrange
    _write_as_the_former_app(postgresql_workflows_url, imports)
    holder = _build_engine(postgresql_workflows_url)
    state_dir = tmp_path / "child"
    state_dir.mkdir()

    # Act
    with holder.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
        connection.execute(sa.select(sa.func.pg_advisory_lock(RENAME_LOCK_KEY)))
        starter = subprocess.Popen(
            [sys.executable, str(_RENAME_CHILD), postgresql_workflows_url, str(state_dir)]
        )
        try:
            _wait_until(
                lambda: _count_advisory_locks(connection, granted=False) == 1,
                "the start waiting on the lock",
            )
            rows_while_held = _count_rows_by_table(postgresql_workflows_url, FORMER_APP_NAME)
        except BaseException:
            _stop_child(starter)
            raise
    try:
        exit_code = starter.wait(timeout=_TIMEOUT_SECONDS)
    finally:
        _stop_child(starter)
        holder.dispose()

    # Assert
    assert all(rows_while_held.values())
    assert (
        "waiting for another process to finish renaming" in (state_dir / "runtime.log").read_text()
    )
    assert exit_code == 0
    assert not any(_count_rows_by_table(postgresql_workflows_url, FORMER_APP_NAME).values())


def _stop_child(process: subprocess.Popen[bytes]) -> None:
    if process.poll() is None:
        process.kill()
    process.wait(timeout=_TIMEOUT_SECONDS)


def _count_advisory_locks(connection: sa.Connection, *, granted: bool) -> int:
    """Only this database's rename lock: under xdist other tests take advisory locks on
    databases of their own. A bigint key's low 32 bits are ``objid``, with ``objsubid`` 1."""
    count = connection.execute(
        sa.text(
            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory'"
            " AND database = (SELECT oid FROM pg_database WHERE datname = current_database())"
            " AND classid = 0 AND objid = :key AND objsubid = 1 AND granted = :granted"
        ),
        {"key": RENAME_LOCK_KEY, "granted": granted},
    ).scalar_one()
    return int(count)


def test_on_postgresql_the_rename_lock_is_held_while_dbos_launches(
    postgresql_workflows_url: str,
    imports: ImportStore,
    start_renamed: Callable[[str], _ImportSteps],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    _write_as_the_former_app(postgresql_workflows_url, imports)
    observer = _build_engine(postgresql_workflows_url)
    held_at_launch: list[int] = []
    launch = DBOS.launch

    def _launch_and_look() -> None:
        with observer.connect() as connection:
            held_at_launch.append(_count_advisory_locks(connection, granted=True))
        launch()

    monkeypatch.setattr(DBOS, "launch", _launch_and_look)

    # Act
    start_renamed(postgresql_workflows_url)

    # Assert
    with observer.connect() as connection:
        held_after_start = _count_advisory_locks(connection, granted=True)
    observer.dispose()
    assert (held_at_launch, held_after_start) == ([1], 0)


def test_on_postgresql_a_start_that_fails_releases_the_rename_lock(
    postgresql_workflows_url: str,
    imports: ImportStore,
    start_renamed: Callable[[str], _ImportSteps],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    _write_as_the_former_app(postgresql_workflows_url, imports)

    def _refuse_to_launch() -> None:
        raise RuntimeError("DBOS refuses to launch")

    monkeypatch.setattr(DBOS, "launch", _refuse_to_launch)

    # Act
    with pytest.raises(RuntimeError, match="refuses to launch") as failure:
        start_renamed(postgresql_workflows_url)

    # Assert
    # The traceback keeps the start's frames alive, so the lock's connection is not closed
    # by being collected.
    assert failure.tb is not None
    observer = _build_engine(postgresql_workflows_url)
    with observer.connect() as connection:
        held = _count_advisory_locks(connection, granted=True)
    observer.dispose()
    assert held == 0


def test_on_sqlite_the_rename_waits_out_another_process_writing(
    build_workflows_url: str,
    imports: ImportStore,
    start_renamed: Callable[[str], _ImportSteps],
) -> None:
    # Arrange
    _write_as_the_former_app(build_workflows_url, imports)
    writer = sqlite3.connect(
        sa.make_url(build_workflows_url).database or "",
        isolation_level=None,
        check_same_thread=False,
    )
    writer.execute("BEGIN IMMEDIATE")
    # Past pysqlite's default busy timeout of 5 seconds.
    releaser = threading.Timer(_WRITE_HELD_SECONDS, writer.rollback)
    releaser.start()

    # Act
    try:
        start_renamed(build_workflows_url)
    finally:
        releaser.join()
        writer.close()

    # Assert
    assert not any(_count_rows_by_table(build_workflows_url, FORMER_APP_NAME).values())
