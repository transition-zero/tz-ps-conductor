from __future__ import annotations

import os
import shutil
from collections.abc import Iterator
from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_datawarehouse import StorageConfig, WarehouseKind, build_warehouse
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_models import NetworkKey, NetworkModel, ProjectModel
from tz_ps_testing.warehouses import build_warehouse_dependencies

pytestmark = pytest.mark.skipif(os.name == "nt", reason="the stand-in gits are shell scripts")

KEY = NetworkKey(project="acme", name="baseline")


class StandInGits(NamedTuple):
    real_git: str
    on_path_log: Path
    exec_path: Path
    exec_path_log: Path


def _write_logging_git(path: Path, log: Path, real_git: str, exec_path: Path) -> None:
    path.write_text(
        "#!/bin/sh\n"
        f'printf "%s\\n" "$*" >> "{log}"\n'
        f'if [ "$1" = "--exec-path" ]; then echo "{exec_path}"; exit 0; fi\n'
        f'exec "{real_git}" "$@"\n'
    )
    path.chmod(0o755)


@pytest.fixture()
def stand_in_gits(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[StandInGits]:
    """A ``git`` first on PATH that answers ``--exec-path`` with a directory of its own,
    each logging its calls and handing the rest to the real git."""
    real_git = shutil.which("git")
    assert real_git is not None
    on_path = tmp_path / "on-path"
    exec_path = tmp_path / "exec-path"
    on_path.mkdir()
    exec_path.mkdir()
    gits = StandInGits(real_git, tmp_path / "on-path.log", exec_path, tmp_path / "exec-path.log")
    _write_logging_git(on_path / "git", gits.on_path_log, real_git, exec_path)
    monkeypatch.setenv("PATH", f"{on_path}{os.pathsep}{os.environ['PATH']}")
    _git._find_exec_path_git.cache_clear()
    yield gits
    _git._find_exec_path_git.cache_clear()


def _save_and_read_a_network(root: Path) -> NetworkModel:
    warehouse = build_warehouse(
        build_warehouse_dependencies(
            StorageConfig(root_path=str(root), warehouse_kind=WarehouseKind.GIT)
        )
    )
    warehouse.projects.create(ProjectModel(name="acme"))
    warehouse.networks.add(
        NetworkModel(project_name="acme", name="baseline", framework_name="acme-fw"), "v1"
    )
    return warehouse.networks.get_version(KEY).network


def _read_lines(log: Path) -> list[str]:
    return log.read_text().splitlines() if log.exists() else []


def test_the_warehouse_runs_the_git_in_the_exec_path_and_asks_the_path_once(
    tmp_path: Path, stand_in_gits: StandInGits
) -> None:
    # Arrange
    _write_logging_git(
        stand_in_gits.exec_path / "git",
        stand_in_gits.exec_path_log,
        stand_in_gits.real_git,
        stand_in_gits.exec_path,
    )

    # Act
    network = _save_and_read_a_network(tmp_path / "warehouse")

    # Assert
    assert network.name == "baseline"
    assert _read_lines(stand_in_gits.on_path_log) == ["--exec-path"]
    assert any(line.startswith("init") for line in _read_lines(stand_in_gits.exec_path_log))


def test_the_warehouse_runs_the_git_in_a_relative_exec_path_from_its_own_directory(
    tmp_path: Path, stand_in_gits: StandInGits, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.chdir(tmp_path)
    _write_logging_git(
        tmp_path / "on-path" / "git",
        stand_in_gits.on_path_log,
        stand_in_gits.real_git,
        Path(stand_in_gits.exec_path.name),
    )
    _write_logging_git(
        stand_in_gits.exec_path / "git",
        stand_in_gits.exec_path_log,
        stand_in_gits.real_git,
        stand_in_gits.exec_path,
    )

    # Act
    network = _save_and_read_a_network(tmp_path / "warehouse")

    # Assert
    assert network.name == "baseline"
    assert any(line.startswith("init") for line in _read_lines(stand_in_gits.exec_path_log))


def test_the_warehouse_runs_the_git_on_path_when_the_exec_path_holds_none(
    tmp_path: Path, stand_in_gits: StandInGits
) -> None:
    # Act
    network = _save_and_read_a_network(tmp_path / "warehouse")

    # Assert
    assert network.name == "baseline"
    assert any(line.startswith("init") for line in _read_lines(stand_in_gits.on_path_log))
