"""A workflow run continues after the service restarts, and repeats no step that ended.

The test runs `tz-ps-conductor serve` in a child process, stops it while pass 3 solves, and
starts it again on the same storage.

The design also asks for a stop after the save step ends and before the run ends. The save
is the last step, so that window is a few milliseconds wide and the HTTP API offers no hold
on it. A test of it needs a workflow with work after the save, which the proving workflow
has not.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Final

import httpx2
import pytest
import tz_ps_pypsa
from tz_ps_http.workflow_forms import build_workflow_form
from tz_ps_models import StepStatus
from tz_ps_testing.workflow_runs import (
    PROVING_BASE_MW,
    PROVING_FIRST_GAS_MW,
    PROVING_GAS_PRICE,
    PROVING_HOURS,
    PROVING_PEAK_HOUR,
    PROVING_PEAK_MW,
    build_raise_gas_workflow,
)

from tests.acceptance.support.server import start_server
from tests.support.served_workflow_runs import (
    LIVE_STATUSES,
    SHORT_TAKE_OVER,
    build_client,
    count_runs,
    count_the_jobs_by_step,
    post,
    read_status,
    read_steps,
    read_the_stopped_run,
    start_run,
)
from tests.support.waits import wait_until

pytestmark = pytest.mark.slow

_PROJECT: Final = "Demo"

_NETWORK: Final = "short-of-supply"

_WORKFLOW: Final = "raise-gas"

_PASS_THAT_IS_STOPPED: Final = 3

_EARLIER_PASSES: Final = (1, 2)


def _create_the_proving_network(client: httpx2.Client) -> None:
    """The network of the milestone 1 workflow: gas short of the peak load, so the loop
    raises it over several passes."""
    post(client, "/projects", {"name": _PROJECT})
    networks = f"/projects/{_PROJECT}/networks"
    timesteps = [f"2030-01-01T{hour:02d}:00" for hour in range(PROVING_HOURS)]
    post(
        client,
        networks,
        {"name": _NETWORK, "framework": tz_ps_pypsa.FRAMEWORK_NAME, "timesteps": timesteps},
    )
    components = f"{networks}/{_NETWORK}/components"
    post(client, f"{components}/buses", {"component_type": "Bus", "name": "bus"})
    post(client, f"{components}/loads", {"component_type": "Load", "name": "demand", "bus": "bus"})
    _patch_the_load_series(client, networks)
    post(
        client,
        f"{components}/generators",
        {
            "component_type": "Generator",
            "name": "gas",
            "bus": "bus",
            "p_nom": PROVING_FIRST_GAS_MW,
            "marginal_cost": PROVING_GAS_PRICE,
        },
    )


def _patch_the_load_series(client: httpx2.Client, networks: str) -> None:
    """A component body carries no series; a series travels in the network's series PATCH."""
    peak = PROVING_PEAK_MW - PROVING_BASE_MW
    load = [PROVING_BASE_MW + peak * (hour == PROVING_PEAK_HOUR) for hour in range(PROVING_HOURS)]
    answered = client.patch(
        f"{networks}/{_NETWORK}/series", json={"loads": {"p_set": {"demand": load}}}
    )
    assert answered.status_code in (200, 201), answered.text


def _store_the_workflow(client: httpx2.Client) -> None:
    form = build_workflow_form(build_raise_gas_workflow()._graph).model_dump(mode="json")
    post(client, f"/projects/{_PROJECT}/workflows", {"title": "Raise gas", "workflow": form})


def _build_solve_key(number: int) -> str:
    return f"raise-loop/{number}/solve"


def _count_versions(client: httpx2.Client) -> int:
    answered = client.get(f"/projects/{_PROJECT}/networks/{_NETWORK}/versions")
    assert answered.status_code == 200, answered.text
    return len(answered.json()["items"])


def test_a_restart_during_pass_3_continues_at_pass_3_and_repeats_no_earlier_pass(
    served_storage: Mapping[str, object],
) -> None:
    # Arrange
    with (
        start_server(served_storage, durable=SHORT_TAKE_OVER) as first,
        build_client(first) as client,
    ):
        _create_the_proving_network(client)
        _store_the_workflow(client)
        # Before the run, so the count cannot already hold the version that this run saves.
        versions_before = _count_versions(client)
        run_id = start_run(client, _PROJECT, _WORKFLOW, _NETWORK)
        wait_until(
            lambda: _build_solve_key(_PASS_THAT_IS_STOPPED) in read_steps(client, run_id),
            f"pass {_PASS_THAT_IS_STOPPED} to start solving",
        )
        before = read_steps(client, run_id)
        # Without this the solve can end, and the whole run with it, before the stop below.
        # Every assertion then passes on a run that no restart ever touched.
        assert before[_build_solve_key(_PASS_THAT_IS_STOPPED)]["status"] == "running", before
        assert read_status(client, run_id) == "running"

    # The first server is gone, so this state cannot change. A run that ended in it, or a
    # pass that ended, would make every assertion below pass with no restart behind them.
    status, step_statuses = read_the_stopped_run(served_storage, run_id)
    assert not status.is_terminal, status
    stopped_key = _build_solve_key(_PASS_THAT_IS_STOPPED)
    assert step_statuses[stopped_key] is StepStatus.RUNNING, step_statuses

    # Act: the server stopped cleanly above, and a second one starts on the same storage.
    with (
        start_server(served_storage, durable=SHORT_TAKE_OVER) as second,
        build_client(second) as client,
    ):
        wait_until(
            lambda: read_status(client, run_id) not in LIVE_STATUSES,
            "the run to end after the restart",
        )

        # Assert
        assert read_status(client, run_id) == "succeeded"
        after = read_steps(client, run_id)
        # Whole entries: the earlier passes ran before the stop and are untouched by
        # the restart, down to when each started and how it ended.
        for number in _EARLIER_PASSES:
            key = _build_solve_key(number)
            assert after[key] == before[key], key
        solves = [key for key in after if key.endswith("/solve")]
        # One network run for each solve step: a replayed solve sends the idempotency
        # key `workflow:<run id>:<step key>`, so it gets the first run again.
        assert count_runs(client) == len(solves)
        assert _count_versions(client) == versions_before + 1

    # A replayed solve keeps its network run and adds a job to it, so the count of runs above
    # cannot show that no earlier pass solved again; one job for each of them shows it.
    earlier_solves = [_build_solve_key(number) for number in _EARLIER_PASSES]
    jobs = count_the_jobs_by_step(served_storage, run_id, earlier_solves)
    assert jobs == dict.fromkeys(earlier_solves, 1), jobs
