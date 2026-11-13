"""The PostgreSQL workflow warehouse's guard, proved against two savers that really
overlap.

The contract suite's two-writer test cannot prove this one: ``build_warehouse`` hands back
a ``SyncWorkflowWarehouse`` over one event-loop thread, so two caller threads are
serialised before they reach the database. These tests drive the async adapter itself, on
two connections of one engine, as two processes would.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine
from tz_ps_datawarehouse import WorkflowChangedError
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


@pytest.fixture()
def engine(postgresql_url: str) -> Iterator[AsyncEngine]:
    limits = PostgresqlLimits()
    migrate_to_head(postgresql_url, limits)
    built = build_engine(postgresql_url, limits)
    yield built
    asyncio.run(built.dispose())


def _build_save(code_hash: str, title: str) -> WorkflowSave:
    return WorkflowSave(key=_KEY, code_hash=code_hash, title=title)


def test_two_savers_that_overlap_leave_one_version_and_one_refusal(engine: AsyncEngine) -> None:
    async def run() -> tuple[list[BaseException | None], int]:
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

    outcomes, version_count = asyncio.run(run())

    assert [type(found) for found in outcomes].count(WorkflowChangedError) == 1
    assert version_count == 2
