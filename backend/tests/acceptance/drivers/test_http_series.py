from typing import Any

import httpx

from tests.acceptance.drivers.http.series import HttpSeriesDriver
from tests.acceptance.drivers.interfaces import SeriesChangeRefusal, SeriesNarrowing

_CHANGED = "/projects/acme/networks/changed"
_READ = "/projects/acme/networks/read"
_DEMAND = ("Load", "demand", "p_set")
_TOKENS = {
    "PyPSA": [
        {"component_type": "Bus", "url_token": "buses"},
        {"component_type": "Load", "url_token": "loads"},
    ],
    "Calliope": [{"component_type": "Node", "url_token": "nodes"}],
}


class _Server:
    """Holds two networks of different frameworks, and answers a change to the first."""

    def __init__(self, change: httpx.Response) -> None:
        self.versions = {_CHANGED: "changed-1", _READ: "read-1"}
        self.frameworks = {_CHANGED: "PyPSA", _READ: "Calliope"}
        self._change = change

    def send(self, method: str, path: str, **arguments: Any) -> httpx.Response:
        request = httpx.Request(method, f"http://127.0.0.1:1/api{path}")
        if path.startswith("/frameworks/"):
            framework = path.split("/")[2]
            return httpx.Response(200, json={"items": _TOKENS[framework]}, request=request)
        if method == "PATCH":
            if self._change.status_code == httpx.codes.OK:
                self.versions[_CHANGED] = "changed-2"
            self._change.request = request
            return self._change
        if path in self.versions:
            body = {"framework": self.frameworks[path], "version_id": self.versions[path]}
            return httpx.Response(200, json=body, request=request)
        return httpx.Response(200, json={"timesteps": [], "series": {}}, request=request)


def _build_driver(server: _Server) -> HttpSeriesDriver:
    driver = HttpSeriesDriver("http://127.0.0.1:1/")
    driver._send = server.send  # type: ignore[method-assign]
    return driver


def test_a_change_is_confirmed_on_its_network_after_a_read_of_another() -> None:
    # Arrange
    written = {
        "created": True,
        "parent_version_id": "changed-1",
        "version_id": "changed-2",
        "changed": [{"type": "loads", "component": "demand", "attribute": "p_set"}],
        "unchanged": [],
    }
    driver = _build_driver(_Server(httpx.Response(200, json=written)))
    driver.sets("acme", "changed", {_DEMAND: [30.0, 20.0]})

    # Act
    driver.read("acme", "read", SeriesNarrowing(), None, None)

    # Assert
    driver.confirm_new_version()
    driver.confirm_changed([_DEMAND], [])


def test_a_refused_change_is_confirmed_on_its_network_after_a_read_of_another() -> None:
    # Arrange
    problem = {
        "type": "/problems/invalid-uploaded-series",
        "errors": [
            {
                "location": "Load.ghost.p_set",
                "message": "'ghost' is not a component of this network",
            }
        ],
    }
    driver = _build_driver(_Server(httpx.Response(422, json=problem)))
    driver.sets("acme", "changed", {("Load", "ghost", "p_set"): [30.0, 20.0]})

    # Act
    driver.read("acme", "read", SeriesNarrowing(), None, None)

    # Assert
    driver.confirm_change_refused(
        ("Load", "ghost", "p_set"), SeriesChangeRefusal("not a component")
    )
