"""Revision 0027 records a failed export's problems."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.export_store import SqliteExportStore

_REVISION_BEFORE_THE_PROBLEMS = "0026"

_EXPORT = "export-before"

_INSERT_FAILED_EXPORT_AT_0026 = """
INSERT INTO exports (
    export_id, project, network_name, version_id, framework, format, file_name, status,
    created_at, failure_reason, failure_detail
) VALUES (
    :export_id, 'acme', 'iberia', 'v3', 'Calliope', 'calliope-netcdf', 'iberia.nc', 'failed',
    '2026-01-01T00:00:00+00:00', 'network-file-unwritable', 'the writer refused the network'
)
"""


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_a_failed_export_at_0026(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_PROBLEMS)
    with create_engine(database_url).begin() as connection:
        connection.execute(text(_INSERT_FAILED_EXPORT_AT_0026), {"export_id": _EXPORT})


def test_a_failed_export_from_before_reads_back_with_no_problems(database_url: str) -> None:
    # Arrange
    _insert_a_failed_export_at_0026(database_url)

    # Act
    exported = SqliteExportStore(database_url).get(_EXPORT)

    # Assert
    assert exported.outcome is not None
    assert (exported.outcome.problems, exported.outcome.detail) == (
        (),
        "the writer refused the network",
    )


def test_the_downgrade_removes_the_problems_and_keeps_the_exports(database_url: str) -> None:
    # Arrange
    _insert_a_failed_export_at_0026(database_url)
    SqliteExportStore(database_url)

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_PROBLEMS)

    # Assert
    columns = inspect(create_engine(database_url)).get_columns("exports")
    assert "problems" not in {column["name"] for column in columns}
    with create_engine(database_url).connect() as connection:
        export_ids = connection.execute(text("SELECT export_id FROM exports")).scalars().all()
    assert export_ids == [_EXPORT]
