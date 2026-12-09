from __future__ import annotations

import json

from pytest_bdd import parsers, then, when

from tests.steps.api_client import (
    JSON_MEDIA_TYPE,
    add_components,
    create_network,
    network_url,
    patch_bytes,
)
from tests.steps.api_lifecycle import LifecycleContext, _client
from tests.steps.framework_description import (
    FrameworkReadContext,
    _as_form,
    _first_etag,
    _response,
    _send,
)
from tests.steps.series_reads import READ_COMPONENTS, SeriesReadContext

_ITEM_PATH = "loads/p_set/demand"

_URL_BY_READ = {
    "series": "series",
    "series index": "series:index",
    "series item": f"series/{_ITEM_PATH}",
}


def _build_url(read: str, query: str = "") -> str:
    url = f"{network_url('acme', 'baseline')}/{_URL_BY_READ[read]}"
    return f"{url}?{query}" if query else url


@when(parsers.parse("the {read} of the read network is read"))
def _(lifecycle_context: LifecycleContext, read: str) -> None:
    _send(lifecycle_context, _build_url(read))


@when("the ETag the series read was served is remembered")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    framework_read_context.first = _response(lifecycle_context)


@when(parsers.parse("the {read} of the read network is read with the {form} remembered ETag"))
def _(
    lifecycle_context: LifecycleContext,
    framework_read_context: FrameworkReadContext,
    read: str,
    form: str,
) -> None:
    etag = _as_form(_first_etag(framework_read_context), form)
    _send(lifecycle_context, _build_url(read), etag)


@when(
    parsers.parse('the series of the read network are read with "{query}" and the remembered ETag')
)
def _(
    lifecycle_context: LifecycleContext,
    framework_read_context: FrameworkReadContext,
    query: str,
) -> None:
    _send(lifecycle_context, _build_url("series", query), _first_etag(framework_read_context))


@when(
    parsers.parse("the {read} of the read network is read, offering the remembered ETag and a star")
)
def _(
    lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext, read: str
) -> None:
    offered = f"{_first_etag(framework_read_context)}, *"
    _send(lifecycle_context, _build_url(read), offered)


@when(parsers.parse("the {read} of the read network is read, offering a star"))
def _(lifecycle_context: LifecycleContext, read: str) -> None:
    _send(lifecycle_context, _build_url(read), "*")


@when('the p_set of load "demand" is changed')
def _(lifecycle_context: LifecycleContext, series_read_context: SeriesReadContext) -> None:
    count = len(series_read_context.timesteps)
    body = {"loads": {"p_set": {"demand": [float(index) + 0.5 for index in range(count)]}}}
    lifecycle_context.response = patch_bytes(
        _client(lifecycle_context),
        f"{network_url('acme', 'baseline')}/series",
        json.dumps(body).encode("utf-8"),
        JSON_MEDIA_TYPE,
    )


@when(parsers.parse("the read network is created again over {count:d} timesteps"))
def _(
    lifecycle_context: LifecycleContext, series_read_context: SeriesReadContext, count: int
) -> None:
    client = _client(lifecycle_context)
    series_read_context.timesteps = [f"t{index}" for index in range(count)]
    create_network(client, "acme", "baseline", timesteps=series_read_context.timesteps)
    add_components(client, READ_COMPONENTS, "acme", "baseline")


@then("the series read's ETag differs from the remembered ETag")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    assert _response(lifecycle_context).headers["ETag"] != _first_etag(framework_read_context)
