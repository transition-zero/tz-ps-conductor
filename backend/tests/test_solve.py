"""Phase 4 (revised): Network.solve() wired to the runner seam.

solve() is fire-and-forget: it resolves the solver for the network's framework
(or takes an injected one), creates a job in the ambient store, submits, and
returns a JobHandle. The solver reports completion out-of-band through the
ambient update_job_status handler — nothing about completion is threaded through
solve(). The result is read back through the handle by id. These tests drive the
wiring with injected fakes; the real PyPSA path is exercised in test_solve_e2e.py.
"""

from __future__ import annotations

from collections.abc import Mapping

import pytest
import tz_ps_pypsa
from tz_ps_dw_models import NetworkModel
from tz_ps_runner import (
    FailureReason,
    JobId,
    JobStatus,
    Outcome,
    Solver,
    result_store,
    update_job_status,
)

from tz_ps_composer.network import Network


class FakeSolver(Solver):
    """A solver whose behaviour the test dictates via ``mode``."""

    def __init__(self) -> None:
        self.submitted: list[JobId] = []
        self.mode = "succeed"  # "succeed" | "fail" | "raise"

    def is_provisioned(self) -> bool:
        return True

    def submit(
        self,
        job_id: JobId,
        model: NetworkModel,
        params: Mapping[str, object],
    ) -> None:
        # Record the id before anything can raise, so a dispatch-failure test can
        # still find the job in the store.
        self.submitted.append(job_id)
        if self.mode == "raise":
            raise RuntimeError("broker unavailable")
        if self.mode == "fail":
            update_job_status(job_id, Outcome.failure(FailureReason.INFEASIBLE))
            return
        ref = result_store().put({"objective": 1.23, "network": model.name})
        update_job_status(job_id, Outcome.success(ref))


def _network() -> Network:
    return Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)


def test_solve_on_unregistered_framework_raises() -> None:
    n = Network(name="n", framework="osemosys")

    with pytest.raises(ValueError, match="not registered"):
        n.solve()


def test_solve_returns_a_handle_and_submits_the_job() -> None:
    solver = FakeSolver()

    handle = _network().solve(solver=solver)

    assert solver.submitted == [handle.job_id]
    assert handle.status() is JobStatus.SUCCEEDED


def test_successful_solve_reads_back_results_by_id() -> None:
    handle = _network().solve(solver=FakeSolver())

    assert handle.status() is JobStatus.SUCCEEDED
    assert handle.result() == {"objective": 1.23, "network": "n"}


def test_job_failure_is_a_failed_handle_not_an_exception() -> None:
    solver = FakeSolver()
    solver.mode = "fail"

    handle = _network().solve(solver=solver)

    assert handle.status() is JobStatus.FAILED
    with pytest.raises(ValueError):
        handle.result()


def test_dispatch_failure_records_a_failed_job() -> None:
    # A solver that cannot even accept the work (e.g. broker down) does not leave
    # the job dangling as SUBMITTED: solve() records a DISPATCH_ERROR outcome and
    # returns the handle rather than propagating the error.
    solver = FakeSolver()
    solver.mode = "raise"

    handle = _network().solve(solver=solver)

    assert handle.status() is JobStatus.FAILED
    outcome = handle.outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.DISPATCH_ERROR


def test_solve_does_not_mutate_the_network() -> None:
    n = _network()
    before = n.model_dump()

    n.solve(solver=FakeSolver())

    assert n.model_dump() == before
