import re
from dataclasses import dataclass
from typing import Any

import httpx
import pytest

from tests.acceptance.support.alias import Aliases

_PROBLEM_JSON = "application/problem+json"
_ITEM = "loads/p_set/demand"
_PUT = "put"
_DELETE = "delete"
_READ = "read"
_DEMAND_P_SET = {"type": "loads", "attribute": "p_set", "component": "demand"}


@dataclass(frozen=True)
class _Network:
    """The network over "t0" and "t1" with bus "zone_1" and load "demand", whose p_set is
    the single value 30. An item path is "<url token>/<attribute>/<component name>",
    sent as written, so a test percent-encodes a segment itself."""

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

    def get_version(self, version_id: str) -> dict[str, Any]:
        response = self.client.get(f"{self.path}/versions/{version_id}")
        assert response.status_code == httpx.codes.OK, response.text
        version: dict[str, Any] = response.json()
        return version

    def put(
        self,
        item: str,
        values: list[Any],
        *,
        params: dict[str, str] | None = None,
        if_match: str | None = None,
    ) -> httpx.Response:
        headers = {} if if_match is None else {"If-Match": f'"{if_match}"'}
        return self.client.put(
            f"{self.path}/series/{item}", json={"values": values}, params=params, headers=headers
        )

    def delete(
        self, item: str, *, params: dict[str, str] | None = None, if_match: str | None = None
    ) -> httpx.Response:
        headers = {} if if_match is None else {"If-Match": f'"{if_match}"'}
        return self.client.delete(f"{self.path}/series/{item}", params=params, headers=headers)

    def read(self, item: str) -> httpx.Response:
        return self.client.get(f"{self.path}/series/{item}")

    def send(self, method: str, item: str) -> httpx.Response:
        if method == _PUT:
            return self.put(item, [30.0, 20.0])
        if method == _DELETE:
            return self.delete(item)
        return self.read(item)


@pytest.fixture
def network(client: httpx.Client, aliases: Aliases) -> _Network:
    project = aliases.alias("series-items")
    response = client.post("/projects", json={"name": project})
    assert response.status_code == httpx.codes.CREATED, response.text
    body = {"name": "baseline", "framework": "PyPSA", "timesteps": ["t0", "t1"]}
    response = client.post(f"/projects/{project}/networks", json=body)
    assert response.status_code == httpx.codes.CREATED, response.text
    path = f"/projects/{project}/networks/baseline"
    operations: list[dict[str, Any]] = [
        {"op": "create", "type": "buses", "name": name} for name in ("zone_1", "a", "b", "c")
    ]
    operations += [
        {"op": "create", "type": "loads", "name": "demand", "body": {"bus": "zone_1", "p_set": 30}},
        {
            "op": "create",
            "type": "links",
            "name": "l",
            "body": {"bus0": "a", "bus1": "b", "bus2": "c"},
        },
    ]
    response = client.post(f"{path}/components:batch", json={"operations": operations})
    assert response.status_code == httpx.codes.OK, response.text
    return _Network(client, path)


