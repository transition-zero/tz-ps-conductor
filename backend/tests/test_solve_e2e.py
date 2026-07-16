"""The zero-DI solve path end to end: discovery resolves the real solver, read back by id."""

from __future__ import annotations

import importlib.util
import time
from collections.abc import Callable

import pytest
import tz_ps_pypsa
from tz_ps_runner import FailureReason, JobStatus

from tz_ps_composer.network import Network


def _example_network() -> Network:
    n = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name="example-1")
    n.add("buses", "zone_1")
    n.add("buses", "zone_2")
    n.add("loads", "load_1", bus="zone_1", p_set=500)
    n.add("generators", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
    n.add("lines", "line_1", bus0="zone_1", bus1="zone_2", x=0.01, s_nom=400)
    return n


def _wait_until(predicate: Callable[[], bool], timeout: float = 2.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("condition not met within timeout")


@pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is not None,
    reason="pypsa runtime present: convert+optimize path is the tracked gap, not this seam",
)
def test_zero_di_solve_flows_through_to_a_terminal_outcome() -> None:
    # No injection: the default in-process executor + discovered PyPSA solver.
    handle = _example_network().solve()

    _wait_until(lambda: handle.status() is JobStatus.FAILED)  # runs on a real thread
    outcome = handle.outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.SOLVER_NOT_PROVISIONED

    # Results are addressed by id: there are none for a failed job.
    with pytest.raises(ValueError):
        handle.result()
