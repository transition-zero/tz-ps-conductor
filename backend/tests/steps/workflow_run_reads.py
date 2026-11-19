"""The steps here share ``lifecycle_context`` with api_lifecycle.py and
``framework_read_context`` with framework_description.py, whose steps read an ETag, and keep
the run id of each run that a scenario names in ``workflow_run_reads_context``."""

from __future__ import annotations

import json
import subprocess
import sys
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Final
from uuid import uuid4

import pytest
from pydantic import JsonValue
from pytest_bdd import given, parsers, then, when
from tz_ps_models import StepRecord, StepStatus, WorkflowRunRequest, WorkflowRunStatus

from tests.steps.api_lifecycle import LifecycleContext, _body
from tests.steps.framework_description import FrameworkReadContext, _first_etag, _send
from tests.support import notebook_run_child
from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor.dependencies import get_persistence, get_workflow_run_store

_EXECUTOR: Final = "notebook"
_CODE_HASH: Final = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
_STARTED: Final = datetime(2030, 1, 1, 12, 0, tzinfo=UTC)
_ENDED: Final = _STARTED + timedelta(seconds=5)
_SECOND_PROCESS: Final = "second process"


@dataclass
class WorkflowRunReadsContext:
    run_ids: dict[str, str] = field(default_factory=dict)


@pytest.fixture
def workflow_run_reads_context() -> WorkflowRunReadsContext:
    return WorkflowRunReadsContext()


def create_workflow_run(request: WorkflowRunRequest) -> str:
    """Writes the run as the notebook that starts it writes it, and answers its id."""
    run_id = uuid4().hex
    # Without a live beat, the take-over loop of the API takes the run from the notebook.
    get_persistence().heartbeat_store.record_beat(_EXECUTOR, time.time())
    get_workflow_run_store().create(run_id, request, executor_id=_EXECUTOR)
    return run_id


def _create_run(
    context: WorkflowRunReadsContext, label: str, project: str | None, workflow: str | None
) -> None:
    request = WorkflowRunRequest(
        project=project, workflow_name=workflow, code_hash=_CODE_HASH, values={}
    )
    context.run_ids[label] = create_workflow_run(request)


def _get_run_id(context: WorkflowRunReadsContext, label: str) -> str:
    assert label in context.run_ids, f"no workflow run is named {label!r}"
    return context.run_ids[label]


def _build_run_url(context: WorkflowRunReadsContext, label: str) -> str:
    return f"/api/workflow-runs/{_get_run_id(context, label)}"


def _build_step(context: WorkflowRunReadsContext, row: dict[str, str]) -> StepRecord:
    status = StepStatus(row["status"])
    reused_from = row.get("reused_from_run_id", "")
    return StepRecord(
        step_key=row["step_key"],
        status=status,
        started_at=_STARTED,
        finished_at=None if status is StepStatus.RUNNING else _ENDED,
        error_type=row["error_type"] or None,
        error_message=row["error_message"] or None,
        detail=row["detail"] or None,
        item=_read_item(row),
        reused_from_run_id=_get_run_id(context, reused_from) if reused_from else None,
    )


def _read_item(row: dict[str, str]) -> JsonValue:
    """An empty or absent cell is no item."""
    text = row.get("item", "")
    return json.loads(text) if text else None


def _read_rows(datatable: list[list[str]]) -> list[dict[str, str]]:
    header, *rows = datatable
    return [dict(zip(header, row, strict=True)) for row in rows]


def _parse_time(text: str | None) -> datetime | None:
    return None if text is None else datetime.fromisoformat(text)


@given(parsers.parse('workflow run "{label}" of "{workflow}" in project "{project}" is queued'))
def _(
    workflow_run_reads_context: WorkflowRunReadsContext, label: str, workflow: str, project: str
) -> None:
    _create_run(workflow_run_reads_context, label, project, workflow)


@given(parsers.parse('workflow run "{label}" of "{workflow}" in the unassigned project is queued'))
def _(workflow_run_reads_context: WorkflowRunReadsContext, label: str, workflow: str) -> None:
    _create_run(workflow_run_reads_context, label, "", workflow)


