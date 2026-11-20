from __future__ import annotations

import json
import unicodedata
from collections.abc import Iterator
from contextlib import ExitStack
from dataclasses import dataclass
from typing import Any

import duckdb
import pytest
from fastapi.testclient import TestClient
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentSelection,
    NetworkRecord,
    Referrer,
    VersionId,
)

from tests.support.api_client import (
    JSON_MEDIA_TYPE,
    add_components,
    build_client_on,
    create_network,
    create_project,
    get,
    network_url,
    patch_bytes,
)
from tz_ps_conductor import Network, Project

# 600 timesteps is past the 512 values a stored version keeps in its document, so the
# series here are held apart from it.
_TIMESTEP_COUNT = 600

_READS = [
    "components/generators?limit=1&offset=1",
    "components/generators?name_prefix=W",
    "components/generators",
    "components/links?name_prefix=ccgt",
    "components:referrers?type=buses&name=zone_1",
]


@dataclass(frozen=True)
class _FullLoad:
    """Answers each call a component read makes of a no-series network from a whole
    ``Network``, so a read answered this way is the read as it stood before the no-series
    read. A selection is filtered and cut here, as the route did before the warehouse
    paged."""

    record: NetworkRecord
    network: Network
    selection: ComponentSelection | None

    @property
    def name(self) -> str:
        return self.network.name

    @property
    def components(self) -> tuple[ComponentModel, ...]:
        if self.selection is None:
            return self.network.components
        end = None if self.selection.limit is None else self.selection.offset + self.selection.limit
        return tuple(self._list_matches()[self.selection.offset : end])

    @property
    def bodies(self) -> tuple[dict[str, Any], ...]:
        return tuple(component.serialize_write_body() for component in self.components)

    @property
    def component_total(self) -> int | None:
        return None if self.selection is None else len(self._list_matches())

    def _list_matches(self) -> list[ComponentModel]:
        assert self.selection is not None
        prefix = _normalise_name(self.selection.name_prefix)
        return [
            component
            for component in self.network.list_components(self.selection.component_type)
            if _normalise_name(component.name).startswith(prefix)
        ]

    def list_components(self, component_type: str) -> list[ComponentModel]:
        return self.network.list_components(component_type)

    def list_referrers(self, component_type: str, name: str) -> list[Referrer]:
        return self.network.list_referrers(component_type, name)

    def list_dependents(self, component_type: str, name: str) -> list[ComponentKey]:
        return self.network.list_dependents(component_type, name)


def _normalise_name(name: str) -> str:
    return unicodedata.normalize("NFKC", name).casefold()


def _build_full_load(
    project: Project,
    name: str,
    *,
    version_id: VersionId | None = None,
    components: ComponentSelection | None = None,
) -> _FullLoad:
    return _FullLoad(
        project.get_network_record(name, version_id=version_id),
        project.get_network(name, version_id=version_id),
        components,
    )


def _refuse(*args: object, **kwargs: object) -> Any:
    raise AssertionError("this read must read no series' values")


@pytest.fixture(params=["versioned", "unversioned"])
def backend_client(
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend[request.param])
        _write_network(client)
        yield client


def _write_network(client: TestClient) -> None:
    """A long series on generators "gas" and "wind" and load "demand"."""
    create_project(client)
    create_network(client, timesteps=[f"t{index}" for index in range(_TIMESTEP_COUNT)])
    bodies = (
        {"component_type": "Bus", "name": "zone_1"},
        {"component_type": "Bus", "name": "zone_2", "v_nom": 110.0},
        {
            "component_type": "Generator",
            "name": "gas",
            "bus": "zone_1",
            "p_nom": 100.0,
            "marginal_cost": 50.0,
        },
        {"component_type": "Generator", "name": "wind", "bus": "zone_1", "p_nom_extendable": True},
        {"component_type": "Load", "name": "demand", "bus": "zone_2"},
        {
            "component_type": "Link",
            "name": "ccgt",
            "bus0": "zone_1",
            "bus1": "zone_2",
            "p_nom": 200.0,
            "efficiency": {"0.0": 0.0, "0.5": 0.5, "1.0": 0.6},
        },
    )
    for response in add_components(client, bodies):
        assert response.status_code == 201, response.text
    series = {
        "generators": {
            "p_max_pu": {"gas": [0.5] * _TIMESTEP_COUNT, "wind": [0.25] * _TIMESTEP_COUNT}
        },
        "loads": {"p_set": {"demand": [80.0] * _TIMESTEP_COUNT}},
    }
    response = patch_bytes(
        client, f"{network_url()}/series", json.dumps(series).encode("utf-8"), JSON_MEDIA_TYPE
    )
    assert response.status_code == 200, response.text


@pytest.mark.parametrize(
    "read", ["components/generators", "components:referrers?type=buses&name=zone_1"]
)
def test_a_component_read_reads_no_series_values_on_each_warehouse_kind(
    backend_client: TestClient, monkeypatch: pytest.MonkeyPatch, read: str
) -> None:
    # Arrange
    monkeypatch.setattr(duckdb, "connect", _refuse)
    monkeypatch.setattr(StoredSeries, "read", _refuse)
    monkeypatch.setattr(_git, "extract_series", _refuse)

    # Act
    response = get(backend_client, f"{network_url()}/{read}")

    # Assert
    assert response.status_code == 200, response.text


@pytest.mark.parametrize("read", _READS)
def test_a_component_read_answers_the_bytes_a_full_load_answers(
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    read: str,
) -> None:
    with ExitStack() as stack:
        # Arrange
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        _write_network(client)
        first = get(client, f"{network_url()}/{read}")
        monkeypatch.setattr(Project, "get_network_no_series", _build_full_load)

        # Act
        second = get(client, f"{network_url()}/{read}")

    # Assert
    assert second.status_code == 200, second.text
    assert first.content == second.content
