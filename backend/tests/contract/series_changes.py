import re
from dataclasses import dataclass
from typing import Any

import httpx
import pytest

from tests.acceptance.support.alias import Aliases

_PROBLEM_JSON = "application/problem+json"
_REQUEST_NOTE = re.compile(r"request urn:uuid:[0-9a-f-]{36}")
_DEMAND = '{"loads": {"p_set": {"demand": %s}}}'


@dataclass(frozen=True)
class _Network:
    """A network over "t0" and "t1" with bus "zone_1", load "demand", whose p_set is the
    single value 30, and generator "gas"."""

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

    def change(
        self,
        body: str | bytes,
        *,
        params: dict[str, str] | None = None,
        if_match: str | None = None,
        media_type: str = "application/json",
    ) -> httpx.Response:
        headers = {"Content-Type": media_type}
        if if_match is not None:
            headers["If-Match"] = f'"{if_match}"'
        content = body.encode("utf-8") if isinstance(body, str) else body
        return self.client.patch(
            f"{self.path}/series", content=content, params=params, headers=headers
        )


def _create_network(client: httpx.Client, project: str, network: str) -> _Network:
    body = {"name": network, "framework": "PyPSA", "timesteps": ["t0", "t1"]}
    response = client.post(f"/projects/{project}/networks", json=body)
    assert response.status_code == httpx.codes.CREATED, response.text
    path = f"/projects/{project}/networks/{network}"
    operations: list[dict[str, Any]] = [
        {"op": "create", "type": "buses", "name": "zone_1"},
        {"op": "create", "type": "loads", "name": "demand", "body": {"bus": "zone_1", "p_set": 30}},
        {"op": "create", "type": "generators", "name": "gas", "body": {"bus": "zone_1"}},
    ]
    response = client.post(f"{path}/components:batch", json={"operations": operations})
    assert response.status_code == httpx.codes.OK, response.text
    return _Network(client, path)


@pytest.fixture
def network(client: httpx.Client, aliases: Aliases) -> _Network:
    project = aliases.alias("series-changes")
    response = client.post("/projects", json={"name": project})
    assert response.status_code == httpx.codes.CREATED, response.text
    return _create_network(client, project, "baseline")


def _assert_problem(response: httpx.Response, status: int, slug: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    problem: dict[str, Any] = response.json()
    assert problem["type"] == f"/problems/{slug}"
    return problem


def _assert_refused_series(response: httpx.Response, location: str, reason: str) -> None:
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-uploaded-series")
    assert [error["location"] for error in problem["errors"]] == [location]
    assert reason in problem["errors"][0]["message"]


def test_a_change_answers_its_new_version_in_the_body_and_the_etag(network: _Network) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.change(_DEMAND % "[30.0, 20.0]")

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    written = response.json()
    assert written["version_id"] != before
    assert response.headers["etag"] == f'"{written["version_id"]}"'
    assert written["created"] is True
    assert written["changed"] == [{"type": "loads", "attribute": "p_set", "component": "demand"}]


def test_a_change_that_changes_nothing_answers_the_current_version_with_its_etag(
    network: _Network,
) -> None:
    # Arrange
    network.change(_DEMAND % "[30.0, 20.0]")
    current = network.version_id

    # Act
    response = network.change(_DEMAND % "[30.0, 20.0]")

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json()["version_id"] == current
    assert response.json()["created"] is False
    assert response.headers["etag"] == f'"{current}"'


@pytest.mark.parametrize(
    ("body", "location", "reason"),
    [
        (
            '{"loads": {"p_set": {"ghost": [30.0, 20.0]}}}',
            "Load.ghost.p_set",
            "'ghost' is not a component of this network",
        ),
        (
            '{"generators": {"p_nom": {"gas": [30.0, 20.0]}}}',
            "Generator.gas.p_nom",
            "takes no series for 'p_nom'",
        ),
        (_DEMAND % "[30.0]", "Load.demand.p_set", "1 value(s) and this network has 2 timestep(s)"),
        ('{"loads": {"p_set": {"ghost": null}}}', "Load.ghost.p_set", "is not a component"),
        (
            '{"widgets": {"p_set": {"demand": null}}}',
            "widgets.demand.p_set",
            "no component type is addressed as 'widgets'",
        ),
        (_DEMAND % "[30.0, null]", "Load.demand.p_set", "holds null at timestep index 1"),
        (
            '{"loads": {"p_set": {"demand": [30.0, 20.0], "demand": null}}}',
            "Load.demand.p_set",
            "names this series 2 times",
        ),
    ],
    ids=[
        "absent component",
        "attribute that cannot vary",
        "wrong length",
        "removal of an absent component",
        "url token not declared",
        "null inside a series",
        "series named twice",
    ],
)
def test_a_series_the_network_cannot_take_is_422_located_on_that_series(
    network: _Network, body: str, location: str, reason: str
) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.change(body)

    # Assert
    _assert_refused_series(response, location, reason)
    assert network.version_id == before


def test_an_attribute_holding_the_nul_character_is_422_and_writes_nothing(
    network: _Network,
) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.change('{"loads": {"p_set\\u0000x": {"demand": [30.0, 20.0]}}}')

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-uploaded-series")
    assert any("holds the NUL character" in error["message"] for error in problem["errors"])
    assert network.version_id == before


@pytest.mark.parametrize(
    "value", ["true", "false", '"1.5"', '"inf"', '"nan"', '"high"', "[20.0]", '{"a": 1}']
)
def test_a_value_that_is_not_a_number_is_422_located_on_that_series(
    network: _Network, value: str
) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.change(_DEMAND % f"[30.0, {value}]")

    # Assert
    _assert_refused_series(response, "Load.demand.p_set", "not a number at timestep index 1")
    assert network.version_id == before


@pytest.mark.parametrize("series", ['["Infinity", "-Infinity"]', '["NaN", 1]'])
def test_the_three_non_finite_spellings_are_taken_as_numbers(
    network: _Network, series: str
) -> None:
    # Act
    response = network.change(_DEMAND % series)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text


@pytest.mark.parametrize(
    "body",
    [b"{}", b"", b'{"loads": {"p_set": {"demand": 30.0}}}', b'{"loads":'],
    ids=["names no series", "empty", "not a series patch", "not JSON"],
)
def test_a_body_that_is_not_a_series_change_is_422_malformed_and_writes_nothing(
    network: _Network, body: bytes
) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.change(body)

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "malformed-series-change")
    assert network.version_id == before


