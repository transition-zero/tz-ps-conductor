from __future__ import annotations

import asyncio
import threading
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import event, text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse import StorageConfig, Warehouse, WarehouseKind, build_warehouse
from tz_ps_datawarehouse.adapters.outbound.postgresql._summaries import (
    build_summary_page_query,
    read_casefolded_summary_page,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_models import NetworkModel, NetworkOrder, ProjectModel
from tz_ps_testing.warehouses import build_warehouse_dependencies

PAGE_SIZE = 6
BULK_NETWORKS = 3000

_INSERT_BULK_NETWORKS = f"""
INSERT INTO network (
    project_id, name, created_at, current_version_number, last_version_number,
    current_created_at
)
SELECT project.project_id, 'bulk-' || series.number, now(), 1, 1,
    now() - series.number * interval '1 minute'
FROM project, generate_series(1, {BULK_NETWORKS}) AS series (number)
WHERE project.name = 'acme'
"""


@pytest.fixture()
def postgresql_networks(postgresql_url: str, tmp_path: Path) -> Iterator[Warehouse]:
    built = build_warehouse(
        build_warehouse_dependencies(
            StorageConfig(
                warehouse_kind=WarehouseKind.POSTGRESQL,
                warehouse_settings=PostgresqlSettings(url=postgresql_url),
                root_path=str(tmp_path),
            )
        )
    )
    try:
        built.projects.create(ProjectModel(name="acme"))
        for name in ("first", "second"):
            built.networks.add(
                NetworkModel(project_name="acme", name=name, framework_name="pypsa"), "create"
            )
        yield built
    finally:
        built.stop()


def _run_sql(url: str, statements: list[str]) -> list[Any]:
    async def run() -> list[Any]:
        engine = create_async_engine(url, poolclass=NullPool)
        try:
            async with engine.begin() as connection:
                found = [await connection.execute(text(statement)) for statement in statements]
                return [row[0] for row in found[-1].all()] if found[-1].returns_rows else []
        finally:
            await engine.dispose()

    return asyncio.run(run())


def test_the_newest_first_page_uses_the_current_created_at_index(
    postgresql_networks: Warehouse, postgresql_url: str
) -> None:
    # Arrange
    query = build_summary_page_query(
        NetworkOrder.LAST_UPDATED_FIRST, project=None, search="", limit=PAGE_SIZE, offset=0
    )
    compiled = query.compile(
        dialect=create_async_engine(postgresql_url).dialect, compile_kwargs={"literal_binds": True}
    )

    # Act
    plan = _run_sql(
        postgresql_url,
        [_INSERT_BULK_NETWORKS, "ANALYZE network", f"EXPLAIN {compiled}"],
    )

    # Assert
    assert "ix_network_current_created_at" in "\n".join(plan)


def test_local_casefold_pages_through_the_matching_names(
    postgresql_networks: Warehouse, postgresql_url: str
) -> None:
    for name in ("Straße1", "Straße2"):
        postgresql_networks.networks.add(
            NetworkModel(project_name="acme", name=name, framework_name="pypsa"), "create"
        )

    async def check() -> None:
        engine = create_async_engine(postgresql_url, poolclass=NullPool)
        try:
            async with engine.connect() as connection:
                page = await read_casefolded_summary_page(
                    connection, NetworkOrder.NAME, None, "STRASSE", 1, 1
                )
                assert page.total == 2
                assert [item.key.name for item in page.items] == ["Straße2"]
        finally:
            await engine.dispose()

    asyncio.run(check())


def test_a_large_page_binds_its_network_ids_as_one_array(
    postgresql_networks: Warehouse, postgresql_url: str
) -> None:
    async def check() -> None:
        engine = create_async_engine(postgresql_url, poolclass=NullPool)
        try:
            async with engine.connect() as connection:
                query = build_summary_page_query(
                    NetworkOrder.NAME,
                    project=None,
                    search="",
                    limit=32768,
                    offset=0,
                    network_ids=range(1, 32769),
                )
                rows = (await connection.execute(query)).all()
                assert [row.name for row in rows] == ["first", "second"]
        finally:
            await engine.dispose()

    asyncio.run(check())


def test_local_casefold_reads_one_project_alone(
    postgresql_networks: Warehouse, postgresql_url: str
) -> None:
    # Arrange
    postgresql_networks.projects.create(ProjectModel(name="other"))
    for project in ("acme", "other"):
        postgresql_networks.networks.add(
            NetworkModel(project_name=project, name="Straße", framework_name="pypsa"), "create"
        )

    async def check() -> None:
        engine = create_async_engine(postgresql_url, poolclass=NullPool)
        try:
            async with engine.connect() as connection:
                # Act
                page = await read_casefolded_summary_page(
                    connection, NetworkOrder.NAME, "other", "STRASSE", 10, 0
                )

                # Assert
                assert page.total == 1
                assert [item.key.project for item in page.items] == ["other"]
        finally:
            await engine.dispose()

    asyncio.run(check())


def test_a_page_selects_no_values(
    postgresql_networks: Warehouse, answered_numbers: list[str]
) -> None:
    # Act
    page = postgresql_networks.networks.list_summaries(limit=PAGE_SIZE)

    # Assert
    assert len(page.items) == 2
    assert answered_numbers == []


@pytest.fixture()
def counted_statements() -> Iterator[Callable[[], tuple[list[str], int]]]:
    statements: list[str] = []
    begins: list[None] = []

    def record(connection: Any, cursor: Any, statement: str, *args: Any) -> None:
        statements.append(statement)

    def begin(connection: Any) -> None:
        begins.append(None)

    event.listen(Engine, "before_cursor_execute", record)
    event.listen(Engine, "begin", begin)
    try:
        yield lambda: (statements, len(begins))
    finally:
        event.remove(Engine, "before_cursor_execute", record)
        event.remove(Engine, "begin", begin)


def test_a_page_reads_in_at_most_two_statements_in_one_transaction(
    postgresql_networks: Warehouse, counted_statements: Callable[[], tuple[list[str], int]]
) -> None:
    # Arrange
    statements, begins = counted_statements()
    statements.clear()
    start = begins

    # Act
    postgresql_networks.networks.list_summaries(limit=PAGE_SIZE)

    # Assert
    assert len(statements) <= 2
    assert counted_statements()[1] - start == 1


def test_the_total_is_the_number_of_networks_that_the_pages_reach(
    postgresql_networks: Warehouse,
) -> None:
    # Arrange
    postgresql_networks.projects.create(ProjectModel(name="other"))
    postgresql_networks.networks.add(
        NetworkModel(project_name="other", name="third", framework_name="pypsa"), "create"
    )

    # Act
    pages = [
        postgresql_networks.networks.list_summaries(limit=2, offset=offset) for offset in (0, 2, 4)
    ]

    # Assert
    assert {page.total for page in pages} == {sum(len(page.items) for page in pages)}


def test_the_total_agrees_with_the_page_when_a_network_commits_between_them(
    postgresql_networks: Warehouse, postgresql_url: str
) -> None:
    # Arrange
    is_inserted = False

    def commit_a_network_before_the_total(
        connection: Any, cursor: Any, statement: str, *args: Any
    ) -> None:
        nonlocal is_inserted
        if statement.startswith("SELECT count(*)") and not is_inserted:
            is_inserted = True
            thread = threading.Thread(
                target=_run_sql,
                args=(postgresql_url, [_INSERT_BULK_NETWORKS.replace(str(BULK_NETWORKS), "1")]),
            )
            thread.start()
            thread.join()

    event.listen(Engine, "before_cursor_execute", commit_a_network_before_the_total)
    try:
        # Act
        page = postgresql_networks.networks.list_summaries(limit=PAGE_SIZE)
    finally:
        event.remove(Engine, "before_cursor_execute", commit_a_network_before_the_total)

    # Assert
    assert is_inserted
    assert page.total == len(page.items) == 2
