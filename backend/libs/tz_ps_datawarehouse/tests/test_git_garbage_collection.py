from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path
from unittest.mock import patch

import pytest
from tz_ps_datawarehouse import StorageConfig, WarehouseKind, build_persistence
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    encode_project_segment,
    encode_segment,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.errors import GitCommandError
from tz_ps_models import ComponentModel, NetworkKey, NetworkModel, ProjectModel
from tz_ps_testing.warehouses import build_warehouse_dependencies

KEY = NetworkKey("acme", "baseline")
DAY = 24 * 60 * 60


@pytest.fixture(autouse=True)
def no_inherited_repository(monkeypatch: pytest.MonkeyPatch) -> None:
    """A git hook that runs these tests sets variables that would turn the setup's own git
    calls on another repository."""
    for name in ("GIT_DIR", *_git._REPOSITORY_SELECTION_VARIABLES):
        monkeypatch.delenv(name, raising=False)


def delete_a_network(root: Path) -> str:
    """Answers the commit the delete left unreachable."""
    networks = GitJsonNetworkWarehouse(root)
    GitJsonProjectWarehouse(root, networks).create(ProjectModel(name=KEY.project))
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    network.add_or_replace(ComponentModel(name="bus0", component_type="Bus"))
    networks.add(network, "create network")
    ref = GitJsonNetworkWarehouse.build_network_current_ref(
        encode_project_segment(KEY.project), encode_segment(KEY.name)
    )
    commit = git(root, "rev-parse", ref)
    networks.delete(KEY)
    return commit


def git(root: Path, *args: str) -> str:
    return subprocess.run(
        _git._build_git_command(list(args)), cwd=root, capture_output=True, text=True, check=True
    ).stdout.strip()


def is_stored(root: Path, sha: str) -> bool:
    command = _git._build_git_command(["cat-file", "-e", sha])
    return subprocess.run(command, cwd=root, capture_output=True).returncode == 0


def test_a_first_gc_prunes_the_commits_a_network_delete_left(tmp_path: Path) -> None:
    # Arrange
    commit = delete_a_network(tmp_path)
    marker = tmp_path / "state" / _git.GARBAGE_COLLECTION_MARKER
    assert is_stored(tmp_path, commit)

    # Act
    _git.run_garbage_collection_when_due(tmp_path, marker)

    # Assert
    assert not is_stored(tmp_path, commit)
    assert marker.exists()


def test_a_gc_within_a_day_of_the_last_one_prunes_nothing(tmp_path: Path) -> None:
    # Arrange
    commit = delete_a_network(tmp_path)
    marker = tmp_path / "state" / _git.GARBAGE_COLLECTION_MARKER
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.touch()
    an_hour_ago = time.time() - 60 * 60
    os.utime(marker, (an_hour_ago, an_hour_ago))
    last_ran = marker.stat().st_mtime

    # Act
    _git.run_garbage_collection_when_due(tmp_path, marker)

    # Assert
    assert is_stored(tmp_path, commit)
    assert marker.stat().st_mtime == last_ran


def test_a_gc_more_than_a_day_after_the_last_one_prunes_and_moves_the_marker(
    tmp_path: Path,
) -> None:
    # Arrange
    commit = delete_a_network(tmp_path)
    marker = tmp_path / "state" / _git.GARBAGE_COLLECTION_MARKER
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.touch()
    a_day_and_a_minute_ago = time.time() - DAY - 60
    os.utime(marker, (a_day_and_a_minute_ago, a_day_and_a_minute_ago))

    # Act
    _git.run_garbage_collection_when_due(tmp_path, marker)

    # Assert
    assert not is_stored(tmp_path, commit)
    assert marker.stat().st_mtime > a_day_and_a_minute_ago + 60


def test_a_gc_at_exactly_a_day_after_the_last_one_prunes_nothing(tmp_path: Path) -> None:
    # Arrange
    commit = delete_a_network(tmp_path)
    marker = tmp_path / "state" / _git.GARBAGE_COLLECTION_MARKER
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.touch()
    last_ran = marker.stat().st_mtime

    # Act
    with patch("time.time", return_value=last_ran + DAY):
        _git.run_garbage_collection_when_due(tmp_path, marker)

    # Assert
    assert is_stored(tmp_path, commit)
    assert marker.stat().st_mtime == last_ran


