import sqlite3
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, NoReturn

import pytest
from tz_ps_datawarehouse.adapters.outbound._stored_project import ProjectTally
from tz_ps_datawarehouse.adapters.outbound._summaries import list_summaries_in_order
from tz_ps_datawarehouse.adapters.outbound.git_document_store._network_index import (
    _ORDER_CLAUSES,
    _SELECT_SUMMARY,
    INDEX_FILE_NAME,
    SCHEMA_VERSION,
    IndexedNetwork,
    NetworkIndex,
    RowReplacement,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._network_index import (
    _write_wal_mode as write_wal_mode,
)
from tz_ps_datawarehouse.errors import DamagedIndexFileError, StorageUnwritableError
from tz_ps_models import NetworkKey, NetworkOrder, NetworkStatus, NetworkSummary, VersionId

BASE_TIME = datetime(2026, 1, 1, tzinfo=UTC)


def build_indexed(
    project: str, name: str, *, minutes: int = 0, snapshot_count: int = 1
) -> IndexedNetwork:
    moment = BASE_TIME + timedelta(minutes=minutes, microseconds=7)
    summary = NetworkSummary(
        key=NetworkKey(project, name),
        framework_name="pypsa",
        created_at=BASE_TIME,
        updated_at=moment,
        version_id=VersionId("v1"),
        status=NetworkStatus.SUCCEEDED,
        component_counts={"bus": 2},
        snapshot_count=snapshot_count,
    )
    return IndexedNetwork(
        project_segment=f"p-{project}",
        name_segment=f"n-{name}",
        version_sha="a" * 40,
        summary=summary,
    )


def list_keys(index: NetworkIndex, order: NetworkOrder) -> list[tuple[str, str]]:
    page = index.read_summary_page(order, limit=100, offset=0)[0]
    return [(item.summary.key.project, item.summary.key.name) for item in page]


@pytest.mark.parametrize("search", ["", "wind"])
@pytest.mark.parametrize("order", list(NetworkOrder))
def test_every_order_reads_a_page_from_an_index_without_sorting_the_table(
    tmp_path: Path, order: NetworkOrder, search: str
) -> None:
    # Arrange
    path = tmp_path / INDEX_FILE_NAME
    NetworkIndex(path).save_networks([build_indexed("acme", "a")])
    where = "WHERE instr(name_sort, ?) > 0" if search else ""
    statement = f"{_SELECT_SUMMARY} {where} {_ORDER_CLAUSES[order]} LIMIT 50 OFFSET 0"

    # Act
    with sqlite3.connect(path) as connection:
        plan = connection.execute(
            f"EXPLAIN QUERY PLAN {statement}", (search,) if search else ()
        ).fetchall()

    # Assert
    assert not [step for step in plan if "TEMP B-TREE" in step[-1]]


def test_a_saved_network_lists_by_name_and_newest_first(tmp_path: Path) -> None:
    # Arrange
    index = NetworkIndex(tmp_path / INDEX_FILE_NAME)
    index.save_networks([build_indexed("acme", "b", minutes=1)])
    index.save_networks([build_indexed("acme", "a", minutes=2)])
    # Act and Assert
    assert list_keys(index, NetworkOrder.NAME) == [("acme", "a"), ("acme", "b")]
    assert list_keys(index, NetworkOrder.LAST_UPDATED_FIRST) == [("acme", "a"), ("acme", "b")]
    index.save_networks([build_indexed("acme", "b", minutes=3)])
    assert list_keys(index, NetworkOrder.LAST_UPDATED_FIRST) == [("acme", "b"), ("acme", "a")]


def test_a_saved_network_reads_back_equal(tmp_path: Path) -> None:
    index = NetworkIndex(tmp_path / INDEX_FILE_NAME)
    saved = build_indexed("acme", "a", minutes=5)
    index.save_networks([saved])
    assert index.read_summary_page(NetworkOrder.NAME, limit=10, offset=0)[0] == [saved]


def test_a_tie_in_time_lists_by_project_then_name(tmp_path: Path) -> None:
    index = NetworkIndex(tmp_path / INDEX_FILE_NAME)
    for project, name in [("b", "a"), ("a", "z"), ("a", "b")]:
        index.save_networks([build_indexed(project, name)])
    assert list_keys(index, NetworkOrder.LAST_UPDATED_FIRST) == [("a", "b"), ("a", "z"), ("b", "a")]


def test_the_unassigned_project_sorts_as_its_token(tmp_path: Path) -> None:
    index = NetworkIndex(tmp_path / INDEX_FILE_NAME)
    index.save_networks([build_indexed("", "n")])
    index.save_networks([build_indexed("Beta", "n")])
    index.save_networks([build_indexed("acme", "n")])
    assert list_keys(index, NetworkOrder.NAME) == [("Beta", "n"), ("", "n"), ("acme", "n")]


@pytest.mark.parametrize("order", list(NetworkOrder))
def test_the_sql_order_equals_the_python_order(tmp_path: Path, order: NetworkOrder) -> None:
    # Arrange
    index = NetworkIndex(tmp_path / INDEX_FILE_NAME)
    saved = [
        build_indexed(project, name, minutes=minutes)
        for project, name, minutes in [
            ("", "n", 0),
            ("", "N", 1),
            ("Beta", "n", 1),
            ("acme", "n", 1),
            ("acme", "N", 2),
            ("acme", "é", 2),
            ("Acme", "a", 0),
            ("zeta", "Z", 3),
        ]
    ]
    for network in saved:
        index.save_networks([network])
    # Act
    listed = index.read_summary_page(order, limit=100, offset=0)[0]
    # Assert
    by_key = {item.summary.key: item for item in saved}
    in_order = list_summaries_in_order([item.summary for item in saved], order)
    expected = [by_key[summary.key] for summary in in_order]
    assert listed == expected


def test_a_page_holds_the_limit_from_the_offset(tmp_path: Path) -> None:
    index = NetworkIndex(tmp_path / INDEX_FILE_NAME)
    for name in "abcde":
        index.save_networks([build_indexed("acme", name)])
    page = index.read_summary_page(NetworkOrder.NAME, limit=2, offset=1)[0]
    assert [item.summary.key.name for item in page] == ["b", "c"]
    assert len(index.read_version_shas()) == 5


def test_save_replaces_the_row_of_the_same_segments(tmp_path: Path) -> None:
    index = NetworkIndex(tmp_path / INDEX_FILE_NAME)
    index.save_networks([build_indexed("acme", "a", snapshot_count=1)])
    index.save_networks([build_indexed("acme", "a", snapshot_count=9)])
    page = index.read_summary_page(NetworkOrder.NAME, limit=10, offset=0)[0]
    assert [item.summary.snapshot_count for item in page] == [9]


def test_delete_removes_the_row(tmp_path: Path) -> None:
    index = NetworkIndex(tmp_path / INDEX_FILE_NAME)
    index.save_networks([build_indexed("acme", "a")])
    index.delete("p-acme", "n-a")
    assert len(index.read_version_shas()) == 0


def _at_sha(network: IndexedNetwork, sha_letter: str) -> IndexedNetwork:
    return IndexedNetwork(
        network.project_segment, network.name_segment, sha_letter * 40, network.summary
    )


def test_a_replacement_changes_the_row_that_holds_its_sha(tmp_path: Path) -> None:
    # Arrange
    index = NetworkIndex(tmp_path / INDEX_FILE_NAME)
    index.save_networks([build_indexed("acme", "a")])
    replacement = _at_sha(build_indexed("acme", "a", minutes=4, snapshot_count=9), "b")

    # Act
    index.save_networks_held_at([RowReplacement(replacement, "a" * 40)])

    # Assert
    assert index.read_summary_page(NetworkOrder.NAME, limit=10, offset=0)[0] == [replacement]


def test_a_replacement_keeps_a_row_another_write_changed(tmp_path: Path) -> None:
    # Arrange
    index = NetworkIndex(tmp_path / INDEX_FILE_NAME)
    index.save_networks([_at_sha(build_indexed("acme", "a"), "c")])

    # Act
    index.save_networks_held_at(
        [
            RowReplacement(_at_sha(build_indexed("acme", "a"), "b"), "a" * 40),
            RowReplacement(_at_sha(build_indexed("acme", "a"), "b"), None),
        ]
    )

    # Assert
    assert index.read_version_shas() == {("p-acme", "n-a"): "c" * 40}


def test_a_replacement_with_no_held_sha_adds_the_row(tmp_path: Path) -> None:
    index = NetworkIndex(tmp_path / INDEX_FILE_NAME)

    index.save_networks_held_at([RowReplacement(build_indexed("acme", "a"), None)])

    assert index.read_version_shas() == {("p-acme", "n-a"): "a" * 40}


def test_delete_held_at_removes_only_the_row_at_that_sha(tmp_path: Path) -> None:
    # Arrange
    index = NetworkIndex(tmp_path / INDEX_FILE_NAME)
    index.save_networks([build_indexed("acme", "a")])
    index.save_networks([build_indexed("acme", "b")])

    # Act
    index.delete_held_at("p-acme", "n-a", "a" * 40)
    index.delete_held_at("p-acme", "n-b", "c" * 40)

    # Assert
    assert index.read_version_shas() == {("p-acme", "n-b"): "a" * 40}


def test_read_tallies_counts_and_dates_each_project(tmp_path: Path) -> None:
    # Arrange
    index = NetworkIndex(tmp_path / INDEX_FILE_NAME)
    index.save_networks([build_indexed("acme", "a", minutes=1)])
    index.save_networks([build_indexed("acme", "b", minutes=5)])
    index.save_networks([build_indexed("", "c", minutes=2)])
    # Act and Assert
    assert index.read_tallies() == {
        "acme": ProjectTally(2, BASE_TIME + timedelta(minutes=5, microseconds=7)),
        "": ProjectTally(1, BASE_TIME + timedelta(minutes=2, microseconds=7)),
    }
    assert list(index.read_tallies("acme")) == ["acme"]
    assert index.read_tallies("absent") == {}


def test_read_version_shas_keys_by_segments(tmp_path: Path) -> None:
    index = NetworkIndex(tmp_path / INDEX_FILE_NAME)
    index.save_networks([build_indexed("acme", "a")])
    assert index.read_version_shas() == {("p-acme", "n-a"): "a" * 40}


def test_a_new_file_is_new_and_a_reopened_one_is_not(tmp_path: Path) -> None:
    path = tmp_path / "state" / INDEX_FILE_NAME
    assert NetworkIndex(path).is_new
    assert not NetworkIndex(path).is_new


def test_a_file_of_another_schema_version_is_emptied_and_rebuilt(tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / INDEX_FILE_NAME
    NetworkIndex(path).save_networks([build_indexed("acme", "a")])
    with sqlite3.connect(path) as connection:
        connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 1}")
    # Act
    index = NetworkIndex(path)
    # Assert
    assert index.is_new
    assert len(index.read_version_shas()) == 0
    index.save_networks([build_indexed("acme", "b")])
    assert len(index.read_version_shas()) == 1


def test_a_rebuild_keeps_the_file_in_place(tmp_path: Path) -> None:
    path = tmp_path / INDEX_FILE_NAME
    NetworkIndex(path)
    inode = path.stat().st_ino
    with sqlite3.connect(path) as connection:
        connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 1}")
    NetworkIndex(path)
    assert path.stat().st_ino == inode


