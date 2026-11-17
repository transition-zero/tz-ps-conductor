from __future__ import annotations

import math
from collections.abc import Collection, Mapping, Sequence
from pathlib import Path
from typing import TYPE_CHECKING, Any

import httpx

from tests.acceptance.drivers.http.api import HttpDriver, expect
from tests.acceptance.dsl.templates import BuiltTemplate, build_snapshots, expand_weighting

if TYPE_CHECKING:
    from tests.acceptance.drivers.interfaces import (
        ListingOrder,
        SeriesKey,
        VersionChoice,
        Weighting,
    )
    from tests.acceptance.dsl.templates import NetworkTemplate

_PYTHON_ONLY = "the http driver has no network object to change before a save"
_REFUSALS = {httpx.codes.PRECONDITION_FAILED, httpx.codes.UNPROCESSABLE_ENTITY}
_REFUSED_VALUES = ("invalid-snapshot-weightings", "invalid-network-values")
_SPELLING_BY_NON_FINITE = {math.inf: "Infinity", -math.inf: "-Infinity"}


class HttpNetworkDriver(HttpDriver):
    def __init__(self, base_url: str) -> None:
        super().__init__(base_url)
        self._project = ""
        self._name = ""
        self._copy_name: str | None = None
        self._series: dict[SeriesKey, tuple[float, ...]] = {}
        self._versions_before: list[str] = []
        self._version_read: str | None = None
        self._refusal: httpx.Response | None = None
        self._comparison: dict[str, Any] | None = None
        self._slice_warnings: list[str] = []

    def has_network(
        self,
        project: str,
        network: str,
        framework: str,
        snapshots: Sequence[str],
        components: Sequence[tuple[str, str, dict[str, object]]],
    ) -> None:
        self._create_network(project, network, framework, snapshots)
        for component_type, name, attributes in components:
            self._add_component(component_type, name, attributes)

    def has_network_from_template(
        self, project: str, network: str, template: NetworkTemplate
    ) -> None:
        if not isinstance(template, BuiltTemplate):
            self._import_network(project, network, template.framework, template.path)
            return
        self._create_network(
            project,
            network,
            template.framework,
            build_snapshots(template.snapshots, template.spacing_hours),
        )
        for component in template.components:
            self._add_component(component.component_type, component.name, component.attributes)
        if template.weightings:
            written = self._write_weightings(template.expand_weightings())
            expect(written, httpx.codes.OK)

    def has_network_from_before(
        self, project: str, network: str, series: Mapping[SeriesKey, Sequence[float]]
    ) -> None:
        self.has_imported_network(project, network)
        self._series = {key: tuple(values) for key, values in series.items()}

    def has_imported_network(self, project: str, network: str) -> None:
        self._project = project
        self._name = network
        self._framework = self._read_network(network)["framework"]

    def has_series(
        self, component_type: str, component: str, attribute: str, values: Sequence[float]
    ) -> None:
        self._write_series(component_type, component, attribute, values)
        self._series[(component_type, component, attribute)] = tuple(values)

    def set_series(
        self, component_type: str, component: str, attribute: str, values: Sequence[float]
    ) -> None:
        self._start_action()
        response = self._send_series(component_type, component, attribute, values)
        if response.status_code in _REFUSALS:
            self._refusal = response
            return
        expect(response, httpx.codes.OK)

    def has_constraint(self, name: str, expression: str) -> None:
        held = self._read_network(self._name)["constraints"]
        response = self._send(
            "PUT",
            f"{self._network_path()}/constraints",
            json={"constraints": [*held, {"name": name, "expression": expression}]},
        )
        expect(response, httpx.codes.OK)

    def has_weighting(self, name: str, values: Weighting) -> None:
        expect(
            self._write_weightings({name: expand_weighting(values, self.count_snapshots())}),
            httpx.codes.OK,
        )

    def has_all_weightings(self, value: float) -> None:
        expect(self._write_weightings(self._expand_all(value)), httpx.codes.OK)

    def read(self) -> None:
        response = self._send("GET", self._network_path())
        expect(response, httpx.codes.OK)
        self._version_read = response.headers["ETag"]

    def has_description_changed(self, description: str) -> None:
        response = self._send("PATCH", self._network_path(), json={"description": description})
        expect(response, httpx.codes.OK)

    def set_weighting(self, name: str, values: Weighting) -> None:
        self._start_action()
        self._try_write_weightings({name: expand_weighting(values, self.count_snapshots())})

    def set_all_weightings(self, value: float, *, unsaved: bool = False) -> None:
        if unsaved:
            raise NotImplementedError(_PYTHON_ONLY)
        self._start_action()
        self._try_write_weightings(self._expand_all(value))

    def slice(self, keep: Sequence[int]) -> None:
        self._start_action()
        timesteps = self._read_network(self._name)["timesteps"]
        response = self._send(
            "POST",
            f"{self._network_path()}/timesteps:slice",
            json={"keep": [timesteps[position - 1] for position in keep]},
        )
        expect(response, httpx.codes.OK)
        self._slice_warnings = [warning["message"] for warning in response.json()["warnings"]]

    def replace_time_axis(self, snapshots: Sequence[str], weightings: float | None) -> None:
        self._start_action()
        body: dict[str, object] = {"timesteps": list(snapshots)}
        if weightings is not None:
            body["snapshot_weightings"] = {
                name: [weightings] * len(snapshots) for name in self._read_weightings(self._name)
            }
        expect(self._send("PUT", f"{self._network_path()}/timesteps", json=body), httpx.codes.OK)

    def compare_last_two_versions(self) -> None:
        self._start_action()
        versions = self._list_versions()
        response = self._send(
            "GET",
            f"{self._network_path()}/versions:compare",
            params={"from": versions[-2], "to": versions[-1]},
        )
        expect(response, httpx.codes.OK)
        self._comparison = response.json()

    def restore_previous_version(self) -> None:
        self._start_action()
        previous = self._list_versions()[-2]
        response = self._send(
            "POST", f"{self._network_path()}/versions/{previous}:restore", json={}
        )
        expect(response, httpx.codes.OK)

    def copy(self, to_name: str) -> None:
        self._start_action()
        response = self._send("POST", f"{self._network_path()}:copy", json={"name": to_name})
        expect(response, httpx.codes.CREATED)
        self._copy_name = to_name

    def save(self) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def count_snapshots(self) -> int:
        return len(self._read_network(self._name)["timesteps"])

    def read_weighting(self, name: str) -> list[float]:
        held = self._read_weightings(self._name).get(name)
        if held is None:
            raise AssertionError(f"expected the network to hold the {name} weighting")
        return [float(value) for value in held]

    def confirm_weighting(self, name: str, values: Weighting) -> None:
        self._confirm_weightings(
            self._name, {name: expand_weighting(values, self.count_snapshots())}
        )

    def confirm_all_weightings(self, value: float) -> None:
        self._confirm_weightings(self._name, self._expand_all(value))

    def confirm_copy_weightings(self, value: float) -> None:
        if self._copy_name is None:
            raise AssertionError("expected a copy of the network, found none")
        held = self._read_weightings(self._copy_name)
        self._confirm_weightings(
            self._copy_name, {name: [value] * len(values) for name, values in held.items()}
        )

    def confirm_series_unchanged(self, component_type: str | None, component: str | None) -> None:
        response = self._send("GET", f"{self._network_path()}/series")
        expect(response, httpx.codes.OK)
        held = response.json()["series"]
        for key, expected in self._series.items():
            held_type, held_name, attribute = key
            if component is not None and (held_type, held_name) != (component_type, component):
                continue
            values = held.get(self._get_url_token(held_type), {}).get(attribute, {}).get(held_name)
            actual = None if values is None else tuple(float(value) for value in values)
            if actual != expected:
                raise AssertionError(f"expected {key} to hold {expected}, found {actual}")

    def confirm_new_version(self) -> None:
        found = len(self._list_versions())
        if found != len(self._versions_before) + 1:
            raise AssertionError(
                f"expected one new version after {len(self._versions_before)}, found {found}"
            )

    def confirm_no_new_version(self) -> None:
        found = len(self._list_versions())
        if found != len(self._versions_before):
            raise AssertionError(
                f"expected {len(self._versions_before)} versions still, found {found}"
            )

    def confirm_previous_version_weightings(self, value: float) -> None:
        versions = self._list_versions()
        response = self._send(
            "GET",
            f"{self._network_path()}/versions:compare",
            params={"from": versions[-2], "to": versions[-1]},
        )
        expect(response, httpx.codes.OK)
        compared = response.json()
        snapshots = compared["timesteps"]["from"]["count"]
        expected = {"values": [{"value": value, "snapshots": snapshots}], "other_snapshots": 0}
        weightings = compared["snapshot_weightings"]["weightings"]
        if not weightings:
            raise AssertionError("expected the comparison to list snapshot weightings, found none")
        for weighting in weightings:
            if weighting["from"] != expected:
                raise AssertionError(
                    f"expected the version before to weigh each snapshot {value:g} in "
                    f"{weighting['name']!r}, found {weighting['from']}"
                )

    def confirm_slice_warned(self, text: str) -> None:
        if text not in self._slice_warnings:
            raise AssertionError(
                f"expected the slice to warn {text!r}, found {self._slice_warnings}"
            )

    def confirm_comparison_changed(
        self, weighting: str, from_summary: str, to_summary: str
    ) -> None:
        compared = {entry["name"]: entry for entry in self._list_compared_weightings()}
        entry = compared.get(weighting)
        if entry is None:
            raise AssertionError(
                f"expected the comparison to list {weighting!r}, found {list(compared)}"
            )
        found = (entry["changed"], _describe(entry["from"]), _describe(entry["to"]))
        if found != (True, from_summary, to_summary):
            raise AssertionError(
                f"expected {weighting!r} changed from {from_summary!r} to {to_summary!r}, "
                f"found changed={found[0]} from {found[1]!r} to {found[2]!r}"
            )

    def confirm_comparison_unchanged(self, weightings: Sequence[str] | None) -> None:
        compared = self._list_compared_weightings()
        if not compared:
            raise AssertionError(
                "expected the comparison to list the snapshot weightings, found none"
            )
        listed = {entry["name"]: entry for entry in compared}
        for name in listed if weightings is None else weightings:
            entry = listed.get(name)
            if entry is None or entry["changed"]:
                raise AssertionError(f"expected {name!r} listed unchanged, found {entry}")

    def confirm_refused(self, reason: str) -> None:
        refusal = self._get_refusal(httpx.codes.UNPROCESSABLE_ENTITY, _REFUSED_VALUES, reason)
        messages = [error["message"] for error in refusal.get("errors", [])]
        if reason not in messages:
            raise AssertionError(f"expected a refusal because {reason}, found {messages}")

    def confirm_refused_as_stale(self) -> None:
        self._get_refusal(
            httpx.codes.PRECONDITION_FAILED,
            ("precondition-failed",),
            "the network changed since it was read",
        )

    def confirm_not_refused(self) -> None:
        if self._refusal is not None:
            raise AssertionError(
                f"expected no refusal, found {self._refusal.status_code}: {self._refusal.text}"
            )

    def _network_path(self, name: str | None = None) -> str:
        return f"/projects/{self._project}/networks/{self._name if name is None else name}"

    def _create_network(
        self, project: str, network: str, framework: str, snapshots: Sequence[str]
    ) -> None:
        self._project, self._name, self._framework = project, network, framework
        body = {"name": network, "framework": framework, "timesteps": list(snapshots)}
        response = self._send("POST", f"/projects/{project}/networks", json=body)
        expect(response, httpx.codes.CREATED)

    def _import_network(self, project: str, network: str, framework: str, path: Path) -> None:
        self._project, self._name, self._framework = project, network, framework
        self._import_file(project, network, framework, path)

    def _add_component(
        self, component_type: str, name: str, attributes: Mapping[str, object]
    ) -> None:
        values = {key: value for key, value in attributes.items() if not isinstance(value, list)}
        response = self._send(
            "POST",
            f"{self._network_path()}/components/{self._get_url_token(component_type)}",
            json={"component_type": component_type, "name": name, **values},
        )
        expect(response, httpx.codes.CREATED)
        for attribute, series in attributes.items():
            if isinstance(series, list):
                self._write_series(component_type, name, attribute, series)

    def _write_series(
        self, component_type: str, component: str, attribute: str, values: Sequence[float]
    ) -> None:
        expect(self._send_series(component_type, component, attribute, values), httpx.codes.OK)

    def _send_series(
        self, component_type: str, component: str, attribute: str, values: Sequence[float]
    ) -> httpx.Response:
        body = {self._get_url_token(component_type): {attribute: {component: list(values)}}}
        return self._send("PATCH", f"{self._network_path()}/series", json=body)

    def _write_weightings(self, weightings: Mapping[str, Sequence[float]]) -> httpx.Response:
        headers = {} if self._version_read is None else {"If-Match": self._version_read}
        return self._send(
            "PUT",
            f"{self._network_path()}/snapshot-weightings",
            json={"weightings": {name: _spell(values) for name, values in weightings.items()}},
            headers=headers,
        )

    def _try_write_weightings(self, weightings: Mapping[str, Sequence[float]]) -> None:
        response = self._write_weightings(weightings)
        if response.status_code in _REFUSALS:
            self._refusal = response
            return
        expect(response, httpx.codes.OK)

    def _get_refusal(self, status: int, slugs: Collection[str], reason: str) -> dict[str, Any]:
        refusal = self._refusal
        if refusal is None:
            raise AssertionError(f"expected a refusal because {reason}, found none")
        problem: dict[str, Any] = refusal.json()
        types = {f"/problems/{slug}" for slug in slugs}
        if refusal.status_code != status or problem.get("type") not in types:
            raise AssertionError(
                f"expected a {status} of {sorted(types)} because {reason}, found "
                f"{refusal.status_code}: {refusal.text}"
            )
        return problem

    def _read_network(self, name: str) -> dict[str, Any]:
        response = self._send("GET", self._network_path(name))
        expect(response, httpx.codes.OK)
        found: dict[str, Any] = response.json()
        return found

    def _read_weightings(self, name: str) -> dict[str, list[float]]:
        response = self._send("GET", f"{self._network_path(name)}/snapshot-weightings")
        expect(response, httpx.codes.OK)
        weightings: dict[str, list[float]] = response.json()["weightings"]
        return weightings

    def _list_versions(self) -> list[str]:
        response = self._send("GET", f"{self._network_path()}/versions")
        expect(response, httpx.codes.OK)
        return [version["version_id"] for version in response.json()["items"]]

    def _list_compared_weightings(self) -> list[dict[str, Any]]:
        if self._comparison is None:
            raise AssertionError("expected a comparison of two versions, found none")
        weightings: list[dict[str, Any]] = self._comparison["snapshot_weightings"]["weightings"]
        return weightings

    def _start_action(self) -> None:
        self._versions_before = self._list_versions()

    def _expand_all(self, value: float) -> dict[str, list[float]]:
        return {
            name: [float(value)] * len(held)
            for name, held in self._read_weightings(self._name).items()
        }

    def _confirm_weightings(self, name: str, expected: Mapping[str, Sequence[float]]) -> None:
        held = self._read_weightings(name)
        for weighting, values in expected.items():
            found = held.get(weighting)
            if found is None or not _match(found, values):
                raise AssertionError(
                    f"expected the {weighting} weighting {list(values)}, found {found}"
                )

    def copy_as(
        self,
        to_project: str,
        to_name: str,
        version: VersionChoice,
        title: str | None,
        description: str,
    ) -> None:
        raise NotImplementedError

    def has_other_network(self, project: str, network: str, description: str) -> None:
        raise NotImplementedError

    def describe(self, project: str, network: str, description: str) -> None:
        raise NotImplementedError

    def rename(self, new_name: str) -> None:
        raise NotImplementedError

    def delete(self) -> None:
        raise NotImplementedError

    def read_version(self, version: VersionChoice) -> None:
        raise NotImplementedError

    def confirm_refused_as_taken(self) -> None:
        raise NotImplementedError

    def confirm_refused_as_missing_version(self) -> None:
        raise NotImplementedError

    def confirm_version_read_holds(self, component_type: str, name: str, *, held: bool) -> None:
        raise NotImplementedError

    def confirm_version_read_updated_when_saved(self) -> None:
        raise NotImplementedError

    def confirm_series(
        self,
        project: str,
        network: str,
        key: SeriesKey,
        values: Sequence[float] | None,
    ) -> None:
        raise NotImplementedError

    def confirm_not_solved(self, project: str, network: str) -> None:
        raise NotImplementedError

    def confirm_results_readable(self) -> None:
        raise NotImplementedError

    def confirm_first_version(
        self,
        project: str,
        network: str,
        title: str | None,
        description: str | None,
        *,
        copied_from_source: bool,
    ) -> None:
        raise NotImplementedError

    def confirm_later_versions_not_copied(self, project: str, network: str) -> None:
        raise NotImplementedError

    def confirm_only_first_version(self, project: str, network: str) -> None:
        raise NotImplementedError

    def confirm_description(self, project: str, network: str, description: str) -> None:
        raise NotImplementedError

    def confirm_listed(
        self,
        project: str,
        network: str,
        description: str | None,
        counts: Mapping[str, int] | None,
    ) -> None:
        raise NotImplementedError

    def confirm_not_listed(self, project: str, network: str) -> None:
        raise NotImplementedError

    def confirm_counts(self, project: str, network: str, counts: Mapping[str, int]) -> None:
        raise NotImplementedError

    def confirm_rename_kept_versions(self, title: str) -> None:
        raise NotImplementedError

    def confirm_listed_order(
        self, order: ListingOrder, networks: Sequence[tuple[str, str]]
    ) -> None:
        raise NotImplementedError

    def confirm_listed_snapshots(self, project: str, network: str, count: int) -> None:
        raise NotImplementedError

    def confirm_listed_status(self, project: str, network: str, status: str) -> None:
        raise NotImplementedError

    def confirm_listed_unfinished_run(self, project: str, network: str, status: str | None) -> None:
        raise NotImplementedError


def _spell(values: Sequence[float]) -> list[float | str]:
    """JSON holds no NaN or infinity as a number, so the API takes them as strings."""
    return [
        "NaN" if math.isnan(value) else _SPELLING_BY_NON_FINITE.get(value, value)
        for value in values
    ]


def _match(found: Sequence[float], expected: Sequence[float]) -> bool:
    return len(found) == len(expected) and all(
        math.isclose(left, right) for left, right in zip(found, expected, strict=True)
    )


def _describe(summary: Mapping[str, Any]) -> str:
    parts = [
        f"{value:g} on {snapshots} snapshot{'' if snapshots == 1 else 's'}"
        for value, snapshots in (
            (entry["value"], entry["snapshots"]) for entry in summary["values"]
        )
    ]
    if summary["other_snapshots"]:
        parts.append(f"other values on {summary['other_snapshots']} snapshots")
    return ", ".join(parts)
