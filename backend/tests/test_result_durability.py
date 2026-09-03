"""What a restarted process can still answer about a run that finished before it.

Every store and warehouse here is rebuilt from the same storage root, which is all a
restart is; nothing is carried over in memory.
"""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path

import pytest
from tz_ps_datawarehouse import RunStore, StorageConfig
from tz_ps_datawarehouse.adapters.outbound.duckdb_result_warehouse import DuckDbResultWarehouse
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_models import (
    OBJECTIVE,
    ComponentKey,
    JobStatus,
    NetworkModel,
    NetworkRef,
    Outcome,
    Parameter,
    RecordResult,
    RunAttribute,
    RunResult,
    VersionId,
)
from tz_ps_runner import LocalSolveWorker, Runner, SolverRegistry

_FRAMEWORK = "faux"
_GAS = ComponentKey(name="gas", component_type="Generator")
_BASELINE = NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))


class _Solver:
    framework = _FRAMEWORK

    def is_provisioned(self) -> bool:
        return True

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> RunResult:
        return RunResult(
            framework_name=_FRAMEWORK,
            timesteps=("now", "later"),
            attributes=(RunAttribute(name=OBJECTIVE, value=1500.0),),
            result_parameters={_GAS: (Parameter(attribute="p", values=(30.0, 20.0)),)},
        )


class _InlineExecutor:
    """Solves on the caller's thread, so the run is finished by the time solve returns."""

    def __init__(self) -> None:
        self._worker: LocalSolveWorker | None = None

    def bind(self, worker: LocalSolveWorker) -> None:
        # After construction, because a Runner builds its worker and needs the executor to.
        self._worker = worker

    def solve(self, job_id: str, model: NetworkModel, params: Mapping[str, object]) -> None:
        assert self._worker is not None, "no worker bound"
        self._worker.run(job_id, model, params)


def _runner(root: Path) -> Runner:
    """A fresh runner over the storage root, which is what a restarted process builds."""
    return _runner_storing_in(SqliteRunStore(StorageConfig(root_path=str(root)).jobs_url()), root)


def _runner_storing_in(run_store: RunStore, root: Path) -> Runner:
    solvers = SolverRegistry()
    solvers.register(_Solver())
    executor = _InlineExecutor()
    runner = Runner(
        run_store=run_store,
        result_warehouse=DuckDbResultWarehouse(StorageConfig(root_path=str(root)).results_path()),
        solvers=solvers,
        executor=executor,
    )
    executor.bind(runner.worker)
    return runner


class _RefusingTheFirstCompletion(SqliteRunStore):
    """Stands in for the database being unreachable at the moment the outcome is
    written, which is the one window between the results and the record."""

    def __init__(self, url: str) -> None:
        super().__init__(url)
        self._has_refused = False

    def record_outcome(
        self, job_id: str, outcome: Outcome, *, output_version_id: VersionId | None = None
    ) -> RecordResult:
        if not self._has_refused:
            self._has_refused = True
            raise OSError("the database was unreachable")
        return super().record_outcome(job_id, outcome, output_version_id=output_version_id)


@pytest.fixture
def solved(tmp_path: Path) -> Path:
    run_id = _runner(tmp_path).solve(
        NetworkModel(name="baseline", framework_name=_FRAMEWORK), {}, network=_BASELINE
    )
    assert _runner(tmp_path).status(run_id) is JobStatus.SUCCEEDED
    return tmp_path


def test_a_run_that_succeeded_before_a_restart_still_answers_for_its_objective(
    solved: Path,
) -> None:
    restarted = _runner(solved)
    run_id = restarted.list_runs()[0].run.run_id

    assert restarted.results.attribute(run_id, OBJECTIVE) == 1500.0


def test_a_run_that_succeeded_before_a_restart_still_answers_for_its_parameters(
    solved: Path,
) -> None:
    restarted = _runner(solved)
    run_id = restarted.list_runs()[0].run.run_id

    assert restarted.results.get(run_id).result_parameters[_GAS][0].values == (30.0, 20.0)


def test_the_network_a_run_solved_survives_a_restart(solved: Path) -> None:
    assert _runner(solved).list_runs(_BASELINE)[0].run.network == _BASELINE


def test_a_run_is_finished_only_once_its_results_are_readable(solved: Path) -> None:
    restarted = _runner(solved)
    run = restarted.list_runs()[0].run

    assert run.finished_at is not None
    assert restarted.results.exists(run.run_id)


def test_a_completion_that_never_recorded_is_repaired_by_a_redelivery(tmp_path: Path) -> None:
    """The results are published before the outcome, so a redelivery has only the
    record left to write, and it must write it rather than read as a duplicate."""
    store = _RefusingTheFirstCompletion(StorageConfig(root_path=str(tmp_path)).jobs_url())
    runner = _runner_storing_in(store, tmp_path)
    run_id = runner.solve(
        NetworkModel(name="baseline", framework_name=_FRAMEWORK), {}, network=_BASELINE
    )
    assert runner.status(run_id) is JobStatus.RUNNING

    runner.update_job_status(runner.latest_attempt(run_id).job_id, Outcome.success())

    restarted = _runner(tmp_path)
    assert restarted.status(run_id) is JobStatus.SUCCEEDED
    assert restarted.get_run(run_id).finished_at is not None
    assert restarted.results.exists(run_id)


def test_a_further_attempt_does_not_hide_the_results_the_run_holds(solved: Path) -> None:
    """Results key to the run, so a run that finished still answers with them once a
    later attempt is its most recent."""
    restarted = _runner(solved)
    run_id = restarted.list_runs()[0].run.run_id
    restarted.runs.create_job(run_id)

    assert restarted.result(run_id).result_parameters[_GAS][0].values == (30.0, 20.0)


def test_one_entry_per_solve_however_many_attempts_it_took(solved: Path) -> None:
    """A retry is a second job against the same run, not a second run."""
    restarted = _runner(solved)
    run_id = restarted.list_runs()[0].run.run_id
    restarted.runs.create_job(run_id)

    assert [each.run.run_id for each in restarted.list_runs(_BASELINE)] == [run_id]
    assert len(restarted.runs.list_jobs(run_id)) == 2
