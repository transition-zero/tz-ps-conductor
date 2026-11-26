from __future__ import annotations

import time
from collections.abc import Iterator
from contextlib import ExitStack
from datetime import datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response

from tests.support.api_client import (
    add_dispatch_components,
    build_client,
    build_client_on,
    create_network,
    create_project,
    delete,
    get,
    network_url,
    networks_url,
    patch,
    poll_until_terminal,
    post,
    store_dispatch_network,
)
from tests.support.network_files import read_upload
from tests.support.waits import wait_until

_BACKENDS = ["versioned", "unversioned"]
_UNASSIGNED = "_unassigned"
_DESCRIPTION = "2030 pathways"
_JSON = "application/json"
_PROBLEM_JSON = "application/problem+json"


@pytest.fixture
def stack() -> Iterator[ExitStack]:
    with ExitStack() as held:
        yield held


@pytest.fixture
def client(stack: ExitStack) -> TestClient:
    return build_client(stack)


@pytest.fixture
def backend_client(
    request: pytest.FixtureRequest,
    stack: ExitStack,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
) -> TestClient:
    return build_client_on(stack, monkeypatch, storage_by_backend[request.param])


_ON_EACH_BACKEND = pytest.mark.parametrize("backend_client", _BACKENDS, indirect=True)


class _Recorder:
    """Keeps every response the client reads, so a test can check none of them."""

    def __init__(self, client: TestClient) -> None:
        self.responses: list[Response] = []
        client.event_hooks = {"response": [self.record]}

    def record(self, response: Response) -> None:
        response.read()
        self.responses.append(response)


def _read_body(response: Response, status: int = 200) -> Any:
    assert response.status_code == status, response.text
    return response.json()


def _confirm_problem(response: Response, status: int, slug: str) -> None:
    body = _read_body(response, status)
    assert body["type"] == f"/problems/{slug}", body


def _project_url(name: str = "acme") -> str:
    return f"/api/projects/{name}"


def _describe(client: TestClient, description: str, name: str = "acme") -> Response:
    return patch(client, _project_url(name), {"description": description})


def _rename(client: TestClient, new: str, name: str = "acme") -> Response:
    return patch(client, _project_url(name), {"name": new})


def _wait_for_the_next_second() -> None:
    """Git dates a commit to the second, so a write in the same second could not move an
    update time."""
    time.sleep(1.0 - time.time() % 1.0 + 0.01)


def _read_times(body: Any) -> tuple[str, str]:
    return body["created_at"], body["updated_at"]


def _list_projects(client: TestClient) -> Any:
    return _read_body(get(client, "/api/projects"))


def _list_project_names(client: TestClient, query: str) -> tuple[list[str], int]:
    response = get(client, f"/api/projects?{query}")
    body = _read_body(response)
    assert response.headers["content-type"].startswith(_JSON), response.headers
    return [item["name"] for item in body["items"]], body["total"]


def _count_networks_of(client: TestClient, project: str) -> int:
    listed = [item for item in _list_projects(client)["items"] if item["name"] == project]
    assert listed, f"no listed project is named {project}"
    count: int = listed[0]["network_count"]
    return count


def _list_empty_names(value: Any) -> list[str]:
    if isinstance(value, dict):
        found = [key for key in ("project", "name") if value.get(key) == ""]
        return found + [name for child in value.values() for name in _list_empty_names(child)]
    if isinstance(value, list):
        return [name for child in value for name in _list_empty_names(child)]
    return []


def _confirm_no_empty_project_name(recorder: _Recorder) -> None:
    assert recorder.responses, "no response was recorded, so the check below proves nothing"
    for response in recorder.responses:
        location = response.headers.get("Location", "")
        assert "//" not in location and not location.endswith("/api/projects/"), location
        if response.content:
            assert not _list_empty_names(response.json()), (response.url, response.json())


def _solve(client: TestClient, project: str, network: str) -> str:
    submitted = _read_body(post(client, f"{network_url(project, network)}/runs"), 202)
    run = poll_until_terminal(client, submitted["id"]).json()
    assert run["status"] == "succeeded", run
    run_id: str = run["id"]
    return run_id


