"""Child process for the test that the API process never imports a framework's library: it
serves the app in this process, imports a network, exports it through the API, downloads the
file, and prints the size of the file and the framework libraries it imported. It reads its
storage from the inherited ``TZ_PS_CONDUCTOR_CONFIG``.

Run from backend/: python -m tests.support.export_api_child <network file>
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
from tz_ps_http.app import build_app

from tests.support.waits import wait_until

_FRAMEWORK_LIBRARIES = ("pypsa", "calliope")
_TERMINAL_STATUSES = ("succeeded", "failed")


def _wait_for_the_end(client: TestClient, location: str) -> dict[str, Any]:
    ended: dict[str, Any] = {}

    def has_ended() -> bool:
        ended.update(client.get(location).json())
        return ended["status"] in _TERMINAL_STATUSES

    wait_until(has_ended, f"{location} to end")
    return ended


def main(network_file: Path) -> None:
    with TestClient(build_app()) as client:
        client.post("/api/projects", json={"name": "acme"}).raise_for_status()
        uploaded = client.post(
            "/api/projects/acme/networks:import",
            params={"name": "iberia", "format": "pypsa-netcdf"},
            files={"file": (network_file.name, network_file.read_bytes(), "application/x-netcdf")},
        )
        imported = _wait_for_the_end(client, uploaded.headers["Location"])
        assert imported["status"] == "succeeded", imported
        exported = client.post(
            "/api/projects/acme/networks/iberia:export", params={"format": "pypsa-netcdf"}
        )
        ended = _wait_for_the_end(client, exported.headers["Location"])
        assert ended["status"] == "succeeded", ended
        downloaded = client.get(f"/api/exports/{ended['id']}/file")
        downloaded.raise_for_status()
    libraries = [name for name in _FRAMEWORK_LIBRARIES if name in sys.modules]
    print(json.dumps({"file_bytes": len(downloaded.content), "imported": libraries}))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
