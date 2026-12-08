"""Which of the two places a git series read takes its numbers from.

The git adapter keeps the current version on the filesystem as well as in a commit, so a
read of that version can open the parquet where it sits. Each test here refuses every git
extract, so a read that answers took the mirror and a read that raises took git.

The network these tests store is valid under the real PyPSA framework, generator bus and
all, because a test module that registers it can run in the same process and the mirror's
record is then parsed strictly.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from shutil import rmtree
from typing import Any, NoReturn, override

import duckdb
import pytest
from tz_ps_datawarehouse.adapters.outbound._handover_codec import write_both_objects
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git, _mirrored_series
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_reader import GitReader
from tz_ps_datawarehouse.adapters.outbound.git_document_store._mirrored_series import (
    MirroredSeries,
    MirrorReads,
    find_mirrored_series,
    find_the_mirrors_answer,
    run_the_mirrors_write,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path,
    build_series_directory,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
    _build_segments,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.stored_network import (
    SERIES_KEY,
    StoredNetwork,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.solved_network import read_network_handover
from tz_ps_datawarehouse.warehouse import ConstraintsChange
from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem
from tz_ps_expressions import StoredFigure, build_figure_key
from tz_ps_models import (
    ComponentModel,
    CustomConstraint,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    Parameter,
    ProjectModel,
    SeriesAggregate,
    SeriesIdentity,
    VersionId,
    VersionInfo,
)
from tz_ps_ports import NetworkHandover, StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

KEY = NetworkKey(project="acme", name="baseline")

GAS_P_MAX = SeriesIdentity("Generator", "gas", "p_max_pu")

_VALUES = (0.1, 0.25, 0.5)

_HELD_APART = 1
"""An inline limit of one value, so this short series is in parquet and the mirror holds
a partition to read."""

_NEEDS_THE_MIRROR = pytest.mark.skipif(
    not _mirrored_series.READS_THE_MIRROR,
    reason="this platform takes the commit for every read, so no read reaches the mirror",
)

_GAS: dict[str, Any] = {"name": "gas", "component_type": "Generator", "bus": "north"}

_CAP = CustomConstraint(name="cap", expression="sum(Generator.p_nom) <= 1")

_A_LATER_WRITE = 1_000_000
"""One millisecond in nanoseconds, enough that no filesystem reads the stamp as the one
the publish left."""


class _ExtractRefused(Exception):
    pass


def _refuse_every_extract(patch: pytest.MonkeyPatch) -> None:
    def _refuse(*arguments: Any, **keywords: Any) -> NoReturn:
        raise _ExtractRefused

    patch.setattr(_git, "extract_series", _refuse)
    patch.setattr(_git, "extract_series_holding", _refuse)


def _build_network_of(values: tuple[float, ...]) -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name="pypsa",
        timesteps=tuple(f"t{index}" for index in range(len(values))),
    )
    network.add_or_replace(ComponentModel(name="north", component_type="Bus"))
    component = ComponentModel(**_GAS)
    component.set_parameter(
        Parameter(attribute="p_max_pu", values=values), capable=frozenset({"p_max_pu"})
    )
    network.add_or_replace(component)
    return network


def _build_network() -> NetworkModel:
    return _build_network_of(_VALUES)


def _get_the_mirrors_partition(root: Path) -> Path:
    path = build_network_record_path(root, KEY.project, KEY.name)
    payload = StoredNetwork.payload_in(path)
    directory = build_series_directory(path, str(payload[SERIES_KEY]))
    return next(iter(sorted(directory.rglob("*.parquet"))))


def _build_warehouse_holding_a_series(root: Path) -> tuple[GitJsonNetworkWarehouse, VersionInfo]:
    warehouse = GitJsonNetworkWarehouse(root, _HELD_APART)
    GitJsonProjectWarehouse(root, warehouse).create(ProjectModel(name=KEY.project))
    return warehouse, warehouse.add(_build_network(), "create network")


def _build_target() -> StoredObject:
    return StoredObject(InMemoryObjectStore(), ObjectKey("export/series.parquet"))


def _read_series(target: StoredObject) -> dict[SeriesIdentity, list[float]]:
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=target))
        rows = connection.execute(
            f"SELECT component_type, component_name, attribute, value FROM "
            f"read_parquet('{SERIES_URL}') ORDER BY timestep_index"
        ).fetchall()
    found: dict[SeriesIdentity, list[float]] = {}
    for component_type, component_name, attribute, value in rows:
        found.setdefault(SeriesIdentity(component_type, component_name, attribute), []).append(
            float(value)
        )
    return found


def _leave_the_record_holding_no_document(root: Path) -> None:
    """The record as the publish stamped it, holding every key but its network document.
    The mtime is put back, so the publish marker still names this record."""
    path = build_network_record_path(root, KEY.project, KEY.name)
    held = json.loads(path.read_text(encoding="utf-8"))
    stamp = path.stat().st_mtime_ns
    del held["network"]
    path.write_text(json.dumps(held), encoding="utf-8")
    os.utime(path, ns=(stamp, stamp))


def _touch_the_partition(root: Path) -> None:
    """A write of the partition the record names, which leaves the record and the marker
    as they were."""
    path = _get_the_mirrors_partition(root)
    path.write_bytes(path.read_bytes())
    moved = path.stat().st_mtime_ns + _A_LATER_WRITE
    os.utime(path, ns=(moved, moved))


class _ParseCountingWarehouse(GitJsonNetworkWarehouse):
    def __init__(self, root: Path) -> None:
        self.parses = 0
        super().__init__(root, _HELD_APART)

    @override
    def _read_document_at_commit(self, name_segment: str, commit_sha: str) -> dict[str, Any]:
        self.parses += 1
        return super()._read_document_at_commit(name_segment, commit_sha)


def _touch_the_mirror(root: Path) -> None:
    """A write the adapter did not make, which is what the publish marker's mtime catches.

    The mtime is set by hand rather than taken from the write: a filesystem whose
    timestamps move in milliseconds can stamp this write with the publish's own mtime,
    and the test would then pass for no reason.
    """
    path = build_network_record_path(root, KEY.project, KEY.name)
    path.write_text(path.read_text(encoding="utf-8"), encoding="utf-8")
    moved = path.stat().st_mtime_ns + _A_LATER_WRITE
    os.utime(path, ns=(moved, moved))


@_NEEDS_THE_MIRROR
def test_a_read_of_the_current_version_runs_no_git_extract(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    target = _build_target()
    _refuse_every_extract(monkeypatch)

    # Act
    warehouse.write_input_series(KEY, target)

    # Assert
    assert _read_series(target) == {GAS_P_MAX: list(_VALUES)}


@_NEEDS_THE_MIRROR
def test_an_aggregate_read_of_the_current_version_runs_no_git_extract(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    _refuse_every_extract(monkeypatch)

    # Act
    found = warehouse.read_series_aggregates(KEY, [SeriesAggregate.MEAN])

    # Assert
    assert found.aggregates == {GAS_P_MAX: {SeriesAggregate.MEAN: pytest.approx(0.2833333)}}


def test_a_read_of_an_earlier_version_extracts_it_from_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, first = _build_warehouse_holding_a_series(tmp_path)
    warehouse.update(KEY, _build_network(), "an edit of its own")
    _refuse_every_extract(monkeypatch)

    # Act and assert
    with pytest.raises(_ExtractRefused):
        warehouse.write_input_series(KEY, _build_target(), version_id=first.version_id)


def test_a_read_whose_mirror_was_edited_extracts_it_from_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    _touch_the_mirror(tmp_path)
    _refuse_every_extract(monkeypatch)

    # Act and assert
    with pytest.raises(_ExtractRefused):
        warehouse.write_input_series(KEY, _build_target())


def test_a_read_whose_mirror_was_edited_still_answers_the_commits_series(tmp_path: Path) -> None:
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    _touch_the_mirror(tmp_path)
    target = _build_target()

    # Act
    warehouse.write_input_series(KEY, target)

    # Assert
    assert _read_series(target) == {GAS_P_MAX: list(_VALUES)}


def _build_longer_network(count: int) -> NetworkModel:
    return _build_network_of(tuple(0.001 * index for index in range(count)))


_INLINE_IN_THE_MIRROR = 600
"""Longer than the git adapter's inline limit below and shorter than the mirror's, so the
commit holds this series in parquet where the mirror holds it in its document."""


def test_a_series_the_mirror_holds_inline_is_read_from_the_mirrors_own_document(
    tmp_path: Path,
) -> None:
    """The two split their series by the inline limit of the write that made each, so a
    read must take the mirror's document with the mirror's parquet. The commit's document
    names a partition the mirror holds no file for."""
    # Arrange
    written = JsonNetworkWarehouse(tmp_path, _INLINE_IN_THE_MIRROR + 1)
    JsonProjectWarehouse(tmp_path, written).create(ProjectModel(name=KEY.project))
    written.add(_build_longer_network(_INLINE_IN_THE_MIRROR), "create network")
    warehouse = GitJsonNetworkWarehouse(tmp_path, _HELD_APART)
    target = _build_target()

    # Act
    warehouse.write_input_series(KEY, target)

    # Assert
    assert len(_read_series(target)[GAS_P_MAX]) == _INLINE_IN_THE_MIRROR


def test_an_aggregate_of_a_series_the_mirror_holds_inline_is_answered(tmp_path: Path) -> None:
    # Arrange
    written = JsonNetworkWarehouse(tmp_path, _INLINE_IN_THE_MIRROR + 1)
    JsonProjectWarehouse(tmp_path, written).create(ProjectModel(name=KEY.project))
    written.add(_build_longer_network(_INLINE_IN_THE_MIRROR), "create network")
    warehouse = GitJsonNetworkWarehouse(tmp_path, _HELD_APART)

    # Act
    found = warehouse.read_series_aggregates(KEY, [SeriesAggregate.MEAN])

    # Assert
    assert found.aggregates == {GAS_P_MAX: {SeriesAggregate.MEAN: pytest.approx(0.2995)}}


def test_a_partition_written_after_the_record_is_read_from_git(tmp_path: Path) -> None:
    """The marker covers the record alone, so a parquet file another writer left is caught
    by its being newer than the record that names it."""
    # Arrange
    warehouse, first = _build_warehouse_holding_a_series(tmp_path)
    held = _get_the_mirrors_partition(tmp_path).read_bytes()
    warehouse.update(KEY, _build_network_of((0.6, 0.7, 0.8)), "replace the values")
    _get_the_mirrors_partition(tmp_path).write_bytes(held)
    target = _build_target()

    # Act
    warehouse.write_input_series(KEY, target)

    # Assert: the version's own values, never the ones written over its partition.
    assert _read_series(target) == {GAS_P_MAX: [0.6, 0.7, 0.8]}
    assert first.version_id != warehouse.get_record(KEY).version.version_id


def test_a_read_whose_mirror_record_is_gone_is_read_from_git(tmp_path: Path) -> None:
    """A delete removes the mirror record while git still holds the commit, so the read
    answers rather than raising."""
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    build_network_record_path(tmp_path, KEY.project, KEY.name).unlink()
    target = _build_target()

    # Act
    warehouse.write_input_series(KEY, target)

    # Assert
    assert _read_series(target) == {GAS_P_MAX: list(_VALUES)}


def _find_the_mirror(warehouse: GitJsonNetworkWarehouse, root: Path) -> MirroredSeries:
    """What the read found before it opened anything, so a test can publish under it."""
    commit_sha = str(warehouse.get_record(KEY).version.version_id)
    project_segment, name_segment = _build_segments(KEY)
    mirrored = find_mirrored_series(
        _build_mirror_reads(warehouse, root), project_segment, name_segment, commit_sha
    )
    assert mirrored is not None
    return mirrored


def _build_mirror_reads(warehouse: GitJsonNetworkWarehouse, root: Path) -> MirrorReads:
    return MirrorReads(warehouse.reads, DuckdbLimits.build_default(root))


@_NEEDS_THE_MIRROR
def test_a_publish_during_a_read_sends_the_read_to_git(tmp_path: Path) -> None:
    """A publish writes a fresh partition directory and removes the one the read opened,
    so what the read answered holds numbers of no version."""
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    mirrored = _find_the_mirror(warehouse, tmp_path)

    def _publish_then_answer(stored: StoredSeries) -> str:
        warehouse.update(KEY, _build_network_of((0.6, 0.7, 0.8)), "replace the values")
        return "answered"

    # Act
    answer = find_the_mirrors_answer(mirrored.files, _publish_then_answer)

    # Assert
    assert answer is None


@_NEEDS_THE_MIRROR
def test_a_read_that_fails_under_a_publish_sends_the_read_to_git(tmp_path: Path) -> None:
    """The files went while the read ran, so the failure is the publish's and not the
    read's own."""
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    mirrored = _find_the_mirror(warehouse, tmp_path)

    def _publish_then_fail(stored: StoredSeries) -> NoReturn:
        warehouse.update(KEY, _build_network_of((0.6, 0.7, 0.8)), "replace the values")
        raise _ExtractRefused

    # Act
    answer = find_the_mirrors_answer(mirrored.files, _publish_then_fail)

    # Assert
    assert answer is None


