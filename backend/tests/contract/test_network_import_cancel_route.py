from __future__ import annotations

import functools
import json
import threading
from collections import Counter
from collections.abc import Iterator
from contextlib import ExitStack
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from dbos import WorkflowStatusString
from fastapi.testclient import TestClient
from tz_ps_datawarehouse import StorageTimeoutError
from tz_ps_durable_runner import DbosImportExecutor

import tz_ps_conductor.network as network_module
from tests.support.api_client import (
    PROJECT,
    build_client,
    build_config,
    create_project,
    get,
    network_url,
    networks_url,
    patch,
    set_import_executor,
)
from tests.support.file_transfers import (
    EXAMPLE,
    PROBLEM_JSON,
    HeldImports,
    cancel_import,
    read_import,
    read_problem,
    read_workflow_status,
    submit_import,
    wait_for_import_end,
    wait_for_workflow_end,
    wait_until_nothing_is_staged,
)
from tests.support.network_files import FIXTURES, GARBAGE_FILE
from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor import Network, Project
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_import_staging_space,
    get_import_store,
)
from tz_ps_conductor.network_file_formats import get_importable_format

_NETWORK = "iberia"
_ADDED_AGAIN = "Added again"
# Taken before any test holds imports at their save.
_add_imported_network = Project.add_imported_network
_delete_network = Project.delete_network


@dataclass
class _ImportGates:
    """Holds the first import to reach each phase until a test lets it go; once let go, a
    phase holds no later import."""

    reading: threading.Event = field(default_factory=threading.Event)
    saved: threading.Event = field(default_factory=threading.Event)
    let_read: threading.Event = field(default_factory=threading.Event)
    let_finish: threading.Event = field(default_factory=threading.Event)

    def let_everything_go(self) -> None:
        self.let_read.set()
        self.let_finish.set()

    def wait_until_reading(self) -> None:
        assert self.reading.wait(TIMEOUT_SECONDS), "the import never began reading"

    def wait_until_saved(self) -> None:
        assert self.saved.wait(TIMEOUT_SECONDS), "the import never saved its network"


@pytest.fixture
def import_gates(monkeypatch: pytest.MonkeyPatch) -> _ImportGates:
    gates = _ImportGates()

    def get_held_format(formats: Any, slug: str) -> Any:
        importable = get_importable_format(formats, slug)

        class _ReadWhenLet:
            framework = importable.framework

            def read(self, path: Path) -> Any:
                gates.reading.set()
                assert gates.let_read.wait(TIMEOUT_SECONDS), "the import was never let read"
                return importable.read(path)

        return _ReadWhenLet()

    def add_then_hold(project: Project, *args: Any, **kwargs: Any) -> Any:
        added = _add_imported_network(project, *args, **kwargs)
        gates.saved.set()
        assert gates.let_finish.wait(TIMEOUT_SECONDS), "the import was never let finish"
        return added

    monkeypatch.setattr(network_module, "get_importable_format", get_held_format)
    monkeypatch.setattr(Project, "add_imported_network", add_then_hold)
    return gates


def _start(stack: ExitStack) -> TestClient:
    client = build_client(stack)
    assert create_project(client).status_code == 201
    return client


def _start_gated(stack: ExitStack, gates: _ImportGates) -> TestClient:
    client = build_client(stack)
    # Registered after the client, so it runs before the app stops: a held import must
    # not keep a worker waiting out its deadline through the shutdown.
    stack.callback(gates.let_everything_go)
    assert create_project(client).status_code == 201
    return client


@pytest.fixture
def gated_client(import_gates: _ImportGates) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield _start_gated(stack, import_gates)


@pytest.fixture
def one_at_a_time_client(
    import_gates: _ImportGates,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
) -> Iterator[TestClient]:
    config = build_config(default_storage, {"durable": {"import_concurrency": 1}})
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()
    with ExitStack() as stack:
        yield _start_gated(stack, import_gates)


@pytest.fixture
def held_imports() -> HeldImports:
    return HeldImports()


@pytest.fixture
def held_client(held_imports: HeldImports) -> Iterator[TestClient]:
    with ExitStack() as stack:
        client = _start(stack)
        set_import_executor(stack.enter_context(pytest.MonkeyPatch.context()), held_imports)
        yield client


