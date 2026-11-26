from __future__ import annotations

import functools
import threading
from collections.abc import Iterator
from contextlib import ExitStack
from dataclasses import dataclass, field

import pytest
from dbos import WorkflowStatusString
from fastapi.testclient import TestClient
from tz_ps_models import ObjectKey
from tz_ps_ports import SolveCancellation, SolveCancelledError
from tz_ps_runner import ExportFileRecord, LocalProcessExporter

from tests.support.api_client import build_client, create_project, set_export_executor
from tests.support.file_transfers import (
    NETCDF_MEDIA_TYPE,
    HeldExports,
    cancel_export,
    download_export,
    import_file,
    read_export,
    read_problem,
    read_workflow_status,
    submit_export,
    wait_for_export_end,
    wait_for_workflow_end,
)
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor.dependencies import get_export_store, get_object_store
from tz_ps_conductor.export_space import EXPORT_PREFIX

_NETWORK = "iberia"
# Taken before any test holds an export in its write.
_write_file = LocalProcessExporter.write_file


@dataclass
class _ExportGates:
    """Holds the first export to reach its write until a test lets it go, and lets every
    later export write. The held write reads the cancel as the export process does."""

    let_finish: threading.Event = field(default_factory=threading.Event)
    writing: threading.Event = field(default_factory=threading.Event)
    held: list[str] = field(default_factory=list)

    def claims(self, export_id: str) -> bool:
        if not self.held:
            self.held.append(export_id)
        return self.held[0] == export_id


def _is_let_finish(gates: _ExportGates, cancellation: SolveCancellation) -> bool:
    if cancellation.is_cancelled():
        raise SolveCancelledError
    return gates.let_finish.is_set()


@pytest.fixture
def held_exports() -> HeldExports:
    return HeldExports()


@pytest.fixture
def held_client(held_exports: HeldExports) -> Iterator[TestClient]:
    with ExitStack() as stack:
        client = build_client(stack)
        set_export_executor(stack.enter_context(pytest.MonkeyPatch.context()), held_exports)
        create_project(client)
        import_file(client, _NETWORK)
        yield client


@pytest.fixture
def client() -> Iterator[TestClient]:
    with ExitStack() as stack:
        held = build_client(stack)
        create_project(held)
        import_file(held, _NETWORK)
        yield held


@pytest.fixture
def export_gates() -> _ExportGates:
    return _ExportGates()


@pytest.fixture
def gated_client(
    export_gates: _ExportGates, monkeypatch: pytest.MonkeyPatch
) -> Iterator[TestClient]:
    def write_when_let(
        self: LocalProcessExporter, record: ExportFileRecord, cancellation: SolveCancellation
    ) -> None:
        if export_gates.claims(record.export_id):
            export_gates.writing.set()
            wait_until(
                functools.partial(_is_let_finish, export_gates, cancellation),
                "the export to be let finish",
            )
        _write_file(self, record, cancellation)

    monkeypatch.setattr(LocalProcessExporter, "write_file", write_when_let)
    with ExitStack() as stack:
        held = build_client(stack)
        # Registered after the client, so it runs before the app stops: a held export must
        # not keep a worker waiting out its deadline through the shutdown.
        stack.callback(export_gates.let_finish.set)
        create_project(held)
        import_file(held, _NETWORK)
        yield held


def _find_workflow_id(export_id: str) -> str | None:
    return get_export_store().get(export_id).workflow_id


def _wait_until_writing(gates: _ExportGates) -> None:
    assert gates.writing.wait(TIMEOUT_SECONDS), "the export never began writing"


def test_a_queued_export_is_cancelled_before_it_starts_and_never_starts(
    held_client: TestClient, held_exports: HeldExports
) -> None:
    # Arrange
    export_id = submit_export(held_client, _NETWORK)
    assert held_exports.export_ids == [export_id]

    # Act
    response = cancel_export(held_client, export_id)

    # Assert
    assert response.status_code == 202, response.text
    assert (response.json()["status"], response.json()["started_at"]) == ("cancelled", None)
    assert held_exports.export_ids == []
    read_problem(download_export(held_client, export_id), 409, "export-not-succeeded")


def test_an_export_cancelled_while_it_writes_its_file_stops_the_write_and_keeps_no_file(
    gated_client: TestClient, export_gates: _ExportGates
) -> None:
    # Arrange
    export_id = submit_export(gated_client, _NETWORK)
    _wait_until_writing(export_gates)

    # Act
    response = cancel_export(gated_client, export_id)
    wait_for_workflow_end(functools.partial(_find_workflow_id, export_id))

    # Assert
    assert response.status_code == 202, response.text
    body = response.json()
    assert (body["status"], body["finished_at"] is not None) == ("cancelled", True), body
    read = read_export(gated_client, export_id)
    assert (read["status"], read["error"]) == ("cancelled", None), read
    prefix = ObjectKey(f"{EXPORT_PREFIX}/{export_id}")
    assert list(get_object_store().iterate_keys_under(prefix)) == []
    again = wait_for_export_end(gated_client, submit_export(gated_client, _NETWORK))
    assert again["status"] == "succeeded", again


def test_an_export_waiting_behind_another_is_cancelled_and_its_workflow_with_it(
    gated_client: TestClient, export_gates: _ExportGates
) -> None:
    # Arrange
    submit_export(gated_client, _NETWORK)
    _wait_until_writing(export_gates)
    second = submit_export(gated_client, _NETWORK)

    # Act
    response = cancel_export(gated_client, second)

    # Assert
    assert response.status_code == 202, response.text
    read = read_export(gated_client, second)
    assert (read["status"], read["started_at"]) == ("cancelled", None), read
    wait_until(
        lambda: (
            read_workflow_status(functools.partial(_find_workflow_id, second))
            == WorkflowStatusString.CANCELLED.value
        ),
        "the second export's workflow to be cancelled",
    )


def test_cancelling_a_cancelled_export_changes_nothing(
    held_client: TestClient, held_exports: HeldExports
) -> None:
    # Arrange
    export_id = submit_export(held_client, _NETWORK)
    assert held_exports.export_ids == [export_id]
    cancel_export(held_client, export_id)

    # Act
    response = cancel_export(held_client, export_id)

    # Assert
    assert response.status_code == 202, response.text
    assert (response.json()["status"], response.json()["started_at"]) == ("cancelled", None)


def test_a_succeeded_export_is_not_cancelled_and_its_file_still_downloads(
    client: TestClient,
) -> None:
    # Arrange
    export_id = submit_export(client, _NETWORK)
    wait_for_export_end(client, export_id)

    # Act
    response = cancel_export(client, export_id)

    # Assert
    read_problem(response, 409, "export-finished")
    downloaded = download_export(client, export_id)
    assert downloaded.status_code == 200, downloaded.text
    assert downloaded.headers["content-type"] == NETCDF_MEDIA_TYPE
    assert downloaded.headers["content-disposition"] == 'attachment; filename="iberia.nc"'


def test_cancelling_an_export_nobody_submitted_is_not_found(client: TestClient) -> None:
    # Act
    response = cancel_export(client, "no-such-export")

    # Assert
    read_problem(response, 404, "export-not-found")
