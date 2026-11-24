from dataclasses import dataclass
from typing import Any

import httpx
import pytest

from tests.acceptance.support.alias import Aliases

_PROBLEM_JSON = "application/problem+json"


@dataclass(frozen=True)
class _Network:
    client: httpx.Client
    project: str
    path: str

    def read_version_id(self) -> str:
        response = self.client.get(self.path)
        assert response.status_code == httpx.codes.OK, response.text
        version_id: str = response.json()["version_id"]
        return version_id

    def create(self) -> None:
        response = self.client.post(
            f"/projects/{self.project}/networks", json={"name": "baseline", "framework": "PyPSA"}
        )
        assert response.status_code == httpx.codes.CREATED, response.text

    def add_buses(self, *names: str) -> None:
        operations = [{"op": "create", "type": "buses", "name": name} for name in names]
        response = self.client.post(
            f"{self.path}/components:batch", json={"operations": operations}
        )
        assert response.status_code == httpx.codes.OK, response.text

    def list_buses(self, query: str = "", etag: str | None = None) -> httpx.Response:
        headers = {} if etag is None else {"If-None-Match": etag}
        return self.client.get(f"{self.path}/components/buses{query}", headers=headers)


@pytest.fixture
def network(client: httpx.Client, aliases: Aliases) -> _Network:
    project = aliases.alias("lists")
    assert client.post("/projects", json={"name": project}).is_success
    created = _Network(client, project, f"/projects/{project}/networks/baseline")
    created.create()
    return created


def _read_page(response: httpx.Response) -> tuple[list[str], dict[str, Any]]:
    assert response.status_code == httpx.codes.OK, response.text
    body = response.json()
    paging = {key: body[key] for key in ("total", "limit", "offset")}
    return [item["name"] for item in body["items"]], paging


def test_a_list_of_one_type_pages_by_name_and_reports_a_total(network: _Network) -> None:
    # Arrange
    network.add_buses("zeta", "alpha", "mu", "beta")

    # Act
    response = network.list_buses("?limit=2&offset=1")

    # Assert
    assert _read_page(response) == (["beta", "mu"], {"total": 4, "limit": 2, "offset": 1})


def test_a_list_without_a_limit_answers_every_component_past_its_offset(
    network: _Network,
) -> None:
    # Arrange
    network.add_buses(*(f"bus_{index:03d}" for index in range(202)))

    # Act
    response = network.list_buses("?offset=1")

    # Assert
    names, paging = _read_page(response)
    assert names == [f"bus_{index:03d}" for index in range(1, 202)]
    assert paging == {"total": 202, "limit": None, "offset": 1}


def test_an_offset_past_the_end_answers_no_items_and_the_total(network: _Network) -> None:
    # Arrange
    network.add_buses("zeta", "alpha")

    # Act
    response = network.list_buses("?offset=5")

    # Assert
    assert _read_page(response) == ([], {"total": 2, "limit": None, "offset": 5})


@pytest.mark.parametrize("query", ["limit=0", "limit=201", "offset=-1"])
def test_a_paging_query_outside_its_bounds_is_refused(network: _Network, query: str) -> None:
    # Act
    response = network.list_buses(f"?{query}")

    # Assert
    assert response.status_code == httpx.codes.UNPROCESSABLE_ENTITY, response.text
    assert response.json()["type"] == "/problems/validation-failed"


def test_a_name_prefix_narrows_the_list_without_regard_to_case(network: _Network) -> None:
    # Arrange
    network.add_buses("north_1", "south_1", "north_2", "North_3")

    # Act
    response = network.list_buses("?name_prefix=north")

    # Assert
    assert _read_page(response) == (
        ["North_3", "north_1", "north_2"],
        {"total": 3, "limit": None, "offset": 0},
    )


def test_a_name_prefix_matches_full_width_and_half_width_forms_alike(network: _Network) -> None:
    # Arrange
    network.add_buses("ｎｏｒｔｈ_1", "south_1")

    # Act
    response = network.list_buses("?name_prefix=North")

    # Assert
    assert _read_page(response)[0] == ["ｎｏｒｔｈ_1"]


def test_a_name_prefix_pages_within_what_it_kept(network: _Network) -> None:
    # Arrange
    network.add_buses("north_1", "aardvark", "north_2", "north_3")

    # Act
    response = network.list_buses("?name_prefix=north&limit=1&offset=1")

    # Assert
    assert _read_page(response) == (["north_2"], {"total": 3, "limit": 1, "offset": 1})


@pytest.mark.parametrize("form", ["strong", "weak"])
def test_a_list_revalidated_with_the_etag_it_was_served_answers_304(
    network: _Network, form: str
) -> None:
    # Arrange
    network.add_buses("north_1", "south_1")
    served = network.list_buses().headers["etag"]
    sent = served if form == "strong" else f"W/{served}"

    # Act
    response = network.list_buses(etag=sent)

    # Assert
    assert response.status_code == httpx.codes.NOT_MODIFIED, response.text
    assert response.content == b""
    assert response.headers["etag"] == served
    assert response.headers["cache-control"] == "no-cache"
    assert "Accept-Encoding" in response.headers.get("vary", "")


def test_a_list_revalidated_after_a_component_was_added_answers_the_new_list(
    network: _Network,
) -> None:
    # Arrange
    network.add_buses("north_1")
    served = network.list_buses().headers["etag"]
    network.add_buses("south_1")

    # Act
    response = network.list_buses(etag=served)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.headers["content-type"].startswith("application/json")
    body = response.json()
    assert body["version_id"] == network.read_version_id()
    assert response.headers["etag"] not in (f'"{body["version_id"]}"', served)
    assert response.headers["cache-control"] == "no-cache"
    assert [item["name"] for item in body["items"]] == ["north_1", "south_1"]


def test_a_list_of_an_undeclared_type_answers_404_even_with_an_etag_that_matches(
    network: _Network,
) -> None:
    # Arrange
    served = network.list_buses().headers["etag"]

    # Act
    response = network.client.get(
        f"{network.path}/components/ghosts", headers={"If-None-Match": served}
    )

    # Assert
    assert response.status_code == httpx.codes.NOT_FOUND, response.text
    assert response.headers["content-type"].startswith(_PROBLEM_JSON)
    assert response.json()["type"] == "/problems/component-type-not-found"


def test_a_list_revalidated_after_its_network_was_created_again_answers_the_new_networks_buses(
    network: _Network,
) -> None:
    # Arrange
    network.add_buses("north_1")
    served = network.list_buses().headers["etag"]
    deleted = network.client.delete(network.path)
    assert deleted.is_success, deleted.text
    network.create()
    network.add_buses("south_1")

    # Act
    response = network.list_buses(etag=served)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert [item["name"] for item in response.json()["items"]] == ["south_1"]
