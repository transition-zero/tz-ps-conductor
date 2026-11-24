from dataclasses import dataclass
from typing import Any

import httpx
import pytest

from tests.acceptance.support.alias import Aliases

_PROBLEM_JSON = "application/problem+json"
_DISPATCH: list[dict[str, Any]] = [
    {"op": "create", "type": "buses", "name": "zone_1"},
    {"op": "create", "type": "generators", "name": "gas", "body": {"bus": "zone_1"}},
    {"op": "create", "type": "loads", "name": "demand", "body": {"bus": "zone_1"}},
]
_BUS_B_AND_ITS_REFERRERS: list[dict[str, Any]] = [
    {"op": "create", "type": "buses", "name": "b"},
    {"op": "create", "type": "buses", "name": "x"},
    {"op": "create", "type": "buses", "name": "y"},
    {"op": "create", "type": "generators", "name": "g", "body": {"bus": "b"}},
    {"op": "create", "type": "loads", "name": "d", "body": {"bus": "b"}},
    {"op": "create", "type": "lines", "name": "ln", "body": {"bus0": "x", "bus1": "b"}},
    {"op": "create", "type": "links", "name": "l", "body": {"bus0": "y", "bus1": "b", "bus2": "b"}},
    {"op": "create", "type": "shapes", "name": "s", "body": {"component": "Bus", "idx": "b"}},
]


@dataclass(frozen=True)
class _Network:
    client: httpx.Client
    path: str

    def apply(self, operations: list[dict[str, Any]]) -> str:
        response = self.client.post(
            f"{self.path}/components:batch", json={"operations": operations}
        )
        assert response.status_code == httpx.codes.OK, response.text
        version_id: str = response.json()["version_id"]
        return version_id

    def read_referrers(self, params: dict[str, str]) -> httpx.Response:
        return self.client.get(f"{self.path}/components:referrers", params=params)

    def read_version_id(self) -> str:
        response = self.client.get(self.path)
        assert response.status_code == httpx.codes.OK, response.text
        version_id: str = response.json()["version_id"]
        return version_id


@pytest.fixture
def network(client: httpx.Client, aliases: Aliases) -> _Network:
    project = aliases.alias("referrers")
    assert client.post("/projects", json={"name": project}).is_success
    created = client.post(
        f"/projects/{project}/networks", json={"name": "baseline", "framework": "PyPSA"}
    )
    assert created.is_success, created.text
    return _Network(client, f"/projects/{project}/networks/baseline")


@pytest.fixture
def dispatch(network: _Network) -> _Network:
    network.apply(_DISPATCH)
    return network


def _read_ok(network: _Network, params: dict[str, str]) -> dict[str, Any]:
    response = network.read_referrers(params)
    assert response.status_code == httpx.codes.OK, response.text
    assert response.headers["etag"] == f'"{response.json()["version_id"]}"'
    body: dict[str, Any] = response.json()
    return body


def _list_references(entries: list[dict[str, str]]) -> list[str]:
    return [f"{entry['type']}/{entry['name']}/{entry['attribute']}" for entry in entries]


def _list_components(entries: list[dict[str, str]]) -> list[str]:
    return [f"{entry['type']}/{entry['name']}" for entry in entries]


def _assert_problem(response: httpx.Response, status: int, slug: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    problem: dict[str, Any] = response.json()
    assert problem["type"] == f"/problems/{slug}", problem
    return problem


def test_the_read_answers_each_kind_of_referrer_at_the_current_version(network: _Network) -> None:
    # Arrange
    current = network.apply(_BUS_B_AND_ITS_REFERRERS)

    # Act
    body = _read_ok(network, {"type": "buses", "name": "b"})

    # Assert
    assert body["version_id"] == current
    assert _list_references(body["required"]) == [
        "generators/g/bus",
        "lines/ln/bus1",
        "links/l/bus1",
        "links/l/bus2",
        "loads/d/bus",
    ]
    assert _list_components(body["cascade"]) == [
        "generators/g",
        "lines/ln",
        "links/l",
        "loads/d",
    ]
    assert _list_references(body["advisory"]) == ["shapes/s/idx"]


def test_a_delete_with_cascade_removes_exactly_the_cascade_the_read_answered(
    network: _Network,
) -> None:
    # Arrange
    network.apply(_BUS_B_AND_ITS_REFERRERS)
    cascade = _list_components(_read_ok(network, {"type": "buses", "name": "b"})["cascade"])

    # Act
    response = network.client.delete(
        f"{network.path}/components/buses/b", params={"cascade": "true"}
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert _list_components(response.json()["removed"]) == ["buses/b", *cascade]


def test_a_component_whose_name_holds_a_colon_and_a_slash_is_read_by_its_name(
    network: _Network,
) -> None:
    # Arrange
    bus = "north/ES3:referrers"
    network.apply(
        [
            {"op": "create", "type": "buses", "name": bus},
            {"op": "create", "type": "generators", "name": "g", "body": {"bus": bus}},
        ]
    )

    # Act
    body = _read_ok(network, {"type": "buses", "name": bus})

    # Assert
    assert _list_references(body["required"]) == ["generators/g/bus"]


def test_the_read_at_an_earlier_version_answers_that_versions_referrers(
    dispatch: _Network,
) -> None:
    # Arrange
    before = dispatch.read_version_id()
    dispatch.apply([{"op": "delete", "type": "generators", "name": "gas"}])

    # Act
    body = _read_ok(dispatch, {"type": "buses", "name": "zone_1", "version": before})

    # Assert
    assert body["version_id"] == before
    assert _list_references(body["required"]) == ["generators/gas/bus", "loads/demand/bus"]


@pytest.mark.parametrize(
    ("params", "status", "slug"),
    [
        ({"type": "generators", "name": "wind"}, httpx.codes.NOT_FOUND, "component-not-found"),
        (
            {"type": "widgets", "name": "w"},
            httpx.codes.UNPROCESSABLE_ENTITY,
            "unknown-component-type",
        ),
    ],
    ids=["component the network does not hold", "type the framework does not declare"],
)
def test_a_read_that_names_nothing_the_network_can_hold_is_refused(
    dispatch: _Network, params: dict[str, str], status: int, slug: str
) -> None:
    # Act
    response = dispatch.read_referrers(params)

    # Assert
    _assert_problem(response, status, slug)


@pytest.mark.parametrize(
    ("params", "missing"),
    [({"type": "buses"}, "name"), ({"name": "zone_1"}, "type")],
    ids=["name", "type"],
)
def test_a_read_missing_a_query_parameter_is_refused_at_it(
    dispatch: _Network, params: dict[str, str], missing: str
) -> None:
    # Act
    response = dispatch.read_referrers(params)

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == [f"query.{missing}"]
