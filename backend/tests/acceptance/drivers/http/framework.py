from __future__ import annotations

from typing import TYPE_CHECKING, Any

import httpx

from tests.acceptance.drivers.framework_descriptions import Description, FrameworkChecks
from tests.acceptance.drivers.http.api import HttpDriver, expect

if TYPE_CHECKING:
    from tests.acceptance.drivers.interfaces import MeasureGroup

_DESCRIBED = {"descriptions": "true"}
_GROUPS = {"measures": "measures", "built-ins": "built_ins"}


class HttpFrameworkDriver(FrameworkChecks, HttpDriver):
    def _list_installed(self) -> list[Description]:
        return [
            {"name": held["name"], "version": held["version"]}
            for held in self._read_ok("/frameworks")["items"]
        ]

    def _find_framework(self, framework: str) -> Description | None:
        response = self._send("GET", f"/frameworks/{framework}")
        if _is_problem(response, "framework-not-found"):
            return None
        expect(response, httpx.codes.OK)
        body = response.json()
        return {"name": body["name"], "version": body["version"]}

    def _list_component_types(self, framework: str) -> list[Description]:
        items: list[Description] = self._read_ok(f"/frameworks/{framework}/component-types")[
            "items"
        ]
        return items

    def _find_component_type(self, framework: str, component_type: str) -> Description | None:
        response = self._send(
            "GET", self._build_type_path(framework, component_type), params=_DESCRIBED
        )
        if _is_problem(response, "component-type-not-found"):
            return None
        expect(response, httpx.codes.OK)
        found: Description = response.json()
        return found

    def _list_standard_types(self, framework: str, component_type: str) -> list[Description]:
        path = f"{self._build_type_path(framework, component_type)}/standard-types"
        items: list[Description] = self._read_ok(path)["items"]
        return items

    def _list_measures(self, framework: str, group: MeasureGroup) -> list[Description]:
        listed: list[Description] = self._read_ok(f"/frameworks/{framework}/measures")[
            _GROUPS[group]
        ]
        return listed

    def _list_methods(self, framework: str) -> list[Description]:
        items = self._read_ok(f"/frameworks/{framework}/methods", params=_DESCRIBED)["items"]
        return [
            {**held, "options": [option["name"] for option in held["options"]]} for held in items
        ]

    def _is_taking_constraints(self, framework: str) -> bool:
        return bool(self._read_ok(f"/frameworks/{framework}")["supports_constraints"])

    def _find_constraint_vocabulary(self, framework: str) -> Description | None:
        response = self._send("GET", f"/frameworks/{framework}/constraint-vocabulary")
        if _is_problem(response, "framework-not-found"):
            return None
        expect(response, httpx.codes.OK)
        found: Description = response.json()
        return found

    def _build_type_path(self, framework: str, component_type: str) -> str:
        """A type the framework does not declare has no url token, so its name is sent in
        its place."""
        tokens = {
            held["component_type"]: held["url_token"]
            for held in self._list_component_types(framework)
        }
        segment = tokens.get(component_type, component_type)
        return f"/frameworks/{framework}/component-types/{segment}"

    def _read_ok(self, path: str, **arguments: Any) -> dict[str, Any]:
        response = self._send("GET", path, **arguments)
        expect(response, httpx.codes.OK)
        body: dict[str, Any] = response.json()
        return body


def _is_problem(response: httpx.Response, slug: str) -> bool:
    if response.status_code != httpx.codes.NOT_FOUND:
        return False
    problem = response.json().get("type", "")
    if not str(problem).endswith(f"/{slug}"):
        raise AssertionError(f"expected a {slug!r} problem, found {response.text}")
    return True
