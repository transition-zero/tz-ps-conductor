from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any

import httpx

from tests.acceptance.drivers.http.api import HttpDriver, expect
from tests.acceptance.drivers.pypsa_import import (
    FILE_NAME,
    LOCATIONS_BY_TOPIC,
    WEIGHTING_OTHER_THAN_ONE,
)
from tests.acceptance.drivers.write_warnings import FoundWarning, confirm_warned
from tests.acceptance.support.pypsa_files import write_pypsa_file, write_pypsa_file_with_curves

if TYPE_CHECKING:
    from pathlib import Path

    from tests.acceptance.drivers.interfaces import (
        Curve,
        FileWarning,
        ImportRefusal,
        Weighting,
        WriteWarning,
    )

_PYTHON_ONLY = "the http driver has no notebook to build a PyPSA network in"


class HttpImportDriver(HttpDriver):
    def __init__(self, base_url: str, files: Path) -> None:
        super().__init__(base_url)
        self._files = files
        self._project = ""
        self._name = ""
        self._file: Path | None = None
        self._warnings: list[dict[str, Any]] = []

    def has_pypsa_file(
        self,
        snapshots: Sequence[str],
        weightings: Mapping[str, Weighting],
        generator: tuple[str, float] | None = None,
    ) -> None:
        self._file = write_pypsa_file(self._files / FILE_NAME, snapshots, weightings, generator)

    def confirm_warned(self, warnings: Sequence[WriteWarning]) -> None:
        confirm_warned(
            warnings,
            [
                FoundWarning(None, warning["location"], warning["message"])
                for warning in self._warnings
            ],
        )

    def has_pypsa_file_with_curves(self, attribute: str, curves: Mapping[str, Curve]) -> None:
        self._file = write_pypsa_file_with_curves(self._files / FILE_NAME, attribute, curves)

    def has_pypsa_network(
        self, snapshots: Sequence[str], weightings: Mapping[str, Weighting]
    ) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def import_file(self, project: str, network: str, framework: str, path: Path | None) -> None:
        chosen = path if path is not None else self._file
        if chosen is None:
            raise AssertionError("expected a PyPSA file from the scenario's set-up, found none")
        ended = self._import_file(project, network, framework, chosen)
        self._project, self._name = project, network
        self._warnings = ended["warnings"]

    def import_network(self, project: str, network: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_no_warning_about(self, topic: str) -> None:
        prefixes = LOCATIONS_BY_TOPIC[topic]
        about = [warning for warning in self._warnings if warning["location"].startswith(prefixes)]
        if about:
            raise AssertionError(f"expected no warning about {topic}, found {about}")

    def confirm_weightings_unchanged_against_unweighted(self) -> None:
        network = f"/projects/{self._project}/networks/{self._name}"
        read = self._send("GET", f"{network}/snapshot-weightings")
        expect(read, httpx.codes.OK)
        other = {
            name: [WEIGHTING_OTHER_THAN_ONE] * len(values)
            for name, values in read.json()["weightings"].items()
        }
        for weightings in (other, {}):
            written = self._send(
                "PUT", f"{network}/snapshot-weightings", json={"weightings": weightings}
            )
            expect(written, httpx.codes.OK)
        listed = self._send("GET", f"{network}/versions")
        expect(listed, httpx.codes.OK)
        versions = [version["version_id"] for version in listed.json()["items"]]
        compared = self._send(
            "GET", f"{network}/versions:compare", params={"from": versions[0], "to": versions[-1]}
        )
        expect(compared, httpx.codes.OK)
        weightings = compared.json()["snapshot_weightings"]["weightings"]
        if not weightings:
            raise AssertionError("expected the comparison to list the snapshot weightings")
        changed = [entry for entry in weightings if entry["changed"]]
        if changed:
            raise AssertionError(f"expected no snapshot weighting changed, found {changed}")

    def has_file(self, file_name: str) -> None:
        raise NotImplementedError

    def imports(self, project: str, network: str, *, refusal_expected: bool) -> None:
        raise NotImplementedError

    def confirm_imported(self) -> None:
        raise NotImplementedError

    def confirm_import_refused(self, refusal: ImportRefusal) -> None:
        raise NotImplementedError

    def confirm_warnings(self, warnings: Sequence[FileWarning]) -> None:
        raise NotImplementedError

    def confirm_constraints(self, names: Sequence[str]) -> None:
        raise NotImplementedError

    def confirm_constraint(self, name: str, expression: str, description: str) -> None:
        raise NotImplementedError

    def confirm_undeclared_kept(
        self, component_type: str, name: str, column: str, value: str
    ) -> None:
        raise NotImplementedError