def test_a_marker_dated_in_the_future_counts_as_due(tmp_path: Path) -> None:
    # Arrange
    commit = delete_a_network(tmp_path)
    marker = tmp_path / "state" / _git.GARBAGE_COLLECTION_MARKER
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.touch()
    a_day_ahead = time.time() + DAY
    os.utime(marker, (a_day_ahead, a_day_ahead))

    # Act
    _git.run_garbage_collection_when_due(tmp_path, marker)

    # Assert
    assert not is_stored(tmp_path, commit)


def test_a_failed_gc_writes_no_marker(tmp_path: Path) -> None:
    # Arrange
    marker = tmp_path / "state" / _git.GARBAGE_COLLECTION_MARKER

    # Act
    with pytest.raises(GitCommandError):
        _git.run_garbage_collection_when_due(tmp_path, marker)

    # Assert
    assert not marker.exists()


def test_a_root_with_no_repository_fails_rather_than_collecting_a_parent_one(
    tmp_path: Path,
) -> None:
    # Arrange
    git(tmp_path, "init", "--quiet")
    dangling = subprocess.run(
        _git._build_git_command(["hash-object", "-w", "--stdin"]),
        cwd=tmp_path,
        input="nothing names this",
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    root = tmp_path / "storage"
    root.mkdir()

    # Act
    with pytest.raises(GitCommandError):
        _git.run_garbage_collection_when_due(root, root / "state" / "marker")

    # Assert
    assert is_stored(tmp_path, dangling)


def test_a_relative_root_collects_its_own_repository_and_no_other(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.chdir(tmp_path)
    root = Path("data")
    commit = delete_a_network(root)
    nested = root / "data"
    nested.mkdir()
    git(nested, "init", "--quiet")
    dangling = subprocess.run(
        _git._build_git_command(["hash-object", "-w", "--stdin"]),
        cwd=nested,
        input="nothing names this",
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()

    # Act
    _git.run_garbage_collection_when_due(root, root / "state" / _git.GARBAGE_COLLECTION_MARKER)

    # Assert
    assert not is_stored(root, commit)
    assert is_stored(nested, dangling)


@pytest.mark.parametrize("variable", ["GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"])
def test_an_inherited_repository_variable_does_not_turn_gc_on_another_repository(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, variable: str
) -> None:
    # Arrange
    root = tmp_path / "root"
    commit = delete_a_network(root)
    live = git(root, "for-each-ref", "--format=%(objectname)").split()
    other = tmp_path / "other"
    other.mkdir()
    git(other, "init", "--quiet")
    dangling = subprocess.run(
        _git._build_git_command(["hash-object", "-w", "--stdin"]),
        cwd=other,
        input="nothing names this",
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    elsewhere = {
        "GIT_OBJECT_DIRECTORY": other / ".git" / "objects",
        "GIT_COMMON_DIR": other / ".git",
    }
    monkeypatch.setenv(variable, str(elsewhere[variable]))

    # Act
    _git.run_garbage_collection_when_due(root, root / "state" / _git.GARBAGE_COLLECTION_MARKER)

    # Assert
    monkeypatch.delenv(variable)
    assert not is_stored(root, commit)
    assert all(is_stored(root, sha) for sha in live)
    assert is_stored(other, dangling)


def test_the_git_persistence_runs_gc_as_its_housekeeping(tmp_path: Path) -> None:
    # Arrange
    storage = StorageConfig(warehouse_kind=WarehouseKind.GIT, root_path=str(tmp_path))
    persistence = build_persistence(build_warehouse_dependencies(storage))
    assert persistence.run_housekeeping is not None

    # Act
    persistence.run_housekeeping()

    # Assert
    assert (storage.state_path / _git.GARBAGE_COLLECTION_MARKER).exists()
    persistence.stop()


def test_a_non_versioned_persistence_has_no_housekeeping(tmp_path: Path) -> None:
    storage = StorageConfig(warehouse_kind=WarehouseKind.NON_VERSIONED, root_path=str(tmp_path))

    persistence = build_persistence(build_warehouse_dependencies(storage))

    assert persistence.run_housekeeping is None
    persistence.stop()
