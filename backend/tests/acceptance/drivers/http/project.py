from __future__ import annotations

import httpx2

from tests.acceptance.drivers.http.api import HttpDriver, expect


class HttpProjectDriver(HttpDriver):
    def has_project(self, project: str) -> None:
        expect(self._send("POST", "/projects", json={"name": project}), httpx2.codes.CREATED)