def _assert_problem(response: httpx.Response, status: int, slug: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    problem: dict[str, Any] = response.json()
    assert problem["type"] == f"/problems/{slug}"
    return problem


def _assert_names_version(response: httpx.Response, version_id: str) -> None:
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json()["version_id"] == version_id
    assert response.headers["etag"] == f'"{version_id}"'


def test_a_put_answers_a_new_version_and_its_series_reads_back_as_written(
    network: _Network,
) -> None:
    # Arrange
    before = network.version_id

    # Act
    written = network.put(_ITEM, [30.0, "Infinity"])
    read = network.read(_ITEM)

    # Assert
    version_id = written.json()["version_id"]
    assert version_id != before
    _assert_names_version(written, network.version_id)
    _assert_names_version(read, version_id)
    assert read.json()["values"] == [30.0, "Infinity"]
    assert read.json()["timesteps"] == ["t0", "t1"]


def test_each_write_makes_exactly_one_version_and_one_that_changes_nothing_makes_none(
    network: _Network,
) -> None:
    # Arrange
    before = network.list_version_ids()

    # Act
    first = network.put(_ITEM, [30.0, 20.0])
    again = network.put(_ITEM, [30.0, 20.0])
    after_again = network.list_version_ids()
    removed = network.delete(_ITEM)

    # Assert
    assert first.json()["created"] is True
    assert first.json()["changed"] == [_DEMAND_P_SET]
    assert first.json()["unchanged"] == []
    assert after_again == [*before, first.json()["version_id"]]
    assert again.json()["created"] is False
    assert again.json()["version_id"] == first.json()["version_id"]
    assert again.json()["changed"] == []
    assert again.json()["unchanged"] == [_DEMAND_P_SET]
    assert network.list_version_ids() == [*after_again, removed.json()["version_id"]]


def test_a_delete_answers_its_version_in_the_body_and_the_etag(network: _Network) -> None:
    # Arrange
    network.put(_ITEM, [30.0, 20.0])

    # Act
    response = network.delete(_ITEM)

    # Assert
    _assert_names_version(response, network.version_id)


@pytest.mark.parametrize("method", [_PUT, _DELETE])
def test_a_write_saves_the_title_and_description_it_is_given(
    network: _Network, method: str
) -> None:
    # Arrange
    network.put(_ITEM, [30.0, 20.0])
    params = {"title": "Upload p_set", "description": "Forward fill, 2 values filled"}

    # Act
    if method == _PUT:
        response = network.put(_ITEM, [5.0, 5.0], params=params)
    else:
        response = network.delete(_ITEM, params=params)

    # Assert
    version = network.get_version(response.json()["version_id"])
    assert (version["title"], version["description"]) == (
        "Upload p_set",
        "Forward fill, 2 values filled",
    )


@pytest.mark.parametrize(
    ("method", "params", "title"),
    [
        (_PUT, {}, "update series loads demand p_set"),
        (_PUT, {"description": ""}, "update series loads demand p_set"),
        (_PUT, {"title": "Upload", "description": " "}, "Upload"),
        (_DELETE, {}, "delete series loads demand p_set"),
        (_DELETE, {"description": "  "}, "delete series loads demand p_set"),
    ],
)
def test_a_write_left_undescribed_keeps_the_servers_title_and_request_note(
    network: _Network, method: str, params: dict[str, str], title: str
) -> None:
    # Arrange
    network.put(_ITEM, [30.0, 20.0])

    # Act
    if method == _PUT:
        response = network.put(_ITEM, [5.0, 5.0], params=params)
    else:
        response = network.delete(_ITEM, params=params)

    # Assert
    version = network.get_version(response.json()["version_id"])
    assert version["title"] == title
    assert re.fullmatch(r"request urn:uuid:[0-9a-f-]{36}", version["description"])


@pytest.mark.parametrize(
    ("method", "title"),
    [
        (_PUT, ""),
        (_PUT, "  "),
        (_PUT, "line one\ntwo"),
        (_PUT, "line one\rtwo"),
        (_DELETE, " "),
        (_DELETE, "line one\n"),
        (_PUT, "line one\x00two"),
        (_DELETE, "line one\x00two"),
    ],
)
def test_a_write_with_a_title_no_version_can_keep_is_422_and_writes_nothing(
    network: _Network, method: str, title: str
) -> None:
    """A version keeps the first line of its title, so one with a line break is refused,
    as the batch refuses it. No backend stores the NUL character."""
    # Arrange
    network.put(_ITEM, [30.0, 20.0])
    before = network.version_id

    # Act
    if method == _PUT:
        response = network.put(_ITEM, [5.0, 5.0], params={"title": title})
    else:
        response = network.delete(_ITEM, params={"title": title})

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == ["query.title"]
    assert network.version_id == before


@pytest.mark.parametrize("method", [_READ, _DELETE])
def test_a_series_the_network_does_not_hold_is_404_series_not_found(
    network: _Network, method: str
) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.send(method, _ITEM)

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "series-not-found")
    assert network.version_id == before


@pytest.mark.parametrize("method", [_READ, _DELETE, _PUT])
def test_a_component_the_network_does_not_hold_is_404_component_not_found(
    network: _Network, method: str
) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.send(method, "loads/p_set/ghost")

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "component-not-found")
    assert network.version_id == before


@pytest.mark.parametrize("method", [_READ, _PUT, _DELETE])
@pytest.mark.parametrize(
    ("item", "location"),
    [
        ("loads/p_set%00x/demand", "path.attribute"),
        ("loads/p_set/dem%00and", "path.component_name"),
    ],
)
def test_a_path_naming_the_nul_character_is_422_and_writes_nothing(
    network: _Network, method: str, item: str, location: str
) -> None:
    """No backend stores the NUL character, so no series is named by one."""
    # Arrange
    before = network.version_id

    # Act
    response = network.send(method, item)

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    assert [error["location"] for error in problem["errors"]] == [location]
    assert network.version_id == before


@pytest.mark.parametrize("method", [_READ, _DELETE, _PUT])
def test_a_url_token_the_framework_does_not_declare_is_404_component_type_not_found(
    network: _Network, method: str
) -> None:
    # Act
    response = network.send(method, "widgets/p_set/demand")

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "component-type-not-found")


@pytest.mark.parametrize("method", [_PUT, _DELETE])
def test_a_write_naming_a_version_the_network_has_moved_past_is_412(
    network: _Network, method: str
) -> None:
    # Arrange
    network.put(_ITEM, [30.0, 20.0])
    read = network.version_id
    network.put(_ITEM, [10.0, 10.0])
    before = network.version_id

    # Act
    if method == _PUT:
        response = network.put(_ITEM, [5.0, 5.0], if_match=read)
    else:
        response = network.delete(_ITEM, if_match=read)

    # Assert
    _assert_problem(response, httpx.codes.PRECONDITION_FAILED, "precondition-failed")
    assert network.version_id == before


