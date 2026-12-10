from __future__ import annotations

import functools
import importlib.metadata
import importlib.util
import json
import logging
import os
import subprocess
import sys
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path

import pypsa
import pytest
from tz_ps_datawarehouse import StorageConfig
from tz_ps_models import HandoverKeys, LogLine, ObjectKey
from tz_ps_ports import (
    MeasuresRequestRecord,
    NetworkHandover,
    ObjectStore,
    SolverDependencies,
    SolveRequest,
    SolveRequestRecord,
    SolverLog,
    set_log_context,
)
from tz_ps_runner import LocalProcessSolver, PreparedSolve, SolveProcessSettings
from tz_ps_runner.registry import ENTRY_POINT_GROUP as SOLVER_ENTRY_POINT_GROUP
from tz_ps_testing import solve_process_stand_ins as stand_ins
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor import dependencies, solve_process
from tz_ps_conductor.dependencies import ENV_VAR
from tz_ps_conductor.logging_config import LoggingConfig, configure_logging
from tz_ps_conductor.solve_process import (
    MEASURES_NICENESS,
    SOLVE_RUNTIME_ENTRY_POINT_GROUP,
)

_POLL_SECONDS = 0.05


class _UnsolvedSolver:
    framework = "pypsa"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        raise AssertionError("the solve process solves once the solve is prepared")


class _Registry:
    def __init__(self) -> None:
        self.solver = _UnsolvedSolver()
        self.dependencies: list[SolverDependencies] = []
        self.discovered: list[str] = []

    def __call__(self, dependencies: SolverDependencies) -> _Registry:
        self.dependencies.append(dependencies)
        return self

    def discover_framework(self, framework: str) -> None:
        self.discovered.append(framework)

    def get_solver(self, framework: str) -> _UnsolvedSolver:
        return self.solver


def _record(name: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{name}/topology.json"), series=ObjectKey(f"{name}/series.parquet")
    )


def _request() -> SolveRequestRecord:
    return SolveRequestRecord(
        method="optimize",
        framework="pypsa",
        solve_id="run-1",
        params={"time_limit": 60},
        input_handover=_record("input"),
        output_handover=_record("output"),
    )


def _storage(tmp_path: Path) -> StorageConfig:
    return StorageConfig(root_path=str(tmp_path / "bound-root"))


