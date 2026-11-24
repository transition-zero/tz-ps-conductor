import re
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

import httpx
import pytest

from tests.acceptance.support.alias import Aliases
from tests.acceptance.support.clock import wait_for_next_second

_PROBLEM_JSON = "application/problem+json"
_REQUEST_NOTE = re.compile(r"request urn:uuid:[0-9a-f-]{36}")


@dataclass(frozen=True)
class _Project:
    client: httpx.Client
    name: str

    @property
    def path(self) -> str:
        return f"/projects/{self.name}"

    def build_network_path(self, network: str) -> str:
        return f"{self.path}/networks/{network}"

    def create_network(self, network: str, **fields: object) -> httpx.Response:
        body = {"name": network, "framework": "PyPSA", **fields}
        response = self.client.post(f"{self.path}/networks", json=body)
        assert response.status_code == httpx.codes.CREATED, response.text
        return response

    def list_versions(self, network: str) -> list[dict[str, Any]]:
        response = self.client.get(f"{self.build_network_path(network)}/versions")
        assert response.status_code == httpx.codes.OK, response.text
        versions: list[dict[str, Any]] = response.json()["items"]
        return versions

    def get_listed_summary(self, network: str) -> dict[str, Any]:
        offset = 0
        while True:
            response = self.client.get("/networks", params={"limit": 200, "offset": offset})
            assert response.status_code == httpx.codes.OK, response.text
            page = response.json()
            for summary in page["items"]:
                if (summary["project"], summary["name"]) == (self.name, network):
                    found: dict[str, Any] = summary
                    return found
            offset += len(page["items"])
            assert page["items"] and offset < page["total"], f"{network!r} is not listed"


@pytest.fixture
def project(client: httpx.Client, aliases: Aliases) -> _Project:
    name = aliases.alias("networks")
    response = client.post("/projects", json={"name": name})
    assert response.status_code == httpx.codes.CREATED, response.text
    return _Project(client, name)


def _assert_problem(response: httpx.Response, status: int, slug: str) -> None:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    assert response.json()["type"] == f"/problems/{slug}"


def _assert_etag_names_body_version(response: httpx.Response) -> None:
    assert response.headers["etag"] == f'"{response.json()["version_id"]}"'


def test_a_new_network_answers_its_location_and_description(project: _Project) -> None:
    # Act
    response = project.create_network("baseline", description="2030 pathways")

    # Assert
    assert response.headers["location"] == f"/api{project.build_network_path('baseline')}"
    assert response.json()["description"] == "2030 pathways"
    _assert_etag_names_body_version(response)


