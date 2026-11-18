from dataclasses import dataclass
from typing import Any

import httpx
import pytest

from tests.acceptance.support.alias import Aliases

_PROBLEM_JSON = "application/problem+json"


@dataclass(frozen=True)
class _Network:
    client: httpx.Client
    path: str

    @property
    def version_id(self) -> str:
        response = self.client.get(self.path)
        assert response.status_code == httpx.codes.OK, response.text
        version_id: str = response.json()["version_id"]
        return version_id

    def get_version(self, version_id: str) -> dict[str, Any]:
        response = self.client.get(f"{self.path}/versions/{version_id}")
        assert response.status_code == httpx.codes.OK, response.text
        version: dict[str, Any] = response.json()
        return version

    def add_loads(self, names: list[str]) -> None:
        operations: list[dict[str, Any]] = [{"op": "create", "type": "buses", "name": "zone_1"}]
        operations += [
            {"op": "create", "type": "loads", "name": name, "body": {"bus": "zone_1"}}
            for name in names
        ]
        response = self.client.post(
            f"{self.path}/components:batch", json={"operations": operations}
        )
        assert response.status_code == httpx.codes.OK, response.text

    def write_load_series(self, names: list[str], values: list[float]) -> None:
        body = {"loads": {"p_set": dict.fromkeys(names, values)}}
        response = self.client.patch(f"{self.path}/series", json=body)
        assert response.status_code == httpx.codes.OK, response.text

    def replace(self, body: object, if_match: str | None = None) -> httpx.Response:
        headers = {} if if_match is None else {"If-Match": f'"{if_match}"'}
        return self.client.put(f"{self.path}/timesteps", json=body, headers=headers)

    def slice(self, body: object, if_match: str | None = None) -> httpx.Response:
        headers = {} if if_match is None else {"If-Match": f'"{if_match}"'}
        return self.client.post(f"{self.path}/timesteps:slice", json=body, headers=headers)


@pytest.fixture
def project_path(client: httpx.Client, aliases: Aliases) -> str:
    name = aliases.alias("timesteps")
    response = client.post("/projects", json={"name": name})
    assert response.status_code == httpx.codes.CREATED, response.text
    return f"/projects/{name}"


@pytest.fixture
def network(client: httpx.Client, project_path: str) -> _Network:
    body = {"name": "baseline", "framework": "PyPSA", "timesteps": ["t0", "t1", "t2"]}
    response = client.post(f"{project_path}/networks", json=body)
    assert response.status_code == httpx.codes.CREATED, response.text
    return _Network(client, f"{project_path}/networks/baseline")


@pytest.fixture
def network_with_series(network: _Network) -> _Network:
    network.add_loads(["demand"])
    network.write_load_series(["demand"], [30.0, 20.0, 10.0])
    return network


