"""Each test writes its runs to the workflow run store as the notebook that starts a run
writes them, so it chooses the status and the steps of each run."""

from __future__ import annotations

import subprocess
import sys
from collections.abc import Iterator, Sequence
from contextlib import ExitStack
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Final

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from tz_ps_models import StepRecord, StepStatus, WorkflowRunRequest, WorkflowRunStatus

from tests.support import notebook_run_child
from tests.support.api_client import build_client, get
from tests.support.waits import TIMEOUT_SECONDS
from tests.support.workflow_run_records import EXECUTOR, create_workflow_run
from tz_ps_conductor.dependencies import get_workflow_run_store

_CODE_HASH: Final = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
_STARTED: Final = datetime(2030, 1, 1, 12, 0, tzinfo=UTC)
_ENDED: Final = _STARTED + timedelta(seconds=5)
_UNASSIGNED: Final = ""
_RAISE_GAS_STEPS: Final = (
    ("load", StepStatus.SUCCEEDED, None),
    ("check-gas", StepStatus.SUCCEEDED, None),
    ("raise-loop", StepStatus.RUNNING, None),
    ("raise-loop/1/solve", StepStatus.INFEASIBLE, "the load exceeds the supply"),
    ("raise-loop/1/raise", StepStatus.SUCCEEDED, None),
    ("raise-loop/2/solve", StepStatus.RUNNING, None),
)


@pytest.fixture
def api() -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client(stack)


def _queue_run(project: str | None, workflow: str | None) -> str:
    request = WorkflowRunRequest(
        project=project, workflow_name=workflow, code_hash=_CODE_HASH, values={}
    )
    return create_workflow_run(request)


def _build_step(
    step_key: str,
    status: StepStatus,
    detail: str | None = None,
    error: tuple[str, str] | None = None,
) -> StepRecord:
    return StepRecord(
        step_key=step_key,
        status=status,
        started_at=_STARTED,
        finished_at=None if status is StepStatus.RUNNING else _ENDED,
        error_type=None if error is None else error[0],
        error_message=None if error is None else error[1],
        detail=detail,
    )


def _record_steps(run_id: str, steps: Sequence[tuple[str, StepStatus, str | None]]) -> None:
    records = [_build_step(key, status, detail) for key, status, detail in steps]
    get_workflow_run_store().record_steps(run_id, records)


def _list_runs(api: TestClient, project: str, query: str = "") -> Response:
    return get(api, f"/api/projects/{project}/workflow-runs{query}")


def _list_steps(api: TestClient, run_id: str, query: str = "") -> Response:
    return get(api, f"/api/workflow-runs/{run_id}/steps{query}")


def _list_steps_again(api: TestClient, run_id: str, etag: str) -> Response:
    response: Response = api.get(
        f"/api/workflow-runs/{run_id}/steps", headers={"If-None-Match": etag}
    )
    return response


def _summarise_runs(body: Any, names: dict[str, str]) -> list[tuple[str, Any, Any, Any, Any]]:
    return [
        (names.get(run["id"], run["id"]), run["name"], run["project"], run["status"], run["note"])
        for run in body["items"]
    ]


def _summarise_steps(body: Any) -> list[tuple[str, str, str | None]]:
    return [(step["step_key"], step["status"], step["detail"]) for step in body["items"]]


def _parse_time(text: str | None) -> datetime | None:
    return None if text is None else datetime.fromisoformat(text)


def test_the_runs_of_a_project_are_listed_newest_first_with_their_names_and_statuses(
    api: TestClient,
) -> None:
    # Arrange
    first = _queue_run("Demo", "raise-gas")
    _queue_run("Other", "raise-gas")
    second = _queue_run("Demo", "price-check")
    store = get_workflow_run_store()
    store.mark_running(first)
    note = "the run could not start: no step"
    store.record_outcome(first, EXECUTOR, WorkflowRunStatus.FAILED, note)

    # Act
    response = _list_runs(api, "Demo")

    # Assert
    assert response.status_code == 200
    assert _summarise_runs(response.json(), {first: "first", second: "second"}) == [
        ("second", "price-check", "Demo", "queued", None),
        ("first", "raise-gas", "Demo", "failed", note),
    ]


def test_the_total_counts_the_runs_of_the_project_across_every_page(api: TestClient) -> None:
    # Arrange
    _queue_run("Demo", "raise-gas")
    second = _queue_run("Demo", "raise-gas")
    _queue_run("Other", "raise-gas")
    _queue_run("Demo", "raise-gas")

    # Act
    response = _list_runs(api, "Demo", "?limit=1&offset=1")

    # Assert
    assert response.status_code == 200
    body = response.json()
    assert _summarise_runs(body, {second: "second"}) == [
        ("second", "raise-gas", "Demo", "queued", None)
    ]
    assert (body["total"], body["limit"], body["offset"]) == (3, 1, 1)


