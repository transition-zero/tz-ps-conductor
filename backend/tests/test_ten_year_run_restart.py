"""The ten-year run continues after the service restarts, and solves no earlier year again.

The last "Done when" line of #1849: a service stopped during year 5 continues at year 5,
and solves years 1 to 4 no more. It needs a real restart, so this test runs
`tz-ps-conductor serve` in a child process, stops it while year 5 solves, and starts it
again on the same storage, as `test_workflow_run_restart.py` does for milestone 1.
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Final

import httpx2
import pytest
import tz_ps_pypsa
from tz_ps_http.workflow_forms import build_workflow_form
from tz_ps_testing.workflow_runs import build_ten_years_workflow

from tests.acceptance.support.server import ConductorServer, start_server
from tests.support.waits import TIMEOUT_SECONDS, wait_until

pytestmark = pytest.mark.slow

_PROJECT: Final = "Demo"

_NETWORK: Final = "data-centre"

_WORKFLOW: Final = "ten-years"

_YEARS: Final = range(2025, 2035)

_HOURS: Final = 3

_YEAR_THAT_IS_STOPPED: Final = 5

_EARLIER_YEARS: Final = (1, 2, 3, 4)


@pytest.fixture
def storage(tmp_path: Path, versioned_storage: dict[str, object]) -> Mapping[str, str]:
    return {"root_path": str(tmp_path), **{k: str(v) for k, v in versioned_storage.items()}}


@contextmanager
def _build_client(server: ConductorServer) -> Iterator[httpx2.Client]:
    with httpx2.Client(base_url=f"{server.url}api", timeout=TIMEOUT_SECONDS) as client:
        yield client


def _post(client: httpx2.Client, path: str, body: Mapping[str, Any]) -> Any:
    answered = client.post(path, json=dict(body))
    assert answered.status_code in (200, 201, 202), answered.text
    return answered.json()


def _create_the_ten_year_network(client: httpx2.Client) -> None:
    """Three hours of each of ten years, a load of 100 MW and a grid of 200 MW, so each
    year's solve is short."""
    _post(client, "/projects", {"name": _PROJECT})
    networks = f"/projects/{_PROJECT}/networks"
    timesteps = [f"{year}-01-01T{hour:02d}:00" for year in _YEARS for hour in range(_HOURS)]
    _post(
        client,
        networks,
        {"name": _NETWORK, "framework": tz_ps_pypsa.FRAMEWORK_NAME, "timesteps": timesteps},
    )
    components = f"{networks}/{_NETWORK}/components"
    _post(client, f"{components}/buses", {"component_type": "Bus", "name": "bus"})
    _post(
        client,
        f"{components}/loads",
        {"component_type": "Load", "name": "demand", "bus": "bus", "p_set": 100.0},
    )
    _post(
        client,
        f"{components}/generators",
        {
            "component_type": "Generator",
            "name": "grid",
            "bus": "bus",
            "p_nom": 200.0,
            "marginal_cost": 50.0,
        },
    )


def _store_the_workflow(client: httpx2.Client) -> None:
    form = build_workflow_form(build_ten_years_workflow()._graph).model_dump(mode="json")
    _post(
        client,
        f"/projects/{_PROJECT}/workflows",
        {"title": "Solve the data centre one year at a time", "workflow": form},
    )


def _start_the_run(client: httpx2.Client) -> str:
    started = _post(
        client,
        f"/projects/{_PROJECT}/workflows/{_WORKFLOW}/runs",
        {"values": {"base": {"project": _PROJECT, "name": _NETWORK}}},
    )
    run_id: str = started["id"]
    return run_id


def _read_steps(client: httpx2.Client, run_id: str) -> dict[str, dict[str, Any]]:
    answered = client.get(f"/workflow-runs/{run_id}/steps", params={"limit": 200})
    assert answered.status_code == 200, answered.text
    return {step["step_key"]: step for step in answered.json()["items"]}


def _read_status(client: httpx2.Client, run_id: str) -> str:
    answered = client.get(f"/workflow-runs/{run_id}")
    assert answered.status_code == 200, answered.text
    status: str = answered.json()["status"]
    return status


def _build_solve_key(number: int) -> str:
    return f"years/{number}/solve"


def _count_runs(client: httpx2.Client) -> int:
    answered = client.get("/runs", params={"limit": 200})
    assert answered.status_code == 200, answered.text
    return int(answered.json()["total"])


def test_a_restart_during_year_5_continues_at_year_5_and_solves_no_earlier_year_again(
    storage: Mapping[str, str],
) -> None:
    # Arrange
    with start_server(storage) as first, _build_client(first) as client:
        _create_the_ten_year_network(client)
        _store_the_workflow(client)
        run_id = _start_the_run(client)
        wait_until(
            lambda: _build_solve_key(_YEAR_THAT_IS_STOPPED) in _read_steps(client, run_id),
            f"year {_YEAR_THAT_IS_STOPPED} to start solving",
        )
        before = _read_steps(client, run_id)
        # Without these, a run that finished before the stop would pass the asserts below
        # while proving nothing about the restart.
        assert _read_status(client, run_id) in ("queued", "running")
        assert _build_solve_key(len(_YEARS)) not in before

    # Act: the server stopped cleanly above, and a second one starts on the same storage.
    with start_server(storage) as second, _build_client(second) as client:
        wait_until(
            lambda: _read_status(client, run_id) not in ("queued", "running"),
            "the run to end after the restart",
        )

        # Assert
        assert _read_status(client, run_id) == "succeeded"
        after = _read_steps(client, run_id)
        # Whole entries: each earlier year ran before the stop and is untouched by the
        # restart, down to when it started and how it ended.
        for number in _EARLIER_YEARS:
            key = _build_solve_key(number)
            assert after[key] == before[key], key
        # One network run for each year: a replayed solve sends the idempotency key
        # `workflow:<run id>:<step key>`, so it gets the first run again.
        assert _count_runs(client) == len(_YEARS)
