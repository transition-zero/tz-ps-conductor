from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import duckdb
import pytest
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _git,
    _mirrored_series,
    json_network_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git import (
    AGGREGATES_FILE,
    AGGREGATES_REFS_PREFIX,
    UNBORN,
    build_aggregates_ref,
    commit_tree,
    find_aggregates_sha,
    list_refs,
    write_aggregates_ref,
    write_object,
    write_tree,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path,
    build_series_directory,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.stored_network import (
    SERIES_KEY,
    StoredNetwork,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import (
    ComponentModel,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    Parameter,
    ProjectModel,
    SeriesAggregate,
    SeriesIdentity,
    VersionId,
)

KEY = NetworkKey(project="acme", name="baseline")


@pytest.fixture()
def root(tmp_path: Path) -> Path:
    GitJsonNetworkWarehouse(tmp_path)
    return tmp_path


def _a_small_parquet() -> bytes:
    return b"PAR1" + b"a row for one series" + b"PAR1"


def _commit_a_version(root: Path, entries: dict[str, str]) -> str:
    return commit_tree(root, write_tree(root, entries), None, "a version", "", 1)


def _commit_a_version_without_aggregates(root: Path) -> str:
    return _commit_a_version(root, {"baseline.json": write_object(root, b"{}\n")})


def _commit_a_version_with_aggregates(root: Path) -> str:
    return _commit_a_version(
        root,
        {
            "baseline.json": write_object(root, b"{}\n"),
            AGGREGATES_FILE: write_object(root, _a_small_parquet()),
        },
    )


def test_a_version_whose_tree_holds_no_file_answers_the_ref(root: Path) -> None:
    commit = _commit_a_version_without_aggregates(root)
    blob = write_object(root, _a_small_parquet())
    write_aggregates_ref(root, commit, blob, expected=UNBORN)

    assert find_aggregates_sha(root, commit) == blob


def test_a_version_whose_tree_holds_the_file_prefers_the_tree(root: Path) -> None:
    commit = _commit_a_version_with_aggregates(root)
    in_tree = find_aggregates_sha(root, commit)
    write_aggregates_ref(root, commit, write_object(root, b"other"), expected=UNBORN)

    assert find_aggregates_sha(root, commit) == in_tree


def test_a_version_with_neither_answers_nothing(root: Path) -> None:
    commit = _commit_a_version_without_aggregates(root)

    assert find_aggregates_sha(root, commit) is None


def test_an_empty_file_in_the_ref_answers_as_no_file(root: Path) -> None:
    """A part that could not group the version's values writes an empty parquet, which
    says "tried, and not worked out"."""
    commit = _commit_a_version_without_aggregates(root)
    write_aggregates_ref(root, commit, write_object(root, b""), expected=UNBORN)

    assert find_aggregates_sha(root, commit) is None


def test_a_ref_held_file_is_read_through_the_reader_with_no_process(root: Path) -> None:
    """The scheduled check asks this of every version whose commit holds no aggregates, so a
    process for each one is a process for each version on every firing."""
    # Arrange
    commit = _commit_a_version_without_aggregates(root)
    blob = write_object(root, _a_small_parquet())
    write_aggregates_ref(root, commit, blob, expected=UNBORN)
    reader = _git.build_git_reader(root)

    # Act, Assert
    try:
        with pytest.MonkeyPatch.context() as no_process:
            no_process.setattr(_git, "_run_git", _refuse_to_start_git)
            assert find_aggregates_sha(root, commit, reader=reader) == blob
    finally:
        reader.stop()


def test_an_empty_ref_held_file_reads_as_no_file_through_the_reader(root: Path) -> None:
    # Arrange
    commit = _commit_a_version_without_aggregates(root)
    write_aggregates_ref(root, commit, write_object(root, b""), expected=UNBORN)
    reader = _git.build_git_reader(root)

    # Act, Assert
    try:
        assert find_aggregates_sha(root, commit, reader=reader) is None
    finally:
        reader.stop()


def _refuse_to_start_git(*given: object, **named: object) -> str:
    raise AssertionError("the read started a git process")


def test_the_ref_is_named_for_the_commit(root: Path) -> None:
    commit = _commit_a_version_without_aggregates(root)

    write_aggregates_ref(root, commit, write_object(root, _a_small_parquet()), expected=UNBORN)

    assert _list_aggregates_refs(root) == [build_aggregates_ref(commit)]


@pytest.fixture()
def warehouse(tmp_path: Path) -> GitJsonNetworkWarehouse:
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=KEY.project))
    networks.add(
        NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa"),
        "create network",
    )
    return networks


def _list_aggregates_refs(root: Path) -> list[str]:
    return [ref for ref, _ in list_refs(root, AGGREGATES_REFS_PREFIX)]


def _current(warehouse: GitJsonNetworkWarehouse) -> VersionId:
    return warehouse.get_record(KEY).version.version_id


def _add_an_aggregates_ref(root: Path, version: VersionId) -> None:
    write_aggregates_ref(
        root, str(version), write_object(root, _a_small_parquet()), expected=UNBORN
    )


def test_a_deleted_version_leaves_no_aggregates_behind(
    tmp_path: Path, warehouse: GitJsonNetworkWarehouse
) -> None:
    first = _current(warehouse)
    warehouse.update(KEY, None, "a branch", status=NetworkStatus.NOT_RUN, parent_version_id=first)
    branch = _current(warehouse)
    warehouse.update(KEY, None, "a branch", status=NetworkStatus.NOT_RUN, parent_version_id=first)
    _add_an_aggregates_ref(tmp_path, branch)

    warehouse.delete_version(KEY, branch)

    assert _list_aggregates_refs(tmp_path) == []


