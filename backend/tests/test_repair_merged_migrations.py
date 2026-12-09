"""The repair that moves a database epic #817 wrote onto the merged migration chain."""

from __future__ import annotations

import importlib
import sys
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config

_SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"


def repair(database_url: str) -> str:
    """The script is not a package, so it is imported by path, as test_mutation_kit does."""
    sys.path.insert(0, str(_SCRIPTS))
    try:
        module = importlib.import_module("repair_merged_migrations")
    finally:
        sys.path.remove(str(_SCRIPTS))
    answer: str = module.repair(database_url)
    return answer


_PARTED_AT = "0024"

_THE_EPIC_HEAD_BEFORE_THE_MERGE = "0034"

_THE_MERGED_HEAD = "0037"

# What main added after the two lines parted, and the epic's database never saw.
_COLUMNS_MAIN_ADDED = (
    ("imports", "network_description"),
    ("imports", "problems"),
    ("exports", "problems"),
)


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _write_a_database_the_epic_wrote(database_url: str) -> None:
    """The merged head, less the columns main added, and with the epic's own stamp."""
    command.upgrade(_configuration(database_url), "head")
    engine = create_engine(database_url)
    with engine.begin() as connection:
        for table, column in _COLUMNS_MAIN_ADDED:
            connection.execute(text(f"ALTER TABLE {table} DROP COLUMN {column}"))
        connection.execute(
            text("UPDATE alembic_version SET version_num = :version"),
            {"version": _THE_EPIC_HEAD_BEFORE_THE_MERGE},
        )
    engine.dispose()


def _read_stamp(database_url: str) -> str:
    engine = create_engine(database_url)
    with engine.connect() as connection:
        found = connection.execute(text("SELECT version_num FROM alembic_version")).scalar()
    engine.dispose()
    return str(found)


def _list_tables(database_url: str) -> list[str]:
    engine = create_engine(database_url)
    names = inspect(engine).get_table_names()
    engine.dispose()
    return names


def _list_columns(database_url: str, table: str) -> set[str]:
    engine = create_engine(database_url)
    names = {column["name"] for column in inspect(engine).get_columns(table)}
    engine.dispose()
    return names


def test_a_database_the_epic_wrote_reaches_the_head(database_url: str) -> None:
    # Arrange
    _write_a_database_the_epic_wrote(database_url)

    # Act
    repair(database_url)

    # Assert
    assert _read_stamp(database_url) == _THE_MERGED_HEAD


def test_the_repair_adds_every_column_main_added(database_url: str) -> None:
    # Arrange
    _write_a_database_the_epic_wrote(database_url)

    # Act
    repair(database_url)

    # Assert
    for table, column in _COLUMNS_MAIN_ADDED:
        assert column in _list_columns(database_url, table)


def test_the_repair_keeps_the_workflow_tables_the_epic_wrote(database_url: str) -> None:
    # Arrange
    _write_a_database_the_epic_wrote(database_url)

    # Act
    repair(database_url)

    # Assert
    assert {"workflow_reports", "workflow_run_saves"} <= set(_list_tables(database_url))


def test_a_database_main_wrote_is_left_alone(database_url: str) -> None:
    # Arrange
    command.upgrade(_configuration(database_url), "head")

    # Act
    answer = repair(database_url)

    # Assert
    assert "needs no repair" in answer
    assert _read_stamp(database_url) == _THE_MERGED_HEAD


def test_a_database_from_before_the_two_lines_parted_is_left_alone(database_url: str) -> None:
    # Arrange
    command.upgrade(_configuration(database_url), _PARTED_AT)

    # Act
    answer = repair(database_url)

    # Assert
    assert "needs no repair" in answer
    assert _read_stamp(database_url) == _PARTED_AT


def test_a_database_with_no_migration_of_its_own_is_left_alone(database_url: str) -> None:
    # Act
    answer = repair(database_url)

    # Assert
    assert "needs no repair" in answer


def test_a_database_at_another_stamp_is_refused(database_url: str) -> None:
    # Arrange
    _write_a_database_the_epic_wrote(database_url)
    engine = create_engine(database_url)
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num = '0031'"))
    engine.dispose()

    # Act
    answer = repair(database_url)

    # Assert
    assert "Delete the database and start again" in answer
