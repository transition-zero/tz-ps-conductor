from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import (
    JSON_MEDIA_TYPE,
    add_components,
    create_network,
    create_project,
    network_url,
    patch_bytes,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client

SeriesByToken = dict[str, dict[str, dict[str, list[Any]]]]

_READ_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "zone_1"},
    {"component_type": "Generator", "name": "gas", "bus": "zone_1", "p_nom": 100.0},
    {"component_type": "Generator", "name": "wind", "bus": "zone_1", "p_nom": 50.0},
    {"component_type": "Load", "name": "demand", "bus": "zone_1"},
    {"component_type": "Load", "name": "spare", "bus": "zone_1"},
)


@dataclass
class SeriesReadContext:
    timesteps: list[str] = field(default_factory=list)
    written: SeriesByToken = field(default_factory=dict)


@pytest.fixture
def series_read_context() -> SeriesReadContext:
    return SeriesReadContext()


def _build_demand(count: int) -> list[Any]:
    values: list[Any] = [index + 0.5 for index in range(count)]
    values[1] = "Infinity"
    values[2] = "NaN"
    return values


def _build_series(count: int) -> SeriesByToken:
    return {
        "loads": {
            "p_set": {
                "demand": _build_demand(count),
                "spare": [2.0 * index for index in range(count)],
            }
        },
        "generators": {
            "p_max_pu": {
                "gas": [0.25] * count,
                "wind": [index / 3 for index in range(count)],
            },
            "p_min_pu": {"gas": [0.1] * count},
        },
    }


def _series_url(project: str = "acme", network: str = "baseline") -> str:
    return f"{network_url(project, network)}/series"


@given(parsers.parse('project "{project}" holds the read network over {count:d} timesteps'))
def _(
    lifecycle_context: LifecycleContext,
    series_read_context: SeriesReadContext,
    project: str,
    count: int,
) -> None:
    client = _client(lifecycle_context)
    series_read_context.timesteps = [f"t{index}" for index in range(count)]
    create_project(client, project)
    create_network(client, project, "baseline", timesteps=series_read_context.timesteps)
    add_components(client, _READ_COMPONENTS, project, "baseline")


@when("every series of the read network is written")
def _(lifecycle_context: LifecycleContext, series_read_context: SeriesReadContext) -> None:
    series_read_context.written = _build_series(len(series_read_context.timesteps))
    lifecycle_context.response = patch_bytes(
        _client(lifecycle_context),
        _series_url(),
        json.dumps(series_read_context.written).encode("utf-8"),
        JSON_MEDIA_TYPE,
    )


@then("the read holds every series as written")
def _(lifecycle_context: LifecycleContext, series_read_context: SeriesReadContext) -> None:
    assert _body(lifecycle_context)["series"] == series_read_context.written