def test_a_deleted_network_leaves_no_aggregates_behind(
    tmp_path: Path, warehouse: GitJsonNetworkWarehouse
) -> None:
    _add_an_aggregates_ref(tmp_path, _current(warehouse))

    warehouse.delete(KEY)

    assert _list_aggregates_refs(tmp_path) == []


def test_a_deleted_project_leaves_no_aggregates_behind(
    tmp_path: Path, warehouse: GitJsonNetworkWarehouse
) -> None:
    _add_an_aggregates_ref(tmp_path, _current(warehouse))

    GitJsonProjectWarehouse(tmp_path, warehouse).delete(KEY.project, cascade=True)

    assert _list_aggregates_refs(tmp_path) == []


_VALUES = (0.1, 0.25, 0.5)

_HELD_APART = 1
"""An inline limit of one value, so this short series is in parquet and the mirror holds
a partition to read."""

_GAS_P_MAX = SeriesIdentity("Generator", "gas", "p_max_pu")

_GAS: dict[str, Any] = {"name": "gas", "component_type": "Generator", "bus": "north"}


def _build_network_holding_a_series() -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name="pypsa",
        timesteps=tuple(f"t{index}" for index in range(len(_VALUES))),
    )
    network.add_or_replace(ComponentModel(name="north", component_type="Bus"))
    generator = ComponentModel(**_GAS)
    generator.set_parameter(
        Parameter(attribute="p_max_pu", values=_VALUES), capable=frozenset({"p_max_pu"})
    )
    network.add_or_replace(generator)
    return network


def _build_warehouse_of_a_save_that_stored_no_aggregates(
    root: Path, patch: pytest.MonkeyPatch, inline_limit: int = _HELD_APART
) -> GitJsonNetworkWarehouse:
    """A version as a release before the aggregates file left it: neither the mirror nor
    the commit holds the file, which is the version the job answers."""
    warehouse = GitJsonNetworkWarehouse(root, inline_limit)
    GitJsonProjectWarehouse(root, warehouse).create(ProjectModel(name=KEY.project))
    patch.setattr(_git, "write_stored_aggregates", _refuse_the_write)
    patch.setattr(json_network_warehouse, "write_stored_aggregates", _refuse_the_write)
    warehouse.add(_build_network_holding_a_series(), "create network")
    patch.undo()
    return warehouse


def _refuse_the_write(partitions: StoredSeries, destination: Path, limits: DuckdbLimits) -> bool:
    return False


def _find_the_mirrors_partitions(root: Path) -> StoredSeries:
    record = build_network_record_path(root, KEY.project, KEY.name)
    payload = StoredNetwork.payload_in(record)
    directory = build_series_directory(record, str(payload[SERIES_KEY]))
    return StoredSeries(directory, DuckdbLimits.build_default(root))


def _damage_the_mirrors_partitions(partitions: StoredSeries) -> None:
    """One row where the document names three, so a read of the values cannot answer the
    mean. Each file keeps its name and its mtime, so the mirror still answers the read."""
    for file in sorted(partitions.location.rglob("*.parquet")):
        stamp = file.stat().st_mtime_ns
        connection = duckdb.connect()
        connection.execute(
            "CREATE TABLE s AS SELECT 'Generator' AS component_type, 'gas' AS component_name, "
            "'p_max_pu' AS attribute, 0 AS timestep_index, 9.0::DOUBLE AS value"
        )
        connection.execute(f"COPY s TO '{file.as_posix()}' (FORMAT parquet)")
        connection.close()
        os.utime(file, ns=(stamp, stamp))


@pytest.mark.skipif(
    not _mirrored_series.READS_THE_MIRROR,
    reason="this platform takes the commit for every read, so no read reaches the mirror",
)
def test_the_stored_aggregates_answer_a_read_of_the_current_version(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The mirror holds no aggregates file, so the read must take the job's file from git."""
    # Arrange
    warehouse = _build_warehouse_of_a_save_that_stored_no_aggregates(tmp_path, monkeypatch)
    partitions = _find_the_mirrors_partitions(tmp_path)
    assert warehouse.write_missing_commit_aggregates(KEY, _current(warehouse))
    _damage_the_mirrors_partitions(partitions)

    # Act
    found = warehouse.read_series_aggregates(KEY, [SeriesAggregate.MEAN])

    # Assert
    assert found.aggregates == {_GAS_P_MAX: {SeriesAggregate.MEAN: pytest.approx(0.2833333)}}


def test_a_version_that_keeps_every_series_in_its_document_is_recorded_as_tried(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Such a version has nothing to group, and the read works its aggregates out of the
    numbers the document already holds. Without the marker the job offers that version to
    every later firing, which never settles."""
    # Arrange
    warehouse = _build_warehouse_of_a_save_that_stored_no_aggregates(
        tmp_path, monkeypatch, inline_limit=len(_VALUES)
    )
    version = _current(warehouse)

    # Act
    first = warehouse.write_missing_commit_aggregates(KEY, version)

    # Assert
    assert first, "the version was offered no marker"
    assert not warehouse.write_missing_commit_aggregates(KEY, version)
    found = warehouse.read_series_aggregates(KEY, [SeriesAggregate.MEAN])
    assert found.aggregates == {_GAS_P_MAX: {SeriesAggregate.MEAN: pytest.approx(0.2833333)}}