def test_a_change_in_another_media_type_is_415(network: _Network) -> None:
    # Act
    response = network.change(_DEMAND % "[30.0, 20.0]", media_type="text/csv")

    # Assert
    _assert_problem(response, httpx.codes.UNSUPPORTED_MEDIA_TYPE, "unsupported-media-type")


def test_a_change_saves_the_title_and_description_it_is_given(network: _Network) -> None:
    # Act
    response = network.change(
        _DEMAND % "[30.0, 20.0]",
        params={"title": "Edit demand", "description": "Pasted from a sheet"},
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    version = network.get_version(response.json()["version_id"])
    assert (version["title"], version["description"]) == ("Edit demand", "Pasted from a sheet")


@pytest.mark.parametrize(
    ("params", "title"),
    [({}, "update series"), ({"description": " "}, "update series"), ({"title": "Edit"}, "Edit")],
)
def test_a_change_left_undescribed_keeps_the_servers_title_and_request_note(
    network: _Network, params: dict[str, str], title: str
) -> None:
    # Act
    response = network.change(_DEMAND % "[30.0, 20.0]", params=params)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    version = network.get_version(response.json()["version_id"])
    assert version["title"] == title
    assert _REQUEST_NOTE.fullmatch(version["description"]), version


@pytest.mark.parametrize("title", [" ", "one\ntwo"])
def test_a_change_with_a_blank_title_or_a_line_break_is_422_and_writes_nothing(
    network: _Network, title: str
) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.change(_DEMAND % "[30.0, 20.0]", params={"title": title})

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == ["query.title"]
    assert network.version_id == before


def test_a_change_that_changes_nothing_answers_the_current_version_at_a_stale_if_match(
    network: _Network,
) -> None:
    # Arrange
    stale = network.version_id
    network.change(_DEMAND % "[30.0, 20.0]")
    current = network.version_id

    # Act
    response = network.change(_DEMAND % "[30.0, 20.0]", if_match=stale)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert (response.json()["version_id"], response.json()["created"]) == (current, False)


def test_a_change_that_changes_something_is_412_at_a_stale_if_match(network: _Network) -> None:
    # Arrange
    stale = network.version_id
    network.change(_DEMAND % "[30.0, 20.0]")

    # Act
    response = network.change(_DEMAND % "[30.0, 25.0]", if_match=stale)

    # Assert
    _assert_problem(response, httpx.codes.PRECONDITION_FAILED, "precondition-failed")


def test_a_network_in_the_unassigned_project_takes_a_change(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    network = _create_network(client, "_unassigned", aliases.alias("loose"))
    before = network.version_id

    # Act
    response = network.change(_DEMAND % "[30.0, 20.0]")

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json()["version_id"] != before
    assert network.version_id == response.json()["version_id"]
