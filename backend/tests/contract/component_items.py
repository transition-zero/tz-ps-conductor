from dataclasses import dataclass
from typing import Any

import httpx
import pytest

from tests.acceptance.support.alias import Aliases

_JSON = "application/json"
_PROBLEM_JSON = "application/problem+json"
_DISPATCH: list[tuple[str, dict[str, Any]]] = [
    ("buses", {"component_type": "Bus", "name": "zone_1"}),
    (
        "generators",
        {
            "component_type": "Generator",
            "name": "gas",
            "bus": "zone_1",
            "p_nom": 100.0,
            "marginal_cost": 50.0,
        },
    ),
    ("loads", {"component_type": "Load", "name": "demand", "bus": "zone_1", "p_set": 30.0}),
]


@dataclass(frozen=True)
class _Network:
    client: httpx.Client
    path: str

    def read_version_id(self) -> str:
        response = self.client.get(self.path)
        assert response.status_code == httpx.codes.OK, response.text
        version_id: str = response.json()["version_id"]
        return version_id

    def create(self, segment: str, body: dict[str, Any], **arguments: Any) -> httpx.Response:
        return self.client.post(f"{self.path}/components/{segment}", json=body, **arguments)

    def add(self, segment: str, body: dict[str, Any]) -> None:
        response = self.create(segment, body)
        assert response.status_code == httpx.codes.CREATED, response.text

    def add_dispatch(self) -> None:
        for segment, body in _DISPATCH:
            self.add(segment, body)

    def delete(
        self, path: str, *, cascade: bool = False, if_match: str | None = None
    ) -> httpx.Response:
        headers = {} if if_match is None else {"If-Match": f'"{if_match}"'}
        params = {"cascade": "true"} if cascade else None
        return self.client.delete(f"{self.path}/components/{path}", params=params, headers=headers)

    def update(self, segment: str, name: str, body: dict[str, Any]) -> None:
        operation = {"op": "update", "type": segment, "name": name, "body": body}
        response = self.client.post(
            f"{self.path}/components:batch", json={"operations": [operation]}
        )
        assert response.status_code == httpx.codes.OK, response.text

    def list_names(self, segment: str) -> list[str]:
        response = self.client.get(f"{self.path}/components/{segment}")
        assert response.status_code == httpx.codes.OK, response.text
        return [item["name"] for item in response.json()["items"]]

    def read_title(self, version_id: str) -> str:
        response = self.client.get(f"{self.path}/versions/{version_id}")
        assert response.status_code == httpx.codes.OK, response.text
        title: str = response.json()["title"]
        return title


@pytest.fixture
def network(client: httpx.Client, aliases: Aliases) -> _Network:
    project = aliases.alias("items")
    assert client.post("/projects", json={"name": project}).is_success
    created = client.post(
        f"/projects/{project}/networks", json={"name": "baseline", "framework": "PyPSA"}
    )
    assert created.is_success, created.text
    return _Network(client, f"/projects/{project}/networks/baseline")


@pytest.fixture
def dispatch(network: _Network) -> _Network:
    network.add_dispatch()
    return network


def _assert_problem(response: httpx.Response, status: int, slug: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    problem: dict[str, Any] = response.json()
    assert problem["type"] == f"/problems/{slug}", problem
    return problem


def _assert_located(problem: dict[str, Any], location: str) -> None:
    assert [error["location"] for error in problem["errors"]] == [location], problem


def test_a_component_named_with_a_slash_is_created_at_a_location_that_encodes_the_slash(
    network: _Network,
) -> None:
    # Act
    response = network.create("buses", {"component_type": "Bus", "name": "north/south"})

    # Assert
    assert response.status_code == httpx.codes.CREATED, response.text
    assert response.headers["location"] == f"/api{network.path}/components/buses/north%2Fsouth"
    assert response.headers["etag"] == f'"{response.json()["version_id"]}"'


@pytest.mark.parametrize("method", ["GET", "PATCH", "DELETE"])
def test_a_list_url_with_a_trailing_slash_is_redirected_to_the_list(
    dispatch: _Network, method: str
) -> None:
    # Act
    response = dispatch.client.request(
        method, f"{dispatch.path}/components/buses/", follow_redirects=False
    )

    # Assert
    assert response.status_code == httpx.codes.TEMPORARY_REDIRECT, response.text
    assert response.headers["location"].endswith(f"{dispatch.path}/components/buses")


def test_a_component_named_with_the_nul_character_is_refused_at_its_path(
    dispatch: _Network,
) -> None:
    # Act
    response = dispatch.delete("buses/zone%001")

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    _assert_located(problem, "path.component_name")


def test_a_component_under_another_types_url_token_answers_404(dispatch: _Network) -> None:
    # Act
    response = dispatch.delete("generators/zone_1")

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "component-not-found")


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("DELETE", "widgets/w", None),
        ("GET", "widgets", None),
        ("POST", "widgets", {"component_type": "Bus", "name": "w"}),
    ],
    ids=["delete", "list", "create naming a declared type"],
)
def test_a_type_the_framework_does_not_declare_answers_404(
    dispatch: _Network, method: str, path: str, body: dict[str, Any] | None
) -> None:
    # Act
    response = dispatch.client.request(method, f"{dispatch.path}/components/{path}", json=body)

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "component-type-not-found")


