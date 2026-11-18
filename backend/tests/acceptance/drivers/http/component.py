from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any

import httpx

from tests.acceptance.drivers.http.api import HttpDriver, expect

if TYPE_CHECKING:
    from tests.acceptance.drivers.interfaces import ComponentEdit, ComponentRefusal

_PROBLEM_BY_REFUSAL: Mapping[ComponentRefusal, tuple[int, str]] = {
    "taken": (httpx.codes.CONFLICT, "component-exists"),
}
_REFUSALS = {status for status, _ in _PROBLEM_BY_REFUSAL.values()}
_UNRESOLVED = "/problems/invalid-network-values"


class HttpComponentDriver(HttpDriver):
    def __init__(self, base_url: str) -> None:
        super().__init__(base_url)
        self._changed_in: tuple[str, str] | None = None
        self._versions_before = 0
        self._refusal: httpx.Response | None = None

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
        )
        if response.status_code in _REFUSALS:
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
                f"expected {component_type} {name!r} to name {value!r} in {attribute}, "
                f"found {found.get(attribute)!r}"
            )

    def confirm_no_new_version(self) -> None:
        if self._changed_in is None:
            raise AssertionError("expected a rename or an addition, found none")
        found = self._count_versions(*self._changed_in)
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

    def add(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
    ) -> None:
        self._start_change(project, network)
        url_token = self._find_url_token(project, network, component_type)
        response = self._send(
            "POST",
            f"{_network_path(project, network)}/components/{url_token}",
            json={"component_type": component_type, "name": name, **attributes},
        )
        if response.status_code == httpx.codes.UNPROCESSABLE_ENTITY:
            self._refusal = response
            return
        expect(response, httpx.codes.CREATED)

    def change(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
        cleared: Sequence[str],
    ) -> None:
        body = {**attributes, **dict.fromkeys(cleared)}
        self._send_batch(project, network, "update", component_type, name, body)

    def remove(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        *,
        with_dependents: bool = False,
    ) -> None:
        self._send_batch(project, network, "delete", component_type, name, None)

    def confirm_refused_as_unresolved(self, location: str, referred: str) -> None:
        refusal = self._refusal
        if refusal is None or refusal.json().get("type") != _UNRESOLVED:
            found = None if refusal is None else f"{refusal.status_code}: {refusal.text}"
            raise AssertionError(f"expected a {_UNRESOLVED} refusal, found {found}")
        errors = refusal.json().get("errors", [])
        if not any(
            error["location"] == location and repr(referred) in error["message"] for error in errors
        ):
            raise AssertionError(
                f"expected an error at {location} naming {referred!r}, found {errors}"
            )

    def read(self, project: str, network: str) -> None:
        raise NotImplementedError

    def save_edits(self, project: str, network: str, edits: Sequence[ComponentEdit]) -> None:
        raise NotImplementedError

    def confirm_new_version(self) -> None:
        raise NotImplementedError

    def confirm_refused_as_needed(self, referrers: Sequence[tuple[str, str]]) -> None:
        raise NotImplementedError

    def confirm_warned(self, locations: Sequence[str]) -> None:
        raise NotImplementedError

    def _start_change(self, project: str, network: str) -> None:
        self._changed_in = (project, network)
        self._versions_before = self._count_versions(project, network)
        self._refusal = None

    def _send_batch(
        self,
        project: str,
        network: str,
        op: str,
        component_type: str,
        name: str,
        body: Mapping[str, object] | None,
    ) -> None:
        operation: dict[str, object] = {
            "op": op,
            "type": self._find_url_token(project, network, component_type),
            "name": name,
        }
        if body is not None:
            operation["body"] = dict(body)
        response = self._send(
            "POST",
            f"{_network_path(project, network)}/components:batch",
            json={"operations": [operation]},
        )
        expect(response, httpx.codes.OK)


def _network_path(project: str, network: str) -> str:
    return f"/projects/{project}/networks/{network}"
