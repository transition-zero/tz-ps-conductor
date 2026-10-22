from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime

from tz_ps_datawarehouse import NetworkWarehouse, ProjectWarehouse, RunRequest, RunStore
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_models import (
    JobAttempt,
    LogLine,
    LogSource,
    NetworkRef,
    NewVersionTarget,
    StoredVersionInput,
)
from tz_ps_ports import Executor, NetworkHandover, SolveRequest, SolveTask
from tz_ps_runner import HandoverSpace, Runner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover


def _line(text: str) -> LogLine:
    return LogLine(at=datetime.now(UTC), source=LogSource.SOLVER, text=text)


class _TalkingSolver:
    framework = "faux"

    def __init__(self, *texts: str) -> None:
        self._texts = texts

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        for text in self._texts:
            request.log.write([_line(text)])
        return write_solved_handover(request.output_handover)


def _solve(runner: Runner, run_id: str, network: NetworkRef, attempt: int = 1) -> str:
    job_id = runner.runs.get_latest_job(run_id).job_id
    runner.worker.solve(
        SolveTask(job_id, StoredVersionInput(network=network), NewVersionTarget(), {}, attempt)
    )
    return job_id


def _texts(run_store: RunStore, run_id: str) -> list[str]:
    return [line.text for line in run_store.read_log(run_id, limit=100).lines]


def test_a_solvers_lines_are_stored_against_its_attempt(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    # Arrange
    runner.solvers.add_solver(_TalkingSolver("Running HiGHS", "Model status : Optimal"))

    # Act
    job_id = _solve(runner, run_id, stored_network, attempt=2)

    # Assert
    log = runner.runs.read_log(run_id, limit=100)
    assert log.attempt == JobAttempt(job_id, 2)
    assert [line.text for line in log.lines] == ["Running HiGHS", "Model status : Optimal"]


def test_a_recovered_attempt_drops_the_lines_its_first_run_wrote(
    runner: Runner, run_id: str, stored_network: NetworkRef
) -> None:
    # Arrange
    job_id = runner.runs.get_latest_job(run_id).job_id
    runner.runs.append_log(job_id, 1, [_line("stale")])
    runner.solvers.add_solver(_TalkingSolver("fresh"))

    # Act
    _solve(runner, run_id, stored_network)

    # Assert
    texts = _texts(runner.runs, run_id)
    assert "stale" not in texts
    assert texts[-1] == "fresh"


class _LogRefusingRunStore(SqliteRunStore):
    def append_log(self, job_id: str, attempt: int, lines: Sequence[LogLine]) -> None:
        raise RuntimeError("log table locked")


def test_a_log_that_cannot_be_stored_does_not_fail_the_solve(
    database_url: str,
    networks: NetworkWarehouse,
    projects: ProjectWarehouse,
    stored_network: NetworkRef,
    runner_executor: Executor,
) -> None:
    # Arrange
    run_store = _LogRefusingRunStore(database_url)
    runner = Runner(
        run_store=run_store,
        networks=networks,
        projects=projects,
        executor=runner_executor,
        handover=HandoverSpace(InMemoryObjectStore()),
    )
    runner.solvers.add_solver(_TalkingSolver("Running HiGHS"))
    run_id = run_store.submit(
        RunRequest(input=StoredVersionInput(network=stored_network), target=NewVersionTarget())
    ).run_id
    job_id = run_store.get_latest_job(run_id).job_id

    # Act
    attempt = runner.worker.solve(
        SolveTask(job_id, StoredVersionInput(network=stored_network), NewVersionTarget(), {}, 1)
    )

    # Assert
    assert attempt.outcome.is_success is True