def test_a_project_is_created_read_described_and_deleted(client: TestClient) -> None:
    # Act
    created = create_project(client)
    fetched = get(client, _project_url())
    described = _read_body(_describe(client, _DESCRIPTION))
    fetched_after = _read_body(get(client, _project_url()))
    deleted = delete(client, _project_url())
    gone = get(client, _project_url())

    # Assert
    assert created.status_code == 201, created.text
    assert created.headers["Location"] == "/api/projects/acme"
    assert fetched.status_code == 200, fetched.text
    assert described["description"] == _DESCRIPTION
    assert fetched_after["description"] == _DESCRIPTION
    assert deleted.status_code == 204, deleted.text
    assert gone.status_code == 404, gone.text


def test_describing_a_project_moves_its_update_time_and_not_its_creation_time(
    client: TestClient,
) -> None:
    # Arrange
    created_at, updated_at = _read_times(_read_body(create_project(client), 201))
    assert created_at == updated_at
    _wait_for_the_next_second()

    # Act
    described = _read_body(_describe(client, _DESCRIPTION))

    # Assert
    assert described["created_at"] == created_at, described
    assert datetime.fromisoformat(described["updated_at"]) > datetime.fromisoformat(updated_at)


@pytest.mark.parametrize("cascade", ["", "?cascade=false"], ids=["no-cascade", "cascade-false"])
def test_a_project_holding_networks_refuses_deletion(client: TestClient, cascade: str) -> None:
    # Arrange
    create_project(client)
    create_network(client)

    # Act
    response = delete(client, f"{_project_url()}{cascade}")

    # Assert
    _confirm_problem(response, 409, "project-has-networks")


@_ON_EACH_BACKEND
def test_a_project_emptied_of_its_networks_deletes(backend_client: TestClient) -> None:
    # Arrange
    client = backend_client
    create_project(client)
    create_network(client)
    assert delete(client, _project_url()).status_code == 409
    assert delete(client, network_url()).status_code == 204

    # Act
    deleted = delete(client, _project_url())

    # Assert
    assert deleted.status_code == 204, deleted.text
    assert get(client, _project_url()).status_code == 404


@_ON_EACH_BACKEND
def test_a_project_deletes_with_its_networks_when_asked(backend_client: TestClient) -> None:
    # Arrange
    client = backend_client
    create_project(client)
    for network in ("baseline", "peak"):
        create_network(client, network=network)
        add_dispatch_components(client, network=network)
    run_ids = [_solve(client, "acme", network) for network in ("baseline", "peak")]
    _confirm_problem(delete(client, _project_url()), 409, "project-has-networks")

    # Act
    deleted = delete(client, f"{_project_url()}?cascade=true")

    # Assert
    assert deleted.status_code == 204, deleted.text
    assert get(client, _project_url()).status_code == 404
    assert get(client, network_url(network="baseline")).status_code == 404
    assert get(client, network_url(network="peak")).status_code == 404
    answered = [
        (response.status_code, response.json().get("type"))
        for response in (get(client, f"/api/runs/{run_id}/results") for run_id in run_ids)
    ]
    assert answered == [(409, "/problems/results-expired")] * 2, answered


def test_a_cascade_that_is_not_a_boolean_is_refused(client: TestClient) -> None:
    # Arrange
    create_project(client)

    # Act
    response = delete(client, f"{_project_url()}?cascade=sometimes")

    # Assert
    _confirm_problem(response, 422, "validation-failed")


def test_describing_a_project_that_does_not_exist_is_refused(client: TestClient) -> None:
    # Act
    response = _describe(client, _DESCRIPTION, name="ghost")

    # Assert
    _confirm_problem(response, 404, "project-not-found")


@_ON_EACH_BACKEND
def test_a_renamed_project_is_read_under_its_new_name(backend_client: TestClient) -> None:
    # Arrange
    client = backend_client
    created_at, _ = _read_times(_read_body(create_project(client), 201))
    _describe(client, _DESCRIPTION)
    create_network(client)
    _, updated_at = _read_times(_read_body(get(client, _project_url()), 200))
    _wait_for_the_next_second()

    # Act
    renamed = _rename(client, "zenith")

    # Assert
    body = _read_body(renamed)
    assert body["name"] == "zenith", body
    assert renamed.headers.get("Content-Location") == "/api/projects/zenith"
    assert "ETag" not in renamed.headers
    assert body["description"] == _DESCRIPTION
    assert body["created_at"] == created_at
    assert datetime.fromisoformat(body["updated_at"]) > datetime.fromisoformat(updated_at)
    assert _read_body(get(client, _project_url("zenith")))["name"] == "zenith"
    listed = _read_body(get(client, networks_url("zenith")))["items"]
    assert [(item["name"], item["project"]) for item in listed] == [("baseline", "zenith")]
    _confirm_problem(get(client, _project_url()), 404, "project-not-found")
    _confirm_problem(get(client, networks_url()), 404, "project-not-found")


