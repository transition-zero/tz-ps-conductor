"""Phase 4 (revised): Network.solve() wired to the runner seam.

solve() is fire-and-forget: it resolves the backend for the network's framework
(or takes an injected one), creates a job in the ambient store, submits, and
returns a JobHandle. The backend reports completion out-of-band through the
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
    JobId,
    JobStatus,
    Outcome,
    SolverBackend,
    result_store,
    update_job_status,
)

from tz_ps_composer.network import Network


class FakeBackend(SolverBackend):
    """A backend whose behaviour the test dictates via ``mode``."""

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
            update_job_status(job_id, Outcome.failure("infeasible"))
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
    backend = FakeBackend()

    handle = _network().solve(backend=backend)

    assert backend.submitted == [handle.job_id]
    assert handle.status() is JobStatus.SUCCEEDED


def test_successful_solve_reads_back_results_by_id() -> None:
    handle = _network().solve(backend=FakeBackend())

    assert handle.status() is JobStatus.SUCCEEDED
    assert handle.result() == {"objective": 1.23, "network": "n"}


def test_job_failure_is_a_failed_handle_not_an_exception() -> None:
    backend = FakeBackend()
    backend.mode = "fail"

    handle = _network().solve(backend=backend)

    assert handle.status() is JobStatus.FAILED
    with pytest.raises(ValueError):
        handle.result()


def test_dispatch_failure_raises_and_leaves_the_job_failed() -> None:
    # A backend that cannot even accept the work (e.g. broker down) is distinct
    # from a job that ran and failed: the submit call raises, and the job must
    # not be left dangling as SUBMITTED (let alone phantom-SUCCEEDED).
    from tz_ps_runner import job_store

    backend = FakeBackend()
    backend.mode = "raise"

    with pytest.raises(RuntimeError, match="broker unavailable"):
        _network().solve(backend=backend)

    job = job_store().get(backend.submitted[0])
    assert job is not None
    assert job.status is JobStatus.FAILED


def test_solve_does_not_mutate_the_network() -> None:
    n = _network()
    before = n.model_dump()

    n.solve(backend=FakeBackend())

    assert n.model_dump() == before
