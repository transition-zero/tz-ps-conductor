from __future__ import annotations

from typing import TYPE_CHECKING

import httpx

from tests.acceptance.drivers.http.api import HttpDriver, expect

if TYPE_CHECKING:
    from collections.abc import Sequence

    from tests.acceptance.drivers.interfaces import ListingOrder


class HttpProjectDriver(HttpDriver):
    def has_project(self, project: str) -> None:
        expect(self._send("POST", "/projects", json={"name": project}), httpx.codes.CREATED)

    def rename(self, project: str, new_name: str) -> None:
        raise NotImplementedError

    def confirm_listed_order(self, order: ListingOrder, projects: Sequence[str]) -> None:
        raise NotImplementedError

    def confirm_counts(self, project: str, networks: int) -> None:
        raise NotImplementedError
