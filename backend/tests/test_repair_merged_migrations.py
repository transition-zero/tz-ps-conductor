"""The repair that moves a database epic #817 wrote onto the merged migration chain."""

from __future__ import annotations

import sys
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

from repair_merged_migrations import repair  # noqa: E402

_PARTED_AT = "0020"

# The head of the epic's chain before the merge, which is 0034 on the merged chain.
_THE_EPIC_HEAD_BEFORE_THE_MERGE = "0030"

_IMPORTS_BEFORE_MAIN = """
CREATE TABLE imports_before (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    import_id VARCHAR NOT NULL,
    project VARCHAR NOT NULL,
    name VARCHAR NOT NULL,
    framework VARCHAR NOT NULL,
    file_name VARCHAR NOT NULL,
    staged_file VARCHAR NOT NULL,
    status VARCHAR NOT NULL,
    created_at VARCHAR NOT NULL
)
"""


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _write_a_database_the_epic_wrote(database_url: str) -> None:
    """The merged head, less everything main added: no exports table, no import columns,
    and the stamp the epic's own chain left."""
    command.upgrade(_configuration(database_url), "head")
    engine = create_engine(database_url)
    with engine.begin() as connection:
        connection.execute(text("DROP TABLE exports"))
        connection.execute(text(_IMPORTS_BEFORE_MAIN))
        connection.execute(text("DROP TABLE imports"))
        connection.execute(text("ALTER TABLE imports_before RENAME TO imports"))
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


def test_a_database_the_epic_wrote_reaches_the_head(database_url: str) -> None:
    # Arrange
    _write_a_database_the_epic_wrote(database_url)

    # Act
    repair(database_url)

    # Assert
    assert _read_stamp(database_url) == "0034"
    assert "exports" in _list_tables(database_url)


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
    assert _read_stamp(database_url) == "0034"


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