@pytest.mark.parametrize("method", [_PUT, _DELETE])
def test_a_write_naming_the_current_version_lands(network: _Network, method: str) -> None:
    # Arrange
    network.put(_ITEM, [30.0, 20.0])
    read = network.version_id

    # Act
    if method == _PUT:
        response = network.put(_ITEM, [5.0, 5.0], if_match=read)
    else:
        response = network.delete(_ITEM, if_match=read)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text


@pytest.mark.parametrize(
    ("item", "values", "located", "reason"),
    [
        (_ITEM, [30.0], "Load.demand.p_set", "1 value(s) and this network has 2"),
        (_ITEM, [], "Load.demand.p_set", "holds no value"),
        (
            "generators/p_nom/gas",
            [30.0, 20.0],
            "Generator.gas.p_nom",
            "takes no series for 'p_nom'",
        ),
        (_ITEM, [30.0, True], "Load.demand.p_set", "not a number at timestep index 1"),
        (_ITEM, [30.0, "1.5"], "Load.demand.p_set", "not a number at timestep index 1"),
        (_ITEM, [30.0, None], "Load.demand.p_set", "holds null at timestep index 1"),
        ("links/bus2/l", [1.0, 2.0], "Link.l.bus2", "takes no series for 'bus2'"),
        ("links/p2/l", [1.0, 2.0], "Link.l.p2", "takes no series for 'p2'"),
    ],
)
def test_a_put_the_network_cannot_take_is_422_located_on_that_series(
    network: _Network, item: str, values: list[Any], located: str, reason: str
) -> None:
    # Arrange
    if item.startswith("generators/"):
        response = network.client.post(
            f"{network.path}/components/generators",
            json={"component_type": "Generator", "name": "gas", "bus": "zone_1"},
        )
        assert response.status_code == httpx.codes.CREATED, response.text
    before = network.version_id

    # Act
    response = network.put(item, values)

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-uploaded-series")
    assert [error["location"] for error in problem["errors"]] == [located]
    assert any(reason in error["message"] for error in problem["errors"])
    assert network.version_id == before


@pytest.mark.parametrize(
    "body",
    [
        b"[30.0, 20.0]",
        b"{}",
        b'{"values": null}',
        b'{"values": 30.0}',
        b'{"values": [30.0, 20.0], "extra": 1}',
        b'{"values":',
    ],
)
def test_a_body_that_is_not_one_series_values_is_422_malformed_series_change(
    network: _Network, body: bytes
) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.client.put(
        f"{network.path}/series/{_ITEM}",
        content=body,
        headers={"Content-Type": "application/json"},
    )

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "malformed-series-change")
    assert network.version_id == before


def test_a_put_in_another_media_type_is_415(network: _Network) -> None:
    # Act
    response = network.client.put(
        f"{network.path}/series/{_ITEM}",
        content=b'{"values": [30.0, 20.0]}',
        headers={"Content-Type": "text/csv"},
    )

    # Assert
    _assert_problem(response, httpx.codes.UNSUPPORTED_MEDIA_TYPE, "unsupported-media-type")


def test_the_index_and_an_item_are_routed_beside_each_other(network: _Network) -> None:
    # Arrange
    network.put(_ITEM, [30.0, 20.0])

    # Act
    index = network.client.get(f"{network.path}/series:index")
    item = network.read(_ITEM)

    # Assert
    assert index.json()["series"] == {"loads": {"p_set": {"demand": 2}}}
    assert item.json()["values"] == [30.0, 20.0]


@pytest.fixture
def calliope_network(client: httpx.Client, aliases: Aliases) -> _Network:
    """A Calliope network over "t0" and "t1" with node "region1", supply tech "ccgt" and
    tech node "ccgt@region1"."""
    project = aliases.alias("calliope-series-items")
    response = client.post("/projects", json={"name": project})
    assert response.status_code == httpx.codes.CREATED, response.text
    body = {"name": "baseline", "framework": "calliope", "timesteps": ["t0", "t1"]}
    response = client.post(f"/projects/{project}/networks", json=body)
    assert response.status_code == httpx.codes.CREATED, response.text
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
    response = client.post(f"{path}/components:batch", json={"operations": operations})
    assert response.status_code == httpx.codes.OK, response.text
    return _Network(client, path)


@pytest.mark.parametrize(
    ("item", "values", "located"),
    [
        ("techs/base_tech/ccgt", [1.0, 2.0], "Tech.ccgt.base_tech"),
        ("tech_nodes/source_use_max/ccgt@region1", [0.5], "TechNode.ccgt@region1.source_use_max"),
    ],
)
def test_a_calliope_put_the_network_cannot_take_is_422_located_on_that_series(
    calliope_network: _Network, item: str, values: list[Any], located: str
) -> None:
    # Arrange
    before = calliope_network.version_id

    # Act
    response = calliope_network.put(item, values)

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-uploaded-series")
    assert [error["location"] for error in problem["errors"]] == [located]
    assert calliope_network.version_id == before
