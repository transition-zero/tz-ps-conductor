import json
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
from tz_ps_testing.paths import REPOSITORY

from tests.acceptance.support.alias import Aliases

_PROBLEM_JSON = "application/problem+json"
_NEVER_HELD = "0123456789abcdef"
_FIXTURE = REPOSITORY / "contracts" / "fixtures" / "wide-series.json"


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

    def add(self, operations: list[dict[str, Any]]) -> None:
        response = self.client.post(
            f"{self.path}/components:batch", json={"operations": operations}
        )
        assert response.status_code == httpx.codes.OK, response.text

    def write_series(self, body: dict[str, Any]) -> None:
        response = self.client.patch(f"{self.path}/series", json=body)
        assert response.status_code == httpx.codes.OK, response.text

    def download(self, body: dict[str, Any]) -> httpx.Response:
        return self.client.post(f"{self.path}/series:csv", json=body)


def _create_network(client: httpx.Client, aliases: Aliases, timesteps: list[str]) -> _Network:
    project = aliases.alias("series")
    response = client.post("/projects", json={"name": project})
    assert response.status_code == httpx.codes.CREATED, response.text
    body = {"name": "baseline", "framework": "PyPSA", "timesteps": timesteps}
    response = client.post(f"/projects/{project}/networks", json=body)
    assert response.status_code == httpx.codes.CREATED, response.text
    return _Network(client, f"/projects/{project}/networks/baseline")


@pytest.fixture
def network(client: httpx.Client, aliases: Aliases) -> _Network:
    """A load "demand" whose p_set is a series."""
    held = _create_network(client, aliases, ["t0", "t1", "t2"])
    held.add(
        [
            {"op": "create", "type": "buses", "name": "zone_1"},
            {"op": "create", "type": "loads", "name": "demand", "body": {"bus": "zone_1"}},
        ]
    )
    held.write_series({"loads": {"p_set": {"demand": [30.0, "Infinity", "NaN"]}}})
    return held


@pytest.fixture
def fixture() -> dict[str, Any]:
    loaded: dict[str, Any] = json.loads(_FIXTURE.read_text(encoding="utf-8"))
    return loaded


@pytest.fixture
def csv_network(client: httpx.Client, aliases: Aliases, fixture: dict[str, Any]) -> _Network:
    """The network of `contracts/fixtures/wide-series.json`: its timesteps, a generator for
    each of its components, and the series its `series` gives."""
    held = _create_network(client, aliases, fixture["timesteps"])
    held.add(
        [
            {"op": "create", "type": "buses", "name": "zone_1"},
            *(
                {"op": "create", "type": "generators", "name": name, "body": {"bus": "zone_1"}}
                for name in fixture["components"]
            ),
        ]
    )
    held.write_series({fixture["type"]: {fixture["attribute"]: fixture["series"]}})
    return held


def _assert_problem(response: httpx.Response, status: int, slug: str) -> None:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    assert response.json()["type"] == f"/problems/{slug}"


def _assert_names_version(response: httpx.Response, version_id: str) -> None:
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json()["version_id"] == version_id
    assert response.headers["etag"] == f'"{version_id}"'


@pytest.mark.parametrize("read", ["series", "series:index"])
def test_a_read_names_the_current_version_in_its_body_and_its_etag(
    network: _Network, read: str
) -> None:
    # Act
    response = network.client.get(f"{network.path}/{read}")

    # Assert
    _assert_names_version(response, network.version_id)
    assert response.headers["content-type"] == "application/json"


def test_the_series_read_spells_a_number_json_cannot_hold_as_text(network: _Network) -> None:
    # Act
    response = network.client.get(f"{network.path}/series")

    # Assert
    assert response.json()["series"] == {"loads": {"p_set": {"demand": [30.0, "Infinity", "NaN"]}}}


def test_the_index_gives_each_series_its_length(network: _Network) -> None:
    # Act
    response = network.client.get(f"{network.path}/series:index")

    # Assert
    assert response.json()["series"] == {"loads": {"p_set": {"demand": 3}}}


@pytest.mark.parametrize("read", ["series", "series:index"])
def test_a_read_at_a_version_never_held_is_404_version_not_found(
    network: _Network, read: str
) -> None:
    # Act
    response = network.client.get(f"{network.path}/{read}", params={"version": _NEVER_HELD})

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "version-not-found")


@pytest.mark.parametrize("read", ["series", "series:index"])
def test_a_read_of_a_url_token_the_framework_does_not_declare_is_422(
    network: _Network, read: str
) -> None:
    # Act
    response = network.client.get(f"{network.path}/{read}", params={"type": "widgets"})

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "unknown-component-type")


@pytest.mark.parametrize("read", ["series", "series:index"])
def test_a_read_of_a_network_that_does_not_exist_is_404_network_not_found(
    network: _Network, read: str
) -> None:
    # Act
    response = network.client.get(f"{network.path.removesuffix('baseline')}ghost/{read}")

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "network-not-found")


def test_the_sheet_is_the_csv_attachment_write_wide_csv_writes(
    csv_network: _Network, fixture: dict[str, Any]
) -> None:
    """The fixture's `csv` is what the frontend's writeWideCsv writes for the same series,
    which `frontend/src/features/series/csv.test.ts` checks, so a file equal to it reads
    back through Import a sheet as all unchanged."""
    # Act
    response = csv_network.download(
        {
            "type": fixture["type"],
            "attribute": fixture["attribute"],
            "components": fixture["components"],
            "version": csv_network.version_id,
        }
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.headers["content-type"].startswith("text/csv")
    assert response.headers["content-disposition"] == (
        'attachment; filename="generators-p_max_pu.csv"'
    )
    assert response.headers["etag"] == f'"{csv_network.version_id}"'
    assert response.content == fixture["csv"].encode("utf-8")


def test_a_sheet_of_a_url_token_the_framework_does_not_declare_is_422(
    csv_network: _Network, fixture: dict[str, Any]
) -> None:
    # Act
    response = csv_network.download(
        {
            "type": "widgets",
            "attribute": fixture["attribute"],
            "components": fixture["components"],
            "version": csv_network.version_id,
        }
    )

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "unknown-component-type")


def test_a_sheet_of_a_network_that_does_not_exist_is_404_network_not_found(
    csv_network: _Network, fixture: dict[str, Any]
) -> None:
    # Arrange
    ghost = _Network(csv_network.client, f"{csv_network.path.removesuffix('baseline')}ghost")

    # Act
    response = ghost.download(
        {
            "type": fixture["type"],
            "attribute": fixture["attribute"],
            "components": fixture["components"],
            "version": csv_network.version_id,
        }
    )

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "network-not-found")
