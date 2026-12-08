from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path
from unittest.mock import patch

import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._git_writer import GitWriter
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
    age_loose_objects(root)
    return commit


def age_loose_objects(root: Path) -> None:
    """Older than the prune window, so gc may drop what nothing reaches."""
    two_hours_ago = time.time() - 2 * 60 * 60
    for path in (root / ".git" / "objects").glob("??/*"):
        os.utime(path, (two_hours_ago, two_hours_ago))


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


def test_an_unreachable_object_younger_than_the_window_survives(tmp_path: Path) -> None:
    """What a save still writing holds: objects no ref names yet."""
    # Arrange
    git(tmp_path, "init", "--quiet")
    fresh = subprocess.run(
        _git._build_git_command(["hash-object", "-w", "--stdin"]),
        cwd=tmp_path,
        input="a save still writing",
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()

    # Act
    _git.run_garbage_collection_when_due(tmp_path, tmp_path / "state" / "marker")

    # Assert
    assert is_stored(tmp_path, fresh)


def test_a_save_that_gc_runs_in_the_middle_of_still_lands(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A notebook's save takes no root lock, so gc can run between its objects and its ref."""
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=KEY.project))
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    network.add_or_replace(ComponentModel(name="bus0", component_type="Bus"))
    update_refs = _git.update_refs

    def collect_then_update_refs(
        root: Path, updates: list[_git.RefUpdate], *, writer: GitWriter | None = None
    ) -> None:
        _git.run_garbage_collection_when_due(root, root / "state" / "marker")
        update_refs(root, updates, writer=writer)

    monkeypatch.setattr(_git, "update_refs", collect_then_update_refs)

    # Act
    networks.add(network, "create network")

    # Assert
    assert (tmp_path / "state" / "marker").exists()
    networks.get_record(KEY)