def test_constructors_on_one_fresh_path_do_not_clash(tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / INDEX_FILE_NAME
    barrier = threading.Barrier(4)
    built: list[NetworkIndex] = []
    errors: list[BaseException] = []

    def construct() -> None:
        try:
            barrier.wait()
            built.append(NetworkIndex(path))
        except BaseException as error:
            errors.append(error)

    threads = [threading.Thread(target=construct) for _ in range(4)]
    # Act
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    built[0].save_networks([build_indexed("acme", "a")])
    # Assert
    assert errors == []
    assert len(built[0].read_version_shas()) == 1
    assert sum(index.is_new for index in built) == 1


def test_a_constructor_waits_for_an_open_creation(tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / INDEX_FILE_NAME
    holder = sqlite3.connect(path, isolation_level=None)
    holder.execute("PRAGMA journal_mode=WAL")
    holder.execute("BEGIN IMMEDIATE")
    holder.execute("CREATE TABLE network_summary (x)")
    built: list[NetworkIndex] = []
    thread = threading.Thread(target=lambda: built.append(NetworkIndex(path)))
    # Act
    thread.start()
    holder.execute("DROP TABLE network_summary")
    holder.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
    holder.execute("COMMIT")
    holder.close()
    thread.join()
    # Assert
    assert not built[0].is_new


def test_two_connections_upsert_without_a_locked_error(tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / INDEX_FILE_NAME
    indexes = [NetworkIndex(path), NetworkIndex(path)]
    errors: list[BaseException] = []

    def save_many(index: NetworkIndex, project: str) -> None:
        try:
            for number in range(200):
                index.save_networks([build_indexed(project, str(number))])
        except BaseException as error:
            errors.append(error)

    threads = [
        threading.Thread(target=save_many, args=(index, project))
        for index, project in zip(indexes, ["one", "two"], strict=True)
    ]
    # Act
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    # Assert
    assert errors == []
    assert len(indexes[0].read_version_shas()) == 400


def test_a_page_and_its_total_come_from_one_snapshot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    path = tmp_path / INDEX_FILE_NAME
    index = NetworkIndex(path)
    index.save_networks([build_indexed("acme", "a")])
    index.save_networks([build_indexed("acme", "b")])
    real_connect = sqlite3.connect

    class WritingAfterThePage(sqlite3.Connection):
        def execute(self, sql: str, *args: Any) -> sqlite3.Cursor:
            cursor = super().execute(sql, *args)
            if "LIMIT" in sql:
                NetworkIndex(path).save_networks([build_indexed("acme", "c")])
            return cursor

    monkeypatch.setattr(
        sqlite3,
        "connect",
        lambda *args, **kwargs: real_connect(*args, factory=WritingAfterThePage, **kwargs),
    )
    # Act
    rows, total = index.read_summary_page(NetworkOrder.NAME, limit=10, offset=0)
    # Assert
    assert total == len(rows) == 2


class _FixedModeConnection:
    """Answers every journal-mode statement with a mode that is not WAL, without an error."""

    def execute(self, _statement: str) -> "_FixedModeConnection":
        return self

    def fetchone(self) -> tuple[str]:
        return ("delete",)


def test_a_filesystem_that_cannot_hold_wal_raises_instead_of_hanging(tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / INDEX_FILE_NAME
    errors: list[BaseException] = []

    def switch() -> None:
        try:
            write_wal_mode(_FixedModeConnection(), path)  # type: ignore[arg-type]
        except BaseException as error:
            errors.append(error)

    thread = threading.Thread(target=switch, daemon=True)
    # Act
    thread.start()
    thread.join(timeout=5)
    # Assert
    assert not thread.is_alive()
    assert [type(error) for error in errors] == [StorageUnwritableError]


class _BusyOnceConnection:
    """Answers the first journal-mode statement with ``error``, then with WAL."""

    def __init__(self, error: sqlite3.OperationalError) -> None:
        self._error: sqlite3.OperationalError | None = error

    def execute(self, _statement: str) -> "_BusyOnceConnection":
        if self._error is not None:
            error, self._error = self._error, None
            raise error
        return self

    def fetchone(self) -> tuple[str]:
        return ("wal",)


@pytest.mark.parametrize("code", [261, 517], ids=["busy-recovery", "busy-snapshot"])
def test_an_extended_busy_code_is_retried(tmp_path: Path, code: int) -> None:
    # Arrange
    error = sqlite3.OperationalError("database is locked")
    error.sqlite_errorcode = code
    # Act and Assert
    write_wal_mode(_BusyOnceConnection(error), tmp_path / INDEX_FILE_NAME)  # type: ignore[arg-type]


def test_a_damaged_file_is_moved_aside_and_built_new(tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / INDEX_FILE_NAME
    path.write_bytes(b"not a database " * 100)
    # Act
    index = NetworkIndex(path)
    # Assert
    assert index.is_new
    assert [moved.read_bytes() for moved in tmp_path.glob(f"{INDEX_FILE_NAME}.corrupt-*")] == [
        b"not a database " * 100
    ]
    index.save_networks([build_indexed("acme", "a")])
    assert index.read_summary_page(NetworkOrder.NAME, limit=10, offset=0)[1] == 1


def test_constructors_on_one_damaged_path_do_not_clash(tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / INDEX_FILE_NAME
    damaged = b"not a database " * 100
    path.write_bytes(damaged)
    barrier = threading.Barrier(4)
    built: list[NetworkIndex] = []
    errors: list[BaseException] = []

    def construct() -> None:
        try:
            barrier.wait()
            built.append(NetworkIndex(path))
        except BaseException as error:  # noqa: BLE001
            errors.append(error)

    threads = [threading.Thread(target=construct) for _ in range(4)]
    # Act
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    built[0].save_networks([build_indexed("acme", "a")])
    # Assert
    assert errors == []
    assert [moved.read_bytes() for moved in tmp_path.glob(f"{INDEX_FILE_NAME}.corrupt-*")] == [
        damaged
    ]
    assert len(built[0].read_version_shas()) == 1
    assert sum(index.is_new for index in built) == 1


def test_a_damaged_file_that_cannot_move_raises_an_error_that_names_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    path = tmp_path / INDEX_FILE_NAME
    path.write_bytes(b"not a database " * 100)

    def refuse(self: Path, target: Path) -> NoReturn:
        raise PermissionError(13, "held open", str(self))

    monkeypatch.setattr(Path, "rename", refuse)
    # Act
    with pytest.raises(DamagedIndexFileError) as raised:
        NetworkIndex(path)
    # Assert
    assert raised.value.path == path
    assert str(path) in str(raised.value)
