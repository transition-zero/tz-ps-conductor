from __future__ import annotations

import hashlib
import tomllib
from pathlib import Path

import pytest
from tz_ps_models import FailureReason, ObjectKey
from tz_ps_ports import (
    NetworkHandover,
    ProvisioningGuide,
    SolveError,
    SolverDependencies,
    SolveRequest,
)
from tz_ps_sienna import FRAMEWORK_NAME
from tz_ps_solver_sienna import SiennaSolver
from tz_ps_solver_sienna.pins import read_pins
from tz_ps_solver_sienna.runtime import PROJECT, RuntimeLayout, encode_version_slug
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


def _provision_fake(user_home: Path) -> None:
    layout = RuntimeLayout.build_for_user_home(user_home)
    julia = layout.build_julia_path(read_pins().julia_version)
    julia.parent.mkdir(parents=True)
    julia.write_text("#!/bin/sh\n", encoding="utf-8")
    julia.chmod(0o755)
    with (PROJECT / "Manifest.toml").open("rb") as file:
        deps = tomllib.load(file)["deps"]
    for name, (entry,) in deps.items():
        if "git-tree-sha1" in entry:
            slug = encode_version_slug(entry["uuid"], entry["git-tree-sha1"])
            (layout.depot / "packages" / name / slug).mkdir(parents=True)
    layout.sysimage.parent.mkdir(parents=True)
    layout.sysimage.write_bytes(b"sysimage")
    digest = hashlib.sha256((PROJECT / "Manifest.toml").read_bytes()).hexdigest()
    layout.sysimage_stamp.write_text(digest, encoding="utf-8")


def test_the_solver_solves_sienna_networks() -> None:
    assert _solver().framework == FRAMEWORK_NAME


def test_a_machine_with_no_runtime_is_not_provisioned(user_home: Path) -> None:
    assert _solver().is_provisioned() is False


def test_a_machine_with_the_runtime_under_the_composer_home_is_provisioned(
    user_home: Path,
) -> None:
    # Arrange
    _provision_fake(user_home)

    # Act
    provisioned = _solver().is_provisioned()

    # Assert
    assert provisioned is True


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