def test_a_new_networks_first_version_is_titled_and_described_by_its_request(
    project: _Project,
) -> None:
    # Arrange
    project.create_network("baseline")
    (first,) = project.list_versions("baseline")

    # Act
    response = project.client.get(
        f"{project.build_network_path('baseline')}/versions/{first['version_id']}"
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    body = response.json()
    assert body["version_id"] == first["version_id"]
    assert body["title"] == "create network"
    assert _REQUEST_NOTE.fullmatch(body["description"]), body


def test_a_description_change_is_titled_as_one(project: _Project) -> None:
    # Arrange
    project.create_network("baseline")

    # Act
    response = project.client.patch(
        project.build_network_path("baseline"), json={"description": "2030 pathways"}
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert project.list_versions("baseline")[-1]["title"] == "change description"


def test_the_description_a_network_holds_writes_nothing(project: _Project) -> None:
    # Arrange
    before = project.create_network("baseline", description="2030 pathways").json()
    # A write would move the version id on a warehouse that dates a version to the second.
    wait_for_next_second()

    # Act
    response = project.client.patch(
        project.build_network_path("baseline"), json={"description": "2030 pathways"}
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json()["version_id"] == before["version_id"]
    _assert_etag_names_body_version(response)
    assert len(project.list_versions("baseline")) == 1


@pytest.mark.parametrize(
    "body",
    [{}, {"description": None}, {"description": "x", "timesteps": ["t0"]}],
    ids=["empty", "null description", "another field"],
)
def test_a_network_change_naming_nothing_it_can_change_is_refused(
    project: _Project, body: dict[str, object]
) -> None:
    # Arrange
    project.create_network("baseline")

    # Act
    response = project.client.patch(project.build_network_path("baseline"), json=body)

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")


@pytest.mark.parametrize("body", [{"description": "x"}, {"name": "central"}])
def test_changing_a_network_that_does_not_exist_is_refused(
    project: _Project, body: dict[str, object]
) -> None:
    # Act
    response = project.client.patch(project.build_network_path("ghost"), json=body)

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "network-not-found")


def test_a_renamed_network_answers_where_it_now_is(project: _Project) -> None:
    # Arrange
    project.create_network("baseline")

    # Act
    response = project.client.patch(
        project.build_network_path("baseline"),
        json={"name": "central", "description": "2030 pathways"},
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.headers["content-location"] == f"/api{project.build_network_path('central')}"
    _assert_etag_names_body_version(response)
    assert (response.json()["name"], response.json()["description"]) == (
        "central",
        "2030 pathways",
    )
    _assert_problem(
        project.client.get(project.build_network_path("baseline")),
        httpx.codes.NOT_FOUND,
        "network-not-found",
    )


def test_a_network_renamed_to_its_own_name_answers_no_new_location(project: _Project) -> None:
    # Arrange
    before = project.create_network("baseline").json()
    wait_for_next_second()

    # Act
    response = project.client.patch(
        project.build_network_path("baseline"), json={"name": "baseline"}
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert "content-location" not in response.headers
    assert response.json()["version_id"] == before["version_id"]


def test_a_taken_name_refuses_the_description_sent_with_it(project: _Project) -> None:
    # Arrange
    project.create_network("baseline", description="2030 pathways")
    project.create_network("central")

    # Act
    response = project.client.patch(
        project.build_network_path("baseline"),
        json={"name": "central", "description": "2040 pathways"},
    )

    # Assert
    _assert_problem(response, httpx.codes.CONFLICT, "network-exists")
    held = project.client.get(project.build_network_path("baseline")).json()
    assert held["description"] == "2030 pathways"


@pytest.mark.parametrize("name", ["", "a/b", ".."])
def test_a_name_a_network_cannot_take_is_refused(project: _Project, name: str) -> None:
    # Arrange
    project.create_network("baseline")

    # Act
    response = project.client.patch(project.build_network_path("baseline"), json={"name": name})

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")


def test_a_stale_rename_is_refused_as_a_failed_precondition(project: _Project) -> None:
    # Arrange
    read = project.create_network("baseline").headers["etag"]
    project.client.patch(project.build_network_path("baseline"), json={"description": "first"})

    # Act
    response = project.client.patch(
        project.build_network_path("baseline"), json={"name": "central"}, headers={"If-Match": read}
    )

    # Assert
    _assert_problem(response, httpx.codes.PRECONDITION_FAILED, "precondition-failed")


def test_a_copy_answers_its_location_and_its_version(project: _Project) -> None:
    # Arrange
    project.create_network("baseline")

    # Act
    response = project.client.post(
        f"{project.build_network_path('baseline')}:copy", json={"name": "scenario-a"}
    )

    # Assert
    assert response.status_code == httpx.codes.CREATED, response.text
    assert response.headers["location"] == f"/api{project.build_network_path('scenario-a')}"
    _assert_etag_names_body_version(response)


def test_a_copy_into_the_unassigned_project_answers_it_by_its_name_on_the_wire(
    project: _Project, aliases: Aliases
) -> None:
    # Arrange
    project.create_network("baseline")
    name = aliases.alias("loose")

    # Act
    response = project.client.post(
        f"{project.build_network_path('baseline')}:copy",
        json={"name": name, "project": "_unassigned"},
    )

    # Assert
    assert response.status_code == httpx.codes.CREATED, response.text
    assert response.headers["location"] == f"/api/projects/_unassigned/networks/{name}"
    assert response.json()["project"] == "_unassigned"


def test_a_copy_out_of_the_unassigned_project_names_it_by_its_name_on_the_wire(
    project: _Project, aliases: Aliases
) -> None:
    # Arrange
    unassigned = _Project(project.client, "_unassigned")
    source = aliases.alias("loose")
    unassigned.create_network(source)

    # Act
    response = unassigned.client.post(
        f"{unassigned.build_network_path(source)}:copy",
        json={"name": "kept", "project": project.name},
    )

    # Assert
    assert response.status_code == httpx.codes.CREATED, response.text
    copied_from = project.list_versions("kept")[0]["copied_from"]
    assert (copied_from["project"], copied_from["network"]) == ("_unassigned", source)


@pytest.mark.parametrize("description", [None, " "], ids=["none sent", "blank"])
def test_a_copy_sent_no_description_is_described_by_its_request(
    project: _Project, description: str | None
) -> None:
    # Arrange
    project.create_network("baseline")
    body = {"name": "scenario-a"} | ({} if description is None else {"description": description})

    # Act
    response = project.client.post(f"{project.build_network_path('baseline')}:copy", json=body)

    # Assert
    assert response.status_code == httpx.codes.CREATED, response.text
    first = project.list_versions("scenario-a")[0]
    assert _REQUEST_NOTE.fullmatch(first["description"]), first


@pytest.mark.parametrize(
    ("source", "body", "status", "slug"),
    [
        ("ghost", {"name": "scenario-a"}, 404, "network-not-found"),
        ("baseline", {"name": "scenario-a", "version_id": "no-such"}, 404, "version-not-found"),
        ("baseline", {"name": "scenario-a", "project": "nowhere"}, 404, "project-not-found"),
        ("baseline", {"name": "baseline"}, 409, "network-exists"),
        ("baseline", {"name": "north/south"}, 422, "validation-failed"),
        ("baseline", {"project": "elsewhere"}, 422, "validation-failed"),
        ("baseline", {"name": "scenario-a", "title": " "}, 422, "validation-failed"),
        ("baseline", {"name": "scenario-a", "title": "one\ntwo"}, 422, "validation-failed"),
        ("baseline", {"name": "scenario-a", "framework": "pypsa"}, 422, "validation-failed"),
    ],
    ids=[
        "source network missing",
        "version missing",
        "destination project missing",
        "name taken",
        "name not addressable",
        "no name",
        "blank title",
        "title with a line break",
        "another field",
    ],
)
def test_a_copy_is_refused(
    project: _Project, source: str, body: dict[str, object], status: int, slug: str
) -> None:
    # Arrange
    project.create_network("baseline")

    # Act
    response = project.client.post(f"{project.build_network_path(source)}:copy", json=body)

    # Assert
    _assert_problem(response, status, slug)


def test_a_copy_out_of_a_project_that_does_not_exist_is_refused(
    project: _Project, aliases: Aliases
) -> None:
    # Act
    response = project.client.post(
        f"/projects/{quote(aliases.alias('nowhere'))}/networks/baseline:copy",
        json={"name": "scenario-a"},
    )

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "project-not-found")


def test_a_status_no_version_can_carry_is_refused(project: _Project) -> None:
    # Arrange
    project.create_network("baseline")

    # Act
    response = project.client.get(
        f"{project.build_network_path('baseline')}/versions", params={"status": "nonsense"}
    )

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")


def test_every_networks_listing_pages_counts_them_all_and_holds_no_time_axis(
    project: _Project,
) -> None:
    # Arrange
    project.create_network("baseline", timesteps=["t1", "t2", "t3"])
    project.create_network("central")
    whole = project.client.get("/networks", params={"limit": 200}).json()

    # Act
    response = project.client.get("/networks", params={"limit": 1, "offset": 1})

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    page = response.json()
    assert (page["limit"], page["offset"], page["total"]) == (1, 1, whole["total"])
    assert page["items"] == whole["items"][1:2]
    listed = project.get_listed_summary("baseline")
    assert listed["snapshot_count"] == 3
    assert "timesteps" not in listed
