import json
import logging
import sqlite3
import time
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, NamedTuple

from tz_ps_models import NetworkKey, NetworkOrder, NetworkStatus, NetworkSummary, VersionId
from tz_ps_models.project import serialize_project_name

from tz_ps_datawarehouse.adapters.outbound._stored_project import ProjectTally
from tz_ps_datawarehouse.adapters.outbound._summaries import normalise_name_case
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import record_lock
from tz_ps_datawarehouse.errors import DamagedIndexFileError, StorageUnwritableError

logger = logging.getLogger(__name__)

INDEX_FILE_NAME = "warehouse-index.sqlite"
SCHEMA_VERSION = 6
"""Raise it when what a row holds changes, not only its columns, so each file is built again."""
BUSY_TIMEOUT_SECONDS = 30.0
_BUSY_RETRY_SECONDS = 0.01
_WAL_MODE = "wal"
_BUSY_CODES = (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED)
_DAMAGED_CODES = (sqlite3.SQLITE_NOTADB, sqlite3.SQLITE_CORRUPT)
_PRIMARY_CODE_MASK = 0xFF
"""An extended result code, such as ``SQLITE_BUSY_RECOVERY``, holds its primary code here."""
_SIDE_FILE_SUFFIXES = ("-wal", "-shm")

_CREATE_STATEMENTS = (
    """
    CREATE TABLE network_summary (
        project_segment TEXT NOT NULL,
        name_segment TEXT NOT NULL,
        project TEXT NOT NULL,
        project_sort TEXT NOT NULL,
        name TEXT NOT NULL,
        name_sort TEXT NOT NULL,
        name_search TEXT NOT NULL,
        version_sha TEXT NOT NULL,
        version_id TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        framework_name TEXT NOT NULL,
        component_counts TEXT NOT NULL,
        snapshot_count INTEGER NOT NULL,
        status TEXT NOT NULL,
        PRIMARY KEY (project_segment, name_segment)
    )
    """,
    "CREATE INDEX network_summary_by_update "
    "ON network_summary (updated_at DESC, project_sort, project, name)",
    "CREATE INDEX network_summary_by_name ON network_summary (project_sort, project, name)",
    "CREATE INDEX network_summary_by_update_ascending "
    "ON network_summary (updated_at, project_sort, project, name)",
    "CREATE INDEX network_summary_by_name_sort "
    "ON network_summary (name_sort, project_sort, project, name)",
    "CREATE INDEX network_summary_by_name_sort_descending "
    "ON network_summary (name_sort DESC, project_sort, project, name)",
    "CREATE INDEX network_summary_by_project_descending "
    "ON network_summary (project_sort DESC, project, name)",
    "CREATE INDEX network_summary_by_project ON network_summary (project, updated_at)",
)

_KEY_COLUMNS = ("project_segment", "name_segment")
_KEY_COUNT = len(_KEY_COLUMNS)
_VALUE_COLUMNS = (
    "project",
    "project_sort",
    "name",
    "name_sort",
    "name_search",
    "version_sha",
    "version_id",
    "updated_at",
    "created_at",
    "framework_name",
    "component_counts",
    "snapshot_count",
    "status",
)
_COLUMN_LIST = ", ".join(_KEY_COLUMNS + _VALUE_COLUMNS)
_PLACEHOLDERS = ", ".join("?" * (_KEY_COUNT + len(_VALUE_COLUMNS)))
_UPSERT = f"INSERT OR REPLACE INTO network_summary ({_COLUMN_LIST}) VALUES ({_PLACEHOLDERS})"
_INSERT_IF_ABSENT = (
    f"INSERT OR IGNORE INTO network_summary ({_COLUMN_LIST}) VALUES ({_PLACEHOLDERS})"
)
_UPDATE_IF_HELD = (
    f"UPDATE network_summary SET {', '.join(f'{column} = ?' for column in _VALUE_COLUMNS)} "
    "WHERE project_segment = ? AND name_segment = ? AND version_sha = ?"
)
_DELETE_IF_HELD = (
    "DELETE FROM network_summary WHERE project_segment = ? AND name_segment = ? AND version_sha = ?"
)

_SELECT_SUMMARY = """
    SELECT project_segment, name_segment, project, name, version_sha, version_id,
        updated_at, created_at, framework_name, component_counts, snapshot_count, status
    FROM network_summary
"""

