"""Repair a database that epic #817 wrote before main's migrations joined the chain.

Both lines of work added migrations from the same numbers, so the merge renumbered the
epic's onto main's. A database the epic wrote is stamped with a number that now names
another migration, so the next start runs a migration whose table is already there and
fails with "table workflow_reports already exists".

The two chains interleave: main had already taken most of the epic's lower migrations.
So the epic's database is missing only a few of main's. On SQLite it lacks the
description of an import, the problems of a failed import and the problems of a failed
export. On PostgreSQL it lacks those three and the views of a network.

Run this once against such a database. It runs each migration the database never saw,
then stamps the head. A database that main wrote, or one already on the merged chain, is
left alone.

    uv run python scripts/repair_merged_migrations.py ~/tz-ps-conductor/state/jobs.sqlite
    uv run python scripts/repair_merged_migrations.py postgresql://user@host/database
"""

from __future__ import annotations

import sys
from dataclasses import dataclass
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text

# The epic wrote this table, and no migration of main's does, so it tells the two apart.
_THE_EPIC_S_TABLE = "workflow_reports"


@dataclass(frozen=True)
class _Block:
    """A run of main's migrations that a database epic #817 wrote never ran."""

    after: str
    up_to: str


@dataclass(frozen=True)
class _Chain:
    epic_head: str
    head: str
    blocks: tuple[_Block, ...]
    config: Config


def _build_sqlite_chain() -> _Chain:
    from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config

    return _Chain(
        epic_head="0034",
        head="0037",
        blocks=(_Block("0025", "0026"), _Block("0028", "0030")),
        config=build_migration_config(),
    )


def _build_postgresql_chain() -> _Chain:
    from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import build_migration_config

    return _Chain(
        epic_head="0030",
        head="0034",
        blocks=(_Block("0019", "0020"), _Block("0022", "0024"), _Block("0027", "0028")),
        config=build_migration_config(),
    )


def repair(url: str) -> str:
    """Answers what it did, as a sentence for whoever runs it."""
    chain = _build_postgresql_chain() if url.startswith("postgres") else _build_sqlite_chain()
    refusal = _read_refusal(url, chain)
    if refusal is not None:
        return refusal
    chain.config.set_main_option("sqlalchemy.url", url)
    for block in chain.blocks:
        _write_stamp(url, block.after)
        command.upgrade(chain.config, block.up_to)
    _write_stamp(url, chain.head)
    return f"{url} moves from {chain.epic_head} to {chain.head}, through main's migrations."


def _read_refusal(url: str, chain: _Chain) -> str | None:
    engine = create_engine(url)
    try:
        inspector = inspect(engine)
        if "alembic_version" not in inspector.get_table_names():
            return f"{url} holds no alembic_version, so it needs no repair."
        if _THE_EPIC_S_TABLE not in inspector.get_table_names():
            return f"{url} holds no {_THE_EPIC_S_TABLE}, so main wrote it and it needs no repair."
        with engine.connect() as connection:
            found = connection.execute(text("SELECT version_num FROM alembic_version")).scalar()
    finally:
        engine.dispose()
    stamp = str(found)
    if stamp == chain.head:
        return f"{url} is at {chain.head}, which is the head, so it needs no repair."
    if stamp != chain.epic_head:
        return (
            f"{url} is at {stamp}, and this repair takes only a database at the epic's head, "
            f"{chain.epic_head}. Delete the database and start again."
        )
    return None


def _write_stamp(url: str, version: str) -> None:
    engine = create_engine(url)
    try:
        with engine.begin() as connection:
            connection.execute(
                text("UPDATE alembic_version SET version_num = :version"), {"version": version}
            )
    finally:
        engine.dispose()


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
