from __future__ import annotations

import math
import re
from collections.abc import Collection, Mapping, Sequence
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

import httpx

from tests.acceptance.drivers.compared_versions import ComparedVersions
from tests.acceptance.drivers.derived_value_results import (
    CalculatedRow,
    CalculatedValue,
    ReadPreview,
    confirm_preview_holds,
    confirm_preview_matched,
    confirm_preview_snapshots,
    confirm_problem,
    get_preview,
)
from tests.acceptance.drivers.http.api import HttpDriver, expect
from tests.acceptance.drivers.interfaces import ExpressionProblem, QuantityCount
from tests.acceptance.dsl.templates import BuiltTemplate, build_snapshots, expand_weighting

if TYPE_CHECKING:
    from tests.acceptance.drivers.interfaces import (
        ComparedChange,
        ConstraintEntry,
        DerivedValueCells,
        DerivedValueChange,
        DerivedValueEntry,
        ListingOrder,
        PreviewMode,
        SeriesKey,
        SliceRefusal,
        VersionChoice,
        Weighting,
    )
    from tests.acceptance.dsl.templates import NetworkTemplate

_PYTHON_ONLY = "the http driver has no network object to change before a save"
_REFUSALS = {httpx.codes.PRECONDITION_FAILED, httpx.codes.UNPROCESSABLE_ENTITY}
_REFUSED_VALUES = ("invalid-snapshot-weightings", "invalid-network-values")
_SPELLING_BY_NON_FINITE = {math.inf: "Infinity", -math.inf: "-Infinity"}
_RENAME_REFUSALS = {httpx.codes.CONFLICT, httpx.codes.PRECONDITION_FAILED}
_COPY_REFUSALS = {httpx.codes.CONFLICT, httpx.codes.NOT_FOUND}
_MISSING_VERSION = "no-such-version"
_SORTS = {"name": "name", "last updated first": "-updated_at", "last updated last": "updated_at"}
_TIMESTEP_REFUSALS = {
    httpx.codes.CONFLICT,
    httpx.codes.PRECONDITION_FAILED,
    httpx.codes.UNPROCESSABLE_ENTITY,
}
_RESTORE_REFUSALS = {httpx.codes.NOT_FOUND, httpx.codes.PRECONDITION_FAILED}
_NOT_SOLVED = "/problems/network-not-solved"

