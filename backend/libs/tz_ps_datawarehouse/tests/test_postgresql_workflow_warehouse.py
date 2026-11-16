"""The PostgreSQL workflow warehouse's guard, proved against two savers that really
overlap.

The contract suite's two-writer test cannot prove this one: ``build_warehouse`` hands back
a ``SyncWorkflowWarehouse`` over one event-loop thread, so two caller threads are
serialised before they reach the database. These tests drive the async adapter itself, on
two connections of one engine, as two processes would.
"""

from __future__ import annotations

import asyncio

from sqlalchemy import text
from tz_ps_datawarehouse import (
    ProjectNotFoundError,
    WorkflowChangedError,
    WorkflowNotFoundError,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_engine, migrate_to_head
from tz_ps_datawarehouse.adapters.outbound.postgresql.project_warehouse import (
    PostgresqlProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.workflow_warehouse import (
    PostgresqlWorkflowWarehouse,
)
from tz_ps_datawarehouse.postgresql_limits import PostgresqlLimits
from tz_ps_models import ProjectModel, WorkflowKey, WorkflowSave

_PROJECT = "Demo"
_KEY = WorkflowKey(_PROJECT, "raise-gas")


def _build_save(code_hash: str, title: str) -> WorkflowSave:
    return WorkflowSave(key=_KEY, code_hash=code_hash, title=title)


def test_two_savers_that_overlap_leave_one_version_and_one_refusal(postgresql_url: str) -> None:
    async def run() -> tuple[list[BaseException | None], int]:
        limits = PostgresqlLimits()
        migrate_to_head(postgresql_url, limits)
        engine = build_engine(postgresql_url, limits)
        try:
            await PostgresqlProjectWarehouse(engine).create(ProjectModel(name=_PROJECT))
            workflows = PostgresqlWorkflowWarehouse(engine)
            first = await workflows.add(_build_save("a" * 64, "First"))

            async def save(code_hash: str) -> BaseException | None:
                try:
                    await PostgresqlWorkflowWarehouse(engine).save(
                        _build_save(code_hash, code_hash[0]),
                        expected_version_id=first.version.version_id,
                    )
                except BaseException as refusal:  # noqa: BLE001
                    return refusal
                return None

            outcomes = list(await asyncio.gather(save("b" * 64), save("c" * 64)))
            return outcomes, len(await workflows.list_versions(_KEY))
        finally:
            # Inside the loop that opened the pooled connections: an engine disposed from
            # a later loop cannot close them, and reports a loop error instead.
            await engine.dispose()

    outcomes, version_count = asyncio.run(run())

    assert [type(found) for found in outcomes].count(WorkflowChangedError) == 1
    assert version_count == 2


def test_an_add_holds_the_project_row_against_a_delete(postgresql_url: str) -> None:
    """Without the shared lock, a project delete that commits between the lookup and the
    insert fails the foreign key as the driver's own error."""

    async def run() -> BaseException | None:
        limits = PostgresqlLimits()
        migrate_to_head(postgresql_url, limits)
        engine = build_engine(postgresql_url, limits)
        try:
            projects = PostgresqlProjectWarehouse(engine)
            await projects.create(ProjectModel(name=_PROJECT))
            await projects.delete(_PROJECT)
            try:
                await PostgresqlWorkflowWarehouse(engine).add(_build_save("a" * 64, "First"))
            except BaseException as refusal:  # noqa: BLE001
                return refusal
            return None
        finally:
            await engine.dispose()

    assert isinstance(asyncio.run(run()), ProjectNotFoundError)


def test_a_delete_that_loses_the_row_while_it_waits_refuses(postgresql_url: str) -> None:
    """``delete`` must carry the key in the DELETE itself. A read and then a delete by id
    lets the loser report success: its read sees the row, its DELETE then waits on another
    deleter's lock, and when that commits the DELETE removes nothing and raises nothing.

    The other deleter is driven by hand here, because only a lock held across the two
    statements makes the interleaving certain.
    """

    async def run() -> BaseException | None:
        limits = PostgresqlLimits()
        migrate_to_head(postgresql_url, limits)
        engine = build_engine(postgresql_url, limits)
        try:
            await PostgresqlProjectWarehouse(engine).create(ProjectModel(name=_PROJECT))
            await PostgresqlWorkflowWarehouse(engine).add(_build_save("a" * 64, "First"))

            async with engine.begin() as blocker:
                held = await blocker.execute(
                    text(
                        "SELECT w.workflow_id FROM workflow w JOIN project p"
                        " ON p.project_id = w.project_id"
                        " WHERE p.name = :project AND w.name = :name FOR UPDATE"
                    ),
                    {"project": _KEY.project, "name": _KEY.name},
                )
                workflow_id = held.scalar_one()

                async def remove() -> BaseException | None:
                    try:
                        await PostgresqlWorkflowWarehouse(engine).delete(_KEY)
                    except BaseException as refusal:  # noqa: BLE001
                        return refusal
                    return None

                waiting = asyncio.create_task(remove())
                # Let the delete read the row and reach its DELETE, where the lock holds it.
                await asyncio.sleep(1.0)
                await blocker.execute(
                    text("DELETE FROM workflow WHERE workflow_id = :id"), {"id": workflow_id}
                )
            return await waiting
        finally:
            await engine.dispose()

    assert isinstance(asyncio.run(run()), WorkflowNotFoundError)