@_ON_EACH_BACKEND
def test_a_name_and_a_description_change_in_one_request(backend_client: TestClient) -> None:
    # Arrange
    client = backend_client
    create_project(client)

    # Act
    response = patch(client, _project_url(), {"name": "zenith", "description": _DESCRIPTION})

    # Assert
    body = _read_body(response)
    assert (body["name"], body["description"]) == ("zenith", _DESCRIPTION), body
    assert response.headers.get("Content-Location") == "/api/projects/zenith"
    assert _read_body(get(client, _project_url("zenith")))["description"] == _DESCRIPTION


@_ON_EACH_BACKEND
def test_the_current_name_alone_changes_nothing(backend_client: TestClient) -> None:
    # Arrange
    client = backend_client
    times = _read_times(_read_body(create_project(client), 201))
    # A second passes first, so a write would move the update time on either backend.
    _wait_for_the_next_second()

    # Act
    response = _rename(client, "acme")

    # Assert
    body = _read_body(response)
    assert body["name"] == "acme", body
    assert "Content-Location" not in response.headers
    assert _read_times(body) == times, body


@_ON_EACH_BACKEND
def test_the_description_a_project_already_holds_changes_nothing(
    backend_client: TestClient,
) -> None:
    # Arrange
    client = backend_client
    create_project(client)
    times = _read_times(_read_body(_describe(client, _DESCRIPTION)))
    _wait_for_the_next_second()

    # Act
    response = _describe(client, _DESCRIPTION)

    # Assert
    assert "Content-Location" not in response.headers
    assert _read_times(_read_body(response)) == times


@pytest.mark.parametrize(
    ("backend_client", "name"),
    [("versioned", "acme"), ("unversioned", "acme"), ("versioned", None)],
    ids=["current-name-versioned", "current-name-unversioned", "null-name"],
    indirect=["backend_client"],
)
def test_the_current_name_or_a_null_name_with_a_description_is_a_description_change(
    backend_client: TestClient, name: str | None
) -> None:
    # Arrange
    client = backend_client
    create_project(client)

    # Act
    response = patch(client, _project_url(), {"name": name, "description": _DESCRIPTION})

    # Assert
    body = _read_body(response)
    assert (body["name"], body["description"]) == ("acme", _DESCRIPTION), body
    assert "Content-Location" not in response.headers


@_ON_EACH_BACKEND
def test_changing_a_project_with_an_empty_body_is_refused_and_keeps_the_stored_one(
    backend_client: TestClient,
) -> None:
    # Arrange
    client = backend_client
    create_project(client)
    _describe(client, _DESCRIPTION)

    # Act
    response = patch(client, _project_url(), {})

    # Assert
    _confirm_problem(response, 422, "validation-failed")
    stored = _read_body(get(client, _project_url()))
    assert (stored["name"], stored["description"]) == ("acme", _DESCRIPTION), stored


def test_the_project_listing_pages_and_reports_a_total(client: TestClient) -> None:
    # Arrange
    for name in ("alpha", "beta", "gamma"):
        create_project(client, name)

    # Act
    body = _read_body(get(client, "/api/projects?limit=2&offset=0"))

    # Assert
    assert body["total"] == 3, body
    assert len(body["items"]) == 2, body
    for item in body["items"]:
        assert datetime.fromisoformat(item["created_at"]) <= datetime.fromisoformat(
            item["updated_at"]
        ), item


@pytest.mark.parametrize("query", ["limit=0", "limit=201", "offset=-1"])
def test_a_paging_query_outside_its_bounds_is_refused(client: TestClient, query: str) -> None:
    # Act
    response = get(client, f"/api/projects?{query}")

    # Assert
    _confirm_problem(response, 422, "validation-failed")