_ORDER_CLAUSES = {
    NetworkOrder.NAME: "ORDER BY name_sort, project_sort, project, name",
    NetworkOrder.NAME_DESCENDING: "ORDER BY name_sort DESC, project_sort, project, name",
    NetworkOrder.PROJECT: "ORDER BY project_sort, project, name",
    NetworkOrder.PROJECT_DESCENDING: "ORDER BY project_sort DESC, project, name",
    NetworkOrder.LAST_UPDATED_LAST: "ORDER BY updated_at, project_sort, project, name",
    NetworkOrder.LAST_UPDATED_FIRST: "ORDER BY updated_at DESC, project_sort, project, name",
}


def build_summary_page_statements(
    order: NetworkOrder, project: str | None, search: str
) -> tuple[str, str, tuple[str, ...]]:
    tests, matched = [], []
    if project is not None:
        tests.append("project = ?")
        matched.append(project)
    if search:
        tests.append("instr(name_search, ?) > 0")
        matched.append(search.casefold())
    where = f"WHERE {' AND '.join(tests)}" if tests else ""
    statement = f"{_SELECT_SUMMARY} {where} {_ORDER_CLAUSES[order]} LIMIT ? OFFSET ?"
    count = f"SELECT COUNT(*) FROM network_summary {where}"
    return statement, count, tuple(matched)


@dataclass(frozen=True)
class IndexedNetwork:
    project_segment: str
    name_segment: str
    version_sha: str
    summary: NetworkSummary


class RowReplacement(NamedTuple):
    network: IndexedNetwork
    held_sha: str | None
    """The ``version_sha`` the row held when it was read, or None where there was no row."""


class NetworkIndex:
    """One SQLite file of network summaries. Each call opens its own connection,
    because a connection cannot move between threads."""

    def __init__(self, path: Path) -> None:
        self._path = path
        with record_lock(path):
            self._is_new = self._open_or_replace_damaged()

    @property
    def is_new(self) -> bool:
        return self._is_new

    def save_networks(self, networks: Iterable[IndexedNetwork]) -> None:
        with self._open_connection() as connection:
            connection.executemany(_UPSERT, (_build_row(network) for network in networks))

    def save_networks_held_at(self, replacements: Iterable[RowReplacement]) -> None:
        """Changes only a row that still holds ``held_sha``, so a write made since that read
        is kept."""
        with self._open_connection() as connection:
            for network, held_sha in replacements:
                row = _build_row(network)
                if held_sha is None:
                    connection.execute(_INSERT_IF_ABSENT, row)
                else:
                    connection.execute(
                        _UPDATE_IF_HELD, (*row[_KEY_COUNT:], *row[:_KEY_COUNT], held_sha)
                    )

    def delete_held_at(self, project_segment: str, name_segment: str, held_sha: str) -> None:
        with self._open_connection() as connection:
            connection.execute(_DELETE_IF_HELD, (project_segment, name_segment, held_sha))

    def delete(self, project_segment: str, name_segment: str) -> None:
        with self._open_connection() as connection:
            connection.execute(
                "DELETE FROM network_summary WHERE project_segment = ? AND name_segment = ?",
                (project_segment, name_segment),
            )

    def delete_project(self, project_segment: str) -> None:
        with self._open_connection() as connection:
            connection.execute(
                "DELETE FROM network_summary WHERE project_segment = ?", (project_segment,)
            )

    def read_summary_page(
        self,
        order: NetworkOrder,
        *,
        project: str | None = None,
        search: str = "",
        limit: int,
        offset: int,
    ) -> tuple[list[IndexedNetwork], int]:
        """The rows of a page and the total, read in one transaction so they agree."""
        statement, count, matched = build_summary_page_statements(order, project, search)
        with self._open_connection() as connection:
            connection.execute("BEGIN")
            rows = connection.execute(statement, (*matched, limit, offset)).fetchall()
            total = int(connection.execute(count, matched).fetchone()[0])
        return [_read_row(row) for row in rows], total

    def read_tallies(self, project: str | None = None) -> dict[str, ProjectTally]:
        where, parameters = ("", ()) if project is None else ("WHERE project = ?", (project,))
        statement = (
            f"SELECT project, COUNT(*), MAX(updated_at) FROM network_summary {where} "
            "GROUP BY project"
        )
        with self._open_connection() as connection:
            rows = connection.execute(statement, parameters).fetchall()
        return {name: ProjectTally(count, _read_time(newest)) for name, count, newest in rows}

    def read_version_shas(self) -> dict[tuple[str, str], str]:
        statement = "SELECT project_segment, name_segment, version_sha FROM network_summary"
        with self._open_connection() as connection:
            rows = connection.execute(statement).fetchall()
        return {(project, name): sha for project, name, sha in rows}

    def _open_or_replace_damaged(self) -> bool:
        """The caller holds the record lock: a move under another builder's open gives it
        an IO error, not the damage this answers."""
        try:
            return self._open_or_create()
        except sqlite3.DatabaseError as error:
            if not _is_damaged(error):
                raise
        self._rename_damaged_file()
        return self._open_or_create()

    def _rename_damaged_file(self) -> None:
        """Moves, never unlinks: another process can hold the file open."""
        stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
        moved = self._path.with_name(f"{self._path.name}.corrupt-{stamp}")
        logger.warning("the network index file %s is damaged; moved it to %s", self._path, moved)
        try:
            for suffix in _SIDE_FILE_SUFFIXES:
                side_file = self._path.with_name(f"{self._path.name}{suffix}")
                if side_file.exists():
                    side_file.rename(moved.with_name(f"{moved.name}{suffix}"))
            self._path.rename(moved)
        except OSError as failure:
            raise DamagedIndexFileError(self._path) from failure

    def _open_or_create(self) -> bool:
        """Never unlinks the file: another process can hold it open."""
        self._path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self._path, timeout=BUSY_TIMEOUT_SECONDS, isolation_level=None)
        try:
            _write_wal_mode(connection, self._path)
            connection.execute("BEGIN IMMEDIATE")
            is_current = _read_schema_version(connection) == SCHEMA_VERSION
            if not is_current:
                _write_schema(connection)
            connection.execute("COMMIT")
            return not is_current
        finally:
            connection.close()

    @contextmanager
    def _open_connection(self) -> Iterator[sqlite3.Connection]:
        connection = sqlite3.connect(self._path, timeout=BUSY_TIMEOUT_SECONDS)
        try:
            with connection:
                yield connection
        finally:
            connection.close()


