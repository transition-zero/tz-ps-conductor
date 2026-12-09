"""The ten-year run continues after the service restarts, and solves no earlier year again.

The first server holds the solve of year 5 open, so the stop always lands inside that solve.
The second server starts on the same storage and ends the run.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Final

import httpx2
import pytest
import tz_ps_pypsa
from tz_ps_models import StepStatus
from tz_ps_testing.workflow_runs import (
    TEN_YEAR_YEARS,
    TEN_YEARS_NAME,
    TEN_YEARS_TITLE,
    build_ten_year_timesteps,
    build_ten_years_workflow,
    list_ten_year_components,
)

from tests.acceptance.support.server import start_server
from tests.steps.stored_workflows import build_stored_form
from tests.support.gated_solve_server import (
    is_a_solve_held,
    start_a_server_that_holds_one_solve,
)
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

_NETWORK: Final = "data-centre"

_YEAR_THAT_IS_STOPPED: Final = 5

_EARLIER_YEARS: Final = (1, 2, 3, 4)


def _create_the_ten_year_network(client: httpx2.Client) -> None:
    """The components `list_ten_year_components` gives, written over HTTP, because this test
    owns no process that could build the network in Python."""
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
    for part in list_ten_year_components():
        post(
            client,
            f"{networks}/{_NETWORK}/components/{part.url_token}",
            {"component_type": part.component_type, "name": part.name, **part.fields},
        )
    _patch_the_curves(client, f"{networks}/{_NETWORK}/series")


def _patch_the_curves(client: httpx2.Client, url: str) -> None:
    """A component body carries no series; a series travels in the network's series PATCH."""
    curves: dict[str, dict[str, dict[str, list[float]]]] = {}
    for part in list_ten_year_components():
        for attribute, values in part.series.items():
            by_attribute = curves.setdefault(part.url_token, {})
            by_attribute.setdefault(attribute, {})[part.name] = list(values)
    answered = client.patch(url, json=curves)
    assert answered.status_code in (200, 201), answered.text


def _store_the_workflow(client: httpx2.Client) -> None:
    post(
        client,
        f"/projects/{_PROJECT}/workflows",
        {"title": TEN_YEARS_TITLE, "workflow": build_stored_form(build_ten_years_workflow())},
    )


def _build_solve_key(number: int) -> str:
    return f"years/{number}/solve"


def test_a_restart_during_year_5_continues_at_year_5_and_solves_no_earlier_year_again(
    served_storage: Mapping[str, object], tmp_path_factory: pytest.TempPathFactory
) -> None:
    # Arrange
    gate = tmp_path_factory.mktemp("gate")
    stopped_key = _build_solve_key(_YEAR_THAT_IS_STOPPED)
    with (
        start_a_server_that_holds_one_solve(served_storage, gate, _YEAR_THAT_IS_STOPPED) as first,
        build_client(first) as client,
    ):
        _create_the_ten_year_network(client)
        _store_the_workflow(client)
        run_id = start_run(client, _PROJECT, TEN_YEARS_NAME, _NETWORK)
        wait_until(
            lambda: is_a_solve_held(gate),
            f"the solve of year {_YEAR_THAT_IS_STOPPED} to reach the gate",
        )
        before = read_steps(client, run_id)
        # The gate holds the solve open, so the stop below lands inside it.
        assert before[stopped_key]["status"] == "running", before
        assert read_status(client, run_id) == "running"
        assert _build_solve_key(len(TEN_YEAR_YEARS)) not in before

    # The first server is gone, so this state cannot change. A run that ended in it, or a
    # year that ended, would make every assertion below pass with no restart behind them.
    status, step_statuses = read_the_stopped_run(served_storage, run_id)
    assert not status.is_terminal, status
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
        # Whole entries: each earlier year ran before the stop and is untouched by the
        # restart, down to when it started and how it ended.
        for number in _EARLIER_YEARS:
            key = _build_solve_key(number)
            assert after[key] == before[key], key
        # One network run for each year: a replayed solve sends the idempotency key
        # `workflow:<run id>:<step key>`, so it gets the first run again.
        assert count_runs(client) == len(TEN_YEAR_YEARS)

    # A replayed solve keeps its network run and adds a job to it, so the count of runs above
    # cannot show that no earlier year solved again; one job for each of them shows it.
    earlier_solves = [_build_solve_key(number) for number in _EARLIER_YEARS]
    jobs = count_the_jobs_by_step(served_storage, run_id, earlier_solves)
    assert jobs == dict.fromkeys(earlier_solves, 1), jobs