def test_a_search_matches_part_of_a_name_in_any_case_and_counts_only_the_matches(
    client: TestClient,
) -> None:
    # Arrange
    for name in ("Offshore wind", "wind 2030", "Solar"):
        create_project(client, name)

    # Act
    matched = _list_project_names(client, "search=WIND")
    paged = _list_project_names(client, "search=%20wind%20&limit=1&offset=1")

    # Assert
    assert matched == (["Offshore wind", "wind 2030"], 2), matched
    assert paged == (["wind 2030"], 2), paged


def test_a_search_reads_every_character_literally(client: TestClient) -> None:
    # Arrange
    create_project(client, "a_b")
    create_project(client, "aXb")

    # Act
    matched = _list_project_names(client, "search=_b")

    # Assert
    assert matched == (["a_b"], 1), matched


def test_a_blank_search_lists_every_project(client: TestClient) -> None:
    # Arrange
    create_project(client, "acme")

    # Act
    matched = _list_project_names(client, "search=%20")

    # Assert
    assert matched == (["acme"], 1), matched


def test_names_sort_without_regard_to_case_either_way(client: TestClient) -> None:
    # Arrange
    for name in ("Zeta", "alpha", "acme", "Acme"):
        create_project(client, name)

    # Act
    ascending, _ = _list_project_names(client, "sort=name")
    descending, _ = _list_project_names(client, "sort=-name")

    # Assert
    assert ascending == ["Acme", "acme", "alpha", "Zeta"], ascending
    assert descending == ["Zeta", "alpha", "acme", "Acme"], descending


def test_projects_sort_by_how_many_networks_they_hold_ties_by_name(client: TestClient) -> None:
    # Arrange
    create_project(client, "two")
    create_network(client, "two", "first")
    create_network(client, "two", "second")
    create_project(client, "one")
    create_network(client, "one", "only")
    create_project(client, "Beta")
    create_project(client, "alpha")

    # Act
    most_first, _ = _list_project_names(client, "sort=-network_count")
    fewest_first, _ = _list_project_names(client, "sort=network_count")

    # Assert
    assert most_first == ["two", "one", "alpha", "Beta"], most_first
    assert fewest_first == ["alpha", "Beta", "one", "two"], fewest_first


def test_an_unknown_project_sort_is_refused(client: TestClient) -> None:
    # Act
    response = get(client, "/api/projects?sort=size")

    # Assert
    _confirm_problem(response, 422, "validation-failed")
    assert response.headers["content-type"].startswith(_PROBLEM_JSON), response.headers


def test_the_unassigned_project_is_addressed_as_unassigned(client: TestClient) -> None:
    # Arrange
    recorder = _Recorder(client)
    absent = get(client, _project_url(_UNASSIGNED))

    # Act
    created = create_network(client, _UNASSIGNED)
    components = add_dispatch_components(client, _UNASSIGNED)
    project = _read_body(get(client, _project_url(_UNASSIGNED)))
    listed = _read_body(get(client, networks_url(_UNASSIGNED)))["items"]
    fetched = _read_body(get(client, network_url(_UNASSIGNED)))
    submitted = post(client, f"{network_url(_UNASSIGNED)}/runs")
    run = poll_until_terminal(client, _read_body(submitted, 202)["id"]).json()

    # Assert
    assert absent.status_code == 404, absent.text
    body = _read_body(created, 201)
    assert created.headers["Location"] == "/api/projects/_unassigned/networks/baseline"
    assert (body["project"], body["framework"]) == (_UNASSIGNED, "pypsa"), body
    assert [response.status_code for response in components] == [201] * len(components)
    assert project["name"] == _UNASSIGNED, project
    assert [(item["name"], item["project"]) for item in listed] == [("baseline", _UNASSIGNED)]
    assert (fetched["project"], fetched["framework"]) == (_UNASSIGNED, "pypsa"), fetched
    assert submitted.json()["network"]["project"] == _UNASSIGNED
    assert run["status"] == "succeeded", run
    assert run["network"]["project"] == _UNASSIGNED, run
    _confirm_no_empty_project_name(recorder)


def test_a_project_cannot_be_created_under_the_unassigned_project_s_name(
    client: TestClient,
) -> None:
    # Act
    response = create_project(client, _UNASSIGNED)

    # Assert
    _confirm_problem(response, 422, "validation-failed")


def test_the_unassigned_project_takes_a_description(client: TestClient) -> None:
    # Arrange
    recorder = _Recorder(client)
    create_network(client, _UNASSIGNED)

    # Act
    body = _read_body(_describe(client, _DESCRIPTION, name=_UNASSIGNED))

    # Assert
    assert (body["name"], body["description"]) == (_UNASSIGNED, _DESCRIPTION), body
    _confirm_no_empty_project_name(recorder)


