from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from tz_ps_datawarehouse import NetworkWarehouse, Warehouse
from tz_ps_http.routes import get_warehouse_dependency

from tests.support.api_client import (
    NETWORK,
    PROJECT,
    build_client,
    build_client_on,
    create_network,
    create_project,
    get,
    network_url,
)
from tz_ps_composer import Project
from tz_ps_composer.dependencies import get_series_staging_space, get_warehouse

_BATCH_URL = f"{network_url()}/components:batch"
_BOUNDARY = "component-batch-route-boundary"
_DISPATCH: list[dict[str, Any]] = [
    {"op": "create", "type": "buses", "name": "zone_1"},
    {
        "op": "create",
        "type": "generators",
        "name": "gas",
        "body": {"bus": "zone_1", "p_nom": 100.0, "marginal_cost": 50.0},
    },
    {"op": "create", "type": "loads", "name": "demand", "body": {"bus": "zone_1", "p_set": 30.0}},
]


class _CountingNetworks:
    def __init__(self, networks: NetworkWarehouse) -> None:
        self._networks = networks
        self.writes = 0

    def __getattr__(self, name: str) -> Any:
        return getattr(self._networks, name)

    def update(self, *args: Any, **kwargs: Any) -> Any:
        self.writes += 1
        return self._networks.update(*args, **kwargs)

    def write_series(self, *args: Any, **kwargs: Any) -> Any:
        self.writes += 1
        return self._networks.write_series(*args, **kwargs)


class _NetworksMovedOnBeforeASeriesWrite:
    """Another writer deletes generator "gas" just before each series write."""

    def __init__(self, networks: NetworkWarehouse) -> None:
        self._networks = networks
        self.written: list[str] = []

    def __getattr__(self, name: str) -> Any:
        return getattr(self._networks, name)

    def write_series(self, *args: Any, **kwargs: Any) -> Any:
        holder = Project.build_factory(get_warehouse(), get_series_staging_space()).get(PROJECT)
        held = holder.get_network(NETWORK)
        held.remove_component("Generator", "gas")
        self.written.append(holder.save_network(held, title="another writer").version_id)
        return self._networks.write_series(*args, **kwargs)


def _send(client: TestClient, body: object, if_match: str | None = None) -> Response:
    headers = {} if if_match is None else {"If-Match": f'"{if_match}"'}
    response: Response = client.post(_BATCH_URL, json=body, headers=headers)
    return response


def _send_with_series(
    client: TestClient, batch: object, series: object, if_match: str | None = None
) -> Response:
    form = b""
    for name, content in (("batch", batch), ("series", series)):
        form += (
            (
                f"--{_BOUNDARY}\r\n"
                f'Content-Disposition: form-data; name="{name}"\r\n'
                "Content-Type: application/json\r\n\r\n"
            ).encode()
            + json.dumps(content).encode()
            + b"\r\n"
        )
    form += f"--{_BOUNDARY}--\r\n".encode()
    headers = {"Content-Type": f"multipart/form-data; boundary={_BOUNDARY}"}
    if if_match is not None:
        headers["If-Match"] = f'"{if_match}"'
    response: Response = client.post(_BATCH_URL, content=form, headers=headers)
    return response


def _create_network(client: TestClient, timesteps: tuple[str, ...] = ()) -> None:
    create_project(client)
    created = create_network(client, timesteps=timesteps)
    assert created.status_code == 201, created.text


def _read_version_id(client: TestClient) -> str:
    response = get(client, network_url())
    assert response.status_code == 200, response.text
    version_id: str = response.json()["version_id"]
    return version_id


def _count_versions(client: TestClient) -> int:
    response = get(client, f"{network_url()}/versions")
    assert response.status_code == 200, response.text
    return len(response.json()["items"])


def _wrap_networks(client: TestClient, networks: object) -> None:
    warehouse = get_warehouse()
    wrapped = Warehouse(networks=cast(NetworkWarehouse, networks), projects=warehouse.projects)
    app: Any = client.app
    app.dependency_overrides[get_warehouse_dependency] = lambda: wrapped


def _save_below_http(change: Any) -> None:
    """As an import would write it: every save over HTTP refuses what it writes."""
    holder = Project.build_factory(get_warehouse(), get_series_staging_space()).get(PROJECT)
    held = holder.get_network(NETWORK)
    change(held)
    holder.save_network(held, title="import")


@pytest.fixture
def stack() -> Iterator[ExitStack]:
    with ExitStack() as opened:
        yield opened


@pytest.mark.parametrize(("backend", "versions"), [("versioned", 2), ("unversioned", 1)])
def test_a_batch_takes_one_network_write(
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    stack: ExitStack,
    backend: str,
    versions: int,
) -> None:
    # Arrange
    client = build_client_on(stack, monkeypatch, storage_by_backend[backend])
    _create_network(client)
    counting = _CountingNetworks(get_warehouse().networks)
    _wrap_networks(client, counting)

    # Act
    response = _send(
        client,
        {
            "operations": [
                {"op": "create", "type": "buses", "name": "b"},
                {
                    "op": "create",
                    "type": "generators",
                    "name": "g",
                    "body": {"bus": "b", "p_nom": 100.0},
                },
            ]
        },
    )

    # Assert
    assert response.status_code == 200, response.text
    assert counting.writes == 1
    assert _count_versions(client) == versions


