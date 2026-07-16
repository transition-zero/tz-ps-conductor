"""Runner.run_solve: resolve a framework's solver, compute, and record the outcome."""

from __future__ import annotations

from collections.abc import Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_runner import FailureReason, Outcome, Runner, SolveFailure


class _Solver:
    framework = "faux"

    def __init__(self, behaviour: str) -> None:
        self._behaviour = behaviour

    def is_provisioned(self) -> bool:
        return self._behaviour != "unprovisioned"

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> object:
        if self._behaviour == "infeasible":
            raise SolveFailure(FailureReason.INFEASIBLE, detail="no feasible dispatch")
        if self._behaviour == "boom":
            raise RuntimeError("solver crashed")
        return {"solved": model.name}


def _run(behaviour: str) -> tuple[Runner, Outcome]:
    r = Runner()
    r.solvers.register(_Solver(behaviour))
    job_id = r.jobs.create()
    r.run_solve(job_id, NetworkModel(name="n", framework="faux"), {})
    job = r.jobs.get(job_id)
    assert job is not None
    assert job.outcome is not None
    return r, job.outcome


def test_success_stores_results_and_succeeds() -> None:
    r, outcome = _run("ok")
    assert outcome.is_success is True
    assert outcome.result_ref is not None
    assert r.results.get(outcome.result_ref) == {"solved": "n"}


def test_solve_failure_maps_its_reason() -> None:
    _r, outcome = _run("infeasible")
    assert outcome.failure_reason is FailureReason.INFEASIBLE
    assert outcome.detail == "no feasible dispatch"


def test_unexpected_exception_is_recorded_as_solver_error() -> None:
    _r, outcome = _run("boom")
    assert outcome.failure_reason is FailureReason.SOLVER_ERROR
    assert "RuntimeError" in (outcome.detail or "")


def test_unprovisioned_solver_fails_cleanly() -> None:
    _r, outcome = _run("unprovisioned")
    assert outcome.failure_reason is FailureReason.SOLVER_NOT_PROVISIONED


def test_no_solver_for_framework_is_no_solver_found() -> None:
    r = Runner()
    job_id = r.jobs.create()
    r.run_solve(job_id, NetworkModel(name="n", framework="unregistered"), {})
    job = r.jobs.get(job_id)
    assert job is not None
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.NO_SOLVER_FOUND