# The body's schema refuses a repeated or an empty keep before the library sees it, in
# pydantic's words, which list every repeated label in one message.
_SLICE_REASONS: Mapping[SliceRefusal, str] = {
    "not on the axis": r"'{label}' is not a timestep of this network",
    "out of order": r"'{label}' comes before the label kept ahead of it on the network's axis",
    "repeated": r"timesteps are not unique: \[[^\]]*'{label}'",
    "empty": r"at least 1 item",
}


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
        self._copied_from: dict[str, str] | None = None
        self._read: dict[str, Any] | None = None
        self._noted: str | None = None
        self._preview: ReadPreview | None = None
        self._check: dict[str, list[dict[str, Any]]] | None = None
        self._sent_derived_values: list[str] = []
        self._sent_constraints: list[str] = []
        self._counted: dict[str, list[QuantityCount]] | None = None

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

    def slice(self, keep: Sequence[str]) -> None:
        self._start_action()
        self._slice_warnings = []
        response = self._send(
            "POST",
            f"{self._network_path()}/timesteps:slice",
            json={"keep": list(keep)},
            headers=self._expect_version_read(),
        )
        if response.status_code in _REFUSALS:
            self._refusal = response
            return
        expect(response, httpx.codes.OK)
        self._slice_warnings = [warning["message"] for warning in response.json()["warnings"]]

    def replace_time_axis(self, snapshots: Sequence[str], weightings: float | None) -> None:
        self._start_action()
        body: dict[str, object] = {"timesteps": list(snapshots)}
        if weightings is not None:
            body["snapshot_weightings"] = {
                name: [weightings] * len(snapshots) for name in self._read_weightings(self._name)
            }
        response = self._send(
            "PUT",
            f"{self._network_path()}/timesteps",
            json=body,
            headers=self._expect_version_read(),
        )
        if response.status_code in _TIMESTEP_REFUSALS:
            self._refusal = response
            return
        expect(response, httpx.codes.OK)

    def remove_series(self, component_type: str, component: str, attribute: str) -> None:
        token = self._get_url_token(component_type)
        response = self._send(
            "DELETE", f"{self._network_path()}/series/{token}/{attribute}/{component}"
        )
        expect(response, httpx.codes.OK)

    def note_version(self) -> None:
        self._noted = self._choose_version("current")

    def has_derived_values(self, derived_values: Sequence[DerivedValueEntry]) -> None:
        expect(self._write_derived_values(derived_values, None), httpx.codes.OK)

    def set_derived_values(
        self, derived_values: Sequence[DerivedValueEntry], title: str | None = None
    ) -> None:
        self._start_action()
        response = self._write_derived_values(derived_values, title)
        if response.status_code in _REFUSALS:
            self._refusal = response
            return
        expect(response, httpx.codes.OK)

    def check_derived_values(self, derived_values: Sequence[DerivedValueEntry]) -> None:
        self._start_action()
        response = self._send(
            "POST",
            f"{self._network_path()}/derived-values:check",
            json={"derived_values": [asdict(entry) for entry in derived_values]},
        )
        expect(response, httpx.codes.OK)
        self._check = {held["name"]: held["problems"] for held in response.json()["derived_values"]}

    def preview(self, reference: str, mode: PreviewMode, limit: int) -> None:
        self._start_action()
        response = self._send(
            "POST",
            f"{self._network_path()}/expressions:preview",
            json={"mode": mode, "reference": reference, "limit": limit},
        )
        expect(response, httpx.codes.OK)
        body = response.json()
        self._preview = ReadPreview(
            matched=body["matched"],
            components=tuple(held["component"] for held in body["components"]),
            snapshots=tuple(body["timesteps"]),
            value=parse_calculated({**body, "name": reference, "unit": ""}),
        )

    def confirm_preview_matched(self, count: int, names: Sequence[str]) -> None:
        confirm_preview_matched(get_preview(self._preview), count, names)

    def confirm_preview_holds(self, cells: DerivedValueCells | None) -> None:
        confirm_preview_holds(get_preview(self._preview), cells)

    def confirm_preview_snapshots(self, snapshots: Sequence[str]) -> None:
        confirm_preview_snapshots(get_preview(self._preview), snapshots)

    def confirm_preview_refused(self, problem: ExpressionProblem) -> None:
        confirm_problem(get_preview(self._preview).value, problem)

    def confirm_derived_values(self, derived_values: Sequence[DerivedValueEntry]) -> None:
        found = self._read_network(self._name)["derived_values"]
        expected = [asdict(entry) for entry in derived_values]
        if found != expected:
            raise AssertionError(f"expected the derived values {expected}, found {found}")

    def confirm_current_version_titled(self, title: str) -> None:
        current = self._choose_version("current")
        response = self._send("GET", f"{self._network_path()}/versions/{current}")
        expect(response, httpx.codes.OK)
        found = response.json()["title"]
        if found != title:
            raise AssertionError(f"expected the current version titled {title!r}, found {found!r}")

    def confirm_derived_value_refused(self, name: str, problem: ExpressionProblem) -> None:
        # A refused write lists errors only, and the problem document carries no severity,
        # so an expected warning could only pass here by mistake.
        if problem.severity != "error":
            raise AssertionError(
                f"expected derived value {name!r} refused with {problem}, but a refusal "
                "lists errors only"
            )
        refusal = self._get_refusal(
            httpx.codes.UNPROCESSABLE_ENTITY,
            ("invalid-derived-values",),
            f"derived value {name!r} is refused",
        )
        index = self._find_derived_value_index(name)
        location = f"body.derived_values.{index}.expression"
        found = [
            (error.get("message", ""), error.get("position"), error.get("end"))
            for error in refusal.get("errors", [])
            if error.get("location") == location
        ]
        expected = (problem.message, problem.position, problem.end)
        if [_match_problem(held, expected) for held in found] != [True]:
            raise AssertionError(
                f"expected derived value {name!r} refused with {expected}, found {found}"
            )

    def confirm_derived_values_refused_as_repeated(self, name: str) -> None:
        refusal = self._get_refusal(
            httpx.codes.UNPROCESSABLE_ENTITY,
            ("validation-failed",),
            f"two derived values share the name {name!r}",
        )
        messages = [error["message"] for error in refusal.get("errors", [])]
        if not any(
            "derived value names are not unique" in message.casefold()
            and name.casefold() in message.casefold()
            for message in messages
        ):
            raise AssertionError(
                f"expected a refusal naming the repeated name {name!r}, found {messages}"
            )

    def confirm_check_found(self, name: str, problems: Sequence[ExpressionProblem]) -> None:
        if self._check is None:
            raise AssertionError("expected a check, found none")
        found = self._check.get(name)
        expected = [asdict(problem) for problem in problems]
        if found != expected:
            raise AssertionError(
                f"expected the check to find {expected} for {name!r}, found {found}"
            )

    def confirm_derived_value_compared(self, name: str, change: DerivedValueChange) -> None:
        self._get_compared().confirm_derived_value(name, change)

    def confirm_derived_value_changed(
        self, name: str, fields: Sequence[tuple[str, object, object]]
    ) -> None:
        self._get_compared().confirm_derived_value_changed(name, fields)

    def _write_derived_values(
        self, derived_values: Sequence[DerivedValueEntry], title: str | None
    ) -> httpx.Response:
        self._sent_derived_values = [entry.name for entry in derived_values]
        body: dict[str, object] = {"derived_values": [asdict(entry) for entry in derived_values]}
        if title is not None:
            body["title"] = title
        return self._send(
            "PUT",
            f"{self._network_path()}/derived-values",
            json=body,
            headers=self._expect_version_read(),
        )

    def _find_derived_value_index(self, name: str) -> int:
        if name not in self._sent_derived_values:
            raise AssertionError(
                f"expected {name!r} among the derived values sent, found "
                f"{self._sent_derived_values}"
            )
        return self._sent_derived_values.index(name)

    def has_constraints(self, constraints: Sequence[ConstraintEntry]) -> None:
        expect(self._write_constraints(constraints, None), httpx.codes.OK)

    def set_constraints(
        self, constraints: Sequence[ConstraintEntry], title: str | None = None
    ) -> None:
        self._start_action()
        response = self._write_constraints(constraints, title)
        if response.status_code in _REFUSALS:
            self._refusal = response
            return
        expect(response, httpx.codes.OK)

    def make_with_constraints(
        self, project: str, network: str, framework: str, constraints: Sequence[ConstraintEntry]
    ) -> None:
        self._project, self._name, self._framework = project, network, framework
        self._refusal = None
        self._sent_constraints = [entry.name for entry in constraints]
        body = {
            "name": network,
            "framework": framework,
            "timesteps": [],
            "constraints": [asdict(entry) for entry in constraints],
        }
        response = self._send("POST", f"/projects/{project}/networks", json=body)
        if response.status_code in _REFUSALS:
            self._refusal = response
            return
        expect(response, httpx.codes.CREATED)

    def confirm_constraints(
        self, constraints: Sequence[ConstraintEntry], version: VersionChoice | None
    ) -> None:
        params = {} if version is None else {"version": self._choose_version(version)}
        response = self._send("GET", self._network_path(), params=params)
        expect(response, httpx.codes.OK)
        found = response.json()["constraints"]
        expected = [asdict(entry) for entry in constraints]
        if found != expected:
            raise AssertionError(f"expected the constraints {expected}, found {found}")

    def confirm_constraint_refused(self, name: str, problem: ExpressionProblem) -> None:
        # A refused write lists errors only, and the problem document carries no severity,
        # so an expected warning could only pass here by mistake.
        if problem.severity != "error":
            raise AssertionError(
                f"expected constraint {name!r} refused with {problem}, but a refusal "
                "lists errors only"
            )
        refusal = self._get_refusal(
            httpx.codes.UNPROCESSABLE_ENTITY,
            ("invalid-constraints",),
            f"constraint {name!r} is refused",
        )
        if name not in self._sent_constraints:
            raise AssertionError(
                f"expected {name!r} among the constraints sent, found {self._sent_constraints}"
            )
        location = f"body.constraints.{self._sent_constraints.index(name)}.expression"
        found = [
            (error.get("message", ""), error.get("position"), error.get("end"))
            for error in refusal.get("errors", [])
            if error.get("location") == location
        ]
        expected = (problem.message, problem.position, problem.end)
        if [_match_problem(held, expected) for held in found] != [True]:
            raise AssertionError(
                f"expected constraint {name!r} refused with {expected}, found {found}"
            )

    def confirm_constraints_refused_as_repeated(self, name: str) -> None:
        refusal = self._get_refusal(
            httpx.codes.UNPROCESSABLE_ENTITY,
            ("validation-failed",),
            f"two constraints share the name {name!r}",
        )
        messages = [error["message"] for error in refusal.get("errors", [])]
        if not any(
            "constraint names are not unique" in message.casefold()
            and name.casefold() in message.casefold()
            for message in messages
        ):
            raise AssertionError(
                f"expected a refusal naming the repeated name {name!r}, found {messages}"
            )

    def check_constraints(self, constraints: Sequence[ConstraintEntry]) -> None:
        self._start_action()
        response = self._send(
            "POST",
            f"{self._network_path()}/constraints:check",
            json={"constraints": [asdict(entry) for entry in constraints]},
        )
        expect(response, httpx.codes.OK)
        checked = response.json()["constraints"]
        self._check = {held["name"]: held["problems"] for held in checked}
        self._counted = {
            held["name"]: [
                QuantityCount(
                    count["quantity"], count["position"], count["variables"], count["constants"]
                )
                for count in held["quantities"]
            ]
            for held in checked
        }

    def confirm_check_counted(self, name: str, counts: Sequence[QuantityCount]) -> None:
        if self._counted is None:
            raise AssertionError("expected a check of constraints, found none")
        found = self._counted.get(name)
        if found != list(counts):
            raise AssertionError(
                f"expected the check to count {list(counts)} for {name!r}, found {found}"
            )

    def confirm_constraint_compared(self, name: str, change: DerivedValueChange) -> None:
        self._get_compared().confirm_constraint(name, change)

    def confirm_constraint_changed(
        self, name: str, fields: Sequence[tuple[str, object, object]]
    ) -> None:
        self._get_compared().confirm_constraint_changed(name, fields)

    def _write_constraints(
        self, constraints: Sequence[ConstraintEntry], title: str | None
    ) -> httpx.Response:
        self._sent_constraints = [entry.name for entry in constraints]
        body: dict[str, object] = {"constraints": [asdict(entry) for entry in constraints]}
        if title is not None:
            body["title"] = title
        return self._send(
            "PUT",
            f"{self._network_path()}/constraints",
            json=body,
            headers=self._expect_version_read(),
        )

    def compare(self, from_version: VersionChoice, to_version: VersionChoice) -> None:
        self._start_action()
        self._comparison = None
        response = self._send(
            "GET",
            f"{self._network_path()}/versions:compare",
            params={
                "from": self._choose_version(from_version),
                "to": self._choose_version(to_version),
            },
        )
        if response.status_code == httpx.codes.NOT_FOUND:
            self._refusal = response
            return
        expect(response, httpx.codes.OK)
        self._comparison = response.json()

    def save_previous_version_again(self) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def restore(self, version: VersionChoice) -> None:
        self._start_action()
        response = self._send(
            "POST",
            f"{self._network_path()}/versions/{self._choose_version(version)}:restore",
            json={},
            headers=self._expect_version_read(),
        )
        if response.status_code in _RESTORE_REFUSALS:
            self._refusal = response
            return
        expect(response, httpx.codes.OK)

    def save(self) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def count_snapshots(self) -> int:
        return len(self._read_network(self._name)["timesteps"])

    def read_timesteps(self) -> list[str]:
        timesteps: list[str] = self._read_network(self._name)["timesteps"]
        return timesteps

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

    def confirm_slice_refused(self, refusal: SliceRefusal, label: str) -> None:
        problem = self._get_refusal(
            httpx.codes.UNPROCESSABLE_ENTITY, ("validation-failed",), "the slice was refused"
        )
        reason = _SLICE_REASONS[refusal].format(label=re.escape(label))
        messages = [error["message"] for error in problem.get("errors", [])]
        if not any(re.search(reason, message) for message in messages):
            raise AssertionError(f"expected the slice refused because {reason}, found {messages}")

    def confirm_refused_as_misfit_series(self) -> None:
        self._get_refusal(
            httpx.codes.UNPROCESSABLE_ENTITY,
            ("invalid-uploaded-series",),
            "the series does not fit the snapshots",
        )

    def confirm_refused_as_holding_series(self, key: SeriesKey) -> None:
        refusal = self._get_refusal(
            httpx.codes.CONFLICT, ("timesteps-have-series",), "the network holds input series"
        )
        named = [error["location"] for error in refusal.get("errors", [])]
        if ".".join(key) not in named:
            raise AssertionError(f"expected the refusal to name the series {key}, found {named}")

    def confirm_timesteps(self, snapshots: Sequence[str]) -> None:
        found = self._read_network(self._name)["timesteps"]
        if found != list(snapshots):
            raise AssertionError(f"expected the snapshots {list(snapshots)}, found {found}")

    def confirm_series_cut(self, kept: Sequence[int]) -> None:
        response = self._send("GET", f"{self._network_path()}/series")
        expect(response, httpx.codes.OK)
        held = response.json()["series"]
        for key, written in self._series.items():
            component_type, component, attribute = key
            found = (
                held.get(self._get_url_token(component_type), {}).get(attribute, {}).get(component)
            )
            expected = [written[index] for index in kept]
            if found is None or not _match([float(value) for value in found], expected):
                raise AssertionError(f"expected {key} cut to {expected}, found {found}")

    def confirm_not_run(self) -> None:
        found = self._read_network(self._name)["status"]
        if found != "not_run":
            raise AssertionError(f"expected the network not run, found {found!r}")

    def confirm_results_name_no_run(self) -> None:
        found = self._read_network(self._name)["results_run_id"]
        if found is not None:
            raise AssertionError(f"expected the network to name no run, found {found!r}")

    def confirm_results_unreadable(self, version: VersionChoice | None) -> None:
        response = self._read_results(version)
        problem = response.json()
        if response.status_code != httpx.codes.CONFLICT or problem.get("type") != _NOT_SOLVED:
            raise AssertionError(
                f"expected a {httpx.codes.CONFLICT} {_NOT_SOLVED}, found "
                f"{response.status_code}: {response.text}"
            )

    def confirm_results_cover(
        self, version: VersionChoice | None, snapshots: Sequence[str] | None
    ) -> None:
        response = self._read_results(version)
        expect(response, httpx.codes.OK)
        found = response.json()["snapshots"]
        if snapshots is not None and found != list(snapshots):
            raise AssertionError(f"expected results over {list(snapshots)}, found {found}")

    def confirm_results_from(self, version: VersionChoice) -> None:
        response = self._read_results(None)
        expect(response, httpx.codes.OK)
        expected, found = self._choose_version(version), response.json()["version_id"]
        if found != expected:
            raise AssertionError(f"expected the results of version {expected}, found {found}")

    def confirm_restored_from(self, version: VersionChoice) -> None:
        current = self._choose_version("current")
        response = self._send("GET", f"{self._network_path()}/versions/{current}")
        expect(response, httpx.codes.OK)
        expected, found = self._choose_version(version), response.json()["restored_from"]
        if found != expected:
            raise AssertionError(
                f"expected the current version restored from {expected}, found {found}"
            )

    def confirm_component_compared(
        self, component_type: str, name: str, change: ComparedChange
    ) -> None:
        self._get_compared().confirm_component(component_type, name, change)

    def confirm_component_changed(
        self, component_type: str, name: str, fields: Sequence[tuple[str, object, object]]
    ) -> None:
        self._get_compared().confirm_changed(component_type, name, fields)

    def confirm_comparison_counts(self, added: int, removed: int, changed: int) -> None:
        self._get_compared().confirm_counts(added, removed, changed)

    def confirm_series_compared(self, key: SeriesKey, change: ComparedChange, length: int) -> None:
        self._get_compared().confirm_series(key, change, length)

    def confirm_series_changed(self, key: SeriesKey, before: int, after: int) -> None:
        self._get_compared().confirm_series_changed(key, before, after)

    def confirm_timesteps_compared(
        self, before: tuple[int, str, str], after: tuple[int, str, str]
    ) -> None:
        self._get_compared().confirm_timesteps(before, after)

    def confirm_description_compared(self, before: str, after: str) -> None:
        self._get_compared().confirm_description(before, after)

    def confirm_no_difference(self) -> None:
        self._get_compared().confirm_no_difference()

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

    def _expect_version_read(self) -> dict[str, str]:
        return {} if self._version_read is None else {"If-Match": self._version_read}

    def _read_results(self, version: VersionChoice | None) -> httpx.Response:
        params = {} if version is None else {"version": self._choose_version(version)}
        return self._send("GET", f"{self._network_path()}/results", params=params)

    def _get_compared(self) -> ComparedVersions:
        if self._comparison is None:
            raise AssertionError("expected a comparison of two versions, found none")
        compared = self._comparison
        # Reads the framework's component types, so the url tokens below can be named.
        self._get_url_token("Bus")
        type_by_token = {token: name for name, token in self._url_tokens[self._framework].items()}

        def keyed(items: list[dict[str, Any]], token: str) -> set[tuple[str, str]]:
            return {(type_by_token[token], item["name"]) for item in items}

        def series_key(item: dict[str, Any]) -> SeriesKey:
            return (type_by_token[item["type"]], item["component"], item["attribute"])

        components: dict[str, dict[str, Any]] = compared["components"]
        series = compared["series"]
        timesteps = compared["timesteps"]
        summary = compared["summary"]
        return ComparedVersions(
            added=frozenset().union(*(keyed(c["added"], t) for t, c in components.items())),
            removed=frozenset().union(*(keyed(c["removed"], t) for t, c in components.items())),
            changed={
                (type_by_token[token], item["name"]): tuple(
                    (field["field"], field["from"], field["to"]) for field in item["fields"]
                )
                for token, by_type in components.items()
                for item in by_type["changed"]
            },
            series_added={series_key(item): item["length"] for item in series["added"]},
            series_removed={series_key(item): item["length"] for item in series["removed"]},
            series_changed={
                series_key(item): (item["from_length"], item["to_length"])
                for item in series["changed"]
            },
            timesteps_changed=timesteps["changed"],
            timesteps=(_summarise(timesteps["from"]), _summarise(timesteps["to"])),
            description_changed=compared["description"]["changed"],
            description=(compared["description"]["from"], compared["description"]["to"]),
            constraints_added=frozenset(held["name"] for held in compared["constraints"]["added"]),
            constraints_removed=frozenset(
                held["name"] for held in compared["constraints"]["removed"]
            ),
            constraints_changed={
                held["name"]: tuple(
                    (field["field"], field["from"], field["to"]) for field in held["fields"]
                )
                for held in compared["constraints"]["changed"]
            },
            derived_values_added=frozenset(
                held["name"] for held in compared["derived_values"]["added"]
            ),
            derived_values_removed=frozenset(
                held["name"] for held in compared["derived_values"]["removed"]
            ),
            derived_values_changed={
                held["name"]: tuple(
                    (field["field"], field["from"], field["to"]) for field in held["fields"]
                )
                for held in compared["derived_values"]["changed"]
            },
            counts=(summary["added"], summary["removed"], summary["changed"]),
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
        body = {self._get_url_token(component_type): {attribute: {component: _spell(values)}}}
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
        return [
            version["version_id"]
            for version in self._list_version_bodies(self._project, self._name)
        ]

    def _list_compared_weightings(self) -> list[dict[str, Any]]:
        if self._comparison is None:
            raise AssertionError("expected a comparison of two versions, found none")
        weightings: list[dict[str, Any]] = self._comparison["snapshot_weightings"]["weightings"]
        return weightings

    def _start_action(self) -> None:
        self._versions_before = self._list_versions()
        self._refusal = None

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

    def copy(
        self,
        to_project: str | None,
        to_name: str,
        version: VersionChoice,
        title: str | None,
        description: str,
    ) -> None:
        self._start_action()
        source = self._choose_version(version)
        body: dict[str, object] = {"name": to_name, "version_id": source}
        if to_project is not None:
            body["project"] = to_project
        if title is not None:
            body["title"] = title
        if description:
            body["description"] = description
        response = self._send("POST", f"{self._network_path()}:copy", json=body)
        if response.status_code in _COPY_REFUSALS:
            self._refusal = response
            return
        expect(response, httpx.codes.CREATED)
        self._copied_from = {"project": self._project, "network": self._name, "version_id": source}
        self._copy_name = to_name

    def has_other_network(
        self, project: str, network: str, framework: str, description: str
    ) -> None:
        body = {"name": network, "framework": framework, "description": description}
        response = self._send("POST", f"/projects/{project}/networks", json=body)
        expect(response, httpx.codes.CREATED)
        if not self._name:
            self._project, self._name, self._framework = project, network, framework

    def describe(self, project: str, network: str, description: str) -> None:
        self._start_action()
        is_held = (project, network) == (self._project, self._name)
        headers = {"If-Match": self._version_read} if is_held and self._version_read else {}
        response = self._send(
            "PATCH",
            f"/projects/{project}/networks/{network}",
            json={"description": description},
            headers=headers,
        )
        if response.status_code == httpx.codes.PRECONDITION_FAILED:
            self._refusal = response
            return
        expect(response, httpx.codes.OK)

    def rename(self, new_name: str) -> None:
        self._start_action()
        headers = {} if self._version_read is None else {"If-Match": self._version_read}
        response = self._send(
            "PATCH", self._network_path(), json={"name": new_name}, headers=headers
        )
        if response.status_code in _RENAME_REFUSALS:
            self._refusal = response
            return
        expect(response, httpx.codes.OK)
        self._name = new_name

    def delete(self) -> None:
        self._start_action()
        expect(self._send("DELETE", self._network_path()), httpx.codes.NO_CONTENT)

    def read_version(self, version: VersionChoice) -> None:
        self._start_action()
        response = self._send(
            "GET", self._network_path(), params={"version": self._choose_version(version)}
        )
        if response.status_code == httpx.codes.NOT_FOUND:
            self._refusal = response
            return
        expect(response, httpx.codes.OK)
        self._read = response.json()

    def confirm_refused_as_taken(self) -> None:
        self._get_refusal(httpx.codes.CONFLICT, ("network-exists",), "the name is taken")

    def confirm_refused_as_missing_version(self) -> None:
        self._get_refusal(
            httpx.codes.NOT_FOUND, ("version-not-found",), "the network holds no such version"
        )

    def confirm_version_read_holds(self, component_type: str, name: str, *, held: bool) -> None:
        read = self._get_read()
        response = self._send(
            "GET",
            f"{self._network_path()}/components/{self._get_url_token(component_type)}",
            params={"version": read["version_id"]},
        )
        expect(response, httpx.codes.OK)
        names = [component["name"] for component in response.json()["items"]]
        if (name in names) != held:
            raise AssertionError(
                f"expected the version read {'' if held else 'not '}to hold {component_type} "
                f"{name!r}, found {names}"
            )

    def confirm_version_read_updated_when_saved(self) -> None:
        read = self._get_read()
        response = self._send("GET", f"{self._network_path()}/versions/{read['version_id']}")
        expect(response, httpx.codes.OK)
        saved = response.json()["created_at"]
        if datetime.fromisoformat(read["updated_at"]) != datetime.fromisoformat(saved):
            raise AssertionError(
                f"expected the version read last updated when it was saved, at {saved}, found "
                f"{read['updated_at']}"
            )

    def confirm_series(
        self,
        project: str,
        network: str,
        key: SeriesKey,
        values: Sequence[float] | None,
    ) -> None:
        response = self._send("GET", f"/projects/{project}/networks/{network}/series")
        expect(response, httpx.codes.OK)
        component_type, component, attribute = key
        held = response.json()["series"]
        found = held.get(self._get_url_token(component_type), {}).get(attribute, {}).get(component)
        if values is None:
            if found is not None:
                raise AssertionError(f"expected {network!r} to hold no series {key}, found {found}")
            return
        if found is None or not _match([float(value) for value in found], values):
            raise AssertionError(
                f"expected {network!r} to hold {key} as {list(values)}, found {found}"
            )

    def confirm_not_solved(self, project: str, network: str) -> None:
        path = f"/projects/{project}/networks/{network}"
        read = self._send("GET", path)
        expect(read, httpx.codes.OK)
        solved = self._send("GET", f"{path}/versions", params={"solved": True})
        expect(solved, httpx.codes.OK)
        results = self._send("GET", f"{path}/results")
        found = (
            read.json()["status"],
            read.json()["metadata"],
            solved.json()["items"],
            results.status_code,
            results.json().get("type"),
        )
        if found != ("not_run", {}, [], httpx.codes.CONFLICT, _NOT_SOLVED):
            raise AssertionError(
                f"expected {network!r} not run, with no result metadata, no solved version "
                f"and no results to read, found {found}"
            )

    def confirm_first_version(
        self,
        project: str,
        network: str,
        title: str | None,
        description: str | None,
        *,
        copied_from_source: bool,
    ) -> None:
        first = self._list_version_bodies(project, network)[0]
        if title is not None and first["title"] != title:
            raise AssertionError(f"expected the first version titled {title!r}, found {first}")
        if description is not None and first["description"] != description:
            raise AssertionError(
                f"expected the first version described as {description!r}, found {first}"
            )
        if copied_from_source:
            expected = self._get_copied_from()
            if first["copied_from"] != expected:
                raise AssertionError(
                    f"expected the first version copied from {expected}, found {first}"
                )

    def confirm_later_versions_not_copied(self, project: str, network: str) -> None:
        later = self._list_version_bodies(project, network)[1:]
        if not later or any(version["copied_from"] is not None for version in later):
            raise AssertionError(
                f"expected later versions of {network!r}, none copied, found {later}"
            )

    def confirm_no_version_copied(self, project: str, network: str) -> None:
        held = self._list_version_bodies(project, network)
        if any(version["copied_from"] is not None for version in held):
            raise AssertionError(f"expected no version of {network!r} copied, found {held}")

    def confirm_only_first_version(self, project: str, network: str) -> None:
        held = self._list_version_bodies(project, network)
        if len(held) != 1:
            raise AssertionError(f"expected {network!r} to hold one version, found {held}")

    def confirm_network_timesteps(
        self, project: str, network: str, snapshots: Sequence[str]
    ) -> None:
        response = self._send("GET", f"/projects/{project}/networks/{network}")
        expect(response, httpx.codes.OK)
        found = response.json()["timesteps"]
        if found != list(snapshots):
            raise AssertionError(
                f"expected {network!r} to hold the snapshots {list(snapshots)}, found {found}"
            )

    def confirm_description(self, project: str, network: str, description: str) -> None:
        response = self._send("GET", f"/projects/{project}/networks/{network}")
        expect(response, httpx.codes.OK)
        found = response.json()["description"]
        if found != description:
            raise AssertionError(
                f"expected {network!r} described as {description!r}, found {found!r}"
            )

    def confirm_listed(
        self,
        project: str,
        network: str,
        description: str | None,
        counts: Mapping[str, int] | None,
    ) -> None:
        listed = self._list_project_networks(project).get(network)
        if listed is None:
            raise AssertionError(f"expected {project!r} to list {network!r}")
        if description is not None and listed["description"] != description:
            raise AssertionError(
                f"expected {network!r} listed as described {description!r}, found {listed}"
            )
        if counts is not None:
            self._compare_counts(network, listed["component_counts"], counts)

    def confirm_not_listed(self, project: str, network: str) -> None:
        listed = self._list_project_networks(project)
        if network in listed:
            raise AssertionError(
                f"expected {project!r} not to list {network!r}, found {list(listed)}"
            )

    def confirm_counts(self, project: str, network: str, counts: Mapping[str, int]) -> None:
        response = self._send("GET", f"/projects/{project}/networks/{network}")
        expect(response, httpx.codes.OK)
        self._compare_counts(network, response.json()["component_counts"], counts)

    def confirm_rename_kept_versions(self, title: str) -> None:
        held = self._list_version_bodies(self._project, self._name)
        kept = [version["version_id"] for version in held[:-1]]
        if kept != self._versions_before or held[-1]["title"] != title:
            raise AssertionError(
                f"expected the versions {self._versions_before} and one more titled {title!r}, "
                f"found {held}"
            )

    def confirm_listed_order(
        self, order: ListingOrder, networks: Sequence[tuple[str, str]]
    ) -> None:
        projects = {project for project, _ in networks}
        listed = [
            (summary["project"], summary["name"])
            for summary in self._list_every_item("/networks", _SORTS[order])
            if summary["project"] in projects
        ]
        if listed != list(networks):
            raise AssertionError(
                f"expected the networks listed as {list(networks)}, found {listed}"
            )

    def confirm_listed_snapshots(self, project: str, network: str, count: int) -> None:
        found = self._find_listed_network(project, network)["snapshot_count"]
        if found != count:
            raise AssertionError(
                f"expected {network!r} listed with {count} snapshots, found {found}"
            )

    def confirm_listed_status(self, project: str, network: str, status: str) -> None:
        found = self._find_listed_network(project, network)["status"]
        if found != status:
            raise AssertionError(f"expected {network!r} listed as {status!r}, found {found!r}")

    def confirm_listed_unfinished_run(self, project: str, network: str, status: str | None) -> None:
        found = self._find_listed_network(project, network)["unfinished_run_status"]
        if found != status:
            raise AssertionError(
                f"expected {network!r} listed with the unfinished run {status!r}, found {found!r}"
            )

    def _choose_version(self, version: VersionChoice) -> str:
        if version == "missing":
            return _MISSING_VERSION
        if version == "read":
            if self._version_read is None:
                raise AssertionError("expected the network read, found no read")
            return self._version_read.strip('"')
        if version == "noted":
            if self._noted is None:
                raise AssertionError("expected a version noted, found none")
            return self._noted
        if version == "current":
            return str(self._read_network(self._name)["version_id"])
        if version == "run":
            response = self._send(
                "GET", f"{self._network_path()}/versions", params={"solved": True}
            )
            expect(response, httpx.codes.OK)
            solved = response.json()["items"]
            if not solved:
                raise AssertionError("expected a version a run saved, found none")
            return str(solved[-1]["version_id"])
        held = self._list_versions()
        if version == "first":
            return held[0]
        if version == "before last change":
            return held[-2]
        return held[-1]

    def _get_copied_from(self) -> dict[str, str]:
        if self._copied_from is None:
            raise AssertionError("expected a copy of the network, found none")
        return self._copied_from

    def _get_read(self) -> dict[str, Any]:
        if self._read is None:
            raise AssertionError("expected a version read, found none")
        return self._read

    def _list_version_bodies(self, project: str, network: str) -> list[dict[str, Any]]:
        response = self._send("GET", f"/projects/{project}/networks/{network}/versions")
        expect(response, httpx.codes.OK)
        versions: list[dict[str, Any]] = response.json()["items"]
        return versions

    def _list_project_networks(self, project: str) -> dict[str, dict[str, Any]]:
        response = self._send("GET", f"/projects/{project}/networks")
        expect(response, httpx.codes.OK)
        return {network["name"]: network for network in response.json()["items"]}

    def _compare_counts(
        self, network: str, found: Mapping[str, int], counts: Mapping[str, int]
    ) -> None:
        expected = {self._get_url_token(component_type): n for component_type, n in counts.items()}
        if dict(found) != expected:
            raise AssertionError(f"expected {network!r} to count {expected}, found {found}")


def _spell(values: Sequence[float]) -> list[float | str]:
    """JSON holds no NaN or infinity as a number, so the API takes them as strings."""
    return [
        "NaN" if math.isnan(value) else _SPELLING_BY_NON_FINITE.get(value, value)
        for value in values
    ]


def _match_problem(found: tuple[str, int, int], expected: tuple[str, int, int]) -> bool:
    message, position, end = found
    return message.startswith(expected[0]) and (position, end) == expected[1:]


def _match(found: Sequence[float], expected: Sequence[float]) -> bool:
    return len(found) == len(expected) and all(
        (math.isnan(left) and math.isnan(right)) or math.isclose(left, right)
        for left, right in zip(found, expected, strict=True)
    )


def _summarise(summary: Mapping[str, Any]) -> tuple[int, str, str]:
    return (summary["count"], summary["first"] or "", summary["last"] or "")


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


def parse_calculated(held: Mapping[str, Any]) -> CalculatedValue:
    problem = held["problem"]
    value = held["value"]
    return CalculatedValue(
        name=held["name"],
        unit=held["unit"],
        dimensions=() if value is None else tuple(value["dimensions"]),
        rows=None
        if value is None
        else tuple(
            CalculatedRow(
                component=row["component"],
                total=_as_float(row["total"]),
                values=None
                if row["values"] is None
                else tuple(_as_float(cell) for cell in row["values"]),
            )
            for row in value["rows"]
        ),
        problem=None
        if problem is None
        else ExpressionProblem(
            problem["severity"], problem["message"], problem["position"], problem["end"]
        ),
    )


def _as_float(value: float | str | None) -> float | None:
    """A JSON body spells a number that is not finite as a string, as ``"NaN"``."""
    return None if value is None else float(value)
