"""What a restarted process can still answer about a run that finished before it.

Every store and warehouse here is rebuilt from the same storage root, which is all a
restart is; nothing is carried over in memory.
"""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path

import pytest
from tz_ps_datawarehouse import ResultParameterQuery, StorageConfig
from tz_ps_datawarehouse.adapters.outbound.duckdb_result_warehouse import DuckDbResultWarehouse
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_models import (
    OBJECTIVE,
    ComponentKey,
    JobId,
    JobStatus,
    NetworkModel,
    NetworkRef,
    Parameter,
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

    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        assert self._worker is not None, "no worker bound"
        self._worker.run(job_id, model, params)


def _runner(root: Path) -> Runner:
    """A fresh runner over the storage root, which is what a restarted process builds."""
    storage = StorageConfig(root_path=str(root))
    solvers = SolverRegistry()
    solvers.register(_Solver())
    executor = _InlineExecutor()
    runner = Runner(
        run_store=SqliteRunStore(storage.jobs_url()),
        job_store=SqliteJobStore(storage.jobs_url()),
        result_warehouse=DuckDbResultWarehouse(storage.results_path()),
        solvers=solvers,
        executor=executor,
    )
    executor.bind(runner.worker)
    return runner


@pytest.fixture
def solved(tmp_path: Path) -> Path:
    job_id = _runner(tmp_path).solve(
        NetworkModel(name="baseline", framework_name=_FRAMEWORK), {}, network=_BASELINE
    )
    assert _runner(tmp_path).status(job_id) is JobStatus.SUCCEEDED
    return tmp_path


def test_a_run_that_succeeded_before_a_restart_still_answers_for_its_objective(
    solved: Path,
) -> None:
    restarted = _runner(solved)
    run_id = restarted.list_runs()[0].run_id

    assert restarted.results.attribute(run_id, OBJECTIVE) == 1500.0


def test_a_run_that_succeeded_before_a_restart_still_answers_for_its_parameters(
    solved: Path,
) -> None:
    restarted = _runner(solved)
    run_id = restarted.list_runs()[0].run_id

    query = ResultParameterQuery(run_id=run_id, attribute="p")
    assert restarted.results.result_parameters(query)[_GAS][0].values == (30.0, 20.0)


def test_the_network_a_run_solved_survives_a_restart(solved: Path) -> None:
    assert _runner(solved).list_runs(_BASELINE)[0].network == _BASELINE


def test_a_run_is_finished_only_once_its_results_are_readable(solved: Path) -> None:
    restarted = _runner(solved)
    run = restarted.list_runs()[0]

    assert run.finished_at is not None
    assert restarted.results.exists(run.run_id)


def test_one_entry_per_solve_however_many_attempts_it_took(solved: Path) -> None:
    """A retry is a second job against the same run, not a second run."""
    restarted = _runner(solved)
    run_id = restarted.list_runs()[0].run_id
    restarted.jobs.create(run_id)

    assert [each.run_id for each in restarted.list_runs(_BASELINE)] == [run_id]
    assert len(restarted.jobs.list(run_id)) == 2