@given(parsers.parse('workflow run "{label}" is recorded with no project and no workflow name'))
def _(workflow_run_reads_context: WorkflowRunReadsContext, label: str) -> None:
    _create_run(workflow_run_reads_context, label, None, None)


@given(parsers.parse('workflow run "{label}" starts'))
def _(workflow_run_reads_context: WorkflowRunReadsContext, label: str) -> None:
    get_workflow_run_store().mark_running(_get_run_id(workflow_run_reads_context, label))


@given(parsers.re(r'^workflow run "(?P<label>[^"]+)" ends "(?P<status>[^"]+)"$'))
def _(workflow_run_reads_context: WorkflowRunReadsContext, label: str, status: str) -> None:
    run_id = _get_run_id(workflow_run_reads_context, label)
    get_workflow_run_store().record_outcome(run_id, _EXECUTOR, WorkflowRunStatus(status))


@given(
    parsers.re(
        r'^workflow run "(?P<label>[^"]+)" ends "(?P<status>[^"]+)", noted "(?P<note>[^"]+)"$'
    )
)
def _(
    workflow_run_reads_context: WorkflowRunReadsContext, label: str, status: str, note: str
) -> None:
    run_id = _get_run_id(workflow_run_reads_context, label)
    get_workflow_run_store().record_outcome(run_id, _EXECUTOR, WorkflowRunStatus(status), note)


@given(parsers.parse('a cancel of workflow run "{label}" is requested'))
def _(workflow_run_reads_context: WorkflowRunReadsContext, label: str) -> None:
    # since=0.0 treats any beat as live, so the cancel marks the run of this test's writer
    # rather than ending it.
    get_workflow_run_store().record_cancel(
        _get_run_id(workflow_run_reads_context, label), since=0.0
    )


@given(parsers.parse('workflow run "{label}" records these steps'))
@when(parsers.parse('workflow run "{label}" records these steps'))
def _(
    workflow_run_reads_context: WorkflowRunReadsContext,
    label: str,
    datatable: list[list[str]],
) -> None:
    steps = [_build_step(workflow_run_reads_context, row) for row in _read_rows(datatable)]
    get_workflow_run_store().record_steps(_get_run_id(workflow_run_reads_context, label), steps)