def _write_wal_mode(connection: sqlite3.Connection, path: Path) -> None:
    """Retries a busy switch, because SQLite answers it at once without the busy timeout."""
    deadline = time.monotonic() + BUSY_TIMEOUT_SECONDS
    while True:
        try:
            return _write_wal_mode_once(connection, path)
        except sqlite3.OperationalError as error:
            if not _is_busy(error) or time.monotonic() >= deadline:
                raise
            time.sleep(_BUSY_RETRY_SECONDS)


def _write_wal_mode_once(connection: sqlite3.Connection, path: Path) -> None:
    if connection.execute("PRAGMA journal_mode").fetchone()[0] == _WAL_MODE:
        return
    if connection.execute("PRAGMA journal_mode=WAL").fetchone()[0] != _WAL_MODE:
        raise StorageUnwritableError(path)


def _is_busy(error: sqlite3.OperationalError) -> bool:
    return error.sqlite_errorcode & _PRIMARY_CODE_MASK in _BUSY_CODES


def _is_damaged(error: sqlite3.DatabaseError) -> bool:
    return error.sqlite_errorcode & _PRIMARY_CODE_MASK in _DAMAGED_CODES


def _read_schema_version(connection: sqlite3.Connection) -> int:
    return int(connection.execute("PRAGMA user_version").fetchone()[0])


def _write_schema(connection: sqlite3.Connection) -> None:
    tables = connection.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    ).fetchall()
    for (table,) in tables:
        connection.execute(f'DROP TABLE "{table}"')
    for statement in _CREATE_STATEMENTS:
        connection.execute(statement)
    connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")


def _build_row(network: IndexedNetwork) -> tuple[Any, ...]:
    summary = network.summary
    return (
        network.project_segment,
        network.name_segment,
        summary.key.project,
        normalise_name_case(serialize_project_name(summary.key.project)),
        summary.key.name,
        normalise_name_case(summary.key.name),
        summary.key.name.casefold(),
        network.version_sha,
        str(summary.version_id),
        _write_time(summary.updated_at),
        _write_time(summary.created_at),
        summary.framework_name,
        json.dumps(summary.component_counts),
        summary.snapshot_count,
        str(summary.status),
    )


def _read_row(row: tuple[Any, ...]) -> IndexedNetwork:
    (project_segment, name_segment, project, name, version_sha, version_id) = row[:6]
    (updated_at, created_at, framework_name, component_counts, snapshot_count, status) = row[6:]
    summary = NetworkSummary(
        key=NetworkKey(project, name),
        framework_name=framework_name,
        created_at=_read_time(created_at),
        updated_at=_read_time(updated_at),
        version_id=VersionId(version_id),
        status=NetworkStatus(status),
        component_counts=json.loads(component_counts),
        snapshot_count=snapshot_count,
    )
    return IndexedNetwork(project_segment, name_segment, version_sha, summary)


def _write_time(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat(timespec="microseconds")


def _read_time(text: str) -> datetime:
    return datetime.fromisoformat(text)
