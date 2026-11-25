from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import replace
from typing import TYPE_CHECKING, Any
from urllib.parse import quote

import httpx

from tests.acceptance.drivers.attribute_refusals import confirm_rules_broken, is_attribute_refusal
from tests.acceptance.drivers.http.api import HttpDriver, expect
from tests.acceptance.drivers.interfaces import ComponentEdit
from tests.acceptance.drivers.write_warnings import FoundWarning, confirm_warned

if TYPE_CHECKING:
    from tests.acceptance.drivers.interfaces import (
        AttributeRefusal,
        ComponentReference,
        ComponentRefusal,
        Curve,
        ReferrerKind,
        RuleBroken,
        WarningKind,
        WriteWarning,
    )

_PROBLEM_BY_REFUSAL: Mapping[ComponentRefusal, tuple[int, str]] = {
    "taken": (httpx.codes.CONFLICT, "component-exists"),
    "stale": (httpx.codes.PRECONDITION_FAILED, "precondition-failed"),
    "not held": (httpx.codes.NOT_FOUND, "component-not-found"),
    "invalid value": (httpx.codes.UNPROCESSABLE_ENTITY, "invalid-component-attributes"),
}
_PROBLEM_JSON = "application/problem+json"
_UNRESOLVED = "/problems/invalid-network-values"
_NEEDED = "/problems/component-has-referrers"
_INVALID_ATTRIBUTES = "/problems/invalid-component-attributes"
_REFUSALS = {
    *((status, f"/problems/{slug}") for status, slug in _PROBLEM_BY_REFUSAL.values()),
    (httpx.codes.CONFLICT, _NEEDED),
    (httpx.codes.UNPROCESSABLE_ENTITY, _UNRESOLVED),
}
_WARNING_KINDS: Mapping[str, WarningKind] = {
    "unresolved-advisory-reference": "names nothing",
    "negative-capacity": "below zero",
}
_REFERRERS_BY_KIND: Mapping[ReferrerKind, str] = {"needs": "required", "names": "advisory"}
_OPERATIONS = {"add": "create", "change": "update", "rename": "update"}

_IDENTITY = frozenset({"name", "component_type"})


