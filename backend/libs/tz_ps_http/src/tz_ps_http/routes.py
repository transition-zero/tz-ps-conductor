from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Header, Response, status
from tz_ps_models import Job, JobId, JobStatus, Outcome, SolveResult
from tz_ps_runner import Runner

from tz_ps_composer import ComposerWarehouse, Project, get_runner, get_warehouse
from tz_ps_http.schemas import Run, RunNetwork, RunResults, RunStatus


def runner_dependency() -> Runner:
    return get_runner()


def warehouse_dependency() -> ComposerWarehouse:
    return get_warehouse()


RunnerDep = Annotated[Runner, Depends(runner_dependency)]
WarehouseDep = Annotated[ComposerWarehouse, Depends(warehouse_dependency)]

# A header, not the RunCreate body slot: that is the REST convention (Stripe, Square,
# draft-ietf-httpapi-idempotency-key-header), while a body token is the AWS RPC style.
# min_length rejects a blank value rather than reading it as absent, which would leave a
# client believing its retries are deduplicated when they are not.
IdempotencyKey = Annotated[str | None, Header(min_length=1)]

router = APIRouter()


@router.post(
    "/projects/{project}/networks/{name}/runs",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=Run,
    description="Submit a run for the stored network's latest version.",
)
def create_run(
    project: str,
    name: str,
    response: Response,
    runner: RunnerDep,
    warehouse: WarehouseDep,
    idempotency_key: IdempotencyKey = None,
) -> Run:
    network = Project.using(warehouse).get(project).load_network(name)
    job = network.solve(runner=runner, idempotency_key=idempotency_key)
    response.headers["Location"] = f"/runs/{job.job_id}"
    return _to_run(runner.get_job(job.job_id))


@router.get("/runs", response_model=list[Run])
def list_runs(runner: RunnerDep) -> list[Run]:
    return [_to_run(job) for job in runner.list_jobs()]


@router.get("/runs/{run_id}", response_model=Run)
def get_run(run_id: str, runner: RunnerDep) -> Run:
    return _to_run(runner.get_job(JobId(run_id)))


@router.get("/runs/{run_id}/results", response_model=RunResults)
def get_run_results(run_id: str, runner: RunnerDep) -> RunResults:
    result = runner.result(JobId(run_id))
    return RunResults(run_id=run_id, objective=_objective_of(result))


_RUN_STATUS_BY_JOB_STATUS = {
    JobStatus.SUBMITTED: RunStatus.QUEUED,
    JobStatus.RUNNING: RunStatus.RUNNING,
    JobStatus.SUCCEEDED: RunStatus.SUCCEEDED,
    JobStatus.FAILED: RunStatus.FAILED,
}


def _to_run(job: Job) -> Run:
    return Run(
        id=job.job_id,
        status=_RUN_STATUS_BY_JOB_STATUS[job.status],
        error=_error_of(job),
        network=_network_of(job),
    )


def _network_of(job: Job) -> RunNetwork | None:
    return None if job.network is None else RunNetwork.of(job.network)


def _error_of(job: Job) -> str | None:
    outcome = job.outcome
    if outcome is None or outcome.is_success:
        return None
    return outcome.detail or _reason_of(outcome)


def _reason_of(outcome: Outcome) -> str:
    # A Solver may raise SolveFailure without a detail, so a failed run would
    # otherwise report no error at all.
    return "unknown error" if outcome.failure_reason is None else outcome.failure_reason.value


def _objective_of(result: object) -> float | None:
    return result.objective if isinstance(result, SolveResult) else None