@pytest.fixture
def client() -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield _start(stack)


def _find_workflow_id(import_id: str) -> str | None:
    return get_import_store().get(import_id).workflow_id


def _wait_for_workflow_end(import_id: str) -> None:
    wait_for_workflow_end(functools.partial(_find_workflow_id, import_id))


def _confirm_cancelled_with_no_phase(body: Any) -> None:
    assert (body["status"], body["phase"], body["finished_at"] is None) == (
        "cancelled",
        None,
        False,
    ), body


def _confirm_cancelled(client: TestClient, import_id: str) -> None:
    body = read_import(client, import_id)
    assert (body["status"], body["phase"], body["network"]) == ("cancelled", None, None), body


def _confirm_never_started(client: TestClient, import_id: str) -> None:
    body = read_import(client, import_id)
    assert (body["status"], body["phase"], body["started_at"]) == ("cancelled", None, None), body


def _confirm_succeeded(body: Any) -> None:
    assert (body["status"], body["project"], body["name"], body["file_name"]) == (
        "succeeded",
        PROJECT,
        _NETWORK,
        EXAMPLE,
    ), body


def _confirm_holds_what_the_file_holds(network: Any, file_name: str) -> None:
    loaded = Network.load_network_file("pypsa", FIXTURES / file_name)
    spellings = ComponentTypeSpellings.find_for_framework("pypsa")
    assert spellings is not None
    counts = spellings.count_by_url_token(
        Counter(component.component_type for component in loaded.components)
    )
    assert counts and loaded.timesteps, (counts, loaded.timesteps)
    assert (network["component_counts"], network["timesteps"]) == (
        counts,
        list(loaded.timesteps),
    ), network


def _list_network_names(client: TestClient) -> list[str]:
    return [entry["name"] for entry in get(client, networks_url()).json()["items"]]


def _list_version_titles(client: TestClient) -> list[str]:
    response = get(client, f"{network_url(PROJECT, _NETWORK)}/versions")
    assert response.status_code == 200, response.text
    return [version["title"] for version in response.json()["items"]]


def _describe_by_hand(client: TestClient) -> None:
    response = patch(client, network_url(PROJECT, _NETWORK), {"description": "Edited by hand"})
    assert response.status_code == 200, response.text


def _confirm_a_new_import_succeeds(client: TestClient, gates: _ImportGates) -> None:
    gates.let_everything_go()
    body = wait_for_import_end(client, submit_import(client, _NETWORK))
    assert (body["status"], body["network"]["name"]) == ("succeeded", _NETWORK), body


def _cancel_once_saved(client: TestClient, gates: _ImportGates) -> tuple[str, Any]:
    import_id = submit_import(client, _NETWORK)
    gates.let_read.set()
    gates.wait_until_saved()
    return import_id, cancel_import(client, import_id)


def test_a_running_import_reads_its_file_then_saves_its_network_then_has_no_phase(
    gated_client: TestClient, import_gates: _ImportGates
) -> None:
    # Arrange
    import_id = submit_import(gated_client, _NETWORK)
    import_gates.wait_until_reading()

    # Act
    reading = read_import(gated_client, import_id)
    import_gates.let_read.set()
    import_gates.wait_until_saved()
    saving = read_import(gated_client, import_id)
    import_gates.let_finish.set()
    ended = wait_for_import_end(gated_client, import_id)

    # Assert
    assert (reading["status"], reading["phase"]) == ("running", "reading"), reading
    assert (saving["status"], saving["phase"]) == ("running", "saving"), saving
    _confirm_succeeded(ended)
    assert ended["phase"] is None, ended


def test_a_queued_import_is_cancelled_before_it_starts_and_never_starts(
    held_client: TestClient, held_imports: HeldImports
) -> None:
    # Arrange
    import_id = submit_import(held_client, _NETWORK)
    assert held_imports.import_ids == [import_id]

    # Act
    response = cancel_import(held_client, import_id)
    for held in held_imports.import_ids:
        DbosImportExecutor(get_import_store()).submit_import(held)
    _wait_for_workflow_end(import_id)

    # Assert
    assert response.status_code == 202, response.text
    _confirm_cancelled_with_no_phase(response.json())
    _confirm_never_started(held_client, import_id)
    assert _NETWORK not in _list_network_names(held_client)
    wait_until_nothing_is_staged()


