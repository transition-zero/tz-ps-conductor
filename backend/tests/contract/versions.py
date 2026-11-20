import re
from dataclasses import dataclass
from typing import Any

import httpx
import pytest

from tests.acceptance.support.alias import Aliases

_PROBLEM_JSON = "application/problem+json"
_REQUEST_NOTE = re.compile(r"request urn:uuid:[0-9a-f-]{36}")
_DISPATCH: list[dict[str, Any]] = [
    {"op": "create", "type": "buses", "name": "zone_1"},
    {
        "op": "create",
        "type": "generators",
        "name": "gas",
        "body": {"bus": "zone_1", "p_nom": 100.0, "marginal_cost": 50.0},
    },
    {"op": "create", "type": "loads", "name": "demand", "body": {"bus": "zone_1", "p_set": 30.0}},
]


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

    def list_version_ids(self) -> list[str]:
        response = self.client.get(f"{self.path}/versions")
        assert response.status_code == httpx.codes.OK, response.text
        return [version["version_id"] for version in response.json()["items"]]

    def send_batch(self, operations: list[dict[str, Any]]) -> str:
        response = self.client.post(
            f"{self.path}/components:batch", json={"operations": operations}
        )
        assert response.status_code == httpx.codes.OK, response.text
        version_id: str = response.json()["version_id"]
        return version_id

    def describe(self, description: str) -> str:
        response = self.client.patch(self.path, json={"description": description})
        assert response.status_code == httpx.codes.OK, response.text
        return self.version_id

    def compare(self, query: str) -> httpx.Response:
        return self.client.get(f"{self.path}/versions:compare?{query}")

    def restore(
        self, version_id: str, body: object = None, if_match: str | None = None
    ) -> httpx.Response:
        headers = {} if if_match is None else {"If-Match": f'"{if_match}"'}
        return self.client.post(
            f"{self.path}/versions/{version_id}:restore", json=body, headers=headers
        )


@pytest.fixture
def project_path(client: httpx.Client, aliases: Aliases) -> str:
    name = aliases.alias("versions")
    response = client.post("/projects", json={"name": name})
    assert response.status_code == httpx.codes.CREATED, response.text
    return f"/projects/{name}"


@pytest.fixture
def network(client: httpx.Client, project_path: str) -> _Network:
    response = client.post(
        f"{project_path}/networks", json={"name": "baseline", "framework": "PyPSA"}
    )
    assert response.status_code == httpx.codes.CREATED, response.text
    created = _Network(client, f"{project_path}/networks/baseline")
    created.send_batch(_DISPATCH)
    return created


def _assert_problem(response: httpx.Response, status: int, slug: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    problem: dict[str, Any] = response.json()
    assert problem["type"] == f"/problems/{slug}"
    return problem


def test_a_comparison_lists_each_component_by_type_with_its_body_and_changed_fields(
    network: _Network,
) -> None:
    # Arrange
    before = network.version_id
    after = network.send_batch(
        [
            {
                "op": "update",
                "type": "generators",
                "name": "gas",
                "body": {"p_nom": 150.0, "marginal_cost": None},
            },
            {"op": "delete", "type": "loads", "name": "demand"},
            {
                "op": "create",
                "type": "generators",
                "name": "wind",
                "body": {"bus": "zone_1", "p_nom": 80.0},
            },
        ]
    )

    # Act
    response = network.compare(f"from={before}&to={after}")

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    body = response.json()
    assert (body["from"]["version_id"], body["to"]["version_id"]) == (before, after)
    assert body["components"] == {
        "generators": {
            "added": [{"name": "wind", "body": {"bus": "zone_1", "p_nom": 80.0}}],
            "removed": [],
            "changed": [
                {
                    "name": "gas",
                    "fields": [
                        {"field": "marginal_cost", "from": 50.0, "to": None},
                        {"field": "p_nom", "from": 100.0, "to": 150.0},
                    ],
                }
            ],
        },
        "loads": {
            "added": [],
            "removed": [{"name": "demand", "body": {"bus": "zone_1", "p_set": 30.0}}],
            "changed": [],
        },
    }
    assert body["summary"] == {"added": 1, "removed": 1, "changed": 1}


def test_a_comparison_naming_a_version_the_network_does_not_hold_answers_404(
    network: _Network,
) -> None:
    # Act
    response = network.compare(f"from={network.version_id}&to=no-such-version")

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "version-not-found")


@pytest.mark.parametrize(
    ("query", "location"), [("to=abc", "query.from"), ("from=abc", "query.to")], ids=["from", "to"]
)
def test_a_comparison_missing_a_version_is_refused_at_its_location(
    network: _Network, query: str, location: str
) -> None:
    # Act
    response = network.compare(query)

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == [location]


def test_a_restore_answers_a_child_of_the_current_version_restored_from_the_version_named(
    network: _Network,
) -> None:
    # Arrange
    original = network.version_id
    edited = network.send_batch([{"op": "delete", "type": "loads", "name": "demand"}])

    # Act
    response = network.restore(original, if_match=edited)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    body = response.json()
    assert response.headers["etag"] == f'"{body["version_id"]}"'
    assert body["parent_version_id"] == edited
    assert body["restored_from"] == original
    assert network.version_id == body["version_id"]


def test_a_restore_is_titled_after_the_version_it_restores_and_described_by_its_request(
    network: _Network,
) -> None:
    # Arrange
    first = network.list_version_ids()[0]

    # Act
    response = network.restore(first)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    body = response.json()
    assert body["title"] == "Restore v1: create network"
    assert _REQUEST_NOTE.fullmatch(body["description"]), body


def test_a_restore_takes_the_title_and_description_sent(network: _Network) -> None:
    # Arrange
    first = network.list_version_ids()[0]

    # Act
    response = network.restore(
        first, {"title": "Back to the empty network", "description": "Starting again"}
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    body = response.json()
    assert (body["title"], body["description"]) == ("Back to the empty network", "Starting again")


@pytest.mark.parametrize("title", ["  ", "Restore\nagain"], ids=["with a blank", "over two lines"])
def test_a_restore_with_a_title_that_is_not_one_line_is_refused(
    network: _Network, title: str
) -> None:
    # Arrange
    first = network.list_version_ids()[0]
    current = network.version_id

    # Act
    response = network.restore(first, {"title": title})

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == ["body.title"]
    assert network.version_id == current


def test_restoring_the_current_version_answers_it_whatever_a_stale_if_match_says(
    network: _Network,
) -> None:
    # Arrange
    read = network.version_id
    current = network.describe("For the 2030 run")
    assert current != read
    count = len(network.list_version_ids())

    # Act
    response = network.restore(current, if_match=read)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json()["version_id"] == current
    assert response.headers["etag"] == f'"{current}"'
    assert len(network.list_version_ids()) == count


def test_a_restore_with_a_stale_if_match_answers_412(network: _Network) -> None:
    # Arrange
    first = network.list_version_ids()[0]
    read = network.version_id
    current = network.describe("For the 2030 run")

    # Act
    response = network.restore(first, if_match=read)

    # Assert
    _assert_problem(response, httpx.codes.PRECONDITION_FAILED, "precondition-failed")
    assert network.version_id == current


def test_restoring_a_version_the_network_does_not_hold_answers_404(network: _Network) -> None:
    # Act
    response = network.restore("no-such-version")

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "version-not-found")


def test_restoring_a_version_of_a_network_that_does_not_exist_answers_404(
    client: httpx.Client, project_path: str
) -> None:
    # Act
    response = client.post(f"{project_path}/networks/elsewhere/versions/no-such-version:restore")

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "network-not-found")
