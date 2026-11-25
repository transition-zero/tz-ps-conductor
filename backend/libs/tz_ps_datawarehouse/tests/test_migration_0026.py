"""Revision 0026 records a failed import's problems."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.import_store import SqliteImportStore

_REVISION_BEFORE_THE_PROBLEMS = "0025"

_IMPORT = "import-before"

_INSERT_FAILED_IMPORT_AT_0025 = """
INSERT INTO imports (
    import_id, project, network_name, framework, format, file_name, staged_file, status,
    created_at, failure_reason, failure_detail
) VALUES (
    :import_id, 'acme', 'iberia', 'PyPSA', 'pypsa-netcdf', 'iberia.nc', '0123.nc', 'failed',
    '2026-01-01T00:00:00+00:00', 'invalid-network-values', 'bad values'
)
"""

_SELECT_PROBLEMS_COLUMN = "SELECT problems FROM imports"


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_a_failed_import_at_0025(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_PROBLEMS)
    with create_engine(database_url).begin() as connection:
        connection.execute(text(_INSERT_FAILED_IMPORT_AT_0025), {"import_id": _IMPORT})


def test_a_failed_import_from_before_reads_back_with_no_problems(database_url: str) -> None:
    # Arrange
    _insert_a_failed_import_at_0025(database_url)

    # Act
    imported = SqliteImportStore(database_url).get(_IMPORT)

    # Assert
    assert imported.outcome is not None
    assert (imported.outcome.problems, imported.outcome.detail) == ((), "bad values")


def test_the_downgrade_removes_the_problems_and_keeps_the_imports(database_url: str) -> None:
    # Arrange
    _insert_a_failed_import_at_0025(database_url)
    SqliteImportStore(database_url)

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_PROBLEMS)

    # Assert
    columns = inspect(create_engine(database_url)).get_columns("imports")
    assert "problems" not in {column["name"] for column in columns}
    with create_engine(database_url).connect() as connection:
        import_ids = connection.execute(text("SELECT import_id FROM imports")).scalars().all()
    assert import_ids == [_IMPORT]