@_ON_EACH_BACKEND
def test_the_unassigned_project_is_renamed_with_its_networks(backend_client: TestClient) -> None:
    # Arrange
    client = backend_client
    _read_body(create_network(client, _UNASSIGNED), 201)

    # Act
    response = _rename(client, "Legacy", name=_UNASSIGNED)

    # Assert
    assert _read_body(response)["name"] == "Legacy"
    assert response.headers.get("Content-Location") == "/api/projects/Legacy"
    listed = _read_body(get(client, networks_url("Legacy")))["items"]
    assert [item["name"] for item in listed] == ["baseline"]
    assert get(client, network_url(_UNASSIGNED)).status_code == 404


def test_the_unassigned_project_is_deleted_with_its_networks(client: TestClient) -> None:
    # Arrange
    _read_body(create_network(client, _UNASSIGNED), 201)

    # Act
    response = delete(client, f"{_project_url(_UNASSIGNED)}?cascade=true")

    # Assert
    assert response.status_code == 204, response.text
    assert get(client, network_url(_UNASSIGNED)).status_code == 404


def test_the_unassigned_project_holding_networks_refuses_deletion_without_cascade(
    client: TestClient,
) -> None:
    # Arrange
    _read_body(create_network(client, _UNASSIGNED), 201)

    # Act
    response = delete(client, _project_url(_UNASSIGNED))

    # Assert
    _confirm_problem(response, 409, "project-has-networks")


def test_a_network_created_in_an_absent_unassigned_project_creates_it(
    client: TestClient,
) -> None:
    # Act
    _read_body(create_network(client, _UNASSIGNED), 201)

    # Assert
    assert _count_networks_of(client, _UNASSIGNED) == 1


def test_a_network_copied_into_an_absent_unassigned_project_creates_it(
    client: TestClient,
) -> None:
    # Arrange
    store_dispatch_network(client)

    # Act
    response = post(client, f"{network_url()}:copy", {"name": "loose", "project": _UNASSIGNED})

    # Assert
    assert response.status_code == 201, response.text
    assert _count_networks_of(client, _UNASSIGNED) == 1


def test_a_network_imported_into_an_absent_unassigned_project_creates_it(
    client: TestClient,
) -> None:
    # Arrange
    upload: Response = client.post(
        f"{_project_url(_UNASSIGNED)}/networks:import",
        params={"name": "iberia", "format": "pypsa-netcdf"},
        files={"file": ("example_3.nc", read_upload("example_3.nc"), "application/x-netcdf")},
    )
    location = f"/api/imports/{_read_body(upload, 202)['id']}"

    # Act
    wait_until(
        lambda: get(client, location).json()["status"] in ("succeeded", "failed", "cancelled"),
        "the import's end",
    )

    # Assert
    ended = _read_body(get(client, location))
    assert (ended["status"], ended["project"], ended["name"], ended["file_name"]) == (
        "succeeded",
        _UNASSIGNED,
        "iberia",
        "example_3.nc",
    ), ended
    assert _count_networks_of(client, _UNASSIGNED) == 1


@_ON_EACH_BACKEND
def test_a_warehouse_nothing_has_touched_lists_no_project(backend_client: TestClient) -> None:
    # Act
    body = _list_projects(backend_client)

    # Assert
    assert (body["items"], body["total"]) == ([], 0), body


def test_the_unassigned_project_keeps_its_times_while_it_is_listed_and_fetched(
    client: TestClient,
) -> None:
    # Arrange
    create_network(client, _UNASSIGNED)
    [listed] = [item for item in _list_projects(client)["items"] if item["name"] == _UNASSIGNED]

    # Act
    fetched = _read_body(get(client, _project_url(_UNASSIGNED)))

    # Assert
    assert _read_times(fetched) == _read_times(listed), (fetched, listed)


def test_the_unassigned_project_is_listed_under_its_http_name(client: TestClient) -> None:
    # Arrange
    create_project(client, "acme")
    create_project(client, "Zeta")
    create_network(client, _UNASSIGNED)

    # Act
    body = _list_projects(client)

    # Assert
    assert [item["name"] for item in body["items"]] == [_UNASSIGNED, "acme", "Zeta"], body