def test_an_import_waiting_behind_another_is_cancelled_and_its_workflow_with_it(
    one_at_a_time_client: TestClient, import_gates: _ImportGates
) -> None:
    # Arrange
    submit_import(one_at_a_time_client, _NETWORK)
    import_gates.wait_until_reading()
    second = submit_import(one_at_a_time_client, "lusitania")

    # Act
    response = cancel_import(one_at_a_time_client, second)

    # Assert
    assert response.status_code == 202, response.text
    _confirm_never_started(one_at_a_time_client, second)
    status = read_workflow_status(functools.partial(_find_workflow_id, second))
    assert status == WorkflowStatusString.CANCELLED.value, status
    staged = get_import_staging_space().build_path(
        get_import_store().get(second).request.staged_file
    )
    wait_until(lambda: not staged.exists(), "the second import's staged file to be discarded")


def test_an_import_cancelled_while_it_reads_its_file_saves_nothing_and_frees_the_name(
    gated_client: TestClient, import_gates: _ImportGates
) -> None:
    # Arrange
    import_id = submit_import(gated_client, _NETWORK)
    import_gates.wait_until_reading()

    # Act
    response = cancel_import(gated_client, import_id)
    import_gates.let_read.set()
    _wait_for_workflow_end(import_id)

    # Assert
    assert response.status_code == 202, response.text
    _confirm_cancelled_with_no_phase(response.json())
    _confirm_cancelled(gated_client, import_id)
    assert _NETWORK not in _list_network_names(gated_client)
    wait_until_nothing_is_staged()
    _confirm_a_new_import_succeeds(gated_client, import_gates)


def test_an_import_cancelled_once_it_saved_its_network_deletes_it_and_frees_the_name(
    gated_client: TestClient, import_gates: _ImportGates
) -> None:
    # Act
    import_id, response = _cancel_once_saved(gated_client, import_gates)
    import_gates.let_finish.set()
    _wait_for_workflow_end(import_id)

    # Assert
    assert response.status_code == 202, response.text
    _confirm_cancelled_with_no_phase(response.json())
    _confirm_cancelled(gated_client, import_id)
    assert _NETWORK not in _list_network_names(gated_client)
    wait_until_nothing_is_staged()
    _confirm_a_new_import_succeeds(gated_client, import_gates)


def test_an_import_is_not_cancelled_once_its_network_holds_a_version_it_did_not_write(
    gated_client: TestClient, import_gates: _ImportGates
) -> None:
    # Arrange
    import_id = submit_import(gated_client, _NETWORK)
    import_gates.let_read.set()
    import_gates.wait_until_saved()
    _describe_by_hand(gated_client)

    # Act
    response = cancel_import(gated_client, import_id)

    # Assert
    read_problem(response, 409, "import-finished")
    assert response.headers["content-type"].startswith(PROBLEM_JSON)
    assert len(_list_version_titles(gated_client)) == 2
    import_gates.let_finish.set()
    _confirm_succeeded(wait_for_import_end(gated_client, import_id))
    assert len(_list_version_titles(gated_client)) == 2


def test_a_cancelled_import_keeps_its_network_when_a_version_it_did_not_write_lands_first(
    gated_client: TestClient, import_gates: _ImportGates
) -> None:
    # Arrange
    import_id, response = _cancel_once_saved(gated_client, import_gates)
    _describe_by_hand(gated_client)

    # Act
    import_gates.let_finish.set()
    _wait_for_workflow_end(import_id)

    # Assert
    assert response.status_code == 202, response.text
    _confirm_cancelled(gated_client, import_id)
    assert len(_list_version_titles(gated_client)) == 2
    wait_until_nothing_is_staged()


