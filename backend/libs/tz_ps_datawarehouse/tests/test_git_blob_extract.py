"""The partitions of a commit come out of git through one process, not one for each file.

A read of a version the mirror does not hold extracts every partition the selection keeps.
One ``git cat-file`` process per file paid a process start for each.
"""

from __future__ import annotations

import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import duckdb
import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import GitCommandError
from tz_ps_models import (
    ComponentModel,
    NetworkKey,
    NetworkModel,
    Parameter,
    ProjectModel,
    VersionInfo,
)

KEY = NetworkKey(project="acme", name="baseline")

_INLINE_LIMIT = 1
"""One value, so every series below is held apart from the document."""

_SERIES = {
    ("gas", "p_max_pu"): (0.1, 0.25, 0.5),
    ("gas", "p_min_pu"): (0.0, 0.05, 0.1),
    ("wind", "p_max_pu"): (0.9, 0.8, 0.7),
}
"""Two attributes of one component type, so the commit holds two partitions."""

_CAPABLE = frozenset({"p_max_pu", "p_min_pu"})


def _build_network() -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name="pypsa",
        timesteps=("t0", "t1", "t2"),
    )
    network.add_or_replace(ComponentModel(name="north", component_type="Bus"))
    for name in ("gas", "wind"):
        generator: dict[str, Any] = {
            "name": name,
            "component_type": "Generator",
            "bus": "north",
        }
        component = ComponentModel(**generator)
        for (held, attribute), values in _SERIES.items():
            if held == name:
                component.set_parameter(
                    Parameter(attribute=attribute, values=values), capable=_CAPABLE
                )
        network.add_or_replace(component)
    return network


@pytest.fixture
def stored(tmp_path: Path) -> VersionInfo:
    warehouse = GitJsonNetworkWarehouse(tmp_path, _INLINE_LIMIT)
    GitJsonProjectWarehouse(tmp_path, warehouse).create(ProjectModel(name=KEY.project))
    return warehouse.add(_build_network(), "create network")


@pytest.fixture
def git_processes(monkeypatch: pytest.MonkeyPatch) -> list[list[str]]:
    """The arguments of each git process started, so a test can count the cat-file ones."""
    started: list[list[str]] = []
    popen = subprocess.Popen
    run = subprocess.run

    def record(command: Any, *arguments: Any, **options: Any) -> Any:
        started.append(list(command))
        return popen(command, *arguments, **options)

    def record_run(command: Any, *arguments: Any, **options: Any) -> Any:
        started.append(list(command))
        return run(command, *arguments, **options)

    monkeypatch.setattr(subprocess, "Popen", record)
    monkeypatch.setattr(subprocess, "run", record_run)
    return started


def _list_cat_file_processes(started: list[list[str]]) -> list[list[str]]:
    return [command for command in started if "cat-file" in command]


def _read_partition_values(location: Path) -> dict[tuple[str, str], list[float]]:
    with duckdb.connect() as connection:
        rows = connection.execute(
            "SELECT component_name, attribute, value "
            f"FROM read_parquet('{location.as_posix()}/**/*.parquet', hive_partitioning=true) "
            "ORDER BY component_name, attribute, timestep_index"
        ).fetchall()
    found: dict[tuple[str, str], list[float]] = {}
    for component_name, attribute, value in rows:
        found.setdefault((str(component_name), str(attribute)), []).append(float(value))
    return found


def test_every_partition_comes_out_through_one_process(
    tmp_path: Path, stored: VersionInfo, git_processes: list[list[str]]
) -> None:
    # Arrange
    limits = DuckdbLimits.build_default(tmp_path)

    # Act
    with TemporaryDirectory() as scratch:
        dataset = _git.extract_series(tmp_path, stored.version_id, Path(scratch), limits)
        found = _read_partition_values(dataset.location)

    # Assert
    assert found == {identity: list(values) for identity, values in _SERIES.items()}
    assert len(_list_cat_file_processes(git_processes)) == 1


def test_a_narrowed_extract_takes_the_wanted_partitions_alone(
    tmp_path: Path, stored: VersionInfo, git_processes: list[list[str]]
) -> None:
    # Act
    with TemporaryDirectory() as scratch:
        dataset = _git.extract_series(
            tmp_path,
            stored.version_id,
            Path(scratch),
            DuckdbLimits.build_default(tmp_path),
            wanted={("Generator", "p_min_pu")},
        )
        found = _read_partition_values(dataset.location)

    # Assert
    assert found == {("gas", "p_min_pu"): list(_SERIES[("gas", "p_min_pu")])}
    assert len(_list_cat_file_processes(git_processes)) == 1


def test_an_extract_of_nothing_starts_no_process(
    tmp_path: Path, stored: VersionInfo, git_processes: list[list[str]]
) -> None:
    # Act
    with TemporaryDirectory() as scratch:
        _git.extract_series(
            tmp_path,
            stored.version_id,
            Path(scratch),
            DuckdbLimits.build_default(tmp_path),
            wanted=set(),
        )

    # Assert
    assert _list_cat_file_processes(git_processes) == []


def test_a_name_the_commit_does_not_hold_is_named_in_the_failure(
    tmp_path: Path, stored: VersionInfo
) -> None:
    # Act
    with pytest.raises(GitCommandError) as raised:
        _git._extract_blobs(
            tmp_path, stored.version_id, [("no/such/file", tmp_path / "out.parquet")]
        )

    # Assert
    assert "no/such/file" in str(raised.value)


def test_a_root_that_holds_no_repository_fails_with_git_s_own_reason(tmp_path: Path) -> None:
    """git exits before it reads the first name, so the write to its pipe breaks."""
    # Act
    with pytest.raises(GitCommandError) as raised:
        _git._extract_blobs(tmp_path, "HEAD", [("any/file", tmp_path / "out.parquet")])

    # Assert
    assert "not a git repository" in str(raised.value)
