from dataclasses import dataclass
from typing import Any

import httpx
import pytest
import yaml
from jsonschema import Draft202012Validator
from tz_ps_testing.paths import REPOSITORY

from tests.acceptance.support.alias import Aliases

_CONTRACT = yaml.safe_load(
    (REPOSITORY / "contracts" / "openapi" / "core-api.yaml").read_text(encoding="utf-8")
)
_JSON = "application/json"
_PROBLEM_JSON = "application/problem+json"


@dataclass(frozen=True)
class _Network:
    client: httpx.Client
    path: str

    def add_bus(self, name: str) -> None:
        response = self.client.post(
            f"{self.path}/components/buses", json={"component_type": "Bus", "name": name}
        )
        assert response.status_code == httpx.codes.CREATED, response.text

    def rename_bus(self, name: str, new_name: str) -> httpx.Response:
        operation = {"op": "update", "type": "buses", "name": name, "body": {"name": new_name}}
        return self.client.post(f"{self.path}/components:batch", json={"operations": [operation]})


@pytest.fixture
def network(client: httpx.Client, aliases: Aliases) -> _Network:
    project = aliases.alias("renames")
    assert client.post("/projects", json={"name": project}).is_success
    created = client.post(
        f"/projects/{project}/networks",
        json={"name": "baseline", "framework": "PyPSA", "timesteps": ["2030-01-01T00:00:00"]},
    )
    assert created.is_success, created.text
    built = _Network(client, f"/projects/{project}/networks/baseline")
    built.add_bus("zone_1")
    return built


def _validate_against_contract(schema: str, body: Any) -> None:
    rooted = {"$ref": f"#/components/schemas/{schema}", "components": _CONTRACT["components"]}
    Draft202012Validator(rooted).validate(body)


def _assert_problem(response: httpx.Response, status: int, slug: str) -> None:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    problem = response.json()
    assert problem["type"] == f"/problems/{slug}"
    _validate_against_contract("Error", problem)


def test_a_rename_answers_200_with_the_renamed_component_and_the_version(
    network: _Network,
) -> None:
    # Act
    response = network.rename_bus("zone_1", "north")

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.headers["content-type"] == _JSON
    body = response.json()
    _validate_against_contract("ComponentBatchWrite", body)
    assert [
        (component["component_type"], component["name"]) for component in body["components"]
    ] == [("Bus", "north")]
    assert body["warnings"] == []
    assert response.headers["etag"] == f'"{body["version_id"]}"'
    current = network.client.get(network.path)
    assert current.json()["version_id"] == body["version_id"]


def test_a_rename_onto_a_taken_name_answers_409_component_exists(network: _Network) -> None:
    # Arrange
    network.add_bus("zone_2")

    # Act
    response = network.rename_bus("zone_1", "zone_2")

    # Assert
    _assert_problem(response, httpx.codes.CONFLICT, "component-exists")


@pytest.mark.parametrize("name", [".", ".."])
def test_a_rename_to_a_name_no_path_can_reach_answers_422_component_name_reserved(
    network: _Network, name: str
) -> None:
    # Act
    response = network.rename_bus("zone_1", name)

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "component-name-reserved")