def _assert_problem(response: httpx.Response, status: int, slug: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    problem: dict[str, Any] = response.json()
    assert problem["type"] == f"/problems/{slug}"
    return problem


def _assert_answers_new_version(response: httpx.Response, before: str) -> str:
    assert response.status_code == httpx.codes.OK, response.text
    version_id: str = response.json()["version_id"]
    assert version_id != before
    assert response.headers["etag"] == f'"{version_id}"'
    return version_id


def _assert_answers_version(response: httpx.Response, version_id: str) -> None:
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json()["version_id"] == version_id
    assert response.headers["etag"] == f'"{version_id}"'


def test_a_replace_answers_a_new_version_titled_as_one(network: _Network) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.replace({"timesteps": ["a", "b"]})

    # Assert
    version_id = _assert_answers_new_version(response, before)
    assert network.get_version(version_id)["title"] == "replace timesteps"


def test_a_replace_saves_the_title_it_is_given(network: _Network) -> None:
    # Act
    response = network.replace({"timesteps": ["a", "b"], "title": "Edit time axis"})

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert network.get_version(response.json()["version_id"])["title"] == "Edit time axis"


def test_a_replace_with_the_held_axis_answers_the_current_version(
    network_with_series: _Network,
) -> None:
    # Arrange
    before = network_with_series.version_id

    # Act
    response = network_with_series.replace({"timesteps": ["t0", "t1", "t2"]})

    # Assert
    _assert_answers_version(response, before)


def test_a_replace_while_a_series_is_held_is_refused_naming_the_series(
    network_with_series: _Network,
) -> None:
    # Act
    response = network_with_series.replace({"timesteps": ["a", "b", "c"]})

    # Assert
    problem = _assert_problem(response, httpx.codes.CONFLICT, "timesteps-have-series")
    assert [error["location"] for error in problem["errors"]] == ["Load.demand.p_set"]


def test_a_refusal_counts_every_series_in_the_way_and_lists_the_first_20(
    network: _Network,
) -> None:
    # Arrange
    names = [f"load_{index:02d}" for index in range(25)]
    network.add_loads(names)
    network.write_load_series(names, [1.0, 2.0, 3.0])

    # Act
    response = network.replace({"timesteps": ["a", "b", "c"]})

    # Assert
    problem = _assert_problem(response, httpx.codes.CONFLICT, "timesteps-have-series")
    locations = [error["location"] for error in problem["errors"]]
    assert len(set(locations)) == 20, locations
    assert all(
        location.startswith("Load.load_") and location.endswith(".p_set") for location in locations
    ), locations
    assert "25 input series" in problem["detail"]


def test_a_replace_with_a_stale_if_match_answers_412(network_with_series: _Network) -> None:
    # Arrange
    read = network_with_series.version_id
    network_with_series.write_load_series(["demand"], [1.0, 2.0, 3.0])

    # Act
    response = network_with_series.replace({"timesteps": ["t0", "t1", "t2", "t3"]}, read)

    # Assert
    _assert_problem(response, httpx.codes.PRECONDITION_FAILED, "precondition-failed")


@pytest.mark.parametrize(
    "body",
    [
        {"timesteps": ["t0", "t1", "t0"]},
        {"timesteps": ["t0", " "]},
        {},
        {"timesteps": None},
        {"timesteps": ["t0", 1]},
        {"timesteps": ["t0"], "description": "x"},
    ],
    ids=[
        "a repeated label",
        "a blank label",
        "no timesteps",
        "a null axis",
        "a number label",
        "another member",
    ],
)
def test_a_replace_body_that_is_not_a_set_of_distinct_labels_is_refused(
    network: _Network, body: object
) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.replace(body)

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    assert network.version_id == before


def test_a_replace_on_a_network_that_does_not_exist_answers_404(
    client: httpx.Client, project_path: str
) -> None:
    # Act
    response = client.put(f"{project_path}/networks/ghost/timesteps", json={"timesteps": ["a"]})

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "network-not-found")


def test_a_slice_answers_a_new_unsolved_version_titled_as_one(
    network_with_series: _Network,
) -> None:
    # Arrange
    before = network_with_series.version_id

    # Act
    response = network_with_series.slice({"keep": ["t0", "t2"]})

    # Assert
    version_id = _assert_answers_new_version(response, before)
    assert response.json()["status"] == "not_run"
    version = network_with_series.get_version(version_id)
    assert version["title"] == "slice timesteps"
    assert version["parent_version_id"] == before


def test_a_slice_that_keeps_every_label_answers_the_current_version(
    network_with_series: _Network,
) -> None:
    # Arrange
    before = network_with_series.version_id

    # Act
    response = network_with_series.slice({"keep": ["t0", "t1", "t2"]})

    # Assert
    _assert_answers_version(response, before)


@pytest.mark.parametrize(
    ("body", "location"),
    [
        ({"keep": ["t0", "t9"]}, "body.keep.1"),
        ({"keep": ["t2", "t0"]}, "body.keep.1"),
        ({"keep": ["t0", "t0"]}, "body.keep"),
        ({"keep": []}, "body.keep"),
        ({}, "body.keep"),
        ({"keep": ["t0"], "timesteps": []}, "body.timesteps"),
    ],
    ids=[
        "a label not on it",
        "labels out of order",
        "a repeated label",
        "nothing kept",
        "no keep",
        "another member",
    ],
)
def test_a_slice_the_axis_cannot_take_is_refused_at_its_location(
    network_with_series: _Network, body: object, location: str
) -> None:
    # Arrange
    before = network_with_series.version_id

    # Act
    response = network_with_series.slice(body)

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == [location]
    assert network_with_series.version_id == before


def test_a_slice_with_a_stale_if_match_answers_412_before_its_labels_are_checked(
    network_with_series: _Network,
) -> None:
    # Arrange
    read = network_with_series.version_id
    network_with_series.write_load_series(["demand"], [1.0, 2.0, 3.0])

    # Act
    response = network_with_series.slice({"keep": ["t9"]}, read)

    # Assert
    _assert_problem(response, httpx.codes.PRECONDITION_FAILED, "precondition-failed")


def test_a_slice_on_a_network_that_does_not_exist_answers_404(
    client: httpx.Client, project_path: str
) -> None:
    # Act
    response = client.post(f"{project_path}/networks/ghost/timesteps:slice", json={"keep": ["a"]})

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "network-not-found")
