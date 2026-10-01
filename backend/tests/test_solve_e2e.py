"""The zero-DI solve path end to end: discovery resolves the real solver, and the
returned SolveRun is read back un-awaited (polling) or awaited (event-driven)."""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable

import pytest
import tz_ps_pypsa
from tz_ps_models import OBJECTIVE, ComponentKey, RunResult
from tz_ps_runner import JobStatus, SolveRun

from tests.support.solved_values import values_of
from tz_ps_composer.network import Network

_SOLVE_TIMEOUT_SECONDS = 120.0


@pytest.fixture
def dispatch_network() -> Network:
    """A single-snapshot economic-dispatch network, inputs only (no solved outputs yet):

    - buses ``zone_1`` and ``zone_2``, joined by line ``line_1``
    - a 500 MW load ``load_1`` at ``zone_1``
    - a 2000 MW generator ``gen_1`` at ``zone_1`` (marginal cost 10)

    Solving it dispatches ``gen_1`` to 500 MW to meet the load.
    """
    network = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name="example-1")
    network.add_component_by_name("Bus", "zone_1")
    network.add_component_by_name("Bus", "zone_2")
    network.add_component_by_name("Load", "load_1", bus="zone_1", p_set=500)
    network.add_component_by_name("Generator", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
    network.add_component_by_name("Line", "line_1", bus0="zone_1", bus1="zone_2", x=0.01, s_nom=400)
    return network


def _wait_until(predicate: Callable[[], bool], timeout: float = _SOLVE_TIMEOUT_SECONDS) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("condition not met within timeout")


def _assert_gen_1_dispatches_500(result: object) -> None:
    assert isinstance(result, RunResult)
    dispatch = result.result_parameters[ComponentKey(name="gen_1", component_type="Generator")]
    assert values_of(dispatch, "p") == pytest.approx([500.0])
    # 500 MW at a marginal cost of 10.
    assert result.attribute(OBJECTIVE) == pytest.approx(5000.0)


def test_unawaited_solve_is_a_passive_job_polled_to_completion(dispatch_network: Network) -> None:
    job = dispatch_network.solve()  # solve is already dispatched; the job is a passive view we poll

    _wait_until(lambda: job.find_outcome() is not None)  # runs on a real thread
    assert job.get_status() is JobStatus.SUCCEEDED, job.find_outcome()

    _assert_gen_1_dispatches_500(job.get_result())


def test_awaited_solve_suspends_until_the_outcome_is_recorded(dispatch_network: Network) -> None:
    async def solve_and_await() -> SolveRun:
        return await dispatch_network.solve()

    job = asyncio.run(asyncio.wait_for(solve_and_await(), timeout=_SOLVE_TIMEOUT_SECONDS))

    assert job.get_status() is JobStatus.SUCCEEDED, job.find_outcome()
    _assert_gen_1_dispatches_500(job.get_result())


def test_a_solve_reads_back_as_a_frame_and_an_objective(dispatch_network: Network) -> None:
    job = dispatch_network.solve()
    _wait_until(lambda: job.find_outcome() is not None)
    assert job.get_status() is JobStatus.SUCCEEDED, job.find_outcome()

    results = dispatch_network.get_results()
    frame = results.build_frame("Generator")

    assert list(frame.index) == ["gen_1"]
    assert frame.loc["gen_1", "p_nom"] == 2000
    assert frame.loc["gen_1", "marginal_cost"] == 10
    # 500 MW at a marginal cost of 10.
    assert results.objective == pytest.approx(5000.0)
