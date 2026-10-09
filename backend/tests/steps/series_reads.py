from __future__ import annotations

import contextlib
import json
import logging
import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import (
    JSON_MEDIA_TYPE,
    add_components,
    create_network,
    create_project,
    get,
    network_url,
    patch_bytes,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tz_ps_composer import series_read

SeriesByToken = dict[str, dict[str, dict[str, list[Any]]]]

_READ_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "zone_1"},
    {"component_type": "Generator", "name": "gas", "bus": "zone_1", "p_nom": 100.0},
    {"component_type": "Generator", "name": "wind", "bus": "zone_1", "p_nom": 50.0},
    {"component_type": "Load", "name": "demand", "bus": "zone_1"},
    {"component_type": "Load", "name": "spare", "bus": "zone_1"},
)

_KIND_TOKENS = {"load": "loads", "generator": "generators"}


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


@when("every series query fails")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(series_read, "_build_series_query", lambda: "SELECT * FROM no_such_table")


@when("the version the write answered is remembered")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.version_id = _body(lifecycle_context)["version_id"]


@when("the series of the read network are read")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), _series_url())


@when(parsers.parse('the series of the read network are read with "{query}"'))
def _(lifecycle_context: LifecycleContext, query: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"{_series_url()}?{query}")


@when("the series of the read network are read at the remembered version")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.version_id, "no version was remembered"
    url = f"{_series_url()}?version={lifecycle_context.version_id}"
    lifecycle_context.response = get(_client(lifecycle_context), url)


@when(parsers.parse('the series of network "{network}" of "{project}" are read'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), _series_url(project, network))


def _list_held(series: SeriesByToken) -> set[str]:
    return {
        f"{token}.{attribute}.{name}"
        for token, attributes in series.items()
        for attribute, components in attributes.items()
        for name in components
    }


@then("the read holds every series as written")
def _(lifecycle_context: LifecycleContext, series_read_context: SeriesReadContext) -> None:
    assert _body(lifecycle_context)["series"] == series_read_context.written


@then(parsers.re(r'the read holds exactly "(?P<held>[^"]*)"'))
def _(lifecycle_context: LifecycleContext, held: str) -> None:
    expected = {identity.strip() for identity in held.split(",") if identity.strip()}
    assert _list_held(_body(lifecycle_context)["series"]) == expected, _body(lifecycle_context)


@then("the read's timesteps are the network's own")
def _(lifecycle_context: LifecycleContext, series_read_context: SeriesReadContext) -> None:
    assert _body(lifecycle_context)["timesteps"] == series_read_context.timesteps


@then(parsers.parse('the read\'s timesteps are "{label}"'))
def _(lifecycle_context: LifecycleContext, label: str) -> None:
    assert _body(lifecycle_context)["timesteps"] == [label]


@then("the read's timesteps are empty")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["timesteps"] == []


@then("every series of the read is empty")
def _(lifecycle_context: LifecycleContext, series_read_context: SeriesReadContext) -> None:
    series = _body(lifecycle_context)["series"]
    assert _list_held(series) == _list_held(series_read_context.written), series
    assert all(
        values == []
        for attributes in series.values()
        for components in attributes.values()
        for values in components.values()
    ), series


def _find_values(context: LifecycleContext, kind: str, name: str, attribute: str) -> list[Any]:
    held: list[Any] = _body(context)["series"][_KIND_TOKENS[kind]][attribute][name]
    return held


@then(parsers.parse('the read gives {kind} "{name}" a {attribute} of "{sentinel}"'))
def _(
    lifecycle_context: LifecycleContext, kind: str, name: str, attribute: str, sentinel: str
) -> None:
    assert _find_values(lifecycle_context, kind, name, attribute) == [sentinel]


@then(parsers.parse('the read gives {kind} "{name}" a {attribute} of {value:g}'))
def _(
    lifecycle_context: LifecycleContext, kind: str, name: str, attribute: str, value: float
) -> None:
    assert _find_values(lifecycle_context, kind, name, attribute) == [value]


@then(parsers.parse('the read gives {kind} "{name}" a {attribute} of {first:g} then {second:g}'))
def _(
    lifecycle_context: LifecycleContext,
    kind: str,
    name: str,
    attribute: str,
    first: float,
    second: float,
) -> None:
    assert _find_values(lifecycle_context, kind, name, attribute) == [first, second]


def _assert_names_version(context: LifecycleContext, version_id: str) -> None:
    assert context.response is not None
    assert _body(context)["version_id"] == version_id, _body(context)
    assert context.response.headers["ETag"] == f'"{version_id}"'


@then("the read names the network's current version, in its body and its ETag")
def _(lifecycle_context: LifecycleContext) -> None:
    current = get(_client(lifecycle_context), network_url("acme", "baseline")).json()
    _assert_names_version(lifecycle_context, current["version_id"])


@then("the read names the remembered version, in its body and its ETag")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.version_id, "no version was remembered"
    _assert_names_version(lifecycle_context, lifecycle_context.version_id)


_FIXED_CORRELATION_ID = uuid.UUID("0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f")


class _SeriesReadBrokeError(Exception):
    pass


@when("every series after the first fails as it is read")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    rendered = series_read._iterate_series_json

    def _break_after_the_first(found: Any) -> Iterator[bytes]:
        chunks = rendered(found)
        yield next(chunks)
        raise _SeriesReadBrokeError("the stream broke")

    monkeypatch.setattr(series_read, "_iterate_series_json", _break_after_the_first)
    monkeypatch.setattr("tz_ps_http.correlation.uuid.uuid4", lambda: _FIXED_CORRELATION_ID)


@when("the series of the read network are read, and the stream breaks")
def _(lifecycle_context: LifecycleContext, caplog: pytest.LogCaptureFixture) -> None:
    # The app's logging config stops the package loggers propagating to caplog's root
    # handler, so the handler goes on the package logger itself.
    http_logger = logging.getLogger("tz_ps_http")
    http_logger.addHandler(caplog.handler)
    try:
        # Whether the client re-raises a failure inside a streamed body is the test
        # client's choice, not the app's; the log is what this asserts.
        with contextlib.suppress(_SeriesReadBrokeError):
            get(_client(lifecycle_context), _series_url())
    finally:
        http_logger.removeHandler(caplog.handler)


@then("the log names the broken read with the request's correlation id")
def _(caplog: pytest.LogCaptureFixture) -> None:
    named = [
        record
        for record in caplog.records
        if record.name.startswith("tz_ps_http")
        and f"urn:uuid:{_FIXED_CORRELATION_ID}" in record.getMessage()
        and record.exc_info is not None
    ]
    assert named, [record.getMessage() for record in caplog.records]
