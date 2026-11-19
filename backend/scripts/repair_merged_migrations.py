"""Repair a database that epic #817 wrote before main's migrations joined the chain.

Both lines of work added migrations from the same numbers, so the merge moved the
epic's after main's: SQLite 0021 to 0030 became 0025 to 0034, and PostgreSQL 0015 to
0026 became 0019 to 0030. A database the epic wrote is stamped with a number that now
names another migration, so the next start runs a migration whose table is already
there and fails with "table workflow_reports already exists".

Run this once against such a database. It applies the four migrations main added, which
that database never saw, moves the stamp on by four, and then migrates to the head. A
database that main wrote, or one from before the two lines parted, is left alone.

    uv run python scripts/repair_merged_migrations.py ~/tz-ps-composer/state/jobs.sqlite
    uv run python scripts/repair_merged_migrations.py postgresql://user@host/database
"""

from __future__ import annotations

import sys
from dataclasses import dataclass
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text

# The number of migrations main added to each chain, which is how far the epic's moved.
_OFFSET = 4


@dataclass(frozen=True)
class _Chain:
    """Where the two lines of work parted, and where main's block of migrations ends."""

    parted_at: str
    main_ends_at: str
    config: Config

    @property
    def parted_number(self) -> int:
        return int(self.parted_at)


def _build_sqlite_chain() -> _Chain:
    from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config

    return _Chain("0020", "0024", build_migration_config())


def _build_postgresql_chain() -> _Chain:
    from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config

    return _Chain("0014", "0018", build_migration_config())


def repair(url: str) -> str:
    """Answers what it did, as a sentence for whoever runs it."""
    chain = _build_postgresql_chain() if url.startswith("postgres") else _build_sqlite_chain()
    engine = create_engine(url)
    try:
        stamp = _read_stamp(engine)
        if stamp is None:
            return f"{url} holds no alembic_version, so it needs no repair."
        if _holds_mains_migrations(engine):
            return f"{url} already holds main's migrations, so it needs no repair."
        if int(stamp) <= chain.parted_number:
            return f"{url} is at {stamp}, from before the two lines parted, so it needs no repair."
        moved = f"{int(stamp) + _OFFSET:04d}"
        _write_stamp(engine, chain.parted_at)
    finally:
        engine.dispose()
    chain.config.set_main_option("sqlalchemy.url", url)
    command.upgrade(chain.config, chain.main_ends_at)
    engine = create_engine(url)
    try:
        _write_stamp(engine, moved)
    finally:
        engine.dispose()
    command.upgrade(chain.config, "head")
    return f"{url} moves from {stamp} to the head, through main's migrations."


def _read_stamp(engine: object) -> str | None:
    inspector = inspect(engine)  # type: ignore[arg-type]
    if "alembic_version" not in inspector.get_table_names():
        return None
    with engine.connect() as connection:  # type: ignore[attr-defined]
        found = connection.execute(text("SELECT version_num FROM alembic_version")).scalar()
    return None if found is None else str(found)


def _holds_mains_migrations(engine: object) -> bool:
    """``exports`` is the table of the last migration main added, so a database that holds
    it has main's block already."""
    return "exports" in inspect(engine).get_table_names()  # type: ignore[arg-type]


def _write_stamp(engine: object, version: str) -> None:
    with engine.begin() as connection:  # type: ignore[attr-defined]
        connection.execute(
            text("UPDATE alembic_version SET version_num = :version"), {"version": version}
        )


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    target = sys.argv[1]
    url = target if "://" in target else f"sqlite:///{Path(target).expanduser().resolve()}"
    print(repair(url))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
