from dataclasses import dataclass
from typing import Any

import httpx
import pytest

from tests.acceptance.support.alias import Aliases
from tests.support.network_files import read_upload
from tests.support.waits import wait_until

_PROBLEM_JSON = "application/problem+json"
_PYPSA_NETCDF = "pypsa-netcdf"
_ENDED = ("succeeded", "failed", "cancelled")
_EXAMPLE = "example_3.nc"


@dataclass(frozen=True)
class _Project:
    client: httpx.Client
    name: str

    def import_file(self, file_name: str, network: str, **params: str) -> dict[str, Any]:
        """Answers the import as it reads once it ended."""
        response = self.client.post(
            f"/projects/{self.name}/networks:import",
            params={"name": network, "format": _PYPSA_NETCDF, **params},
            files={"file": (file_name, read_upload(file_name), "application/x-netcdf")},
        )
        assert response.status_code == httpx.codes.ACCEPTED, response.text
        location = f"/imports/{response.json()['id']}"
        ended: dict[str, Any] = {}

        def has_ended() -> bool:
            read = self.client.get(location)
            assert read.status_code == httpx.codes.OK, read.text
            ended.update(read.json())
            return ended["status"] in _ENDED

        wait_until(has_ended, f"the import of {file_name}")
        return ended

    def read_network(self, network: str) -> dict[str, Any]:
        response = self.client.get(f"/projects/{self.name}/networks/{network}")
        assert response.status_code == httpx.codes.OK, response.text
        held: dict[str, Any] = response.json()
        return held

    def list_versions(self, network: str) -> list[dict[str, Any]]:
        response = self.client.get(f"/projects/{self.name}/networks/{network}/versions")
        assert response.status_code == httpx.codes.OK, response.text
        versions: list[dict[str, Any]] = response.json()["items"]
        return versions


@pytest.fixture
def project(client: httpx.Client, aliases: Aliases) -> _Project:
    name = aliases.alias("imports")
    response = client.post("/projects", json={"name": name})
    assert response.status_code == httpx.codes.CREATED, response.text
    return _Project(client, name)


def test_an_import_nobody_submitted_is_not_found(client: httpx.Client) -> None:
    # Act
    response = client.get("/imports/no-such-import")

    # Assert
    assert response.status_code == httpx.codes.NOT_FOUND, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    assert response.json()["type"] == "/problems/import-not-found"


def test_a_succeeded_import_reads_its_request_and_the_network_it_saved(project: _Project) -> None:
    # Act
    ended = project.import_file(_EXAMPLE, "iberia")

    # Assert
    assert (ended["status"], ended["project"], ended["name"], ended["file_name"]) == (
        "succeeded",
        project.name,
        "iberia",
        _EXAMPLE,
    ), ended
    assert (ended["format"], ended["framework"]) == (_PYPSA_NETCDF, "PyPSA"), ended
    assert ended["submitted_at"], ended
    saved = ended["network"]
    held = project.read_network("iberia")
    assert (saved["project"], saved["name"], saved["framework"]) == (
        project.name,
        "iberia",
        "pypsa",
    ), saved
    assert (saved["component_counts"], saved["timesteps"]) == (
        held["component_counts"],
        held["timesteps"],
    )


def test_the_only_version_of_an_imported_network_is_titled_after_its_file(
    project: _Project,
) -> None:
    # Act
    ended = project.import_file(_EXAMPLE, "iberia")

    # Assert
    versions = project.list_versions("iberia")
    assert [version["title"] for version in versions] == [f"Import {_EXAMPLE}"], versions
    assert versions[0]["description"].startswith("request urn:uuid:"), versions
    assert ended["network"]["version_id"] == versions[0]["version_id"]


def test_a_title_given_with_the_upload_titles_the_version(project: _Project) -> None:
    # Act
    project.import_file(_EXAMPLE, "iberia", title="Baseline")

    # Assert
    assert [version["title"] for version in project.list_versions("iberia")] == ["Baseline"]


@pytest.mark.parametrize(
    ("file_name", "load_failure_reason"),
    [("garbage.nc", "unreadable_content"), ("multi-period.nc", None)],
    ids=["not a network file", "snapshots not one list"],
)
def test_a_file_the_server_cannot_read_fails_the_import_as_unreadable(
    project: _Project, file_name: str, load_failure_reason: str | None
) -> None:
    # Act
    ended = project.import_file(file_name, "iberia")

    # Assert
    assert (ended["status"], ended["failure_reason"], ended["load_failure_reason"]) == (
        "failed",
        "network-file-unreadable",
        load_failure_reason,
    ), ended
    assert ended["error"] and ended["network"] is None, ended


@pytest.mark.parametrize(
    ("file_name", "warning_type"),
    [
        ("text-in-a-number.nc", "network-file-value-left-out"),
        ("unnamed-row.nc", "network-file-warning"),
    ],
    ids=["a value left out", "a row left out"],
)
def test_each_warning_names_its_type(project: _Project, file_name: str, warning_type: str) -> None:
    # Act
    ended = project.import_file(file_name, "iberia")

    # Assert
    assert [warning["type"] for warning in ended["warnings"]] == [warning_type], ended
