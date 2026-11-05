from __future__ import annotations

import functools
import json
import os
import shutil
from pathlib import Path

import pytest
from tz_ps_durable_runner import DurableConfig
from tz_ps_models import ObjectKey
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
from tz_ps_runner import LocalProcessSolver, SolveProcessSettings
from tz_ps_solver_sienna import SiennaSolver
from tz_ps_solver_sienna.runtime import MINIMUM_SOLVE_MEMORY_LIMIT_BYTES
from tz_ps_testing import solve_process_stand_ins as stand_ins
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.paths import BACKEND

from tests.support.sienna_provisioned import (
    NOT_PROVISIONED,
    RUNTIME_REQUIRED_VARIABLE,
    report_no_runtime,
)
from tz_ps_composer.compute_config import SOLVE_LIMIT_FLOOR_BYTES, ComputeConfig

_README = BACKEND / "README.md"
_SIZING_SECTION = "### Each solve runs in a process of its own"
_C_SYS5 = BACKEND / "tests" / "fixtures" / "sienna" / "c_sys5.json"


def test_a_runtime_missing_where_one_is_required_fails_the_test(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    monkeypatch.setenv(RUNTIME_REQUIRED_VARIABLE, "1")

    # Act
    with pytest.raises((pytest.fail.Exception, pytest.skip.Exception)) as reported:
        report_no_runtime()

    # Assert
    assert reported.type is pytest.fail.Exception
    assert str(reported.value) == NOT_PROVISIONED


def test_a_runtime_missing_on_a_ci_job_that_requires_none_skips_the_test(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    monkeypatch.delenv(RUNTIME_REQUIRED_VARIABLE, raising=False)

    # Act
    with pytest.raises((pytest.fail.Exception, pytest.skip.Exception)) as reported:
        report_no_runtime()

    # Assert
    assert reported.type is pytest.skip.Exception
    assert str(reported.value) == NOT_PROVISIONED


def test_a_runtime_missing_elsewhere_skips_the_test(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    monkeypatch.delenv(RUNTIME_REQUIRED_VARIABLE, raising=False)

    # Act
    with pytest.raises(pytest.skip.Exception) as skipped:
        report_no_runtime()

    # Assert
    assert str(skipped.value) == NOT_PROVISIONED


def _read_section(heading: str) -> str:
    text = _README.read_text(encoding="utf-8")
    start = text.index(heading)
    end = text.find("\n### ", start + len(heading))
    return text[start:end]


def test_the_sizing_rule_states_the_sienna_runtime_minimum() -> None:
    # Act
    section = _read_section(_SIZING_SECTION)

    # Assert
    assert f"`{MINIMUM_SOLVE_MEMORY_LIMIT_BYTES}`" in section


def test_the_sizing_rule_counts_two_processes_for_a_sienna_solve() -> None:
    # Act
    section = _read_section(_SIZING_SECTION)

    # Assert
    assert "two processes" in section
    assert "2.2 GiB" in section


def _build_c_sys5_run_directory(directory: Path) -> Path:
    directory.mkdir()
    document = json.loads(_C_SYS5.read_text(encoding="utf-8"))
    shutil.copyfile(_C_SYS5, directory / "system.json")
    shutil.copyfile(_C_SYS5.with_suffix(".h5"), directory / document["time_series_storage_file"])
    (directory / "params.json").write_text(json.dumps({"use_slacks": False}), encoding="utf-8")
    return directory


class _Inner:
    framework = "sienna"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        raise AssertionError("the runtime runs in the solve process, not this one")


def _handover(name: str) -> NetworkHandover:
    return NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey(f"{name}/topology.json"),
        series=ObjectKey(f"{name}/series.parquet"),
    )


@pytest.mark.julia
def test_the_runtime_solves_c_sys5_under_the_solve_memory_limit_it_inherits(
    tmp_path: Path,
) -> None:
    # Arrange
    solver = SiennaSolver(SolverDependencies(InMemoryObjectStore()))
    runtime = solver.find_runtime()
    if runtime is None:
        if solver.find_container_runtime() is not None:
            pytest.skip("the runtime here runs as a container, which has a limit of its own")
        report_no_runtime()
    compute = ComputeConfig(solve_memory_limit_bytes=SOLVE_LIMIT_FLOOR_BYTES)
    limits = compute.calculate_memory_limits(1, SOLVE_LIMIT_FLOOR_BYTES)
    run_directory = _build_c_sys5_run_directory(tmp_path / "run")
    command = runtime.build_command(run_directory, heap_size_hint_bytes=limits.memory_limit_bytes)
    settings = SolveProcessSettings(
        functools.partial(stand_ins.run_a_command, command, dict(os.environ)),
        tmp_path / "work",
        limits.solve_memory_limit_bytes,
        DurableConfig().cancel_poll_seconds,
        grace_seconds=compute.solve_grace_seconds,
    )
    request = SolveRequest("run-1", {}, _handover("input"), _handover("output"))

    # Act
    handover = LocalProcessSolver(_Inner(), settings).solve(request)

    # Assert
    assert handover is request.output_handover
    result = json.loads((run_directory / "result.json").read_text(encoding="utf-8"))
    assert result["status"] == "OPTIMAL"


@pytest.mark.julia
def test_the_runtime_container_solves_c_sys5_under_its_own_memory_limit(tmp_path: Path) -> None:
    # Arrange
    container = SiennaSolver(SolverDependencies(InMemoryObjectStore())).find_container_runtime()
    if container is None:
        report_no_runtime()
    compute = ComputeConfig(solve_memory_limit_bytes=SOLVE_LIMIT_FLOOR_BYTES)
    limits = compute.calculate_memory_limits(1, SOLVE_LIMIT_FLOOR_BYTES)
    run_directory = _build_c_sys5_run_directory(tmp_path / "run")
    name = container.build_name("run-1", run_directory)
    command = container.build_command(run_directory, name=name, solve_id="run-1")
    settings = SolveProcessSettings(
        functools.partial(stand_ins.run_a_command, command, dict(os.environ)),
        tmp_path / "work",
        limits.solve_memory_limit_bytes,
        DurableConfig().cancel_poll_seconds,
        grace_seconds=compute.solve_grace_seconds,
    )
    request = SolveRequest("run-1", {}, _handover("input"), _handover("output"))

    # Act
    try:
        handover = LocalProcessSolver(_Inner(), settings).solve(request)
    finally:
        try:
            is_oom_killed = container.is_oom_killed(name)
        finally:
            container.discard(name)

    # Assert
    assert handover is request.output_handover
    assert not is_oom_killed
    assert container.memory_limit_bytes == 4 * 1024**3
    result = json.loads((run_directory / "result.json").read_text(encoding="utf-8"))
    assert result["status"] == "OPTIMAL"
