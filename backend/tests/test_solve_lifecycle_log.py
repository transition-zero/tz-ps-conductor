"""Drives build_runner() rather than the process-wide runner, as test_durable_solve does,
and reads the log file the default config writes under the storage root."""

from __future__ import annotations

import json
import re
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import RunRequest
from tz_ps_models import JobStatus, NetworkModel, NetworkRef, NewVersionTarget, StoredVersionInput
from tz_ps_runner import Runner

from tz_ps_composer.dependencies import (
    ENV_VAR,
    build_logging_config,
    build_runner,
    clear_dependencies,
    get_series_staging_space,
    get_warehouse,
    stop_runner,
)
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project

_SOLVE_TIMEOUT_SECONDS = 60.0
_CALLIOPE_FIXTURE = (
    Path(__file__).resolve().parent / "fixtures" / "calliope" / "transmission_only_outputs.nc"
)
_RUN_STORE = "tz_ps_datawarehouse.adapters.outbound.sqlite.run_store"
_GIT_NETWORKS = (
    "tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse"
)


@pytest.fixture
def lifecycle_runner(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Runner]:
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": str(tmp_path)}}))
    clear_dependencies()

    yield build_runner()

    stop_runner()


def _store_pypsa_network(load: float) -> NetworkRef:
    network = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name="example-1")
    network.add_component("Bus", "zone_1")
    network.add_component("Load", "load_1", bus="zone_1", p_set=load)
    network.add_component("Generator", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
    model = NetworkModel.model_validate(network.model_dump())
    model.project_name = "acme"
    warehouse = get_warehouse()
    Project.build_factory(warehouse, get_series_staging_space()).create("acme")
    version = warehouse.networks.add(model, "create network")
    return NetworkRef(project="acme", name=model.name, version_id=version.version_id)


def _store_calliope_network() -> NetworkRef:
    project = Project.build_factory(get_warehouse(), get_series_staging_space()).create("acme")
    network = Network.load_network_file("calliope", _CALLIOPE_FIXTURE)
    network.name = "example-1"
    version = project.save_network(network, title="import")
    return NetworkRef(project="acme", name="example-1", version_id=version.version_id)


def _solve_to_its_outcome(runner: Runner, network: NetworkRef) -> tuple[str, str]:
    run_id = runner.solve(
        RunRequest(input=StoredVersionInput(network=network), target=NewVersionTarget())
    )
    deadline = time.monotonic() + _SOLVE_TIMEOUT_SECONDS
    while runner.find_outcome(run_id) is None:
        assert time.monotonic() < deadline, "the solve did not finish in time"
        time.sleep(0.01)
    job_id = runner.get_latest_job(run_id).job_id
    # The store logs a job's finish after it commits the outcome, so the outcome can be
    # readable before that line is in the file.
    while not any(f"job '{job_id}' finished " in line for line in _read_log_lines()):
        assert time.monotonic() < deadline, "the job's finish was not logged in time"
        time.sleep(0.01)
    return run_id, job_id


def _read_log_lines() -> list[str]:
    log_file = build_logging_config().file
    assert log_file is not None
    assert log_file.path is not None
    return Path(log_file.path).read_text(encoding="utf-8").splitlines()


def _build_expected_line(level: str, logger: str, run_id: str, job_id: str, message: str) -> str:
    return rf"{level} {re.escape(logger)} \[run={run_id} job={job_id}\] {message}"


def _assert_in_order(lines: list[str], expected: list[str]) -> None:
    """Each pattern matches a line after the line the one before it matched."""
    position = 0
    for pattern in expected:
        found = next(
            (
                index
                for index in range(position, len(lines))
                if re.search(pattern, lines[index]) is not None
            ),
            None,
        )
        assert found is not None, (pattern, lines[position:])
        position = found + 1


def _build_successful_lifecycle(
    run_id: str, job_id: str, framework: str, solver_logger: str
) -> list[str]:
    def expect(level: str, logger: str, message: str) -> str:
        return _build_expected_line(level, logger, run_id, job_id, message)

    return [
        expect(
            "INFO",
            _RUN_STORE,
            rf"submitted run '{run_id}' as job '{job_id}' for network 'example-1' "
            r"\(project 'acme'\) at version \S+$",
        ),
        expect(
            "INFO", "tz_ps_runner.worker", rf"job '{job_id}' attempt 1 started on '{framework}'$"
        ),
        expect(
            "INFO",
            solver_logger,
            rf"run '{run_id}' solved: objective \S+ in [0-9.]+ seconds$",
        ),
        expect("INFO", _GIT_NETWORKS, rf"run {run_id} authored version \d+ of network 'example-1'"),
        expect("INFO", _RUN_STORE, rf"job '{job_id}' finished succeeded$"),
    ]


@pytest.mark.slow
def test_a_pypsa_solve_logs_each_state_change_of_its_run_in_order(
    lifecycle_runner: Runner,
) -> None:
    # Arrange
    network = _store_pypsa_network(load=500)

    # Act
    run_id, job_id = _solve_to_its_outcome(lifecycle_runner, network)

    # Assert
    _assert_in_order(
        _read_log_lines(),
        _build_successful_lifecycle(run_id, job_id, "pypsa", "tz_ps_solver_pypsa.solve"),
    )


@pytest.mark.slow
def test_a_calliope_solve_logs_each_state_change_of_its_run_in_order(
    lifecycle_runner: Runner,
) -> None:
    # Arrange
    network = _store_calliope_network()

    # Act
    run_id, job_id = _solve_to_its_outcome(lifecycle_runner, network)

    # Assert
    _assert_in_order(
        _read_log_lines(),
        _build_successful_lifecycle(run_id, job_id, "calliope", "tz_ps_solver_calliope.solve"),
    )


@pytest.mark.slow
def test_an_infeasible_solve_logs_its_failure_and_no_solve_finished_line(
    lifecycle_runner: Runner,
) -> None:
    # Arrange
    network = _store_pypsa_network(load=5000)

    # Act
    run_id, job_id = _solve_to_its_outcome(lifecycle_runner, network)

    # Assert
    assert lifecycle_runner.get_status(run_id) is JobStatus.FAILED
    lines = _read_log_lines()

    def expect(level: str, logger: str, message: str) -> str:
        return _build_expected_line(level, logger, run_id, job_id, message)

    _assert_in_order(
        lines,
        [
            expect("INFO", _RUN_STORE, rf"submitted run '{run_id}' as job '{job_id}'"),
            expect("INFO", "tz_ps_runner.worker", rf"job '{job_id}' attempt 1 started on 'pypsa'$"),
            expect("INFO", "tz_ps_runner.worker", rf"job '{job_id}' failed: infeasible: "),
            expect("INFO", _RUN_STORE, rf"job '{job_id}' finished failed$"),
        ],
    )
    assert [line for line in lines if " solved: objective " in line] == []


@pytest.mark.slow
def test_a_runs_attempt_start_is_one_info_line(lifecycle_runner: Runner) -> None:
    # Arrange
    network = _store_pypsa_network(load=500)

    # Act
    run_id, job_id = _solve_to_its_outcome(lifecycle_runner, network)

    # Assert
    started = [
        line
        for line in _read_log_lines()
        if f"run={run_id}" in line and (" is running" in line or " started on " in line)
    ]
    assert [" started on " in line for line in started] == [True], started
