"""The steps here share ``lifecycle_context`` with api_lifecycle.py, its upload steps with
network_file_uploads.py and its export steps with network_file_exports.py."""

from __future__ import annotations

import functools
import threading
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any

import pytest
from dbos import DBOS, WorkflowStatusString
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ObjectKey
from tz_ps_ports import SolveCancellation, SolveCancelledError
from tz_ps_runner import ExportFileRecord, LocalProcessExporter

from tests.steps.api_client import build_client, get, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client, _start
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor.dependencies import get_export_store, get_object_store
from tz_ps_conductor.export_space import EXPORT_PREFIX

_ENDED_WORKFLOW_STATUSES = frozenset(
    {
        WorkflowStatusString.SUCCESS.value,
        WorkflowStatusString.ERROR.value,
        WorkflowStatusString.CANCELLED.value,
    }
)
# Taken before any scenario holds an export in its write.
_write_file = LocalProcessExporter.write_file


@dataclass
class ExportGates:
    """Holds the first export to reach its write until a step lets it go, and lets every
    later export write. The held write reads the cancel as the export process does."""

    let_finish: threading.Event = field(default_factory=threading.Event)
    writing: threading.Event = field(default_factory=threading.Event)
    held: list[str] = field(default_factory=list)

    def claims(self, export_id: str) -> bool:
        if not self.held:
            self.held.append(export_id)
        return self.held[0] == export_id


@pytest.fixture
def export_gates() -> Iterator[ExportGates]:
    gates = ExportGates()
    yield gates
    # Before the app stops, so no held export keeps a worker waiting out its deadline.
    gates.let_finish.set()


def _hold_exports(gates: ExportGates, monkeypatch: pytest.MonkeyPatch) -> None:
    def write_when_let(
        self: LocalProcessExporter, record: ExportFileRecord, cancellation: SolveCancellation
    ) -> None:
        if gates.claims(record.export_id):
            gates.writing.set()
            _wait_out_the_gate(gates, cancellation)
        _write_file(self, record, cancellation)

    monkeypatch.setattr(LocalProcessExporter, "write_file", write_when_let)


def _is_let_finish(gates: ExportGates, cancellation: SolveCancellation) -> bool:
    """Raises ``SolveCancelledError`` on a cancel, as the export process does."""
    if cancellation.is_cancelled():
        raise SolveCancelledError
    return gates.let_finish.is_set()


def _wait_out_the_gate(gates: ExportGates, cancellation: SolveCancellation) -> None:
    wait_until(
        functools.partial(_is_let_finish, gates, cancellation), "the export to be let finish"
    )


def _get_export_id(context: LifecycleContext, index: int = 0) -> str:
    submitted: list[str] = [
        response.json()["id"]
        for response in context.recorded
        if response.request.method == "POST"
        and response.request.url.path.endswith(":export")
        and response.status_code == 202
    ]
    return submitted[index]


def _cancel(context: LifecycleContext, export_id: str) -> None:
    context.response = post(_client(context), f"/api/exports/{export_id}:cancel")


def _read_export(context: LifecycleContext, export_id: str) -> Any:
    context.response = get(_client(context), f"/api/exports/{export_id}")
    assert context.response.status_code == 200, context.response.text
    return _body(context)


def _read_workflow_status(export_id: str) -> str:
    workflow_id = get_export_store().get(export_id).workflow_id
    assert workflow_id is not None, f"export {export_id!r} holds no workflow"
    status = DBOS.get_workflow_status(workflow_id)
    assert status is not None, f"workflow {workflow_id!r} is gone"
    return str(status.status)


@given("a running API whose exports stop while they write until let go")
def _(
    lifecycle_context: LifecycleContext,
    export_gates: ExportGates,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _hold_exports(export_gates, monkeypatch)
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@when("the export has begun writing its file")
def _(export_gates: ExportGates) -> None:
    assert export_gates.writing.wait(TIMEOUT_SECONDS), "the export never began writing"


@when("the export is cancelled")
def _(lifecycle_context: LifecycleContext) -> None:
    _cancel(lifecycle_context, _get_export_id(lifecycle_context))


@when("the second export is cancelled")
def _(lifecycle_context: LifecycleContext) -> None:
    _cancel(lifecycle_context, _get_export_id(lifecycle_context, 1))


@when(parsers.parse('export "{export_id}" is cancelled'))
def _(lifecycle_context: LifecycleContext, export_id: str) -> None:
    _cancel(lifecycle_context, export_id)


@when("the export's workflow has ended")
def _(lifecycle_context: LifecycleContext) -> None:
    export_id = _get_export_id(lifecycle_context)
    wait_until(
        lambda: _read_workflow_status(export_id) in _ENDED_WORKFLOW_STATUSES,
        "the export's workflow to end",
    )


@then(
    parsers.parse(
        'a new export of network "{network}" of "{project}" in format "{file_format}" succeeds'
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, file_format: str) -> None:
    client = _client(lifecycle_context)
    url = f"/api/projects/{project}/networks/{network}:export"
    answered = client.post(url, params={"format": file_format})
    assert answered.status_code == 202, answered.text
    export_id = answered.json()["id"]
    wait_until(
        lambda: get(client, f"/api/exports/{export_id}").json()["status"] == "succeeded",
        "the new export to succeed",
    )


@then("the answer reads as a cancelled export")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert body["status"] == "cancelled", body
    assert body["finished_at"] is not None, body


@then("the answer reads as a cancelled export that never started")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert (body["status"], body["started_at"]) == ("cancelled", None), body


@then("the export reads as cancelled")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _read_export(lifecycle_context, _get_export_id(lifecycle_context))
    assert (body["status"], body["error"]) == ("cancelled", None), body


@then("the second export reads as cancelled, and never started")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _read_export(lifecycle_context, _get_export_id(lifecycle_context, 1))
    assert (body["status"], body["started_at"]) == ("cancelled", None), body


@then("the second export's workflow is cancelled")
def _(lifecycle_context: LifecycleContext) -> None:
    export_id = _get_export_id(lifecycle_context, 1)
    wait_until(
        lambda: _read_workflow_status(export_id) == WorkflowStatusString.CANCELLED.value,
        "the second export's workflow to be cancelled",
    )


@then("the export left nothing in the object store")
def _(lifecycle_context: LifecycleContext) -> None:
    export_id = _get_export_id(lifecycle_context)
    prefix = ObjectKey(f"{EXPORT_PREFIX}/{export_id}")
    assert list(get_object_store().iterate_keys_under(prefix)) == []
