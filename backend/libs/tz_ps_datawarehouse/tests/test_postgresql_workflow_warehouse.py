"""The PostgreSQL workflow warehouse's guard, proved against two savers that really
overlap, and where this kind keeps a version's module.

The contract suite's two-writer test cannot be relied on to overlap: ``build_warehouse``
hands back a ``SyncWorkflowWarehouse`` over one event-loop thread, so two caller threads
become two tasks on that one loop, and where each task's statements meet is up to the loop.
These tests drive the async adapter itself, on two connections of one engine, as two
processes would.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine
from tz_ps_datawarehouse import CorruptRecordError, ProjectNotFoundError, WorkflowChangedError
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_engine, migrate_to_head
from tz_ps_datawarehouse.adapters.outbound.postgresql.project_warehouse import (
    PostgresqlProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.workflow_warehouse import (
    PostgresqlWorkflowWarehouse,
)
from tz_ps_datawarehouse.postgresql_limits import PostgresqlLimits
from tz_ps_models import (
    ProjectModel,
    WorkflowKey,
    WorkflowSave,
    build_workflow_code_key,
    hash_workflow_code,
)
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

_PROJECT = "Demo"
_KEY = WorkflowKey(_PROJECT, "raise-gas")
_FIRST_CODE = "# raise-gas\nTARGET = 1\n"
_SECOND_CODE = "# raise-gas\nTARGET = 2\n"

_HOLD_THE_PROJECT = text("SELECT project_id FROM project WHERE name = :name FOR UPDATE")
_DELETE_THE_PROJECT = text("DELETE FROM project WHERE name = :name")
_A_SESSION_WAITS_FOR_THE_PROJECT = text(
    "SELECT count(*) > 0 FROM pg_stat_activity WHERE datname = current_database() "
    "AND wait_event_type = 'Lock' AND query ILIKE '%FOR KEY SHARE%'"
)
_POLLS = 300
_POLL_SECONDS = 0.05


def _build_save(code: str = _FIRST_CODE, title: str = "First") -> WorkflowSave:
    return WorkflowSave(key=_KEY, code=code, title=title)


@asynccontextmanager
async def _open_engine(postgresql_url: str) -> AsyncIterator[AsyncEngine]:
    limits = PostgresqlLimits()
    migrate_to_head(postgresql_url, limits)
    engine = build_engine(postgresql_url, limits)
    try:
        yield engine
    finally:
        # Disposed inside the loop that opened the pooled connections: an engine disposed
        # from a later loop cannot close them, and reports a loop error instead.
        await engine.dispose()


def test_two_savers_that_overlap_leave_one_version_and_one_refusal(postgresql_url: str) -> None:
    async def run() -> tuple[list[BaseException | None], int]:
        async with _open_engine(postgresql_url) as engine:
            await PostgresqlProjectWarehouse(engine).create(ProjectModel(name=_PROJECT))
            object_store = InMemoryObjectStore()
            workflows = PostgresqlWorkflowWarehouse(engine, object_store)
            first = await workflows.add(_build_save())

            async def save(marker: str) -> BaseException | None:
                try:
                    await PostgresqlWorkflowWarehouse(engine, object_store).save(
                        _build_save(f"# {marker}\n", marker),
                        expected_version_id=first.version.version_id,
                    )
                except BaseException as refusal:  # noqa: BLE001
                    return refusal
                return None

            outcomes = list(await asyncio.gather(save("b"), save("c")))
            return outcomes, len(await workflows.list_versions(_KEY))

    outcomes, version_count = asyncio.run(run())

    assert [type(found) for found in outcomes].count(WorkflowChangedError) == 1
    assert version_count == 2


async def _wait_until_the_add_waits_for_the_project(engine: AsyncEngine) -> None:
    """The add holds no row of its own until it has the project's, so this is what makes
    the delete below overlap it rather than follow it."""
    for _ in range(_POLLS):
        async with engine.connect() as watcher:
            if (await watcher.execute(_A_SESSION_WAITS_FOR_THE_PROJECT)).scalar():
                return
        await asyncio.sleep(_POLL_SECONDS)
    raise AssertionError("the add never waited for the project row")


def test_an_add_holds_the_project_row_against_a_delete(postgresql_url: str) -> None:
    """A delete that commits between the lookup and the insert would fail the foreign key
    as the driver's own error. The add takes the row in key-share mode, so the delete waits
    for it and the add then finds the project gone."""

    async def run() -> BaseException | None:
        async with _open_engine(postgresql_url) as engine:
            await PostgresqlProjectWarehouse(engine).create(ProjectModel(name=_PROJECT))
            workflows = PostgresqlWorkflowWarehouse(engine, InMemoryObjectStore())
            adding = None
            async with engine.begin() as holder:
                await holder.execute(_HOLD_THE_PROJECT, {"name": _PROJECT})
                adding = asyncio.ensure_future(workflows.add(_build_save()))
                await _wait_until_the_add_waits_for_the_project(engine)
                await holder.execute(_DELETE_THE_PROJECT, {"name": _PROJECT})
            try:
                await adding
            except BaseException as refusal:  # noqa: BLE001
                return refusal
            return None

    assert isinstance(asyncio.run(run()), ProjectNotFoundError)


def test_a_save_puts_the_module_in_the_object_store_under_its_hash(postgresql_url: str) -> None:
    """This kind keeps no file of its own, so a version's text goes to the object store and
    the row keeps its hash."""

    async def run() -> tuple[bytes, str]:
        object_store = InMemoryObjectStore()
        async with _open_engine(postgresql_url) as engine:
            await PostgresqlProjectWarehouse(engine).create(ProjectModel(name=_PROJECT))
            workflows = PostgresqlWorkflowWarehouse(engine, object_store)
            await workflows.add(_build_save())
            answered = await workflows.read_code(_KEY)
        with object_store.open_for_read_seekable(
            build_workflow_code_key(hash_workflow_code(_FIRST_CODE))
        ) as stream:
            return stream.read(), answered

    held, answered = asyncio.run(run())

    assert held.decode("utf-8") == _FIRST_CODE
    assert answered == _FIRST_CODE


def test_a_read_refuses_a_module_whose_bytes_hash_to_another_value(postgresql_url: str) -> None:
    """The hash is the version's code identity, so bytes that do not hash back are not the
    code of that version."""

    async def run() -> BaseException | None:
        object_store = InMemoryObjectStore()
        async with _open_engine(postgresql_url) as engine:
            await PostgresqlProjectWarehouse(engine).create(ProjectModel(name=_PROJECT))
            workflows = PostgresqlWorkflowWarehouse(engine, object_store)
            record = await workflows.add(_build_save())
            with object_store.open_for_write(
                build_workflow_code_key(record.version.code_hash)
            ) as stream:
                stream.write(b"# written over in the object store\n")
            try:
                await workflows.read_code(_KEY)
            except BaseException as refusal:  # noqa: BLE001
                return refusal
            return None

    assert isinstance(asyncio.run(run()), CorruptRecordError)


def test_a_restore_of_a_version_whose_module_is_gone_writes_nothing(
    postgresql_url: str,
) -> None:
    """A restore makes the version current, so a module the object store no longer holds
    would make every later read of the workflow raise."""

    async def run() -> tuple[BaseException | None, list[int], str]:
        object_store = InMemoryObjectStore()
        async with _open_engine(postgresql_url) as engine:
            await PostgresqlProjectWarehouse(engine).create(ProjectModel(name=_PROJECT))
            workflows = PostgresqlWorkflowWarehouse(engine, object_store)
            first = await workflows.add(_build_save())
            second = await workflows.save(
                _build_save(_SECOND_CODE, "Second"),
                expected_version_id=first.version.version_id,
            )
            object_store.discard(build_workflow_code_key(first.version.code_hash))
            refusal: BaseException | None = None
            try:
                await workflows.restore_version(
                    _KEY,
                    first.version.version_id,
                    expected_version_id=second.version.version_id,
                )
            except BaseException as refused:  # noqa: BLE001
                refusal = refused
            held = [version.version_number for version in await workflows.list_versions(_KEY)]
            return refusal, held, await workflows.read_code(_KEY)

    refusal, version_numbers, code = asyncio.run(run())

    assert isinstance(refusal, CorruptRecordError)
    assert version_numbers == [1, 2]
    assert code == _SECOND_CODE


def test_a_read_of_a_version_whose_module_is_gone_raises(postgresql_url: str) -> None:
    async def run() -> BaseException | None:
        object_store = InMemoryObjectStore()
        async with _open_engine(postgresql_url) as engine:
            await PostgresqlProjectWarehouse(engine).create(ProjectModel(name=_PROJECT))
            workflows = PostgresqlWorkflowWarehouse(engine, object_store)
            record = await workflows.add(_build_save())
            object_store.discard(build_workflow_code_key(record.version.code_hash))
            try:
                await workflows.read_code(_KEY)
            except BaseException as refusal:  # noqa: BLE001
                return refusal
            return None

    assert isinstance(asyncio.run(run()), CorruptRecordError)