def test_a_project_the_warehouse_does_not_hold_lists_no_workflow_run(api: TestClient) -> None:
    # Arrange
    _queue_run("Other", "raise-gas")

    # Act
    response = _list_runs(api, "Demo")

    # Assert
    assert response.status_code == 200
    body = response.json()
    assert (body["items"], body["total"], body["limit"], body["offset"]) == ([], 0, 50, 0)


def test_the_workflow_runs_of_the_unassigned_project_are_listed_as_unassigned(
    api: TestClient,
) -> None:
    # Arrange
    unassigned = _queue_run(_UNASSIGNED, "raise-gas")
    _queue_run("Demo", "raise-gas")

    # Act
    response = _list_runs(api, "_unassigned")

    # Assert
    assert response.status_code == 200
    assert _summarise_runs(response.json(), {unassigned: "unassigned"}) == [
        ("unassigned", "raise-gas", "_unassigned", "queued", None)
    ]


def test_a_run_another_process_started_on_the_same_storage_is_in_the_list_of_its_project(
    api: TestClient, tmp_path: Path
) -> None:
    # Arrange
    run_id_file = tmp_path / "run_id.txt"
    child = str(Path(notebook_run_child.__file__))
    arguments = ["Demo", "load-base", str(run_id_file), str(TIMEOUT_SECONDS)]
    completed = subprocess.run(
        [sys.executable, child, *arguments],
        capture_output=True,
        text=True,
        timeout=TIMEOUT_SECONDS,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    run_id = run_id_file.read_text(encoding="utf-8")

    # Act
    response = _list_runs(api, "Demo")

    # Assert
    assert response.status_code == 200
    assert _summarise_runs(response.json(), {run_id: "second process"}) == [
        ("second process", "load-base", "Demo", "succeeded", None)
    ]


def test_the_workflows_of_a_project_are_listed_newest_first_each_with_its_latest_run(
    api: TestClient,
) -> None:
    # Arrange
    _queue_run("Demo", "raise-gas")
    price = _queue_run("Demo", "price-check")
    _queue_run("Other", "raise-gas")
    second = _queue_run("Demo", "raise-gas")
    get_workflow_run_store().mark_running(second)

    # Act
    response = get(api, "/api/projects/Demo/workflows")

    # Assert
    assert response.status_code == 200
    listed = [
        (workflow["name"], workflow["latest_run"]["id"], workflow["latest_run"]["status"])
        for workflow in response.json()["items"]
    ]
    assert listed == [("raise-gas", second, "running"), ("price-check", price, "queued")]


def test_a_project_no_workflow_run_names_lists_no_workflow(api: TestClient) -> None:
    # Arrange
    _queue_run("Other", "raise-gas")

    # Act
    response = get(api, "/api/projects/Demo/workflows")

    # Assert
    assert response.status_code == 200
    assert response.json()["items"] == []


def test_one_run_reads_its_name_project_status_and_the_times_the_store_holds(
    api: TestClient,
) -> None:
    # Arrange
    run_id = _queue_run("Demo", "raise-gas")
    store = get_workflow_run_store()
    store.mark_running(run_id)
    store.record_outcome(run_id, EXECUTOR, WorkflowRunStatus.SUCCEEDED)

    # Act
    response = get(api, f"/api/workflow-runs/{run_id}")

    # Assert
    assert response.status_code == 200
    run = response.json()
    assert (run["name"], run["project"], run["status"], run["note"]) == (
        "raise-gas",
        "Demo",
        "succeeded",
        None,
    )
    record = store.get(run_id)
    read = [_parse_time(run[key]) for key in ("submitted_at", "started_at", "finished_at")]
    assert None not in read, run
    assert read == [record.created_at, record.started_at, record.finished_at]


def test_a_live_run_a_cancel_waits_on_reads_the_note_cancel_requested(api: TestClient) -> None:
    # Arrange
    run_id = _queue_run("Demo", "raise-gas")
    store = get_workflow_run_store()
    store.mark_running(run_id)
    store.record_cancel_request(run_id)

    # Act
    response = get(api, f"/api/workflow-runs/{run_id}")

    # Assert
    assert response.status_code == 200
    run = response.json()
    assert (run["status"], run["note"]) == ("running", "cancel requested")


def test_a_run_from_before_runs_named_their_project_reads_with_no_name_and_no_project(
    api: TestClient,
) -> None:
    # Arrange
    run_id = _queue_run(None, None)

    # Act
    response = get(api, f"/api/workflow-runs/{run_id}")

    # Assert
    assert response.status_code == 200
    assert (response.json()["name"], response.json()["project"]) == (None, None)


def test_the_steps_of_a_run_are_listed_in_the_order_the_store_first_held_them(
    api: TestClient,
) -> None:
    # Arrange
    run_id = _queue_run("Demo", "raise-gas")
    _record_steps(run_id, _RAISE_GAS_STEPS)

    # Act
    response = _list_steps(api, run_id)

    # Assert
    assert response.status_code == 200
    body = response.json()
    assert _summarise_steps(body) == [
        (key, status.value, detail) for key, status, detail in _RAISE_GAS_STEPS
    ]
    read = [
        (_parse_time(step["started_at"]), _parse_time(step["finished_at"]))
        for step in body["items"]
    ]
    assert read == [
        (_STARTED, None if status is StepStatus.RUNNING else _ENDED)
        for _, status, _ in _RAISE_GAS_STEPS
    ]


def test_the_reason_of_a_failed_step_is_its_error_message(api: TestClient) -> None:
    # Arrange
    run_id = _queue_run("Demo", "raise-gas")
    message = "the network holds no Generator 'gas'"
    get_workflow_run_store().record_steps(
        run_id,
        [
            _build_step("load", StepStatus.SUCCEEDED),
            _build_step("check-gas", StepStatus.FAILED, error=("CheckFailedError", message)),
        ],
    )

    # Act
    response = _list_steps(api, run_id)

    # Assert
    assert response.status_code == 200
    assert _summarise_steps(response.json()) == [
        ("load", "succeeded", None),
        ("check-gas", "failed", message),
    ]


def test_the_total_counts_the_steps_of_the_run_across_every_page(api: TestClient) -> None:
    # Arrange
    run_id = _queue_run("Demo", "raise-gas")
    _record_steps(
        run_id,
        [
            ("load", StepStatus.SUCCEEDED, None),
            ("check-gas", StepStatus.SUCCEEDED, None),
            ("raise-loop", StepStatus.RUNNING, None),
            ("raise-loop/1/solve", StepStatus.RUNNING, None),
        ],
    )

    # Act
    response = _list_steps(api, run_id, "?limit=2&offset=1")

    # Assert
    assert response.status_code == 200
    body = response.json()
    assert _summarise_steps(body) == [
        ("check-gas", "succeeded", None),
        ("raise-loop", "running", None),
    ]
    assert (body["total"], body["limit"], body["offset"]) == (4, 2, 1)


def test_a_second_poll_of_the_steps_answers_304_while_nothing_changed(api: TestClient) -> None:
    # Arrange
    run_id = _queue_run("Demo", "raise-gas")
    _record_steps(run_id, [("load", StepStatus.RUNNING, None)])
    first = _list_steps(api, run_id)

    # Act
    response = _list_steps_again(api, run_id, first.headers["ETag"])

    # Assert
    assert response.status_code == 304
    assert response.content == b""
    assert response.headers["ETag"] == first.headers["ETag"]
    assert response.headers["Cache-Control"] == "no-cache"


def test_a_poll_of_the_steps_after_a_step_changed_answers_the_new_page_with_another_etag(
    api: TestClient,
) -> None:
    # Arrange
    run_id = _queue_run("Demo", "raise-gas")
    _record_steps(run_id, [("load", StepStatus.RUNNING, None)])
    first = _list_steps(api, run_id)
    _record_steps(run_id, [("load", StepStatus.SUCCEEDED, None)])

    # Act
    response = _list_steps_again(api, run_id, first.headers["ETag"])

    # Assert
    assert response.status_code == 200
    assert response.headers["ETag"] != first.headers["ETag"]
    assert _summarise_steps(response.json()) == [("load", "succeeded", None)]


@pytest.mark.parametrize("query", ["limit=0", "limit=201", "offset=-1"])
def test_a_paging_query_of_the_workflow_runs_outside_its_bounds_is_refused(
    api: TestClient, query: str
) -> None:
    # Act
    response = _list_runs(api, "Demo", f"?{query}")

    # Assert
    assert response.status_code == 422
    assert response.json()["type"] == "/problems/validation-failed"


@pytest.mark.parametrize("query", ["limit=0", "limit=201", "offset=-1"])
def test_a_paging_query_of_the_steps_outside_its_bounds_is_refused(
    api: TestClient, query: str
) -> None:
    # Arrange
    run_id = _queue_run("Demo", "raise-gas")

    # Act
    response = _list_steps(api, run_id, f"?{query}")

    # Assert
    assert response.status_code == 422
    assert response.json()["type"] == "/problems/validation-failed"