@_NEEDS_THE_MIRROR
def test_a_read_that_fails_with_the_mirror_in_place_raises(tmp_path: Path) -> None:
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    mirrored = _find_the_mirror(warehouse, tmp_path)

    def _fail(stored: StoredSeries) -> NoReturn:
        raise _ExtractRefused

    # Act and assert
    with pytest.raises(_ExtractRefused):
        find_the_mirrors_answer(mirrored.files, _fail)


def _build_warehouse_over_a_mirror_holding_the_series_inline(
    root: Path,
) -> GitJsonNetworkWarehouse:
    """A record the JSON adapter wrote under a higher inline limit, so it holds the series
    in its own document where a commit of the git adapter below holds it in parquet."""
    written = JsonNetworkWarehouse(root, _INLINE_IN_THE_MIRROR + 1)
    JsonProjectWarehouse(root, written).create(ProjectModel(name=KEY.project))
    written.add(_build_longer_network(_INLINE_IN_THE_MIRROR), "create network")
    return GitJsonNetworkWarehouse(root, _HELD_APART)


def _list_the_mirrors_partitions(root: Path) -> list[str]:
    path = build_network_record_path(root, KEY.project, KEY.name)
    return sorted(file.name for file in path.parent.rglob("*.parquet"))


@_NEEDS_THE_MIRROR
def test_a_save_over_a_mirror_holding_the_series_inline_writes_the_partition(
    tmp_path: Path,
) -> None:
    """A save that keeps its parent's partitions writes the commit's document over them, so
    a record written under another inline limit would be left naming a partition it holds
    no file for, and such a record reads as a series of no values. The save takes the whole
    commit instead."""
    # Arrange
    warehouse = _build_warehouse_over_a_mirror_holding_the_series_inline(tmp_path)

    # Act
    info = warehouse.update(KEY, ConstraintsChange((_CAP,)), "a constraints edit")

    # Assert
    project, name = _build_segments(KEY)
    found = find_mirrored_series(
        _build_mirror_reads(warehouse, tmp_path), project, name, info.version_id
    )
    assert found is not None, "the mirror still names a partition it holds no file for"
    assert _list_the_mirrors_partitions(tmp_path)


