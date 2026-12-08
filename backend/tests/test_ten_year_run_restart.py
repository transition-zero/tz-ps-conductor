"""The ten-year run continues after the service restarts, and solves no earlier year again.

The test runs `tz-ps-conductor serve` in a child process, stops it while year 5 solves, and
starts it again on the same storage.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Final

import httpx2
import pytest
import tz_ps_pypsa
from tz_ps_models import StepStatus
from tz_ps_testing.workflow_runs import (
    TEN_YEAR_GRID_MW,
    TEN_YEAR_GRID_PRICE,
    TEN_YEAR_LOAD_MW,
    TEN_YEAR_YEARS,
    TEN_YEARS_TITLE,
    build_ten_year_timesteps,
    build_ten_years_workflow,
)

from tests.acceptance.support.server import start_server
from tests.steps.stored_workflows import build_stored_form
from tests.support.served_workflow_runs import (
    LIVE_STATUSES,
    build_client,
    count_runs,
    post,
    read_status,
    read_steps,
    read_the_stopped_run,
    start_run,
)
from tests.support.waits import wait_until

pytestmark = pytest.mark.slow

_PROJECT: Final = "Demo"

_NETWORK: Final = "data-centre"

_WORKFLOW: Final = "ten-years"

_YEAR_THAT_IS_STOPPED: Final = 5

_EARLIER_YEARS: Final = (1, 2, 3, 4)


def _create_the_ten_year_network(client: httpx2.Client) -> None:
    """The network `save_ten_year_network` builds, written over HTTP, because this test owns
    no process that could build it in Python."""
    post(client, "/projects", {"name": _PROJECT})
    networks = f"/projects/{_PROJECT}/networks"
    post(
        client,
        networks,
        {
            "name": _NETWORK,
            "framework": tz_ps_pypsa.FRAMEWORK_NAME,
            "timesteps": list(build_ten_year_timesteps()),
        },
    )
    components = f"{networks}/{_NETWORK}/components"
    post(client, f"{components}/buses", {"component_type": "Bus", "name": "bus"})
    post(
        client,
        f"{components}/loads",
        {"component_type": "Load", "name": "demand", "bus": "bus", "p_set": TEN_YEAR_LOAD_MW},
    )
    post(
        client,
        f"{components}/generators",
        {
            "component_type": "Generator",
            "name": "grid",
            "bus": "bus",
            "p_nom": TEN_YEAR_GRID_MW,
            "marginal_cost": TEN_YEAR_GRID_PRICE,
        },
    )


def _store_the_workflow(client: httpx2.Client) -> None:
    post(
        client,
        f"/projects/{_PROJECT}/workflows",
        {"title": TEN_YEARS_TITLE, "workflow": build_stored_form(build_ten_years_workflow())},
    )


def _build_solve_key(number: int) -> str:
    return f"years/{number}/solve"


def test_a_restart_during_year_5_continues_at_year_5_and_solves_no_earlier_year_again(
    served_storage: Mapping[str, object],
) -> None:
    # Arrange
    with start_server(served_storage) as first, build_client(first) as client:
        _create_the_ten_year_network(client)
        _store_the_workflow(client)
        run_id = start_run(client, _PROJECT, _WORKFLOW, _NETWORK)
        wait_until(
            lambda: _build_solve_key(_YEAR_THAT_IS_STOPPED) in read_steps(client, run_id),
            f"year {_YEAR_THAT_IS_STOPPED} to start solving",
        )
        before = read_steps(client, run_id)
        # Without this the solve can end, and the whole run with it, before the stop below.
        # Every assertion then passes on a run that no restart ever touched.
        assert before[_build_solve_key(_YEAR_THAT_IS_STOPPED)]["status"] == "running", before
        assert read_status(client, run_id) == "running"
        assert _build_solve_key(len(TEN_YEAR_YEARS)) not in before

    # The first server is gone, so this state cannot change. A run that ended in it, or a
    # year that ended, would make every assertion below pass with no restart behind them.
    status, step_statuses = read_the_stopped_run(served_storage, run_id)
    assert not status.is_terminal, status
    stopped_key = _build_solve_key(_YEAR_THAT_IS_STOPPED)
    assert step_statuses[stopped_key] is StepStatus.RUNNING, step_statuses

    # Act: the server stopped cleanly above, and a second one starts on the same storage.
    with start_server(served_storage) as second, build_client(second) as client:
        wait_until(
            lambda: read_status(client, run_id) not in LIVE_STATUSES,
            "the run to end after the restart",
        )

        # Assert
        assert read_status(client, run_id) == "succeeded"
        after = read_steps(client, run_id)
        # Whole entries: each earlier year ran before the stop and is untouched by the
        # restart, down to when it started and how it ended.
        for number in _EARLIER_YEARS:
            key = _build_solve_key(number)
            assert after[key] == before[key], key
        # One network run for each year: a replayed solve sends the idempotency key
        # `workflow:<run id>:<step key>`, so it gets the first run again.
        assert count_runs(client) == len(TEN_YEAR_YEARS)