def test_a_cancelled_import_keeps_its_network_when_a_version_lands_after_its_check(
    gated_client: TestClient, import_gates: _ImportGates, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    def write_then_delete(project: Project, name: str, **kwargs: Any) -> None:
        held = project.get_network(name)
        held.description = "Edited between the check and the delete"
        held.save(title="Edited by hand")
        _delete_network(project, name, **kwargs)

    monkeypatch.setattr(Project, "delete_network", write_then_delete)

    # Act
    import_id, response = _cancel_once_saved(gated_client, import_gates)
    import_gates.let_finish.set()
    _wait_for_workflow_end(import_id)

    # Assert
    assert response.status_code == 202, response.text
    _confirm_cancelled(gated_client, import_id)
    assert len(_list_version_titles(gated_client)) == 2
    wait_until_nothing_is_staged()


def test_an_import_cancelled_once_it_saved_deletes_its_network_though_the_first_delete_times_out(
    gated_client: TestClient, import_gates: _ImportGates, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    timed_out: list[str] = []

    def time_out_once(project: Project, name: str, **kwargs: Any) -> None:
        if not timed_out:
            timed_out.append(name)
            raise StorageTimeoutError
        _delete_network(project, name, **kwargs)

    monkeypatch.setattr(Project, "delete_network", time_out_once)

    # Act
    import_id, response = _cancel_once_saved(gated_client, import_gates)
    import_gates.let_finish.set()
    _wait_for_workflow_end(import_id)

    # Assert
    assert response.status_code == 202, response.text
    _confirm_cancelled(gated_client, import_id)
    assert _NETWORK not in _list_network_names(gated_client)
    wait_until_nothing_is_staged()


def test_a_cancelled_import_keeps_a_network_deleted_and_added_again_after_its_check(
    gated_client: TestClient, import_gates: _ImportGates, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    def add_again_then_delete(project: Project, name: str, **kwargs: Any) -> None:
        held = project.get_network(name)
        _delete_network(project, name)
        _add_imported_network(project, held, title=_ADDED_AGAIN, import_id="another-import")
        _delete_network(project, name, **kwargs)

    monkeypatch.setattr(Project, "delete_network", add_again_then_delete)

    # Act
    import_id, response = _cancel_once_saved(gated_client, import_gates)
    import_gates.let_finish.set()
    _wait_for_workflow_end(import_id)

    # Assert
    assert response.status_code == 202, response.text
    _confirm_cancelled(gated_client, import_id)
    assert _list_version_titles(gated_client) == [_ADDED_AGAIN]
    wait_until_nothing_is_staged()


def test_cancelling_a_cancelled_import_changes_nothing(
    held_client: TestClient, held_imports: HeldImports
) -> None:
    # Arrange
    import_id = submit_import(held_client, _NETWORK)
    assert held_imports.import_ids == [import_id]
    cancel_import(held_client, import_id)

    # Act
    response = cancel_import(held_client, import_id)

    # Assert
    assert response.status_code == 202, response.text
    _confirm_cancelled_with_no_phase(response.json())


def test_a_finished_import_is_not_cancelled_and_its_network_stays(client: TestClient) -> None:
    # Arrange
    import_id = submit_import(client, _NETWORK)
    wait_for_import_end(client, import_id)

    # Act
    response = cancel_import(client, import_id)

    # Assert
    read_problem(response, 409, "import-finished")
    assert response.headers["content-type"].startswith(PROBLEM_JSON)
    _confirm_succeeded(read_import(client, import_id))
    fetched = get(client, network_url(PROJECT, _NETWORK))
    assert fetched.status_code == 200, fetched.text
    _confirm_holds_what_the_file_holds(fetched.json(), EXAMPLE)


def test_a_failed_import_is_not_cancelled(client: TestClient) -> None:
    # Arrange
    import_id = submit_import(client, _NETWORK, GARBAGE_FILE)
    assert wait_for_import_end(client, import_id)["status"] == "failed"

    # Act
    response = cancel_import(client, import_id)

    # Assert
    read_problem(response, 409, "import-finished")
    assert response.headers["content-type"].startswith(PROBLEM_JSON)


def test_cancelling_an_import_nobody_submitted_is_not_found(client: TestClient) -> None:
    # Act
    response = cancel_import(client, "no-such-import")

    # Assert
    read_problem(response, 404, "import-not-found")
    assert response.headers["content-type"].startswith(PROBLEM_JSON)
