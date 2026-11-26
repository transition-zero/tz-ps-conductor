from __future__ import annotations

from collections.abc import Mapping
from contextlib import ExitStack

import pytest
from tz_ps_datawarehouse import StorageConfig, build_solved_network_writer
from tz_ps_models import RunInput, RunTarget
from tz_ps_runner import HandoverSpace, Runner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tests.support.api_client import (
    NETWORK,
    PROJECT,
    build_client,
    get,
    network_url,
    post,
    set_runner,
    store_dispatch_network,
)
from tz_ps_conductor.dependencies import get_config, get_persistence, get_warehouse


class _ExecutorThatNeverStarts:
    """A submitted run stays queued, because no worker ever claims it."""

    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        return None


def _build_queueing_runner() -> Runner:
    warehouse = get_warehouse()
    return Runner(
        run_store=get_persistence().run_store,
        networks=warehouse.networks,
        projects=warehouse.projects,
        executor=_ExecutorThatNeverStarts(),
        handover=HandoverSpace(
            InMemoryObjectStore(), build_solved_network_writer(get_config(StorageConfig))
        ),
    )


def test_a_listed_network_says_its_latest_run_is_queued_until_a_worker_claims_it() -> None:
    with ExitStack() as stack:
        # Arrange
        runner = _build_queueing_runner()
        set_runner(stack.enter_context(pytest.MonkeyPatch.context()), runner)
        client = build_client(stack)
        store_dispatch_network(client)
        submitted = post(client, f"{network_url()}/runs")
        assert submitted.status_code == 202, submitted.text

        # Act
        response = get(client, "/api/networks")

        # Assert
        assert response.status_code == 200, response.text
        [listed] = [
            item
            for item in response.json()["items"]
            if (item["project"], item["name"]) == (PROJECT, NETWORK)
        ]
        assert listed["unfinished_run_status"] == "queued", listed