class HttpComponentDriver(HttpDriver):
    def __init__(self, base_url: str) -> None:
        super().__init__(base_url)
        self._changed_in: tuple[str, str] | None = None
        self._versions_before = 0
        self._refusal: httpx.Response | None = None
        self._versions_read: dict[tuple[str, str], str] = {}
        self._written_by: dict[tuple[str, str], int] = {}
        self._warnings: list[dict[str, Any]] = []
        self._referrers: dict[str, Any] = {}
        self._created: tuple[str, str] | None = None

    def has_component(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
    ) -> None:
        url_token = self._find_url_token(project, network, component_type)
        response = self._send(
            "POST",
            f"{_network_path(project, network)}/components/{url_token}",
            json={"component_type": component_type, "name": name, **attributes},
        )
        expect(response, httpx.codes.CREATED)

    def has_values(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        values: Mapping[str, object],
    ) -> None:
        self.save_edits(project, network, [ComponentEdit("change", component_type, name, values)])
        if self._refusal is not None:
            raise AssertionError(
                f"expected the values to be set, found {self._refusal.status_code}: "
                f"{self._refusal.text}"
            )

    def confirm_curve(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attribute: str,
        curve: Curve | None,
    ) -> None:
        held = self._get_component(project, network, component_type, name).get(attribute)
        found = (
            [(float(output), value) for output, value in held.items()]
            if isinstance(held, Mapping)
            else None
        )
        if found != (None if curve is None else list(curve)):
            raise AssertionError(
                f"expected {component_type} {name!r} to hold the {attribute} curve {curve}, "
                f"found {held!r}"
            )

    def confirm_no_single_value(
        self, project: str, network: str, component_type: str, name: str, attribute: str
    ) -> None:
        """A read answers a curve in place of the attribute's value."""
        found = self._get_component(project, network, component_type, name).get(attribute)
        if found is not None and not isinstance(found, Mapping):
            raise AssertionError(
                f"expected {component_type} {name!r} to hold no single {attribute}, found {found!r}"
            )

    def read(self, project: str, network: str) -> None:
        response = self._send("GET", _network_path(project, network))
        expect(response, httpx.codes.OK)
        self._versions_read[(project, network)] = response.json()["version_id"]

    def rename(
        self, project: str, network: str, component_type: str, name: str, new_name: str
    ) -> None:
        self._start_change(project, network)
        operation = {
            "op": "update",
            "type": self._find_url_token(project, network, component_type),
            "name": name,
            "body": {"name": new_name},
        }
        response = self._send(
            "POST",
            f"{_network_path(project, network)}/components:batch",
            json={"operations": [operation]},
            headers=self._expect_version_read(project, network),
        )
        self._keep_answer(response)

    def add(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
    ) -> None:
        self._start_change(project, network)
        self._created = (component_type, name)
        url_token = self._find_url_token(project, network, component_type)
        response = self._send(
            "POST",
            f"{_network_path(project, network)}/components/{url_token}",
            json={"component_type": component_type, "name": name, **attributes},
            headers=self._expect_version_read(project, network),
        )
        self._keep_answer(response, httpx.codes.CREATED)

    def change(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
        cleared: Sequence[str],
    ) -> None:
        edit = ComponentEdit("change", component_type, name, attributes, cleared)
        self.save_edits(project, network, [edit])

    def remove(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        *,
        with_dependents: bool = False,
    ) -> None:
        self._start_change(project, network)
        url_token = self._find_url_token(project, network, component_type)
        response = self._send(
            "DELETE",
            f"{_network_path(project, network)}/components/{url_token}/{quote(name, safe='')}",
            params={"cascade": "true"} if with_dependents else None,
            headers=self._expect_version_read(project, network),
        )
        self._keep_answer(response)

    def save_edits(self, project: str, network: str, edits: Sequence[ComponentEdit]) -> None:
        self._start_change(project, network)
        operations: list[dict[str, Any]] = []
        series: dict[str, dict[str, dict[str, list[float]]]] = {}
        for edit in edits:
            url_token = self._find_url_token(project, network, edit.component_type)
            constants = {
                attribute: value
                for attribute, value in edit.attributes.items()
                if not isinstance(value, list)
            }
            for attribute, value in edit.attributes.items():
                if isinstance(value, list):
                    series.setdefault(url_token, {}).setdefault(attribute, {})[edit.name] = value
            operation = self._build_operation(edit, url_token, constants)
            if operation is None:
                continue
            if edit.kind in _OPERATIONS:
                written = str(constants.get("name", edit.name))
                self._written_by[(edit.component_type, written)] = len(operations)
            operations.append(operation)
        if series and not operations:
            self._write_series_alone(project, network, series)
            return
        path = f"{_network_path(project, network)}/components:batch"
        batch = json.dumps({"operations": operations})
        guard = self._expect_version_read(project, network)
        if series:
            parts = {"batch": (None, batch), "series": (None, json.dumps(series))}
            response = self._send("POST", path, files=parts, headers=guard)
        else:
            response = self._send(
                "POST",
                path,
                content=batch,
                headers={"Content-Type": "application/json", **guard},
            )
        self._keep_answer(response)

    def _write_series_alone(
        self,
        project: str,
        network: str,
        series: Mapping[str, Mapping[str, Mapping[str, list[float]]]],
    ) -> None:
        """A batch takes at least one operation, so a change of series alone goes to the
        series route, which warns of nothing."""
        response = self._send(
            "PATCH",
            f"{_network_path(project, network)}/series",
            json=series,
            headers=self._expect_version_read(project, network),
        )
        if _is_refusal(response):
            self._refusal = response
            return
        expect(response, httpx.codes.OK)

    def confirm_present(self, project: str, network: str, component_type: str, name: str) -> None:
        self._get_component(project, network, component_type, name)

    def confirm_absent(self, project: str, network: str, component_type: str, name: str) -> None:
        found = self._find_component(project, network, component_type, name)
        if found is not None:
            raise AssertionError(f"expected no {component_type} {name!r}, found {found}")

    def confirm_refers_to(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attribute: str,
        value: object,
    ) -> None:
        found = self._get_component(project, network, component_type, name)
        if found.get(attribute) != value:
            raise AssertionError(
                f"expected {component_type} {name!r} to hold {value!r} in {attribute}, "
                f"found {found.get(attribute)!r}"
            )

    def confirm_new_version(self) -> None:
        found = self._count_versions(*self._get_changed_in())
        if found != self._versions_before + 1:
            raise AssertionError(
                f"expected one version more than {self._versions_before}, found {found}"
            )

    def confirm_no_new_version(self) -> None:
        found = self._count_versions(*self._get_changed_in())
        if found != self._versions_before:
            raise AssertionError(f"expected {self._versions_before} versions still, found {found}")

    def confirm_refused(self, reason: ComponentRefusal) -> None:
        status, slug = _PROBLEM_BY_REFUSAL[reason]
        refusal = self._refusal
        if refusal is None:
            raise AssertionError(f"expected a {status} {slug} refusal, found none")
        problem: dict[str, Any] = refusal.json()
        if refusal.status_code != status or problem.get("type") != f"/problems/{slug}":
            raise AssertionError(
                f"expected a {status} {slug} refusal, found {refusal.status_code}: {refusal.text}"
            )

    def confirm_refused_as_needed(self, referrers: Sequence[tuple[str, str]]) -> None:
        errors = self._get_problem_errors(_NEEDED)
        found = sorted({_split_location(error["location"]) for error in errors})
        if found != sorted(referrers):
            raise AssertionError(f"expected {sorted(referrers)} to need it, found {found}")

    def confirm_refused_as_unresolved(self, location: str, referred: str) -> None:
        errors = self._get_problem_errors(_UNRESOLVED)
        expected = self._locate_in_batch(location)
        if not any(
            error["location"] == expected and repr(referred) in error["message"] for error in errors
        ):
            raise AssertionError(
                f"expected an error at {expected} naming {referred!r}, found {errors}"
            )

    def confirm_warned(self, warnings: Sequence[WriteWarning]) -> None:
        if self._refusal is not None:
            raise AssertionError(
                f"expected the write to land, found {self._refusal.status_code}: "
                f"{self._refusal.text}"
            )
        found = [
            FoundWarning(_WARNING_KINDS[warning["type"]], warning["location"], warning["message"])
            for warning in self._warnings
        ]
        confirm_warned(warnings, found)

    def read_referrers(self, project: str, network: str, component_type: str, name: str) -> None:
        url_token = self._find_url_token(project, network, component_type)
        response = self._send(
            "GET",
            f"{_network_path(project, network)}/components:referrers",
            params={"type": url_token, "name": name},
        )
        expect(response, httpx.codes.OK)
        self._referrers = response.json()

    def confirm_holds_only(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Sequence[str],
    ) -> None:
        held = self._get_component(project, network, component_type, name)
        found = sorted(set(held) - _IDENTITY)
        if found != sorted(attributes):
            raise AssertionError(
                f"expected {component_type} {name!r} to hold only {sorted(attributes)}, "
                f"found {found}"
            )

    def confirm_unset(
        self, project: str, network: str, component_type: str, name: str, attribute: str
    ) -> None:
        found = self._get_component(project, network, component_type, name).get(attribute)
        if found is not None:
            raise AssertionError(
                f"expected {component_type} {name!r} to hold no {attribute}, found {found!r}"
            )

    def confirm_refused_at(self, location: str, cause: AttributeRefusal) -> None:
        errors = self._get_problem_errors(_INVALID_ATTRIBUTES)
        expected = self._locate_in_request(location)
        found = [(error["location"], error["message"]) for error in errors]
        if len(found) != 1 or not is_attribute_refusal(expected, cause, *found[0]):
            raise AssertionError(f"expected one refusal at {expected} for {cause}, found {found}")

    def confirm_refused_for_rules(self, problems: Sequence[RuleBroken]) -> None:
        refusal = self._refusal
        found_type = None if refusal is None else refusal.json().get("type")
        if refusal is None or found_type not in (_INVALID_ATTRIBUTES, _UNRESOLVED):
            found = None if refusal is None else f"{refusal.status_code}: {refusal.text}"
            raise AssertionError(f"expected a refusal naming {list(problems)}, found {found}")
        locate = (
            self._locate_in_request
            if found_type == _INVALID_ATTRIBUTES
            else (self._locate_in_batch)
        )
        confirm_rules_broken(
            [replace(problem, location=locate(problem.location)) for problem in problems],
            [(error["location"], error["message"]) for error in refusal.json().get("errors", [])],
        )

    def confirm_referrers(
        self, kind: ReferrerKind, references: Sequence[ComponentReference]
    ) -> None:
        found = sorted(
            (entry["type"], entry["name"], entry["attribute"])
            for entry in self._referrers[_REFERRERS_BY_KIND[kind]]
        )
        expected = sorted(
            (self._get_url_token(component_type), name, attribute)
            for component_type, name, attribute in references
        )
        if found != expected:
            raise AssertionError(f"expected {expected} to refer by {kind}, found {found}")

    def confirm_dependents(self, components: Sequence[tuple[str, str]]) -> None:
        found = sorted((entry["type"], entry["name"]) for entry in self._referrers["cascade"])
        expected = sorted(
            (self._get_url_token(component_type), name) for component_type, name in components
        )
        if found != expected:
            raise AssertionError(f"expected a removal to take {expected}, found {found}")

    def _build_operation(
        self, edit: ComponentEdit, url_token: str, constants: Mapping[str, object]
    ) -> dict[str, Any] | None:
        operation: dict[str, Any] = {"type": url_token, "name": edit.name}
        if edit.kind in ("remove", "remove with dependents"):
            operation["op"] = "delete"
            if edit.kind == "remove with dependents":
                operation["cascade"] = True
            return operation
        if edit.kind == "change" and not constants and not edit.cleared:
            return None
        operation["op"] = _OPERATIONS[edit.kind]
        operation["body"] = {**constants, **dict.fromkeys(edit.cleared)}
        return operation

    def _locate_in_request(self, location: str) -> str:
        """A create locates a refused attribute in its body, as ``body.bus1``."""
        component_type, rest = location.split(".", 1)
        name, attribute = rest.rsplit(".", 1)
        if self._created == (component_type, name):
            return f"body.{attribute}"
        return self._locate_in_batch(location)

    def _locate_in_batch(self, location: str) -> str:
        """A batch locates a problem of a component it wrote at the operation that wrote it,
        as ``operations[1].bus``."""
        component_type, rest = location.split(".", 1)
        name, attribute = rest.rsplit(".", 1)
        index = self._written_by.get((component_type, name))
        return location if index is None else f"operations[{index}].{attribute}"

    def _get_problem_errors(self, problem_type: str) -> list[dict[str, Any]]:
        refusal = self._refusal
        if refusal is None or refusal.json().get("type") != problem_type:
            found = None if refusal is None else f"{refusal.status_code}: {refusal.text}"
            raise AssertionError(f"expected a {problem_type} refusal, found {found}")
        errors: list[dict[str, Any]] = refusal.json().get("errors", [])
        return errors

    def _keep_answer(self, response: httpx.Response, landed: httpx.codes = httpx.codes.OK) -> None:
        if _is_refusal(response):
            self._refusal = response
            return
        expect(response, landed)
        self._warnings = response.json()["warnings"]

    def _expect_version_read(self, project: str, network: str) -> dict[str, str]:
        read = self._versions_read.get((project, network))
        return {} if read is None else {"If-Match": f'"{read}"'}

    def _get_changed_in(self) -> tuple[str, str]:
        if self._changed_in is None:
            raise AssertionError("expected a write, found none")
        return self._changed_in

    def _find_url_token(self, project: str, network: str, component_type: str) -> str:
        response = self._send("GET", _network_path(project, network))
        expect(response, httpx.codes.OK)
        self._framework = response.json()["framework"]
        return self._get_url_token(component_type)

    def _find_component(
        self, project: str, network: str, component_type: str, name: str
    ) -> dict[str, Any] | None:
        url_token = self._find_url_token(project, network, component_type)
        response = self._send(
            "GET",
            f"{_network_path(project, network)}/components/{url_token}",
            params={"name_prefix": name},
        )
        expect(response, httpx.codes.OK)
        matching = [item for item in response.json()["items"] if item["name"] == name]
        return matching[0] if matching else None

    def _get_component(
        self, project: str, network: str, component_type: str, name: str
    ) -> dict[str, Any]:
        found = self._find_component(project, network, component_type, name)
        if found is None:
            raise AssertionError(f"expected the network to hold {component_type} {name!r}")
        return found

    def _count_versions(self, project: str, network: str) -> int:
        response = self._send("GET", f"{_network_path(project, network)}/versions")
        expect(response, httpx.codes.OK)
        return len(response.json()["items"])

    def _start_change(self, project: str, network: str) -> None:
        self._changed_in = (project, network)
        self._versions_before = self._count_versions(project, network)
        self._refusal = None
        self._created = None
        self._written_by = {}
        self._warnings = []


def _split_location(location: str) -> tuple[str, str]:
    component_type, rest = location.split(".", 1)
    return component_type, rest.rsplit(".", 1)[0]


def _is_refusal(response: httpx.Response) -> bool:
    if response.headers.get("content-type") != _PROBLEM_JSON:
        return False
    problem_type = response.json().get("type")
    return (response.status_code, problem_type) in _REFUSALS


def _network_path(project: str, network: str) -> str:
    return f"/projects/{project}/networks/{network}"
