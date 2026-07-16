"""Network.solve() wired to the runner seam."""

from __future__ import annotations

from collections.abc import Mapping

import pytest
import tz_ps_pypsa
from tz_ps_dw_models import NetworkModel
from tz_ps_runner import (
    FailureReason,
    InProcessExecutor,
    JobId,
    JobStatus,
    SolveFailure,
    configure,
    job_store,
    solver_registry,
)

from tz_ps_composer.network import Network


class _Solver:
    framework = tz_ps_pypsa.FRAMEWORK_NAME

    def __init__(self, behaviour: str = "ok") -> None:
        self._behaviour = behaviour

    def is_provisioned(self) -> bool:
        return True

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> object:
        if self._behaviour == "infeasible":
            raise SolveFailure(FailureReason.INFEASIBLE, detail="no feasible dispatch")
        return {"objective": 1.23, "network": model.name}


class _RaisingExecutor:
    def solve(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        raise RuntimeError("broker unavailable")


def _network() -> Network:
    return Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)


def _wire_inline_solver(behaviour: str = "ok") -> None:
    # Register a fake solver and run it synchronously so the handle is terminal
    # by the time solve() returns.
    solver_registry.register(_Solver(behaviour))
    configure(executor=InProcessExecutor(spawn=lambda work: work()))


def test_solve_on_unregistered_framework_raises() -> None:
    with pytest.raises(ValueError, match="not registered"):
        Network(name="n", framework="osemosys").solve()


def test_solve_returns_a_handle_and_creates_the_job() -> None:
    _wire_inline_solver()

    handle = _network().solve()

    assert job_store().get(handle.job_id) is not None


def test_successful_solve_reads_back_results_by_id() -> None:
    _wire_inline_solver()

    handle = _network().solve()

    assert handle.status() is JobStatus.SUCCEEDED
    assert handle.result() == {"objective": 1.23, "network": "n"}


def test_job_failure_is_a_failed_handle_not_an_exception() -> None:
    _wire_inline_solver("infeasible")

    handle = _network().solve()

    assert handle.status() is JobStatus.FAILED
    outcome = handle.outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.INFEASIBLE


def test_dispatch_failure_records_a_failed_job() -> None:
    # The executor cannot even accept the work; solve() records DISPATCH_ERROR
    # and returns rather than propagating.
    configure(executor=_RaisingExecutor())

    handle = _network().solve()

    assert handle.status() is JobStatus.FAILED
    outcome = handle.outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.DISPATCH_ERROR


def test_solve_does_not_mutate_the_network() -> None:
    _wire_inline_solver()
    n = _network()
    before = n.model_dump()

    n.solve()

    assert n.model_dump() == before
