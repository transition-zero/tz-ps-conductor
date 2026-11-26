"""The steps here share ``lifecycle_context`` with api_lifecycle.py and its upload steps
with network_file_uploads.py."""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from dbos import DBOS, WorkflowStatusString
from httpx import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import StorageTimeoutError

import tz_ps_conductor.network as network_module
from tests.steps.api_client import build_client, build_config, get, network_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client, _start
from tests.steps.network_file_uploads import PYPSA_NETCDF
from tests.support.network_files import read_upload
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_import_staging_space,
    get_import_store,
)
from tz_ps_conductor.network_file_formats import get_importable_format

_ADDED_AGAIN = "Added again"
# Taken before any scenario holds imports at their save.
_add_imported_network = Project.add_imported_network

_ENDED_WORKFLOW_STATUSES = frozenset(
    {
        WorkflowStatusString.SUCCESS.value,
        WorkflowStatusString.ERROR.value,
        WorkflowStatusString.CANCELLED.value,
    }
)


@dataclass
class ImportGates:
    """Holds the first import to reach each phase until a step lets it go; once let go, a
    phase holds no later import."""

    reading: threading.Event = field(default_factory=threading.Event)
    saved: threading.Event = field(default_factory=threading.Event)
    let_read: threading.Event = field(default_factory=threading.Event)
    let_finish: threading.Event = field(default_factory=threading.Event)

    def let_everything_go(self) -> None:
        self.let_read.set()
        self.let_finish.set()


@pytest.fixture
def import_gates() -> Iterator[ImportGates]:
    gates = ImportGates()
    yield gates
    # Before the app stops, so no held import keeps a worker waiting out its deadline.
    gates.let_everything_go()


def _hold_imports(gates: ImportGates, monkeypatch: pytest.MonkeyPatch) -> None:
    def get_held_format(formats: Any, slug: str) -> Any:
        importable = get_importable_format(formats, slug)

        class _ReadWhenLet:
            framework = importable.framework

            def read(self, path: Path) -> Any:
                gates.reading.set()
                assert gates.let_read.wait(TIMEOUT_SECONDS), "the import was never let read"
                return importable.read(path)

        return _ReadWhenLet()

    add_imported_network = Project.add_imported_network

    def add_then_hold(project: Project, *args: Any, **kwargs: Any) -> Any:
        added = add_imported_network(project, *args, **kwargs)
        gates.saved.set()
        assert gates.let_finish.wait(TIMEOUT_SECONDS), "the import was never let finish"
        return added

    monkeypatch.setattr(network_module, "get_importable_format", get_held_format)
    monkeypatch.setattr(Project, "add_imported_network", add_then_hold)


def _get_import_id(context: LifecycleContext, index: int = 0) -> str:
    uploads: list[str] = [
        response.json()["id"]
        for response in context.recorded
        if response.request.method == "POST"
        and response.request.url.path.endswith("networks:import")
        and response.status_code == 202
    ]
    return uploads[index]


def _read_import(context: LifecycleContext, import_id: str) -> Any:
    context.response = get(_client(context), f"/api/imports/{import_id}")
    assert context.response.status_code == 200, context.response.text
    return _body(context)


def _cancel(context: LifecycleContext, import_id: str) -> None:
    response: Response = post(_client(context), f"/api/imports/{import_id}:cancel")
    context.response = response


def _assert_cancelled_and_never_started(body: Any) -> None:
    assert (body["status"], body["phase"], body["started_at"]) == ("cancelled", None, None), body