def test_a_create_answers_201_with_the_component_its_version_and_no_warnings(
    network: _Network,
) -> None:
    # Act
    response = network.create("buses", {"component_type": "Bus", "name": "zone_1"})

    # Assert
    assert response.status_code == httpx.codes.CREATED, response.text
    assert response.headers["content-type"] == _JSON
    body = response.json()
    assert set(body) == {"version_id", "component", "warnings", "removed"}, body
    assert (body["component"]["component_type"], body["component"]["name"]) == ("Bus", "zone_1")
    assert body["warnings"] == []
    assert body["removed"] == []
    assert response.headers["etag"] == f'"{body["version_id"]}"'
    assert body["version_id"] == network.read_version_id()


def test_a_create_guarded_by_the_version_the_last_create_answered_lands_and_a_stale_one_answers_412(
    network: _Network,
) -> None:
    # Arrange
    created = network.create("buses", {"component_type": "Bus", "name": "zone_1"})
    guard = {"If-Match": f'"{created.json()["version_id"]}"'}

    # Act
    landed = network.create("buses", {"component_type": "Bus", "name": "zone_2"}, headers=guard)
    stale = network.create("buses", {"component_type": "Bus", "name": "zone_3"}, headers=guard)

    # Assert
    assert landed.status_code == httpx.codes.CREATED, landed.text
    _assert_problem(stale, httpx.codes.PRECONDITION_FAILED, "precondition-failed")
    assert network.read_version_id() == landed.json()["version_id"]


def test_a_list_of_one_type_reports_the_version_it_was_read_at_under_an_etag_of_its_own(
    dispatch: _Network,
) -> None:
    # Act
    response = dispatch.client.get(f"{dispatch.path}/components/buses")

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    version_id = response.json()["version_id"]
    assert version_id == dispatch.read_version_id()
    assert response.headers["etag"] != f'"{version_id}"'


def test_a_series_sent_in_a_component_body_is_refused_at_its_attribute(
    dispatch: _Network,
) -> None:
    # Act
    response = dispatch.create(
        "generators",
        {"component_type": "Generator", "name": "solar", "bus": "zone_1", "p_max_pu": [0.1, 0.2]},
    )

    # Assert
    problem = _assert_problem(
        response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-component-attributes"
    )
    _assert_located(problem, "body.p_max_pu")
    assert "solar" not in dispatch.list_names("generators")


@pytest.mark.parametrize("name", [".", ".."])
def test_a_name_a_url_path_cannot_carry_is_refused(network: _Network, name: str) -> None:
    # Act
    response = network.create("buses", {"component_type": "Bus", "name": name})

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "component-name-reserved")
    assert network.list_names("buses") == []


def test_a_name_that_only_starts_with_a_dot_is_created(network: _Network) -> None:
    # Act
    response = network.create("buses", {"component_type": "Bus", "name": ".hidden"})

    # Assert
    assert response.status_code == httpx.codes.CREATED, response.text
    assert network.list_names("buses") == [".hidden"]


def test_a_delete_answers_200_with_no_component_no_warnings_what_it_removed_and_its_version(
    dispatch: _Network,
) -> None:
    # Arrange
    before = dispatch.read_version_id()

    # Act
    response = dispatch.delete("generators/gas")

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    body = response.json()
    assert set(body) == {"version_id", "component", "warnings", "removed"}, body
    assert body["component"] is None
    assert body["warnings"] == []
    assert [(removed["type"], removed["name"]) for removed in body["removed"]] == [
        ("generators", "gas")
    ]
    assert body["version_id"] != before
    assert body["version_id"] == dispatch.read_version_id()
    assert response.headers["etag"] == f'"{body["version_id"]}"'


def test_a_delete_of_a_needed_component_answers_409_locating_every_referrer(
    network: _Network,
) -> None:
    # Arrange
    for name in ("b", "x", "y"):
        network.add("buses", {"component_type": "Bus", "name": name})
    network.add("generators", {"component_type": "Generator", "name": "g", "bus": "b"})
    network.add(
        "links", {"component_type": "Link", "name": "l", "bus0": "x", "bus1": "y", "bus2": "b"}
    )

    # Act
    response = network.delete("buses/b")

    # Assert
    problem = _assert_problem(response, httpx.codes.CONFLICT, "component-has-referrers")
    assert [error["location"] for error in problem["errors"]] == [
        "Generator.g.bus",
        "Link.l.bus2",
    ]