def _build_with(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> tuple[PreparedSolve, _Registry, list[str]]:
    loaded: list[str] = []
    registry = _Registry()
    monkeypatch.setattr(solve_process, "SolverRegistry", registry)
    monkeypatch.setattr(solve_process, "load_solve_runtime", loaded.append)
    monkeypatch.setattr(
        solve_process, "configure_forwarded_logging", lambda config, write_log_record: None
    )
    monkeypatch.setattr(solve_process, "discover_frameworks", lambda: None)
    prepared = solve_process.build_prepared_solve(
        _storage(tmp_path), _request(), tmp_path, _DiscardedLog()
    )
    return prepared, registry, loaded


class TestBuildPreparedSolve:
    def test_only_the_requests_framework_is_discovered(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        _, registry, _ = _build_with(monkeypatch, tmp_path)

        assert registry.discovered == ["pypsa"]

    def test_the_store_is_built_from_the_bound_storage_not_the_config(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Arrange
        monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": str(tmp_path / "other")}}))
        built_from: list[StorageConfig] = []

        def build_object_store(storage: StorageConfig) -> ObjectStore:
            built_from.append(storage)
            return InMemoryObjectStore()

        monkeypatch.setattr(solve_process, "build_object_store", build_object_store)

        # Act
        _build_with(monkeypatch, tmp_path)

        # Assert
        assert built_from == [_storage(tmp_path)]

    def test_the_solve_runtime_is_loaded(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        _, _, loaded = _build_with(monkeypatch, tmp_path)

        assert loaded == ["pypsa"]

    def test_the_request_keeps_its_parameters_and_its_handovers(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        prepared, _, _ = _build_with(monkeypatch, tmp_path)

        given = prepared.request
        assert (given.solve_id, dict(given.params)) == ("run-1", {"time_limit": 60})
        assert (given.input_handover.as_record(), given.output_handover.as_record()) == (
            _record("input"),
            _record("output"),
        )

    def test_the_solve_spills_into_its_own_directory_under_the_query_limit_the_api_derives(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Arrange
        monkeypatch.setattr(dependencies, "read_visible_memory_bytes", lambda: 2 * 1024**3)

        # Act
        _, registry, _ = _build_with(monkeypatch, tmp_path)

        # Assert
        (solver_dependencies,) = registry.dependencies
        assert solver_dependencies.limits is not None
        assert (
            solver_dependencies.limits.spill_directory,
            solver_dependencies.limits.memory_limit_bytes,
        ) == (tmp_path, 429_496_729)


def _build_measures_request() -> MeasuresRequestRecord:
    return MeasuresRequestRecord(
        framework="pypsa",
        solve_id="run-1",
        measures=("supply",),
        handover=HandoverKeys(
            topology=ObjectKey("measures/topology.json"),
            series=ObjectKey("measures/series.parquet"),
            run_values=ObjectKey("measures/run_values.parquet"),
        ),
    )


class _MeasuresRegistry(_Registry):
    def __init__(self) -> None:
        super().__init__()
        self.solver = _UnsolvedMeasuresWriter()


class _UnsolvedMeasuresWriter(_UnsolvedSolver):
    measures_revision = "7"

    def write_measures(self, request: object) -> None:
        raise AssertionError("the measures process writes once the measures are prepared")


class TestBuildPreparedMeasures:
    def test_the_measures_spill_into_their_own_directory_under_their_own_query_limit(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        """A quarter of the measures limit, which is not a quarter of the solve limit."""
        # Arrange
        monkeypatch.setattr(dependencies, "read_visible_memory_bytes", lambda: 32 * 1024**3)
        registry = self._build_measures_registry(monkeypatch, tmp_path)

        # Assert
        (solver_dependencies,) = registry.dependencies
        assert solver_dependencies.limits is not None
        assert (
            solver_dependencies.limits.spill_directory,
            solver_dependencies.limits.memory_limit_bytes,
            solver_dependencies.limits.solve_memory_limit_bytes,
        ) == (tmp_path, 512 * 1024**2, 2 * 1024**3)

    def _build_measures_registry(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> _MeasuresRegistry:
        registry = _MeasuresRegistry()
        monkeypatch.setattr(solve_process, "SolverRegistry", registry)
        monkeypatch.setattr(solve_process, "load_solve_runtime", lambda framework: None)
        monkeypatch.setattr(solve_process, "set_low_process_priority", lambda: None)
        monkeypatch.setattr(
            solve_process, "configure_forwarded_logging", lambda config, write_log_record: None
        )
        monkeypatch.setattr(solve_process, "discover_frameworks", lambda: None)
        solve_process.build_prepared_measures(
            _storage(tmp_path), _build_measures_request(), tmp_path, _DiscardedLog()
        )
        return registry


class _Stop(Exception):
    pass


class _DiscardedLog:
    def write(self, lines: Sequence[LogLine]) -> None:
        pass

    def write_log_record(self, record: logging.LogRecord) -> None:
        pass


def test_a_registry_read_in_the_solve_process_opens_no_log_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    log_file = {"path": str(tmp_path / "conductor.log")}
    monkeypatch.setenv(ENV_VAR, json.dumps({"logging": {"file": log_file}}))
    applied: list[LoggingConfig] = []

    def build_from_the_registry(
        storage: StorageConfig, request: SolveRequestRecord, directory: Path, log: SolverLog
    ) -> PreparedSolve:
        # What Framework.get calls in a process whose discovery is switched on.
        dependencies._discover_on_first_lookup()
        raise _Stop

    monkeypatch.setattr(dependencies, "configure_logging", applied.append)
    monkeypatch.setattr(solve_process, "_build_from_the_registry", build_from_the_registry)

    # Act
    with pytest.raises(_Stop):
        solve_process.build_prepared_solve(
            _storage(tmp_path), _request(), tmp_path, _DiscardedLog()
        )

    # Assert
    assert (applied, (tmp_path / "conductor.log").exists()) == ([], False)


def _solve_in_a_solve_process(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    records: Sequence[tuple[str, int, str]],
    lowered_to_info: Sequence[str] = (),
    log_context: Mapping[str, str] | None = None,
    first: Callable[[], object] | None = None,
) -> str:
    """Solves through the conductor's own preparation under the default config, with the
    parent's logging configured as the API configures it, and answers the parent's file.

    The parent solves inside a request of its own, which the solve process does not hold."""
    storage = _storage(tmp_path)
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": storage.root_path}}))
    log_config = dependencies.build_logging_config()
    configure_logging(log_config)
    build = functools.partial(
        stand_ins.build_a_solve_that_logs,
        functools.partial(solve_process.build_prepared_solve, storage),
        lowered_to_info,
        records,
        first=first,
    )
    settings = SolveProcessSettings(
        build, tmp_path / "work", stand_ins.ROOMY_MEMORY_LIMIT_BYTES, _POLL_SECONDS
    )
    store = InMemoryObjectStore()
    request = SolveRequest(
        "run-1",
        {},
        _build_handover(store, "input"),
        _build_handover(store, "output"),
        log_context=log_context or {},
        method="optimize",
    )
    with set_log_context(request="the-parents-request"):
        LocalProcessSolver(_UnsolvedSolver(), settings).solve(request)
    assert log_config.file is not None
    assert log_config.file.path is not None
    return Path(log_config.file.path).read_text(encoding="utf-8")


def _build_handover(store: ObjectStore, name: str) -> NetworkHandover:
    return NetworkHandover(
        store,
        topology=ObjectKey(f"{name}/topology.json"),
        series=ObjectKey(f"{name}/series.parquet"),
    )


@pytest.mark.slow
def test_a_solve_process_puts_only_a_pypsa_warning_in_the_parents_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    text = _solve_in_a_solve_process(
        monkeypatch,
        tmp_path,
        [("pypsa", logging.INFO, "pypsa detail"), ("pypsa", logging.WARNING, "pypsa warning")],
        lowered_to_info=["pypsa"],
    )

    assert ("WARNING pypsa pypsa warning" in text, "pypsa detail" in text) == (True, False)


@pytest.mark.slow
def test_a_solve_process_under_the_default_config_puts_an_info_line_in_the_parents_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    text = _solve_in_a_solve_process(
        monkeypatch, tmp_path, [("tz_ps_solver_pypsa.solve", logging.INFO, "solve finished")]
    )

    assert "INFO tz_ps_solver_pypsa.solve solve finished" in text


@pytest.mark.slow
def test_a_record_from_a_solve_process_names_the_attempts_run_and_job_in_the_parents_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    text = _solve_in_a_solve_process(
        monkeypatch,
        tmp_path,
        [("tz_ps_solver_pypsa.solve", logging.INFO, "solve finished")],
        log_context={"run": "run-1", "job": "job-1"},
    )

    assert "INFO tz_ps_solver_pypsa.solve [run=run-1 job=job-1] solve finished" in text


@pytest.mark.slow
def test_a_solve_process_that_builds_a_network_puts_only_an_unrouted_warning_in_the_parents_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    text = _solve_in_a_solve_process(
        monkeypatch,
        tmp_path,
        [
            ("tz_test_unrouted", logging.INFO, "unrouted detail"),
            ("tz_test_unrouted", logging.WARNING, "unrouted warning"),
        ],
        first=pypsa.Network,
    )

    assert ("WARNING tz_test_unrouted unrouted warning" in text, "unrouted detail" in text) == (
        True,
        False,
    )


def _list_entry_point_names(group: str) -> list[str]:
    return sorted(entry_point.name for entry_point in importlib.metadata.entry_points(group=group))


def test_every_solver_declares_its_solve_runtime() -> None:
    assert _list_entry_point_names(SOLVE_RUNTIME_ENTRY_POINT_GROUP) == _list_entry_point_names(
        SOLVER_ENTRY_POINT_GROUP
    )


_LOAD_THE_SOLVE_RUNTIME = """
import sys
from tz_ps_ports import SolverDependencies
from tz_ps_runner import SolverRegistry
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_conductor import solve_process
framework, library = sys.argv[1:]
solver = SolverRegistry(SolverDependencies(InMemoryObjectStore())).get_solver(framework)
before = library in sys.modules
solve_process.load_solve_runtime(solver.framework)
print(before, library in sys.modules)
"""


@pytest.mark.parametrize(
    ("framework", "library"),
    [("pypsa", "pypsa"), pytest.param("calliope", "calliope", marks=pytest.mark.calliope)],
)
def test_loading_the_solve_runtime_imports_what_creating_the_solver_does_not(
    framework: str, library: str
) -> None:
    # In a process of its own, because this one has imported both already.
    completed = subprocess.run(
        [sys.executable, "-c", _LOAD_THE_SOLVE_RUNTIME, framework, library],
        capture_output=True,
        text=True,
        check=True,
        timeout=TIMEOUT_SECONDS,
    )

    # HiGHS writes its banner to stdout when a solver is created, ahead of the script's line.
    assert completed.stdout.splitlines()[-1] == "False True"


def _run_the_pypsa_solve_runtime_with(
    tmp_path: Path, gurobipy: str
) -> subprocess.CompletedProcess[str]:
    package = tmp_path / "gurobipy"
    package.mkdir()
    (package / "__init__.py").write_text(gurobipy, encoding="utf-8")
    return subprocess.run(
        [sys.executable, "-c", _LOAD_THE_SOLVE_RUNTIME, "pypsa", "gurobipy"],
        capture_output=True,
        text=True,
        check=False,
        timeout=TIMEOUT_SECONDS,
        env={**os.environ, "PYTHONPATH": str(tmp_path)},
    )


def test_loading_the_pypsa_solve_runtime_imports_gurobipy_that_creating_the_solver_does_not(
    tmp_path: Path,
) -> None:
    # Act
    completed = _run_the_pypsa_solve_runtime_with(tmp_path, "")

    # Assert
    assert (completed.returncode, completed.stdout.splitlines()[-1]) == (0, "False True")


def test_a_gurobipy_that_cannot_be_imported_does_not_stop_the_pypsa_solve_runtime_loading(
    tmp_path: Path,
) -> None:
    # Act
    completed = _run_the_pypsa_solve_runtime_with(
        tmp_path, 'raise ImportError("built for another Python")'
    )

    # Assert
    assert (completed.returncode, completed.stdout.splitlines()[-1]) == (0, "False False")


@pytest.mark.skipif(not hasattr(os, "setpriority"), reason="this platform has no setpriority")
class TestTheMeasuresProcessPriority:
    def test_it_takes_the_lowest_priority_on_linux(self, monkeypatch: pytest.MonkeyPatch) -> None:
        # Arrange
        asked: list[tuple[int, int, int]] = []
        monkeypatch.setattr(sys, "platform", "linux")
        monkeypatch.setattr(os, "setpriority", lambda *given: asked.append(tuple(given)))

        # Act
        solve_process.set_low_process_priority()

        # Assert
        assert asked == [(os.PRIO_PROCESS, 0, MEASURES_NICENESS)]

    def test_it_leaves_another_platform_alone(self, monkeypatch: pytest.MonkeyPatch) -> None:
        # Arrange
        asked: list[tuple[int, int, int]] = []
        monkeypatch.setattr(sys, "platform", "darwin")
        monkeypatch.setattr(os, "setpriority", lambda *given: asked.append(tuple(given)))

        # Act
        solve_process.set_low_process_priority()

        # Assert
        assert asked == []