@given("a running API whose imports stop in each phase until let go")
def _(
    lifecycle_context: LifecycleContext,
    import_gates: ImportGates,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _hold_imports(import_gates, monkeypatch)
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given(
    "a running API that imports one file at a time, whose imports stop in each phase until let go"
)
def _(
    lifecycle_context: LifecycleContext,
    import_gates: ImportGates,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
) -> None:
    config = build_config(default_storage, {"durable": {"import_concurrency": 1}})
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()
    _hold_imports(import_gates, monkeypatch)
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@when("the import has begun reading its file")
def _(import_gates: ImportGates) -> None:
    assert import_gates.reading.wait(TIMEOUT_SECONDS), "the import never began reading"


@when("the import is let read its file")
def _(import_gates: ImportGates) -> None:
    import_gates.let_read.set()


@when("the import has saved its network")
def _(import_gates: ImportGates) -> None:
    assert import_gates.saved.wait(TIMEOUT_SECONDS), "the import never saved its network"


@when("the import is let finish")
def _(import_gates: ImportGates) -> None:
    import_gates.let_finish.set()


@when("the import is cancelled")
def _(lifecycle_context: LifecycleContext) -> None:
    _cancel(lifecycle_context, _get_import_id(lifecycle_context))


@when("the second import is cancelled")
def _(lifecycle_context: LifecycleContext) -> None:
    _cancel(lifecycle_context, _get_import_id(lifecycle_context, 1))


@when(parsers.parse('import "{import_id}" is cancelled'))
def _(lifecycle_context: LifecycleContext, import_id: str) -> None:
    _cancel(lifecycle_context, import_id)


@when("the import is read")
def _(lifecycle_context: LifecycleContext) -> None:
    _read_import(lifecycle_context, _get_import_id(lifecycle_context))


@when("the import's workflow has ended")
def _(lifecycle_context: LifecycleContext) -> None:
    import_id = _get_import_id(lifecycle_context)

    def has_ended() -> bool:
        workflow_id = get_import_store().get(import_id).workflow_id
        if workflow_id is None:
            return False
        status = DBOS.get_workflow_status(workflow_id)
        return status is not None and status.status in _ENDED_WORKFLOW_STATUSES

    wait_until(has_ended, "the import's workflow to end")


@then(parsers.parse('the import reads "{status}" in phase "{phase}"'))
def _(lifecycle_context: LifecycleContext, status: str, phase: str) -> None:
    body = _read_import(lifecycle_context, _get_import_id(lifecycle_context))
    assert (body["status"], body["phase"]) == (status, phase), body


@then("the import has no phase")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["phase"] is None, _body(lifecycle_context)


@then("the answer reads as a cancelled import with no phase")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert (body["status"], body["phase"], body["finished_at"] is None) == (
        "cancelled",
        None,
        False,
    ), body


@then("the import reads as cancelled")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _read_import(lifecycle_context, _get_import_id(lifecycle_context))
    assert (body["status"], body["phase"], body["network"]) == ("cancelled", None, None), body


@then("the import reads as cancelled, and never started")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _read_import(lifecycle_context, _get_import_id(lifecycle_context))
    _assert_cancelled_and_never_started(body)


@then("the second import reads as cancelled, and never started")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _read_import(lifecycle_context, _get_import_id(lifecycle_context, 1))
    _assert_cancelled_and_never_started(body)


@then("the second import's workflow is cancelled")
def _(lifecycle_context: LifecycleContext) -> None:
    second = get_import_store().get(_get_import_id(lifecycle_context, 1))
    assert second.workflow_id is not None
    status = DBOS.get_workflow_status(second.workflow_id)
    assert status is not None
    assert status.status == WorkflowStatusString.CANCELLED.value, status.status


@then("no file is staged for the second import")
def _(lifecycle_context: LifecycleContext) -> None:
    second = get_import_store().get(_get_import_id(lifecycle_context, 1))
    staged = get_import_staging_space().build_path(second.request.staged_file)
    wait_until(lambda: not staged.exists(), "the second import's staged file to be discarded")


@then(parsers.parse('a new import of "{file_name}" as network "{network}" of "{project}" succeeds'))
def _(
    lifecycle_context: LifecycleContext,
    import_gates: ImportGates,
    file_name: str,
    network: str,
    project: str,
) -> None:
    import_gates.let_everything_go()
    response: Response = _client(lifecycle_context).post(
        f"/api/projects/{project}/networks:import",
        params={"name": network, "format": PYPSA_NETCDF},
        files={"file": (file_name, read_upload(file_name), "application/x-netcdf")},
    )
    assert response.status_code == 202, response.text
    location = f"/api/imports/{response.json()['id']}"

    def read_new_import() -> Any:
        return get(_client(lifecycle_context), location).json()

    wait_until(
        lambda: read_new_import()["status"] not in ("queued", "running"), "the new import to end"
    )
    body = read_new_import()
    assert (body["status"], body["network"]["name"]) == ("succeeded", network), body


@then(parsers.parse('network "{network}" of "{project}" holds {count:d} versions'))
def _(lifecycle_context: LifecycleContext, network: str, project: str, count: int) -> None:
    response = get(_client(lifecycle_context), f"{network_url(project, network)}/versions")
    assert response.status_code == 200, response.text
    assert len(response.json()["items"]) == count, response.json()


@when("a version lands on the network between the cancel's check and its delete")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    delete_network = Project.delete_network

    def write_then_delete(project: Project, name: str, **kwargs: Any) -> None:
        held = project.get_network(name)
        held.description = "Edited between the check and the delete"
        held.save(title="Edited by hand")
        delete_network(project, name, **kwargs)

    monkeypatch.setattr(Project, "delete_network", write_then_delete)


@when(
    "the network is deleted and added again under its name between the cancel's check and its "
    "delete"
)
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    delete_network = Project.delete_network

    def add_again_then_delete(project: Project, name: str, **kwargs: Any) -> None:
        held = project.get_network(name)
        delete_network(project, name)
        _add_imported_network(project, held, title=_ADDED_AGAIN, import_id="another-import")
        delete_network(project, name, **kwargs)

    monkeypatch.setattr(Project, "delete_network", add_again_then_delete)


@then(parsers.parse('network "{network}" of "{project}" holds only the version added again'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    response = get(_client(lifecycle_context), f"{network_url(project, network)}/versions")
    assert response.status_code == 200, response.text
    assert [version["title"] for version in response.json()["items"]] == [_ADDED_AGAIN]


@when("the first delete of a network times out")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    delete_network = Project.delete_network
    timed_out: list[str] = []

    def time_out_once(project: Project, name: str, **kwargs: Any) -> None:
        if not timed_out:
            timed_out.append(name)
            raise StorageTimeoutError
        delete_network(project, name, **kwargs)

    monkeypatch.setattr(Project, "delete_network", time_out_once)
