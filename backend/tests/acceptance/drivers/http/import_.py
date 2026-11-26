from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any

import httpx

from tests.acceptance.drivers import calliope_networks
from tests.acceptance.drivers.calliope_networks import FoundComponent
from tests.acceptance.drivers.http.api import HttpDriver, expect
from tests.acceptance.drivers.network_files import (
    FRAMEWORK,
    FoundFileWarning,
    confirm_constraints,
    confirm_contents,
    confirm_warnings,
    write_file,
)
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
_UNREADABLE = "network-file-unreadable"
_LOAD_FAILURES: dict[ImportRefusal, str | None] = {
    "not a network file": "unreadable_content",
    "snapshots not one list": None,
    "not representable": "unreadable_content",
}
# Any other ValueError or TypeError ends an import the same way, so only the text tells a
# multi-period time axis apart.
_REFUSAL_TEXTS: dict[ImportRefusal, tuple[str, ...]] = {
    "snapshots not one list": ("flat sequence of timesteps",),
}
_HELD_APART = ("name", "component_type", "unmapped")
_VALUE_LEFT_OUT = "network-file-value-left-out"


class HttpImportDriver(HttpDriver):
    def __init__(self, base_url: str, files: Path) -> None:
        super().__init__(base_url)
        self._files = files
        self._project = ""
        self._name = ""
        self._file: Path | None = None
        self._file_framework = FRAMEWORK
        self._warnings: list[dict[str, Any]] = []
        self._ended: dict[str, Any] = {}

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

    def has_file(self, framework: str, file_name: str) -> None:
        self._file = write_file(self._files, framework, file_name)
        self._file_framework = framework

    def imports(self, project: str, network: str, *, refusal_expected: bool) -> None:
        if self._file is None:
            raise AssertionError("expected a file from the scenario's set-up, found none")
        self._project, self._name = project, network
        self._ended = self._submit_import(project, network, self._file_framework, self._file)
        self._warnings = self._ended["warnings"]
        if not refusal_expected and self._ended["status"] != "succeeded":
            raise AssertionError(
                f"expected the import of {self._file.name} to succeed, found {self._ended}"
            )

    def confirm_imported(self) -> None:
        if self._file is None:
            raise AssertionError("expected a file from the scenario's set-up, found none")
        held = self._read_imported_network()
        self._framework = held["framework"]
        types = {self._get_url_token(name): name for name in self._list_component_types()}
        counts = {types[token]: count for token, count in held["component_counts"].items()}
        confirm_contents(self._file, counts, held["timesteps"])

    def confirm_import_refused(self, refusal: ImportRefusal, texts: Sequence[str] = ()) -> None:
        found = (
            self._ended.get("status"),
            self._ended.get("failure_reason"),
            self._ended.get("load_failure_reason"),
            self._ended.get("network"),
        )
        expected = ("failed", _UNREADABLE, _LOAD_FAILURES[refusal], None)
        error = self._ended.get("error") or ""
        named = (*_REFUSAL_TEXTS.get(refusal, ()), *texts)
        if found != expected or not all(text in error for text in named):
            raise AssertionError(
                f"expected the import to end {expected}, naming {list(named)}, found {self._ended}"
            )

    def confirm_warnings(self, warnings: Sequence[FileWarning]) -> None:
        if self._ended.get("dropped_warnings"):
            raise AssertionError(f"expected the import to drop no warning, found {self._ended}")
        confirm_warnings(
            warnings,
            [
                FoundFileWarning(
                    warning["location"], warning["message"], warning["type"] == _VALUE_LEFT_OUT
                )
                for warning in self._warnings
            ],
        )

    def confirm_constraints(self, names: Sequence[str]) -> None:
        held = self._read_imported_network().get("constraints") or []
        confirm_constraints(names, [constraint["name"] for constraint in held])

    def confirm_constraint(self, name: str, expression: str, description: str) -> None:
        held = {
            constraint["name"]: constraint
            for constraint in self._read_imported_network().get("constraints") or []
        }
        found = held.get(name)
        if found is None or (found["expression"], found["description"]) != (
            expression,
            description,
        ):
            raise AssertionError(
                f"expected constraint {name!r} to read {expression!r} described as "
                f"{description!r}, found {found}"
            )

    def confirm_undeclared_kept(
        self, component_type: str, name: str, column: str, value: str | float
    ) -> None:
        self._framework = self._read_imported_network()["framework"]
        token = self._get_url_token(component_type)
        response = self._send(
            "GET",
            f"/projects/{self._project}/networks/{self._name}/components/{token}",
            params={"name_prefix": name},
        )
        expect(response, httpx.codes.OK)
        matching = [item for item in response.json()["items"] if item["name"] == name]
        found = matching[0].get("unmapped", {}).get(column) if matching else None
        if found != value:
            raise AssertionError(
                f"expected {component_type} {name!r} to keep {value!r} under {column!r}, "
                f"found {matching}"
            )

    def confirm_transmission_techs(self, count: int) -> None:
        calliope_networks.confirm_transmission_techs(count, self._list_found_components())

    def confirm_custom_maths(self, entries: Sequence[str]) -> None:
        calliope_networks.confirm_custom_maths(entries, self._list_found_components())

    def confirm_undeclared_as_in_file(self, attribute: str) -> None:
        if self._file is None:
            raise AssertionError("expected a file from the scenario's set-up, found none")
        calliope_networks.confirm_undeclared_as_in_file(
            self._file, attribute, self._list_found_components()
        )

    def confirm_held_by_no_component(self, attribute: str) -> None:
        calliope_networks.confirm_held_by_no_component(attribute, self._list_found_components())

    def _list_found_components(self) -> list[FoundComponent]:
        self._framework = self._read_imported_network()["framework"]
        network = f"/projects/{self._project}/networks/{self._name}"
        found: list[FoundComponent] = []
        for component_type in self._list_component_types():
            response = self._send(
                "GET", f"{network}/components/{self._get_url_token(component_type)}"
            )
            expect(response, httpx.codes.OK)
            found.extend(
                FoundComponent(
                    component_type,
                    item["name"],
                    {key: value for key, value in item.items() if key not in _HELD_APART},
                    item.get("unmapped") or {},
                )
                for item in response.json()["items"]
            )
        return found

    def _read_imported_network(self) -> dict[str, Any]:
        response = self._send("GET", f"/projects/{self._project}/networks/{self._name}")
        expect(response, httpx.codes.OK)
        held: dict[str, Any] = response.json()
        return held

    def _list_component_types(self) -> list[str]:
        response = self._send("GET", f"/frameworks/{self._framework}/component-types")
        expect(response, httpx.codes.OK)
        return [summary["component_type"] for summary in response.json()["items"]]