_WIND: dict[str, Any] = {"name": "wind", "component_type": "Generator", "bus": "north"}

WIND_P_MAX = SeriesIdentity("Generator", "wind", "p_max_pu")

_SHORT_VALUES = (0.1, 0.2)
"""Two values whatever the axis, so one inline limit keeps ``wind`` in the mirror's own
document while ``gas`` holds the same attribute in parquet."""


def _build_network_holding_a_short_series(count: int) -> NetworkModel:
    network = _build_longer_network(count)
    wind = ComponentModel(**_WIND)
    wind.set_parameter(
        Parameter(attribute="p_max_pu", values=_SHORT_VALUES), capable=frozenset({"p_max_pu"})
    )
    network.add_or_replace(wind)
    return network


@_NEEDS_THE_MIRROR
def test_a_save_over_a_mirror_holding_one_series_of_a_partition_inline_writes_the_partition(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One partition can hold a series inline and another in parquet, because a series can
    be shorter than the axis. The mirror then holds a file for that partition, and a save
    that kept it would leave the shorter series naming a parquet that holds no row for it."""
    # Arrange
    written = JsonNetworkWarehouse(tmp_path, _INLINE_IN_THE_MIRROR + 1)
    JsonProjectWarehouse(tmp_path, written).create(ProjectModel(name=KEY.project))
    written.add(_build_network_holding_a_short_series(_INLINE_IN_THE_MIRROR + 2), "create network")
    warehouse = GitJsonNetworkWarehouse(tmp_path, _HELD_APART)
    warehouse.update(KEY, ConstraintsChange((_CAP,)), "a constraints edit")
    target = _build_target()
    _refuse_every_extract(monkeypatch)

    # Act
    warehouse.write_input_series(KEY, target)

    # Assert
    assert _read_series(target)[WIND_P_MAX] == list(_SHORT_VALUES)


@_NEEDS_THE_MIRROR
def test_a_read_after_that_save_runs_no_git_extract(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse = _build_warehouse_over_a_mirror_holding_the_series_inline(tmp_path)
    warehouse.update(KEY, ConstraintsChange((_CAP,)), "a constraints edit")
    target = _build_target()
    _refuse_every_extract(monkeypatch)

    # Act
    warehouse.write_input_series(KEY, target)

    # Assert
    assert len(_read_series(target)[GAS_P_MAX]) == _INLINE_IN_THE_MIRROR


def test_a_read_whose_mirror_tree_is_gone_keeps_the_network(tmp_path: Path) -> None:
    """A read that took the record lock would create the record's directory again, and the
    next start-up reads such a directory as a delete made under NON_VERSIONED."""
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    rmtree(build_network_record_path(tmp_path, KEY.project, KEY.name).parent)
    target = _build_target()

    # Act
    warehouse.write_input_series(KEY, target)

    # Assert
    assert _read_series(target) == {GAS_P_MAX: list(_VALUES)}
    assert GitJsonNetworkWarehouse(tmp_path, _HELD_APART).exists(KEY)


def test_no_read_takes_the_mirror_where_the_mirror_is_not_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Windows takes the commit for every read, so the switch that holds it there must
    send a read of the current version to git."""
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    monkeypatch.setattr(_mirrored_series, "READS_THE_MIRROR", False)
    _refuse_every_extract(monkeypatch)

    # Act and assert
    with pytest.raises(_ExtractRefused):
        warehouse.write_input_series(KEY, _build_target())


@_NEEDS_THE_MIRROR
def test_a_partition_written_during_a_read_sends_the_read_to_git(tmp_path: Path) -> None:
    """The record and the marker do not move, so only the partitions' own mtimes say that
    what the read opened is no longer what the publish left."""
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    mirrored = _find_the_mirror(warehouse, tmp_path)

    def _write_the_partition_then_answer(stored: StoredSeries) -> str:
        _touch_the_partition(tmp_path)
        return "answered"

    # Act
    answer = find_the_mirrors_answer(mirrored.files, _write_the_partition_then_answer)

    # Assert
    assert answer is None


@_NEEDS_THE_MIRROR
def test_a_partition_gone_during_a_read_sends_the_read_to_git(tmp_path: Path) -> None:
    """The files the read staged went while it ran, so it staged fewer rows than the
    record names."""
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    mirrored = _find_the_mirror(warehouse, tmp_path)

    def _remove_the_partition_then_answer(stored: StoredSeries) -> str:
        _get_the_mirrors_partition(tmp_path).unlink()
        return "answered"

    # Act
    answer = find_the_mirrors_answer(mirrored.files, _remove_the_partition_then_answer)

    # Assert
    assert answer is None


def test_a_read_of_an_earlier_version_parses_its_document_once(tmp_path: Path) -> None:
    """The record read parses the document on a cache miss, and the read to the commit
    takes that document rather than reading it again."""
    # Arrange
    warehouse, first = _build_warehouse_holding_a_series(tmp_path)
    warehouse.update(KEY, _build_network_of((0.6, 0.7, 0.8)), "replace the values")
    counted = _ParseCountingWarehouse(tmp_path)

    # Act
    counted.write_input_series(KEY, _build_target(), version_id=first.version_id)

    # Assert
    assert counted.parses == 1


def test_a_mirror_record_holding_no_document_is_read_from_git(tmp_path: Path) -> None:
    """A record this module cannot read a document out of sends the read to git, rather
    than answering the series the document would have named."""
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    _leave_the_record_holding_no_document(tmp_path)
    target = _build_target()

    # Act
    warehouse.write_input_series(KEY, target)

    # Assert
    assert _read_series(target) == {GAS_P_MAX: list(_VALUES)}


@_NEEDS_THE_MIRROR
def test_a_failure_after_the_read_leaves_no_staged_object(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Reading the marker again runs a git command, and a git failure there must leave the
    target as every other failed write leaves it."""
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    target = _build_target()

    def _refuse(*arguments: Any) -> NoReturn:
        raise OSError("the marker could not be read")

    monkeypatch.setattr(_mirrored_series, "_find_publish_of_the_record", _refuse)

    # Act
    with pytest.raises(OSError):
        warehouse.write_input_series(KEY, target)

    # Assert
    assert not target.is_stored()


def _build_handover() -> NetworkHandover:
    return NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("export/topology.json"),
        series=ObjectKey("export/series.parquet"),
    )


@_NEEDS_THE_MIRROR
def test_a_handover_of_the_current_version_runs_no_git_extract(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    handover = _build_handover()
    _refuse_every_extract(monkeypatch)

    # Act
    warehouse.write_handover(KEY, handover, VersionId.LATEST)

    # Assert
    assert _read_series(handover.series) == {GAS_P_MAX: list(_VALUES)}


@_NEEDS_THE_MIRROR
def test_a_handover_taken_from_the_mirror_reads_back_as_the_stored_network(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    expected = warehouse.get_version(KEY).network
    handover = _build_handover()
    _refuse_every_extract(monkeypatch)

    # Act
    warehouse.write_handover(KEY, handover, VersionId.LATEST)

    # Assert
    assert read_network_handover(handover, DuckdbLimits.build_default(tmp_path)) == expected


class _PublishRefused(Exception):
    pass


def _refuse_the_publish(warehouse: GitJsonNetworkWarehouse, patch: pytest.MonkeyPatch) -> None:
    def _refuse(*arguments: Any) -> NoReturn:
        raise _PublishRefused

    patch.setattr(warehouse, "_publish_version", _refuse)


@_NEEDS_THE_MIRROR
def test_a_handover_from_the_mirror_holds_a_figure_whose_publish_failed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A figure is written onto a version after its commit, and the publish that follows is
    what puts it in the mirror's record. A publish that fails leaves the record as it was,
    and the marker still names it, so the mirror keeps answering without that figure."""
    # Arrange
    warehouse, version = _build_warehouse_holding_a_series(tmp_path)
    key = build_figure_key("capacity")
    filled = StoredFigure(42.0, 7, "a-definition").serialize()
    with monkeypatch.context() as refused:
        _refuse_the_publish(warehouse, refused)
        with pytest.raises(_PublishRefused):
            warehouse.write_figures(KEY, {key: filled}, version_id=version.version_id)
    handover = _build_handover()
    _refuse_every_extract(monkeypatch)

    # Act
    warehouse.write_handover(KEY, handover, VersionId.LATEST)

    # Assert
    read = read_network_handover(handover, DuckdbLimits.build_default(tmp_path))
    assert read.metadata[key] == filled


def test_a_handover_of_an_earlier_version_extracts_it_from_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, first = _build_warehouse_holding_a_series(tmp_path)
    warehouse.update(KEY, _build_network_of((0.6, 0.7, 0.8)), "replace the values")
    _refuse_every_extract(monkeypatch)

    # Act and assert
    with pytest.raises(_ExtractRefused):
        warehouse.write_handover(KEY, _build_handover(), first.version_id)


def test_a_handover_of_an_earlier_version_holds_that_versions_values(tmp_path: Path) -> None:
    # Arrange
    warehouse, first = _build_warehouse_holding_a_series(tmp_path)
    warehouse.update(KEY, _build_network_of((0.6, 0.7, 0.8)), "replace the values")
    handover = _build_handover()

    # Act
    warehouse.write_handover(KEY, handover, first.version_id)

    # Assert
    assert _read_series(handover.series) == {GAS_P_MAX: list(_VALUES)}


def test_a_handover_whose_mirror_was_edited_extracts_it_from_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    _touch_the_mirror(tmp_path)
    _refuse_every_extract(monkeypatch)

    # Act and assert
    with pytest.raises(_ExtractRefused):
        warehouse.write_handover(KEY, _build_handover(), VersionId.LATEST)


def test_a_handover_whose_mirror_was_edited_still_holds_the_commits_series(tmp_path: Path) -> None:
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    _touch_the_mirror(tmp_path)
    handover = _build_handover()

    # Act
    warehouse.write_handover(KEY, handover, VersionId.LATEST)

    # Assert
    assert _read_series(handover.series) == {GAS_P_MAX: list(_VALUES)}


@_NEEDS_THE_MIRROR
def test_a_handover_the_mirror_could_not_answer_leaves_no_half_written_object(
    tmp_path: Path,
) -> None:
    """The write commits as its stream closes, so the git attempt must find no object of
    the attempt the mirror abandoned."""
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    mirrored = _find_the_mirror(warehouse, tmp_path)
    handover = _build_handover()

    # Act
    def _publish_then_write(stored: StoredSeries) -> None:
        warehouse.update(KEY, _build_network_of((0.6, 0.7, 0.8)), "replace the values")
        write_both_objects(
            handover, mirrored.document, stored, DuckdbLimits.build_default(tmp_path)
        )

    held = run_the_mirrors_write(mirrored.files, _publish_then_write, handover.discard)

    # Assert
    assert held is False
    assert not handover.series.is_stored()
    assert not handover.topology.is_stored()


def _hold_the_file_back_from_the_record(root: Path, file: Path) -> None:
    """A write stamped before the record, so the marker's own mtime check passes it on and
    the file set is what the read has to go on."""
    stamp = build_network_record_path(root, KEY.project, KEY.name).stat().st_mtime_ns
    os.utime(file, ns=(stamp - _A_LATER_WRITE, stamp - _A_LATER_WRITE))


def _record_every_tree_listing(patch: pytest.MonkeyPatch) -> list[str]:
    """Each commit whose tree a listing reads, in the order the listings ran."""
    listed = _git.list_series_file_names
    read: list[str] = []

    def _record(root: Path, commit_sha: str, reader: GitReader | None) -> frozenset[str]:
        read.append(commit_sha)
        return listed(root, commit_sha, reader)

    patch.setattr(_git, "list_series_file_names", _record)
    return read


@_NEEDS_THE_MIRROR
def test_a_handover_from_the_mirror_lists_the_commits_tree_one_time(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A read checks the mirror before it opens the files and again after, and a commit's
    tree never changes, so the second check starts no git of its own."""
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    listed = _record_every_tree_listing(monkeypatch)

    # Act
    warehouse.write_handover(KEY, _build_handover(), VersionId.LATEST)

    # Assert
    assert len(listed) == 1, f"the commit's tree was listed {len(listed)} times"


def _name_the_second_part(partition: str) -> str:
    named = partition.replace("_0.parquet", "_1.parquet")
    assert named != partition, f"the fixture's partition is not a first part: {partition}"
    return named


def _say_the_commit_holds_a_second_part(patch: pytest.MonkeyPatch) -> None:
    """The commit's listing with one more part in its partition, as a partition whose
    values do not fit one file carries. The fixture's own partition is one file, and a
    second needs four million values."""
    listed = _git.list_series_file_names

    def _list_with_a_second_part(*arguments: Any) -> frozenset[str]:
        names = listed(*arguments)
        return names | {_name_the_second_part(next(iter(names)))}

    patch.setattr(_git, "list_series_file_names", _list_with_a_second_part)


def test_a_handover_whose_mirror_lost_one_part_of_a_partition_extracts_it_from_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A partition that keeps one of its files still names the partition, so only the
    comparison with the commit's own file names catches the loss."""
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    _say_the_commit_holds_a_second_part(monkeypatch)
    _refuse_every_extract(monkeypatch)

    # Act and assert
    with pytest.raises(_ExtractRefused):
        warehouse.write_handover(KEY, _build_handover(), VersionId.LATEST)


def test_a_handover_whose_mirror_lost_a_partition_file_extracts_it_from_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """This fixture holds one file for the partition, so losing it leaves the partition
    with none. The test above pins the loss of one file out of several."""
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    _get_the_mirrors_partition(tmp_path).unlink()
    _refuse_every_extract(monkeypatch)

    # Act and assert
    with pytest.raises(_ExtractRefused):
        warehouse.write_handover(KEY, _build_handover(), VersionId.LATEST)


def test_a_handover_whose_mirror_holds_a_file_the_commit_does_not_extracts_it_from_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The copy takes every row of every file it finds, so one file too many costs as much
    as one file too few. Comparing the mirror's file names with the commit's catches both,
    and nothing else can: a partition is one file for each group, and a group one file for
    each part, so neither the document nor a count of the files says how many there are."""
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    held = _get_the_mirrors_partition(tmp_path)
    left_behind = held.with_name("group_0_of_1_1.parquet")
    left_behind.write_bytes(held.read_bytes())
    _hold_the_file_back_from_the_record(tmp_path, left_behind)
    _refuse_every_extract(monkeypatch)

    # Act and assert
    with pytest.raises(_ExtractRefused):
        warehouse.write_handover(KEY, _build_handover(), VersionId.LATEST)
