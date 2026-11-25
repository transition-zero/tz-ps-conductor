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


@pytest.fixture
def calliope_network(client: httpx.Client, aliases: Aliases) -> _Network:
    """A Calliope network with node "region1", supply tech "ccgt" and tech node
    "ccgt@region1"."""
    project = aliases.alias("calliope-components")
    assert client.post("/projects", json={"name": project}).is_success
    created = client.post(
        f"/projects/{project}/networks", json={"name": "baseline", "framework": "calliope"}
    )
    assert created.is_success, created.text
    path = f"/projects/{project}/networks/baseline"
    operations = [
        {"op": "create", "type": "nodes", "name": "region1"},
        {"op": "create", "type": "techs", "name": "ccgt", "body": {"base_tech": "supply"}},
        {
            "op": "create",
            "type": "tech_nodes",
            "name": "ccgt@region1",
            "body": {"tech": "ccgt", "node": "region1"},
        },
    ]
    written = client.post(f"{path}/components:batch", json={"operations": operations})
    assert written.status_code == httpx.codes.OK, written.text
    return _Network(client, path)


def _count_versions(network: _Network) -> int:
    response = network.client.get(f"{network.path}/versions")
    assert response.status_code == httpx.codes.OK, response.text
    return len(response.json()["items"])


@pytest.mark.parametrize(
    ("attribute", "value"),
    [
        ("flow_cap_max", "lots"),
        ("cost_flow_cap[costs=monetary]", True),
        ("flow_cap_max[techs=ccgt]", 1.0),
        ("made_up[carriers=power]", 1.0),
    ],
)
def test_a_calliope_create_holding_a_value_the_attribute_refuses_is_422_located_in_the_body(
    calliope_network: _Network, attribute: str, value: object
) -> None:
    # Arrange
    body = {"component_type": "Tech", "name": "gas", "base_tech": "supply", attribute: value}

    # Act
    response = calliope_network.client.post(f"{calliope_network.path}/components/techs", json=body)

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-component-attributes")
    problem = response.json()
    assert [error["location"] for error in problem["errors"]] == [f"body.{attribute}"]
    assert problem["errors"][0]["message"] in problem["detail"]


def test_a_calliope_create_that_breaks_a_network_rule_is_422_located_at_the_component(
    calliope_network: _Network,
) -> None:
    # Arrange
    before = _count_versions(calliope_network)

    # Act
    response = calliope_network.client.post(
        f"{calliope_network.path}/components/globals",
        json={"component_type": "Global", "name": "settings"},
    )

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-network-values")
    assert [error["location"] for error in response.json()["errors"]] == ["Global.settings.name"]
    assert _count_versions(calliope_network) == before


def test_a_calliope_global_math_naming_conductor_constraints_is_422_located_at_its_math(
    calliope_network: _Network,
) -> None:
    # Arrange
    before = _count_versions(calliope_network)

    # Act
    response = calliope_network.client.post(
        f"{calliope_network.path}/components/globals",
        json={
            "component_type": "Global",
            "name": "global",
            "math": "conductor_constraints: null",
        },
    )

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-network-values")
    assert [error["location"] for error in response.json()["errors"]] == ["Global.global.math"]
    assert _count_versions(calliope_network) == before


def test_a_calliope_rename_of_a_tech_alone_is_422_at_its_tech_node_and_with_it_is_200(
    calliope_network: _Network,
) -> None:
    # Arrange
    rename_tech = {"op": "update", "type": "techs", "name": "ccgt", "body": {"name": "gas"}}
    rename_tech_node = {
        "op": "update",
        "type": "tech_nodes",
        "name": "ccgt@region1",
        "body": {"name": "gas@region1"},
    }
    batch = f"{calliope_network.path}/components:batch"

    # Act
    alone = calliope_network.client.post(batch, json={"operations": [rename_tech]})
    together = calliope_network.client.post(
        batch, json={"operations": [rename_tech, rename_tech_node]}
    )

    # Assert
    _assert_problem(alone, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-network-values")
    assert [error["location"] for error in alone.json()["errors"]] == ["TechNode.ccgt@region1.name"]
    assert together.status_code == httpx.codes.OK, together.text
