"""The zero-DI solve path end to end: discovery resolves the real solver, and the
returned SolveRun is read back un-awaited (polling) or awaited (event-driven)."""

from __future__ import annotations

import asyncio

import pytest
import tz_ps_pypsa
from tz_ps_models import OBJECTIVE, ComponentKey, RunResult
from tz_ps_runner import JobStatus, SolveRun

from tests.support.solved_values import values_of
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor.network import Network


@pytest.fixture
def dispatch_network() -> Network:
    """A single-snapshot economic-dispatch network, inputs only (no solved outputs yet):

    - buses ``zone_1`` and ``zone_2``, joined by line ``line_1``
    - a 500 MW load ``load_1`` at ``zone_1``
    - a 2000 MW generator ``gen_1`` at ``zone_1`` (marginal cost 10)

    Solving it dispatches ``gen_1`` to 500 MW to meet the load.
    """
    network = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name="example-1")
    network.add_component("Bus", "zone_1")
    network.add_component("Bus", "zone_2")
    network.add_component("Load", "load_1", bus="zone_1", p_set=500)
    network.add_component("Generator", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
    network.add_component("Line", "line_1", bus0="zone_1", bus1="zone_2", x=0.01, s_nom=400)
    return network


def _assert_gen_1_dispatches_500(result: object) -> None:
    assert isinstance(result, RunResult)
    dispatch = result.result_parameters[ComponentKey(name="gen_1", component_type="Generator")]
    assert values_of(dispatch, "p") == pytest.approx([500.0])
    # 500 MW at a marginal cost of 10.
    assert result.attribute(OBJECTIVE) == pytest.approx(5000.0)


def test_unawaited_solve_is_a_passive_job_polled_to_completion(dispatch_network: Network) -> None:
    job = dispatch_network.solve()  # solve is already dispatched; the job is a passive view we poll

    wait_until(lambda: job.find_outcome() is not None)  # runs on a real thread
    assert job.get_status() is JobStatus.SUCCEEDED, job.find_outcome()

    _assert_gen_1_dispatches_500(job.get_result())


def test_awaited_solve_suspends_until_the_outcome_is_recorded(dispatch_network: Network) -> None:
    async def solve_and_await() -> SolveRun:
        return await dispatch_network.solve()

    job = asyncio.run(asyncio.wait_for(solve_and_await(), timeout=TIMEOUT_SECONDS))

    assert job.get_status() is JobStatus.SUCCEEDED, job.find_outcome()
    _assert_gen_1_dispatches_500(job.get_result())


def test_a_solve_reads_back_as_a_frame_and_an_objective(dispatch_network: Network) -> None:
    job = dispatch_network.solve()
    wait_until(lambda: job.find_outcome() is not None)
    assert job.get_status() is JobStatus.SUCCEEDED, job.find_outcome()

    results = dispatch_network.get_results()
    frame = results.build_frame("Generator")

    assert list(frame.index) == ["gen_1"]
    assert frame.loc["gen_1", "p_nom"] == 2000
    assert frame.loc["gen_1", "marginal_cost"] == 10
    # 500 MW at a marginal cost of 10.
    assert results.objective == pytest.approx(5000.0)