def test_a_delete_warns_of_a_reference_it_leaves_naming_nothing(network: _Network) -> None:
    # Arrange
    network.add("carriers", {"component_type": "Carrier", "name": "wind"})
    network.add("buses", {"component_type": "Bus", "name": "b"})
    network.add(
        "generators", {"component_type": "Generator", "name": "g", "bus": "b", "carrier": "wind"}
    )

    # Act
    response = network.delete("carriers/wind")

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert [(warning["type"], warning["location"]) for warning in response.json()["warnings"]] == [
        ("unresolved-advisory-reference", "Generator.g.carrier")
    ]


def test_a_component_whose_name_holds_a_slash_is_deleted_by_its_path(network: _Network) -> None:
    # Arrange
    network.add("buses", {"component_type": "Bus", "name": "north/south"})

    # Act
    response = network.delete("buses/north/south")

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert network.list_names("buses") == []


@pytest.mark.parametrize(
    ("cascade", "title"),
    [(False, "delete generators gas"), (True, "delete generators gas")],
    ids=["plain", "cascade taking nothing"],
)
def test_a_delete_is_titled_as_a_delete_of_the_component(
    dispatch: _Network, cascade: bool, title: str
) -> None:
    # Act
    response = dispatch.delete("generators/gas", cascade=cascade)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert dispatch.read_title(response.json()["version_id"]) == title


def test_a_cascade_lists_what_it_removed_and_counts_the_referrers_in_its_title(
    network: _Network,
) -> None:
    # Arrange
    network.add("carriers", {"component_type": "Carrier", "name": "wind"})
    network.add("buses", {"component_type": "Bus", "name": "b"})
    network.add("buses", {"component_type": "Bus", "name": "x"})
    network.add(
        "generators", {"component_type": "Generator", "name": "g", "bus": "b", "carrier": "wind"}
    )
    network.add("loads", {"component_type": "Load", "name": "d", "bus": "b"})
    network.add("lines", {"component_type": "Line", "name": "ln", "bus0": "x", "bus1": "b"})
    network.add("shapes", {"component_type": "Shape", "name": "s", "component": "Bus", "idx": "b"})

    # Act
    response = network.delete("buses/b", cascade=True)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    body = response.json()
    assert [f"{removed['type']}/{removed['name']}" for removed in body["removed"]] == [
        "buses/b",
        "generators/g",
        "lines/ln",
        "loads/d",
    ]
    assert [(warning["type"], warning["location"]) for warning in body["warnings"]] == [
        ("unresolved-advisory-reference", "Shape.s.idx")
    ]
    assert network.read_title(body["version_id"]) == "delete buses b and 3 referrers"


def test_a_cascade_that_takes_one_referrer_names_it_in_the_singular(network: _Network) -> None:
    # Arrange
    network.add("buses", {"component_type": "Bus", "name": "b"})
    network.add("generators", {"component_type": "Generator", "name": "g", "bus": "b"})

    # Act
    response = network.delete("buses/b", cascade=True)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert network.read_title(response.json()["version_id"]) == "delete buses b and 1 referrer"


def test_a_delete_of_a_component_the_network_does_not_hold_answers_404_and_writes_nothing(
    dispatch: _Network,
) -> None:
    # Arrange
    before = dispatch.read_version_id()

    # Act
    response = dispatch.delete("generators/wind")

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "component-not-found")
    assert dispatch.read_version_id() == before


@pytest.mark.parametrize("cascade", [False, True], ids=["plain", "cascade"])
def test_a_delete_with_a_stale_if_match_answers_412(dispatch: _Network, cascade: bool) -> None:
    # Arrange
    read = dispatch.read_version_id()
    dispatch.update("generators", "gas", {"marginal_cost": 40.0})
    current = dispatch.read_version_id()

    # Act
    response = dispatch.delete(
        "buses/zone_1" if cascade else "loads/demand", cascade=cascade, if_match=read
    )

    # Assert
    _assert_problem(response, httpx.codes.PRECONDITION_FAILED, "precondition-failed")
    assert dispatch.list_names("loads") == ["demand"]
    assert dispatch.read_version_id() == current


def test_a_stale_if_match_is_answered_before_the_referrers_that_would_block_the_delete(
    dispatch: _Network,
) -> None:
    # Arrange
    read = dispatch.read_version_id()
    dispatch.update("generators", "gas", {"marginal_cost": 40.0})

    # Act
    response = dispatch.delete("buses/zone_1", if_match=read)

    # Assert
    _assert_problem(response, httpx.codes.PRECONDITION_FAILED, "precondition-failed")
