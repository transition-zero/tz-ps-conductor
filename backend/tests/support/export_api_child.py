"""Child process for the test that the API process never imports a framework's library: it
serves the app in this process, imports a network, exports it through the API, downloads the
file, and prints the size of the file and the framework libraries it imported. It reads its
storage from the inherited ``TZ_PS_COMPOSER_CONFIG``.

Run: python export_api_child.py <network file>
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

from fastapi.testclient import TestClient
from httpx import Response
from tz_ps_http.app import build_app

_FRAMEWORK_LIBRARIES = ("pypsa", "calliope")
_TERMINAL_STATUSES = ("succeeded", "failed")
_TIMEOUT_SECONDS = 120.0


def _poll(client: TestClient, location: str) -> Response:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while True:
        response: Response = client.get(location)
        if response.json()["status"] in _TERMINAL_STATUSES or time.monotonic() > deadline:
            return response
        time.sleep(0.05)


def main(network_file: Path) -> None:
    with TestClient(build_app()) as client:
        client.post("/api/projects", json={"name": "acme"}).raise_for_status()
        uploaded = client.post(
            "/api/projects/acme/networks:import",
            params={"name": "iberia", "format": "pypsa-netcdf"},
            files={"file": (network_file.name, network_file.read_bytes(), "application/x-netcdf")},
        )
        assert _poll(client, uploaded.headers["Location"]).json()["status"] == "succeeded"
        exported = client.post(
            "/api/projects/acme/networks/iberia:export", params={"format": "pypsa-netcdf"}
        )
        ended = _poll(client, exported.headers["Location"]).json()
        assert ended["status"] == "succeeded", ended
        downloaded = client.get(f"/api/exports/{ended['id']}/file")
        downloaded.raise_for_status()
    imported = [name for name in _FRAMEWORK_LIBRARIES if name in sys.modules]
    print(json.dumps({"file_bytes": len(downloaded.content), "imported": imported}))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
