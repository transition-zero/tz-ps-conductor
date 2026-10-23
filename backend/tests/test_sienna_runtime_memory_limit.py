from __future__ import annotations

import functools
import json
import os
import shutil
from pathlib import Path
from typing import NoReturn

import pytest
from tz_ps_models import ObjectKey
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
from tz_ps_runner import LocalProcessSolver, SolveProcessSettings
from tz_ps_solver_sienna import SiennaSolver
from tz_ps_solver_sienna.runtime import MINIMUM_SOLVE_MEMORY_LIMIT_BYTES
from tz_ps_testing import solve_process_stand_ins as stand_ins
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tests.support.sienna_provisioned import RUNTIME_REQUIRED_VARIABLE
from tz_ps_composer.compute_config import ComputeConfig

_BACKEND = Path(__file__).resolve().parents[1]
_README = _BACKEND / "README.md"
_SIZING_SECTION = "### Each solve runs in a process of its own"
_C_SYS5 = _BACKEND / "tests" / "fixtures" / "sienna" / "c_sys5.json"

# Read when the module is collected, before the autouse isolated_home fixture points HOME at
# an empty directory: the runtime this test starts is the one provisioned on this machine.
_PROVISIONED_HOME = Path.home()
_NOT_PROVISIONED = (
    "the Sienna runtime is not provisioned on this machine; run `tz-ps-composer provision "
    "sienna`, as the sienna-runtime workflow does"
)


def _report_no_runtime() -> NoReturn:
    if os.environ.get(RUNTIME_REQUIRED_VARIABLE):
        pytest.fail(_NOT_PROVISIONED)
    pytest.skip(_NOT_PROVISIONED)


def test_a_runtime_missing_where_one_is_required_fails_the_test(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    monkeypatch.setenv(RUNTIME_REQUIRED_VARIABLE, "1")

    # Act
    with pytest.raises((pytest.fail.Exception, pytest.skip.Exception)) as reported:
        _report_no_runtime()

    # Assert
    assert reported.type is pytest.fail.Exception
    assert str(reported.value) == _NOT_PROVISIONED


def test_a_runtime_missing_on_a_ci_job_that_requires_none_skips_the_test(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    monkeypatch.delenv(RUNTIME_REQUIRED_VARIABLE, raising=False)

    # Act
    with pytest.raises((pytest.fail.Exception, pytest.skip.Exception)) as reported:
        _report_no_runtime()

    # Assert
    assert reported.type is pytest.skip.Exception
    assert str(reported.value) == _NOT_PROVISIONED


def test_a_runtime_missing_elsewhere_skips_the_test(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    monkeypatch.delenv(RUNTIME_REQUIRED_VARIABLE, raising=False)

    # Act
    with pytest.raises(pytest.skip.Exception) as skipped:
        _report_no_runtime()

    # Assert
    assert str(skipped.value) == _NOT_PROVISIONED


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
    assert "1.3 GB" in section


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
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.setenv("HOME", str(_PROVISIONED_HOME))
    monkeypatch.setenv("USERPROFILE", str(_PROVISIONED_HOME))
    runtime = SiennaSolver(SolverDependencies(InMemoryObjectStore())).find_runtime()
    if runtime is None:
        _report_no_runtime()
    compute = ComputeConfig()
    run_directory = _build_c_sys5_run_directory(tmp_path / "run")
    command = runtime.build_command(run_directory, heap_size_hint_bytes=compute.memory_limit_bytes)
    settings = SolveProcessSettings(
        functools.partial(
            stand_ins.run_a_command, command, runtime.build_environment(dict(os.environ))
        ),
        tmp_path / "work",
        compute.solve_memory_limit_bytes,
        grace_seconds=compute.solve_grace_seconds,
    )
    request = SolveRequest("run-1", {}, _handover("input"), _handover("output"))

    # Act
    handover = LocalProcessSolver(_Inner(), settings).solve(request)

    # Assert
    assert handover is request.output_handover
    result = json.loads((run_directory / "result.json").read_text(encoding="utf-8"))
    assert result["status"] == "OPTIMAL"