@pytest.mark.parametrize("backend", ["versioned", "unversioned"])
def test_a_form_with_series_takes_one_network_write(
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    stack: ExitStack,
    backend: str,
) -> None:
    # Arrange
    client = build_client_on(stack, monkeypatch, storage_by_backend[backend])
    _create_network(client, ("t0", "t1"))
    assert _send(client, {"operations": _DISPATCH}).status_code == 200
    counting = _CountingNetworks(get_warehouse().networks)
    _wrap_networks(client, counting)
    versions = _count_versions(client)

    # Act
    response = _send_with_series(
        client,
        {
            "operations": [
                {"op": "create", "type": "generators", "name": "solar", "body": {"bus": "zone_1"}}
            ]
        },
        {"generators": {"p_max_pu": {"solar": [0.25, 0.75]}}},
    )

    # Assert
    assert response.status_code == 200, response.text
    assert counting.writes == 1
    assert _count_versions(client) == (versions + 1 if backend == "versioned" else versions)


def test_a_value_problem_of_a_component_the_batch_did_not_write_keeps_its_own_location(
    stack: ExitStack,
) -> None:
    # Arrange
    client = build_client(stack)
    _create_network(client)

    def add_unsolvable_curve(held: Any) -> None:
        held.add_component("Bus", "b").add_component("Generator", "g", bus="b", p_nom=100)
        held.get_component_handle("Generator", "g").set_curve(marginal_cost={0.0: 0.0, 0.5: 50.0})

    _save_below_http(add_unsolvable_curve)

    # Act
    response = _send(client, {"operations": [{"op": "create", "type": "buses", "name": "north"}]})

    # Assert
    assert response.status_code == 422, response.text
    problem = response.json()
    assert problem["type"] == "/problems/invalid-network-values"
    assert "Generator.g.marginal_cost" in [error["location"] for error in problem["errors"]]


def test_a_batch_fixes_a_network_whose_generator_names_a_missing_bus(stack: ExitStack) -> None:
    # Arrange
    client = build_client(stack)
    _create_network(client)
    _save_below_http(lambda held: held.add_component("Generator", "g", bus="gone"))
    refused = _send(client, {"operations": [{"op": "create", "type": "buses", "name": "north"}]})

    # Act
    response = _send(
        client,
        {
            "operations": [
                {"op": "create", "type": "buses", "name": "north"},
                {"op": "update", "type": "generators", "name": "g", "body": {"bus": "north"}},
            ]
        },
    )

    # Assert
    assert refused.status_code == 422, refused.text
    assert [error["location"] for error in refused.json()["errors"]] == ["Generator.g.bus"]
    assert response.status_code == 200, response.text
    assert response.json()["warnings"] == []


def test_the_server_log_names_each_problem_of_a_refused_batch(
    stack: ExitStack, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    client = build_client(stack)
    _create_network(client)
    # configure_logging stops its packages' records reaching the root logger, where caplog
    # listens, so the handler goes on the logger that writes the line.
    logger = logging.getLogger("tz_ps_http.app")
    level = logger.level
    logger.addHandler(caplog.handler)
    logger.setLevel(logging.INFO)
    stack.callback(logger.setLevel, level)
    stack.callback(logger.removeHandler, caplog.handler)

    # Act
    response = _send(
        client,
        {
            "operations": [
                {"op": "create", "type": "generators", "name": "wind", "body": {"bus": "ghost"}},
                {"op": "create", "type": "generators", "name": "solar", "body": {"bus": "shadow"}},
            ]
        },
    )

    # Assert
    assert response.status_code == 422, response.text
    messages = [record.getMessage() for record in caplog.records]
    assert any("ghost" in message for message in messages), messages
    assert any("shadow" in message for message in messages), messages


@pytest.mark.parametrize("backend", ["versioned", "unversioned"])
def test_a_components_change_the_network_no_longer_fits_answers_409_version_conflict(
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    stack: ExitStack,
    backend: str,
) -> None:
    # Arrange
    client = build_client_on(stack, monkeypatch, storage_by_backend[backend])
    _create_network(client, ("t0", "t1"))
    assert _send(client, {"operations": _DISPATCH}).status_code == 200
    _wrap_networks(client, _NetworksMovedOnBeforeASeriesWrite(get_warehouse().networks))

    # Act
    response = _send_with_series(
        client,
        {"operations": [{"op": "delete", "type": "generators", "name": "gas"}]},
        {"loads": {"p_set": {"demand": [10.0, 5.0]}}},
    )

    # Assert
    assert response.status_code == 409, response.text
    assert response.json()["type"] == "/problems/version-conflict"


@pytest.mark.parametrize(
    ("batch", "series"),
    [
        (
            {"operations": [{"op": "delete", "type": "generators", "name": "gas"}]},
            {"loads": {"p_set": {"demand": [10.0, 5.0]}}},
        ),
        (
            {"operations": [{"op": "create", "type": "buses", "name": "b"}]},
            {"generators": {"p_max_pu": {"gas": [0.5, 0.5]}}},
        ),
    ],
    ids=["a components change refused", "a series refused"],
)
def test_a_form_under_an_if_match_that_loses_to_another_writer_answers_412(
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    stack: ExitStack,
    batch: dict[str, Any],
    series: dict[str, Any],
) -> None:
    # Arrange
    client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
    _create_network(client, ("t0", "t1"))
    assert _send(client, {"operations": _DISPATCH}).status_code == 200
    read = _read_version_id(client)
    racing = _NetworksMovedOnBeforeASeriesWrite(get_warehouse().networks)
    _wrap_networks(client, racing)

    # Act
    response = _send_with_series(client, batch, series, if_match=read)

    # Assert
    assert response.status_code == 412, response.text
    assert response.json()["type"] == "/problems/precondition-failed"
    assert [_read_version_id(client)] == racing.written
