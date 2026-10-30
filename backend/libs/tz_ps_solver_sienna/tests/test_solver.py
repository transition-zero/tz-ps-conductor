from __future__ import annotations

import sys
from pathlib import Path

import pytest
from pydantic import ValidationError
from tz_ps_models import FailureReason, ObjectKey
from tz_ps_ports import (
    NetworkHandover,
    ProvisioningGuide,
    SolveError,
    SolveLimits,
    SolverDependencies,
    SolveRequest,
)
from tz_ps_sienna import FRAMEWORK_NAME
from tz_ps_solver_sienna import SiennaSolver
from tz_ps_solver_sienna.pins import read_pins
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore


def _solver() -> SiennaSolver:
    return SiennaSolver(SolverDependencies(InMemoryObjectStore()))


@pytest.fixture
def user_home(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    home = tmp_path / "user"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("PATH", str(tmp_path / "empty-path"))
    monkeypatch.delenv("JULIA_DEPOT_PATH", raising=False)
    return home


def test_the_solver_solves_sienna_networks() -> None:
    assert _solver().framework == FRAMEWORK_NAME


def test_a_machine_with_no_runtime_is_not_provisioned(user_home: Path) -> None:
    assert _solver().is_provisioned() is False


def test_the_remedy_names_the_command_that_provisions_the_runtime(user_home: Path) -> None:
    # Arrange
    solver = _solver()

    # Act
    remedy = solver.find_provisioning_remedy()

    # Assert
    assert isinstance(solver, ProvisioningGuide)
    assert remedy is not None
    assert "tz-ps-composer provision sienna" in remedy


def test_a_solve_with_no_runtime_is_refused_with_the_remedy(user_home: Path) -> None:
    # Arrange
    def handover(name: str) -> NetworkHandover:
        return NetworkHandover(
            InMemoryObjectStore(),
            topology=ObjectKey(f"{name}/topology.json"),
            series=ObjectKey(f"{name}/series.parquet"),
        )

    request = SolveRequest("run-1", {}, handover("input"), handover("output"))

    # Act
    with pytest.raises(SolveError) as raised:
        _solver().solve(request)

    # Assert
    assert raised.value.reason is FailureReason.SOLVER_NOT_PROVISIONED
    assert "tz-ps-composer provision sienna" in (raised.value.detail or "")


def test_an_unknown_setting_in_the_sienna_section_is_refused() -> None:
    with pytest.raises(ValidationError, match="container_clis"):
        SiennaSolver(SolverDependencies(InMemoryObjectStore(), config={"container_clis": "x"}))


def test_a_runtime_memory_limit_below_3_gib_is_refused() -> None:
    config = {"runtime_memory_limit_bytes": 2 * 1024**3}

    with pytest.raises(ValidationError, match="runtime_memory_limit_bytes"):
        SiennaSolver(SolverDependencies(InMemoryObjectStore(), config=config))


def test_with_no_container_cli_the_remedy_names_what_to_install(user_home: Path) -> None:
    assert "install Docker Desktop or Podman" in _solver().find_provisioning_remedy()


_FAKE_CLI = """#!/bin/sh
echo "$@" >> "{log}"
case "$1" in
  version) exit {version_status} ;;
  image) echo '["{reference}"]' ;;
  ps) echo "left-1" ;;
esac
"""


def _install_cli(
    directory: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    name: str = "docker",
    version_status: int = 0,
) -> Path:
    log = directory / "cli.log"
    bin_directory = directory / "bin"
    bin_directory.mkdir()
    cli = bin_directory / name
    cli.write_text(
        _FAKE_CLI.format(log=log, version_status=version_status, reference=read_pins().reference),
        encoding="utf-8",
    )
    cli.chmod(0o755)
    monkeypatch.setenv("PATH", str(bin_directory))
    return log


posix_only = pytest.mark.skipif(
    sys.platform == "win32", reason="the stand-in CLI is a shell script"
)


@posix_only
def test_a_container_cli_that_holds_the_pinned_image_is_provisioned(
    user_home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _install_cli(tmp_path, monkeypatch)

    assert _solver().is_provisioned() is True


@posix_only
def test_a_container_cli_whose_daemon_is_down_is_not_provisioned(
    user_home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _install_cli(tmp_path, monkeypatch, version_status=1)
    solver = _solver()

    # Act
    is_provisioned = solver.is_provisioned()

    # Assert
    assert is_provisioned is False
    assert "start Docker Desktop" in solver.find_provisioning_remedy()


@posix_only
def test_the_configured_container_cli_is_the_one_used(
    user_home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _install_cli(tmp_path, monkeypatch, name="podman")
    dependencies = SolverDependencies(InMemoryObjectStore(), config={"container_cli": "podman"})

    # Act
    runtime = SiennaSolver(dependencies).find_container_runtime()

    # Assert
    assert runtime is not None
    assert Path(runtime.cli).name == "podman"
    assert runtime.memory_limit_bytes == 4 * 1024**3


@posix_only
def test_the_containers_a_solve_left_are_stopped_and_removed(
    user_home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    log = _install_cli(tmp_path, monkeypatch)
    spill = tmp_path / "spill"
    dependencies = SolverDependencies(InMemoryObjectStore(), SolveLimits(1024**3, spill))

    # Act
    SiennaSolver(dependencies).discard_solve_runtimes("run-1")

    # Assert
    commands = log.read_text(encoding="utf-8").splitlines()
    assert commands[0].startswith("ps --all --quiet")
    assert f"--filter=label=tz-ps-composer.spill-directory={spill}" in commands[0]
    assert "--filter=label=tz-ps-composer.solve-id=run-1" in commands[0]
    assert commands[1:] == ["stop --time=30 left-1", "rm --force left-1"]


@posix_only
def test_the_containers_an_earlier_process_left_are_found_for_every_solve(
    user_home: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    log = _install_cli(tmp_path, monkeypatch)

    # Act
    _solver().discard_left_runtimes()

    # Assert
    first = log.read_text(encoding="utf-8").splitlines()[0]
    assert "tz-ps-composer.runtime=sienna" in first
    assert "solve-id" not in first


def test_with_no_container_cli_nothing_is_discarded(user_home: Path) -> None:
    _solver().discard_left_runtimes()
