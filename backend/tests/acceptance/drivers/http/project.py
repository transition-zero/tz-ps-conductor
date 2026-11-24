from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING

import httpx

from tests.acceptance.drivers.http.api import HttpDriver, expect

if TYPE_CHECKING:
    from collections.abc import Sequence

    from tests.acceptance.drivers.interfaces import ListingOrder

_SORTS = {
    "name": "name",
    "last updated first": "-last_updated_at",
    "last updated last": "last_updated_at",
}


class HttpProjectDriver(HttpDriver):
    def has_project(self, project: str) -> None:
        expect(self._send("POST", "/projects", json={"name": project}), httpx.codes.CREATED)

    def rename(self, project: str, new_name: str) -> None:
        response = self._send("PATCH", f"/projects/{project}", json={"name": new_name})
        expect(response, httpx.codes.OK)

    def confirm_listed_order(self, order: ListingOrder, projects: Sequence[str]) -> None:
        wanted = set(projects)
        listed = [
            project["name"]
            for project in self._list_every_item("/projects", _SORTS[order])
            if project["name"] in wanted
        ]
        if listed != list(projects):
            raise AssertionError(
                f"expected the projects listed as {list(projects)}, found {listed}"
            )

    def confirm_counts(self, project: str, networks: int) -> None:
        response = self._send("GET", f"/projects/{project}")
        expect(response, httpx.codes.OK)
        read = response.json()
        listed = next(
            (
                held
                for held in self._list_every_item("/projects", "name")
                if held["name"] == project
            ),
            None,
        )
        held_networks = self._send("GET", f"/projects/{project}/networks")
        expect(held_networks, httpx.codes.OK)
        last_updated = max(
            [
                datetime.fromisoformat(read["updated_at"]),
                *(
                    datetime.fromisoformat(network["updated_at"])
                    for network in held_networks.json()["items"]
                ),
            ]
        )
        for source, found in (("read", read), ("listed", listed)):
            if found is None:
                raise AssertionError(f"expected the projects listed to hold {project!r}")
            counted = (found["network_count"], datetime.fromisoformat(found["last_updated_at"]))
            if counted != (networks, last_updated):
                raise AssertionError(
                    f"expected {project!r} {source} to count {networks} networks, last updated "
                    f"at {last_updated}, found {counted[0]} networks, last updated at {counted[1]}"
                )
