"""Drives build_runner() rather than the process-wide runner, so the durable DBOS
singleton never leaks into the rest of the suite.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from pathlib import Path

import pytest
import tz_ps_pypsa
from dbos import DBOS
from tz_ps_datawarehouse import RunRequest, StorageConfig
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_models import (
    ComponentKey,
    FailureReason,
    JobStatus,
    LogLine,
    LogSource,
    NetworkModel,
    NetworkRef,
    NewVersionTarget,
    RunResult,
    StoredVersionInput,
    VersionId,
)
from tz_ps_ports import SolveStoppedError
from tz_ps_runner import Runner
from tz_ps_runner.solves_in_this_process import validate_the_solves_are_not_stopping

from tests.support.solved_values import values_of
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    build_runner,
    clear_dependencies,
    get_runner,
    get_series_staging_space,
    get_warehouse,
    stop_runner,
)
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_LOG = "conductor.log"
_LOG_LINE = re.compile(r"\S+ \S+ (?P<level>[A-Z]+) (?P<name>\S+)(?: \[(?P<context>[^\]]*)\])? ")


@pytest.fixture
def durable_runner(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Runner]:
    _configure_storage(monkeypatch, tmp_path)

    yield build_runner()

    stop_runner()


@pytest.fixture
def logged_durable_runner(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Runner]:
    _configure_storage(monkeypatch, tmp_path, logging={"file": {"path": str(tmp_path / _LOG)}})

    yield build_runner()

    stop_runner()


def _configure_storage(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, **sections: dict[str, object]
) -> None:
    """Config is read once and cached, so point the env var then drop the cache."""
    monkeypatch.setenv(
        ENV_VAR,
        json.dumps(
            {
                "storage": {"root_path": str(tmp_path)},
                # The five- then fifteen-second default waits are far too long here.
                "durable": {"storage_backoff_seconds": 0.01, "storage_backoff_rate": 1.0},
                **sections,
            }
        ),
    )
    clear_dependencies()


@pytest.fixture
def dispatch_model() -> NetworkModel:
    """A bare model, not a ``Network``: the durable path is driven through the Runner
    rather than through Network's ambient one."""
    network = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name="example-1")
    network.add_component("Bus", "zone_1")
    network.add_component("Load", "load_1", bus="zone_1", p_set=500)
    network.add_component("Generator", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
    return NetworkModel.model_validate(network.model_dump())


@pytest.fixture()
def stored_dispatch(dispatch_model: NetworkModel) -> NetworkRef:
    """A run reads a stored version and writes another, so the results of a solve are
    only readable when the network it solved is in the warehouse."""
    warehouse = get_warehouse()
    projects = Project.build_factory(warehouse, get_series_staging_space())
    projects.create("acme")
    filed = dispatch_model.model_copy(deep=True)
    filed.project_name = "acme"
    version = warehouse.networks.add(filed, "create network")
    return NetworkRef(project="acme", name=filed.name, version_id=version.version_id)


def test_a_durable_solve_succeeds(
    durable_runner: Runner, dispatch_model: NetworkModel, stored_dispatch: NetworkRef
) -> None:
    run_id = durable_runner.solve(
        RunRequest(
            method="optimize",
            input=StoredVersionInput(network=stored_dispatch),
            target=NewVersionTarget(),
        )
    )

    wait_until(lambda: durable_runner.find_outcome(run_id) is not None)

    assert durable_runner.get_status(run_id) is JobStatus.SUCCEEDED, durable_runner.find_outcome(
        run_id
    )
    result = durable_runner.get_result(run_id)
    assert isinstance(result, RunResult)
    dispatch = result.result_parameters[ComponentKey(name="gen_1", component_type="Generator")]
    assert values_of(dispatch, "p") == pytest.approx([500.0])


def test_the_run_record_outlives_the_runner(
    durable_runner: Runner, stored_dispatch: NetworkRef, tmp_path: Path
) -> None:
    run_id = durable_runner.solve(
        RunRequest(
            method="optimize",
            input=StoredVersionInput(network=stored_dispatch),
            target=NewVersionTarget(),
        )
    )
    wait_until(lambda: durable_runner.find_outcome(run_id) is not None)

    # A store opened fresh against the same file is what a restarted process sees.
    reopened = SqliteRunStore(StorageConfig(root_path=str(tmp_path)).jobs_url)

    assert reopened.get(run_id).finished_at is not None


@pytest.fixture
def stored_time_resolved(dispatch_model: NetworkModel) -> NetworkRef:
    warehouse = get_warehouse()
    Project.build_factory(warehouse, get_series_staging_space()).create("acme")
    filed = dispatch_model.model_copy(deep=True)
    filed.project_name = "acme"
    filed.timesteps = ("2024-01-01", "2024-01-02", "2024-01-03")
    load = filed.find_component(ComponentKey(name="load_1", component_type="Load"))
    assert load is not None
    load.p_set = (100.0, 200.0, 150.0)
    version = warehouse.networks.add(filed, "create network")
    return NetworkRef(project="acme", name=filed.name, version_id=version.version_id)


def test_a_time_resolved_solve_reads_back_one_value_per_snapshot(
    durable_runner: Runner, stored_time_resolved: NetworkRef
) -> None:
    run_id = durable_runner.solve(
        RunRequest(
            method="optimize",
            input=StoredVersionInput(network=stored_time_resolved),
            target=NewVersionTarget(),
        )
    )

    wait_until(lambda: durable_runner.find_outcome(run_id) is not None)

    assert durable_runner.get_status(run_id) is JobStatus.SUCCEEDED, durable_runner.find_outcome(
        run_id
    )
    result = durable_runner.get_result(run_id)
    dispatch = result.result_parameters[ComponentKey(name="gen_1", component_type="Generator")]
    assert values_of(dispatch, "p") == pytest.approx([100.0, 200.0, 150.0])
    assert result.timesteps == ("2024-01-01", "2024-01-02", "2024-01-03")


def test_the_solve_ran_through_the_durable_executor(durable_runner: Runner) -> None:
    from tz_ps_durable_runner import DbosExecutor

    assert isinstance(durable_runner.executor, DbosExecutor)


def test_stop_runner_releases_the_durable_runtime(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _configure_storage(monkeypatch, tmp_path)
    get_runner()

    stop_runner()
    try:
        # DBOS may be constructed only once per process, so building a second runner
        # only works if the first one's runtime was genuinely destroyed.
        assert isinstance(get_runner(), Runner)
    finally:
        stop_runner()


def test_a_solve_stays_refused_after_the_stop_until_a_runner_starts_again(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    _configure_storage(monkeypatch, tmp_path)
    get_runner()

    # Act
    stop_runner()

    # Assert
    with pytest.raises(SolveStoppedError):
        validate_the_solves_are_not_stopping()
    get_runner()
    try:
        validate_the_solves_are_not_stopping()
    finally:
        stop_runner()


def test_the_run_store_keeps_the_log_cap_the_durable_section_names(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.setenv(
        ENV_VAR,
        json.dumps(
            {
                "storage": {"root_path": str(tmp_path)},
                "durable": {"log_head_lines": 1, "log_tail_lines": 1},
            }
        ),
    )
    clear_dependencies()
    runner = build_runner()
    try:
        submission = runner.runs.submit(
            RunRequest(
                method="optimize",
                input=StoredVersionInput(
                    network=NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))
                ),
                target=NewVersionTarget(),
            )
        )
        lines = [
            LogLine(at=datetime.now(UTC), source=LogSource.SOLVER, text=text)
            for text in ("first", "second", "third", "last")
        ]

        # Act
        runner.runs.append_log(submission.job_id, 1, lines)

        # Assert
        log = runner.runs.read_log(submission.run_id, limit=10)
        texts = [line.text for line in log.lines]
        assert (texts[0], texts[-1], len(texts)) == ("first", "last", 3)
    finally:
        stop_runner()


class TestAFailedPublish:
    def _refusing_warehouse(self, runner: Runner) -> Callable[[], None]:
        real = runner.networks

        class _Refusing:
            def __getattr__(self, name: str) -> object:
                return getattr(real, name)

            def update(self, *args: object, **kwargs: object) -> object:
                raise OSError("no space left on device")

        runner.worker._networks = _Refusing()  # type: ignore[assignment]
        return lambda: setattr(runner.worker, "_networks", real)

    def _failed_run(self, runner: Runner, network: NetworkRef) -> str:
        stop_failing = self._refusing_warehouse(runner)
        run_id = runner.solve(
            RunRequest(
                method="optimize",
                input=StoredVersionInput(network=network),
                target=NewVersionTarget(),
            )
        )
        wait_until(lambda: runner.find_outcome(run_id) is not None)
        stop_failing()
        return run_id

    def test_the_run_reports_a_storage_failure(
        self, durable_runner: Runner, stored_dispatch: NetworkRef
    ) -> None:
        run_id = self._failed_run(durable_runner, stored_dispatch)

        outcome = durable_runner.find_outcome(run_id)
        assert outcome is not None
        assert outcome.failure_reason is FailureReason.STORAGE_ERROR

    def test_the_failure_is_logged_once_by_the_runner_naming_the_job(
        self, logged_durable_runner: Runner, stored_dispatch: NetworkRef, tmp_path: Path
    ) -> None:
        # Act
        run_id = self._failed_run(logged_durable_runner, stored_dispatch)
        # DBOS logs how a workflow ended before it counts the workflow as ended.
        DBOS.destroy(workflow_completion_timeout_sec=int(TIMEOUT_SECONDS))

        # Assert
        job_id = logged_durable_runner.get_latest_job(run_id).job_id
        lines = (tmp_path / _LOG).read_text(encoding="utf-8").splitlines()
        errors = [
            (match["name"], (match["context"] or "").split())
            for match in map(_LOG_LINE.match, lines)
            if match is not None and match["level"] == "ERROR"
        ]
        names = [name for name, _ in errors]
        assert names.count("tz_ps_durable_runner.runtime") == 1
        assert "dbos" not in names
        assert all(f"job={job_id}" in context for _, context in errors)

    def test_the_handover_is_deleted(
        self, durable_runner: Runner, stored_dispatch: NetworkRef, tmp_path: Path
    ) -> None:
        run_id = self._failed_run(durable_runner, stored_dispatch)

        job_id = durable_runner.get_latest_job(run_id).job_id
        handovers = StorageConfig(root_path=str(tmp_path)).object_store_path / "handover"
        wait_until(lambda: not (handovers / job_id).exists())
