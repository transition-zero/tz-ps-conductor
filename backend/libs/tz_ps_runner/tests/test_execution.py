"""run_solve: resolve a framework's solver, compute, and record the outcome."""

from __future__ import annotations

from collections.abc import Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_runner import (
    FailureReason,
    Outcome,
    SolveFailure,
    job_store,
    result_store,
    run_solve,
    solver_registry,
)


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


def _run(behaviour: str) -> Outcome:
    solver_registry.register(_Solver(behaviour))
    job_id = job_store().create()
    run_solve(job_id, NetworkModel(name="n", framework="faux"), {})
    job = job_store().get(job_id)
    assert job is not None
    assert job.outcome is not None
    return job.outcome


def test_success_stores_results_and_succeeds() -> None:
    outcome = _run("ok")
    assert outcome.is_success is True
    assert outcome.result_ref is not None
    assert result_store().get(outcome.result_ref) == {"solved": "n"}


def test_solve_failure_maps_its_reason() -> None:
    outcome = _run("infeasible")
    assert outcome.failure_reason is FailureReason.INFEASIBLE
    assert outcome.detail == "no feasible dispatch"


def test_unexpected_exception_is_recorded_as_solver_error() -> None:
    outcome = _run("boom")
    assert outcome.failure_reason is FailureReason.SOLVER_ERROR
    assert "RuntimeError" in (outcome.detail or "")


def test_unprovisioned_solver_fails_cleanly() -> None:
    assert _run("unprovisioned").failure_reason is FailureReason.SOLVER_NOT_PROVISIONED


def test_no_solver_for_framework_is_no_solver_found() -> None:
    job_id = job_store().create()
    run_solve(job_id, NetworkModel(name="n", framework="unregistered"), {})
    job = job_store().get(job_id)
    assert job is not None
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.NO_SOLVER_FOUND