@when(
    parsers.parse(
        'a second process on the same storage runs "{workflow}" in project "{project}" to its end'
    )
)
def _(
    workflow_run_reads_context: WorkflowRunReadsContext,
    tmp_path: Path,
    workflow: str,
    project: str,
) -> None:
    run_id_file = tmp_path / "run_id.txt"
    child = str(Path(notebook_run_child.__file__))
    arguments = [project, workflow, str(run_id_file), str(TIMEOUT_SECONDS)]
    completed = subprocess.run(
        [sys.executable, child, *arguments],
        capture_output=True,
        text=True,
        timeout=TIMEOUT_SECONDS,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    run_id = run_id_file.read_text(encoding="utf-8")
    workflow_run_reads_context.run_ids[_SECOND_PROCESS] = run_id


@when(parsers.parse('the workflow runs of project "{project}" are listed'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    _send(lifecycle_context, f"/api/projects/{project}/workflow-runs")


@when(parsers.parse('the workflow runs of project "{project}" are listed with "{query}"'))
def _(lifecycle_context: LifecycleContext, project: str, query: str) -> None:
    _send(lifecycle_context, f"/api/projects/{project}/workflow-runs?{query}")


@when(parsers.parse('the workflows of project "{project}" are listed'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    _send(lifecycle_context, f"/api/projects/{project}/workflows")


@when(parsers.parse('workflow run "{label}" is read'))
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_reads_context: WorkflowRunReadsContext,
    label: str,
) -> None:
    _send(lifecycle_context, _build_run_url(workflow_run_reads_context, label))


@when(parsers.parse('the steps of workflow run "{label}" are listed'))
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_reads_context: WorkflowRunReadsContext,
    framework_read_context: FrameworkReadContext,
    label: str,
) -> None:
    url = f"{_build_run_url(workflow_run_reads_context, label)}/steps"
    framework_read_context.first = _send(lifecycle_context, url)


@when(parsers.parse('the steps of workflow run "{label}" are listed with "{query}"'))
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_reads_context: WorkflowRunReadsContext,
    label: str,
    query: str,
) -> None:
    _send(lifecycle_context, f"{_build_run_url(workflow_run_reads_context, label)}/steps?{query}")


@when(
    parsers.parse(
        'the steps of workflow run "{label}" are listed again with the ETag they were served'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_reads_context: WorkflowRunReadsContext,
    framework_read_context: FrameworkReadContext,
    label: str,
) -> None:
    url = f"{_build_run_url(workflow_run_reads_context, label)}/steps"
    _send(lifecycle_context, url, _first_etag(framework_read_context))


@then("the workflow run listing reads")
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_reads_context: WorkflowRunReadsContext,
    datatable: list[list[str]],
) -> None:
    labels = {run_id: label for label, run_id in workflow_run_reads_context.run_ids.items()}
    listed = [
        {
            "run": labels.get(run["id"], run["id"]),
            "name": run["name"],
            "project": run["project"],
            "status": run["status"],
            "note": run["note"] or "",
        }
        for run in _body(lifecycle_context)["items"]
    ]
    assert listed == _read_rows(datatable), listed


@then("the workflow run listing holds no run")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["items"] == []


@then("the workflow listing reads")
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_reads_context: WorkflowRunReadsContext,
    datatable: list[list[str]],
) -> None:
    labels = {run_id: label for label, run_id in workflow_run_reads_context.run_ids.items()}
    listed = [
        {
            "workflow": workflow["name"],
            "latest run": labels[workflow["latest_run"]["id"]],
            "status": workflow["latest_run"]["status"],
        }
        for workflow in _body(lifecycle_context)["items"]
    ]
    assert listed == _read_rows(datatable), listed


@then("the workflow listing holds no workflow")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["items"] == []


@then(parsers.parse('the workflow run reads as "{name}" of "{project}", "{status}", with no note'))
def _(lifecycle_context: LifecycleContext, name: str, project: str, status: str) -> None:
    run = _body(lifecycle_context)
    assert (run["name"], run["project"], run["status"], run["note"]) == (
        name,
        project,
        status,
        None,
    ), run


@then(
    parsers.parse('the workflow run reads as "{name}" of "{project}", "{status}", noted "{note}"')
)
def _(lifecycle_context: LifecycleContext, name: str, project: str, status: str, note: str) -> None:
    run = _body(lifecycle_context)
    assert (run["name"], run["project"], run["status"], run["note"]) == (
        name,
        project,
        status,
        note,
    ), run


@then("the workflow run reads the times that the store holds for it")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    record = get_workflow_run_store().get(run["id"])
    read = [_parse_time(run[key]) for key in ("submitted_at", "started_at", "finished_at")]
    assert None not in read, run
    assert read == [record.created_at, record.started_at, record.finished_at], run


@then("the workflow run reads with no name and no project")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    assert (run["name"], run["project"]) == (None, None), run


@then("the step listing reads")
def _(lifecycle_context: LifecycleContext, datatable: list[list[str]]) -> None:
    listed = [
        {"step_key": step["step_key"], "status": step["status"], "detail": step["detail"] or ""}
        for step in _body(lifecycle_context)["items"]
    ]
    assert listed == _read_rows(datatable), listed


@then("the step listing reads the item and the earlier run of each step")
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_reads_context: WorkflowRunReadsContext,
    datatable: list[list[str]],
) -> None:
    labels = {run_id: label for label, run_id in workflow_run_reads_context.run_ids.items()}
    listed = [
        {
            "step_key": step["step_key"],
            "item": "" if step["item"] is None else json.dumps(step["item"]),
            "reused from": (
                "" if step["reused_from_run_id"] is None else labels[step["reused_from_run_id"]]
            ),
        }
        for step in _body(lifecycle_context)["items"]
    ]
    assert listed == _read_rows(datatable), listed


@then("each listed step reads the times that it was recorded with")
def _(lifecycle_context: LifecycleContext) -> None:
    steps: list[dict[str, Any]] = _body(lifecycle_context)["items"]
    read = [(_parse_time(step["started_at"]), _parse_time(step["finished_at"])) for step in steps]
    recorded = [(_STARTED, None if step["status"] == "running" else _ENDED) for step in steps]
    assert read == recorded, steps


