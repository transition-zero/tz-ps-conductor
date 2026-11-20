from __future__ import annotations

from typing import TYPE_CHECKING, Any

import httpx

from tests.support.waits import wait_until

if TYPE_CHECKING:
    from pathlib import Path

_IMPORT_ENDED = {"succeeded", "failed"}
_PAGE_LIMIT = 200
# httpx's default of 5 s is too short with the acceptance and contract suites running side
# by side: a first write into the unassigned project, which creates the project first,
# then takes up to 6 s.
_REQUEST_TIMEOUT_SECONDS = 30.0


class HttpDriver:
    def __init__(self, base_url: str) -> None:
        self.base_url = base_url
        self._api = f"{base_url}api"
        self._framework = ""
        self._url_tokens: dict[str, dict[str, str]] = {}
        self._import_formats: list[dict[str, Any]] = []

    def _send(self, method: str, path: str, **arguments: Any) -> httpx.Response:
        return httpx.request(
            method, f"{self._api}{path}", timeout=_REQUEST_TIMEOUT_SECONDS, **arguments
        )

    def _get_url_token(self, component_type: str) -> str:
        if self._framework not in self._url_tokens:
            response = self._send("GET", f"/frameworks/{self._framework}/component-types")
            expect(response, httpx.codes.OK)
            self._url_tokens[self._framework] = {
                summary["component_type"]: summary["url_token"]
                for summary in response.json()["items"]
            }
        return self._url_tokens[self._framework][component_type]

    def _list_every_item(self, path: str, sort: str) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        while True:
            response = self._send(
                "GET", path, params={"sort": sort, "limit": _PAGE_LIMIT, "offset": len(items)}
            )
            expect(response, httpx.codes.OK)
            page = response.json()
            items.extend(page["items"])
            if not page["items"] or len(items) >= page["total"]:
                return items

    def _find_listed_network(self, project: str, network: str) -> dict[str, Any]:
        for summary in self._list_every_item("/networks", "name"):
            if (summary["project"], summary["name"]) == (project, network):
                return summary
        raise AssertionError(
            f"expected every project's networks to list {network!r} of {project!r}"
        )

    def _import_file(
        self, project: str, network: str, framework: str, path: Path
    ) -> dict[str, Any]:
        """Answers the import as `GET /imports/{id}` reads it once it succeeded."""
        ended = self._submit_import(project, network, framework, path)
        if ended["status"] != "succeeded":
            raise AssertionError(f"expected the import of {path.name} to succeed, found {ended}")
        return ended

    def _submit_import(
        self, project: str, network: str, framework: str, path: Path
    ) -> dict[str, Any]:
        """Streams the file up and answers the import as `GET /imports/{id}` reads it once
        it ended."""
        file_format = self._find_import_format(framework, path)
        with path.open("rb") as file:
            response = self._send(
                "POST",
                f"/projects/{project}/networks:import",
                params={"name": network, "format": file_format},
                files={"file": (path.name, file)},
            )
        expect(response, httpx.codes.ACCEPTED)
        imported = f"/imports/{response.json()['id']}"
        ended: dict[str, Any] = {}

        def has_ended() -> bool:
            read = self._send("GET", imported)
            expect(read, httpx.codes.OK)
            ended.update(read.json())
            return ended["status"] in _IMPORT_ENDED

        wait_until(has_ended, f"the import of {path.name}")
        return ended

    def _find_import_format(self, framework: str, path: Path) -> str:
        """The format slug the import names. The driver asks the server for it, so a
        scenario names a framework and a file rather than a slug the server may not have."""
        for advertised in self._read_import_formats():
            if (
                advertised["can_import"]
                and advertised["framework"].lower() == framework.lower()
                and advertised["file_extension"].lower() == path.suffix.lower()
            ):
                return str(advertised["format"])
        raise AssertionError(
            f"expected a format of framework {framework!r} that imports {path.suffix!r}, "
            f"found {self._import_formats}"
        )

    def _read_import_formats(self) -> list[dict[str, Any]]:
        if not self._import_formats:
            response = self._send("GET", "/capabilities")
            expect(response, httpx.codes.OK)
            self._import_formats = response.json()["network_files"]["formats"]
        return self._import_formats


def expect(response: httpx.Response, status: int) -> None:
    if response.status_code != status:
        raise AssertionError(
            f"expected {response.request.method} {response.request.url.path} to answer "
            f"{status}, found {response.status_code}: {response.text}"
        )
