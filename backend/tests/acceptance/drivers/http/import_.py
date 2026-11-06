from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any

import httpx

from tests.acceptance.support.pypsa_files import write_pypsa_file
from tests.support.waits import wait_until

if TYPE_CHECKING:
    from pathlib import Path

    from tests.acceptance.drivers.interfaces import Weighting

_FRAMEWORK = "PyPSA"
_PYTHON_ONLY = "the http driver has no notebook to build a PyPSA network in"
_FILE_NAME = "weighted.nc"
_IMPORT_ENDED = {"succeeded", "failed"}
_WEIGHTING_OTHER_THAN_ONE = 2.0
_LOCATIONS_BY_TOPIC = {"snapshot weightings": ("snapshots_", "snapshot_weightings")}


class HttpImportDriver:
    def __init__(self, base_url: str, files: Path) -> None:
        self.base_url = base_url
        self._api = f"{base_url}api"
        self._files = files
        self._project = ""
        self._name = ""
        self._file: Path | None = None
        self._warnings: list[dict[str, Any]] = []

    def has_project(self, project: str) -> None:
        _expect(self._send("POST", "/projects", json={"name": project}), httpx.codes.CREATED)

    def has_pypsa_file(self, snapshots: Sequence[str], weightings: Mapping[str, Weighting]) -> None:
        self._file = write_pypsa_file(self._files / _FILE_NAME, snapshots, weightings)

    def has_pypsa_network(
        self, snapshots: Sequence[str], weightings: Mapping[str, Weighting]
    ) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def import_file(self, project: str, network: str, framework: str, path: Path | None) -> None:
        chosen = path if path is not None else self._file
        if chosen is None:
            raise AssertionError("expected a PyPSA file from the scenario's set-up, found none")
        with chosen.open("rb") as file:
            response = self._send(
                "POST",
                f"/projects/{project}/networks:import",
                params={"name": network, "framework": framework},
                files={"file": (chosen.name, file)},
            )
        _expect(response, httpx.codes.ACCEPTED)
        ended = self._wait_for_import(response.json()["id"], chosen.name)
        if ended["status"] != "succeeded":
            raise AssertionError(f"expected the import of {chosen.name} to succeed, found {ended}")
        self._project, self._name = project, network
        self._warnings = ended["warnings"]

    def import_legacy_file(self, project: str, network: str, path: Path) -> None:
        self.import_file(project, network, _FRAMEWORK, path)

    def import_network(self, project: str, network: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_no_warning_about(self, topic: str) -> None:
        prefixes = _LOCATIONS_BY_TOPIC[topic]
        about = [warning for warning in self._warnings if warning["location"].startswith(prefixes)]
        if about:
            raise AssertionError(f"expected no warning about {topic}, found {about}")

    def confirm_weightings_unchanged_against_unweighted(self) -> None:
        network = f"/projects/{self._project}/networks/{self._name}"
        read = self._send("GET", f"{network}/snapshot-weightings")
        _expect(read, httpx.codes.OK)
        other = {
            name: [_WEIGHTING_OTHER_THAN_ONE] * len(values)
            for name, values in read.json()["weightings"].items()
        }
        for weightings in (other, {}):
            written = self._send(
                "PUT", f"{network}/snapshot-weightings", json={"weightings": weightings}
            )
            _expect(written, httpx.codes.OK)
        listed = self._send("GET", f"{network}/versions")
        _expect(listed, httpx.codes.OK)
        versions = [version["version_id"] for version in listed.json()["items"]]
        compared = self._send(
            "GET", f"{network}/versions:compare", params={"from": versions[0], "to": versions[-1]}
        )
        _expect(compared, httpx.codes.OK)
        weightings = compared.json()["snapshot_weightings"]["weightings"]
        if not weightings:
            raise AssertionError("expected the comparison to list the snapshot weightings")
        changed = [entry for entry in weightings if entry["changed"]]
        if changed:
            raise AssertionError(f"expected no snapshot weighting changed, found {changed}")

    def _wait_for_import(self, import_id: str, file_name: str) -> dict[str, Any]:
        ended: dict[str, Any] = {}

        def has_ended() -> bool:
            read = self._send("GET", f"/imports/{import_id}")
            _expect(read, httpx.codes.OK)
            ended.update(read.json())
            return ended["status"] in _IMPORT_ENDED

        wait_until(has_ended, f"the import of {file_name}")
        return ended

    def _send(self, method: str, path: str, **arguments: Any) -> httpx.Response:
        return httpx.request(method, f"{self._api}{path}", **arguments)


def _expect(response: httpx.Response, status: int) -> None:
    if response.status_code != status:
        raise AssertionError(
            f"expected {response.request.method} {response.request.url.path} to answer "
            f"{status}, found {response.status_code}: {response.text}"
        )