@then(
    parsers.parse(
        "the step listing reports {total:d} steps in total, "
        "at limit {limit:d} and offset {offset:d}"
    )
)
def _(lifecycle_context: LifecycleContext, total: int, limit: int, offset: int) -> None:
    body = _body(lifecycle_context)
    assert (body["total"], body["limit"], body["offset"]) == (total, limit, offset), body


_REPORT: Final = {
    "step_key": "table",
    "columns": ["cost_eur"],
    "rows": [
        {
            "row_key": "sweep/1",
            "status": "succeeded",
            "reason": None,
            "given": {"price": 80.0},
            "values": {"cost_eur": 10.0},
        },
        {
            "row_key": "sweep/2",
            "status": "failed",
            "reason": "the solve was infeasible",
            "given": {"price": 120.0},
            "values": {},
        },
    ],
}


@given(parsers.parse('workflow run "{label}" records the report of "{step_key}"'))
def _(workflow_run_reads_context: WorkflowRunReadsContext, label: str, step_key: str) -> None:
    run_id = workflow_run_reads_context.run_ids[label]
    report = {**_REPORT, "step_key": step_key}
    get_workflow_run_store().record_report(run_id, step_key, json.dumps(report))


@when(parsers.parse('the report of "{step_key}" of workflow run "{label}" is read'))
def _(
    lifecycle_context: LifecycleContext,
    workflow_run_reads_context: WorkflowRunReadsContext,
    label: str,
    step_key: str,
) -> None:
    run_id = workflow_run_reads_context.run_ids.get(label, label)
    _send(lifecycle_context, f"/api/workflow-runs/{run_id}/report?step={step_key}")


@then("the report reads")
def _(lifecycle_context: LifecycleContext, datatable: list[list[str]]) -> None:
    body = _body(lifecycle_context)
    read = [
        [
            row["row_key"],
            row["status"],
            row["reason"] or "",
            str(row["given"].get("price", "")),
            str(row["values"].get("cost_eur", "")),
        ]
        for row in body["rows"]
    ]
    assert read == [[cell.strip() for cell in line] for line in datatable[1:]]


@then("the report is served as application/json")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None, "no request has been sent"
    content_type = lifecycle_context.response.headers["content-type"]
    assert content_type.startswith("application/json"), content_type


@then(parsers.parse('the row of branch "{row_key}" collected no value'))
def _(lifecycle_context: LifecycleContext, row_key: str) -> None:
    """The whole mapping, not one absent name: a row that did not succeed holds no value at
    all, so a stray value would otherwise pass."""
    row = next(held for held in _body(lifecycle_context)["rows"] if held["row_key"] == row_key)
    assert row["values"] == {}, row["values"]


@then(parsers.parse('the report names the columns "{columns}"'))
def _(lifecycle_context: LifecycleContext, columns: str) -> None:
    assert _body(lifecycle_context)["columns"] == columns.split(", ")


@given(parsers.parse('workflow run "{label}" is queued'))
def _(workflow_run_reads_context: WorkflowRunReadsContext, label: str) -> None:
    """The run is queued already; this step reads as the opposite of "starts"."""
    assert _get_run_id(workflow_run_reads_context, label)


@then("the run expires 30 days after it finished")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    assert _is_kept_for_thirty_days(run), run


@then(parsers.parse("the run says when it expires: {expiry}"))
def _(lifecycle_context: LifecycleContext, expiry: str) -> None:
    assert expiry == "null"
    assert _body(lifecycle_context)["expires_at"] is None, _body(lifecycle_context)


@then("each listed run that ended expires 30 days after it finished")
def _(lifecycle_context: LifecycleContext) -> None:
    ended = [run for run in _body(lifecycle_context)["items"] if run["finished_at"] is not None]
    assert ended, _body(lifecycle_context)
    assert all(_is_kept_for_thirty_days(run) for run in ended), ended


def _is_kept_for_thirty_days(run: dict[str, Any]) -> bool:
    finished = datetime.fromisoformat(run["finished_at"])
    return datetime.fromisoformat(run["expires_at"]) == finished + timedelta(days=30)
