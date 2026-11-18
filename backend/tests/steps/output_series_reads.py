from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

import pytest
from httpx import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_client import get, network_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client

_READ_PATTERN = r'the output (?P<read>series|index|series item "[^"]+"|CSV of \w+ "[^"]+" \w+)'

_OUTPUT_READS = {
    "series": "series",
    "index": "series:index",
}


@dataclass
class OutputSeriesContext:
    results: dict[str, Any] = field(default_factory=dict)
    pages: list[Response] = field(default_factory=list)
    earlier: Response | None = None


@pytest.fixture
def output_series_context() -> OutputSeriesContext:
    return OutputSeriesContext()


def _results_url(network: str = "baseline") -> str:
    return f"{network_url('acme', network)}/results"


def _current_version(context: LifecycleContext) -> str:
    version_id: str = get(_client(context), network_url("acme", "baseline")).json()["version_id"]
    return version_id


def _request_csv(
    context: LifecycleContext,
    component_type: str,
    component: str,
    attribute: str,
    *,
    version: str | None = None,
    network: str = "baseline",
) -> Response:
    body = {
        "type": component_type,
        "attribute": attribute,
        "components": [component],
        "version": version or _current_version(context),
    }
    return post(_client(context), f"{_results_url(network)}/series:csv", body)


def _request(
    context: LifecycleContext,
    read: str,
    *,
    query: str = "",
    network: str = "baseline",
    if_none_match: str | None = None,
) -> Response:
    """``read`` is how a scenario names the read: ``series``, ``index``, ``series item
    "<type>/<attribute>/<component>"`` or ``CSV of <type> "<component>" <attribute>``."""
    version = dict(
        pair.split("=", 1) for pair in query.split("&") if pair.startswith("version=")
    ).get("version")
    if read.startswith("CSV of "):
        component_type, component, attribute = read.removeprefix("CSV of ").split(" ")
        return _request_csv(
            context,
            component_type,
            component.strip('"'),
            attribute,
            version=version,
            network=network,
        )
    if read.startswith("series item "):
        path = read.removeprefix("series item ").strip('"')
        url = f"{_results_url(network)}/series/{path}"
    else:
        url = f"{_results_url(network)}/{_OUTPUT_READS[read]}"
    headers = {} if if_none_match is None else {"If-None-Match": if_none_match}
    response: Response = _client(context).get(f"{url}?{query}" if query else url, headers=headers)
    return response


@when("the network's results are read and remembered")
def _(lifecycle_context: LifecycleContext, output_series_context: OutputSeriesContext) -> None:
    response = get(_client(lifecycle_context), _results_url())
    assert response.status_code == 200, response.text
    output_series_context.results = response.json()


@when("the output series are read one timestep at a time")
def _(lifecycle_context: LifecycleContext, output_series_context: OutputSeriesContext) -> None:
    count = len(output_series_context.results["snapshots"])
    output_series_context.pages = [
        get(_client(lifecycle_context), f"{_results_url()}/series?offset={offset}&limit=1")
        for offset in range(count)
    ]


@when(parsers.parse('the output series are read with "{query}"'))
def _(lifecycle_context: LifecycleContext, query: str) -> None:
    lifecycle_context.response = _request(lifecycle_context, "series", query=query)


@when("the output index is read")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = _request(lifecycle_context, "index")


@when(parsers.parse('the output series item "{path}" is read'))
def _(lifecycle_context: LifecycleContext, path: str) -> None:
    lifecycle_context.response = _request(lifecycle_context, f'series item "{path}"')


@when(
    parsers.parse(
        'the output CSV of {component_type} "{component}" {attribute} is downloaded at the '
        "current version"
    )
)
def _(
    lifecycle_context: LifecycleContext, component_type: str, component: str, attribute: str
) -> None:
    lifecycle_context.response = _request_csv(
        lifecycle_context, component_type, component, attribute
    )


@when(parsers.re(_READ_PATTERN + r" is requested at the remembered version"))
def _(lifecycle_context: LifecycleContext, read: str) -> None:
    assert lifecycle_context.version_id, "no version was remembered"
    lifecycle_context.response = _request(
        lifecycle_context, read, query=f"version={lifecycle_context.version_id}"
    )


@when(
    parsers.re(_READ_PATTERN + r" is requested at the remembered version, naming the earlier ETag")
)
def _(
    lifecycle_context: LifecycleContext, output_series_context: OutputSeriesContext, read: str
) -> None:
    assert output_series_context.earlier is not None, "no earlier read was kept"
    lifecycle_context.response = _request(
        lifecycle_context,
        read,
        query=f"version={lifecycle_context.version_id}",
        if_none_match=output_series_context.earlier.headers["ETag"],
    )


@when("the response is kept as the earlier output read")
def _(lifecycle_context: LifecycleContext, output_series_context: OutputSeriesContext) -> None:
    assert lifecycle_context.response is not None, "no request has been sent"
    assert lifecycle_context.response.status_code == 200, lifecycle_context.response.text
    output_series_context.earlier = lifecycle_context.response


@when(parsers.re(_READ_PATTERN + r' is requested at version "(?P<version>[^"]+)"'))
def _(lifecycle_context: LifecycleContext, read: str, version: str) -> None:
    lifecycle_context.response = _request(lifecycle_context, read, query=f"version={version}")


@when(parsers.re(_READ_PATTERN + r' is requested with "(?P<query>[^"]*)"'))
def _(lifecycle_context: LifecycleContext, read: str, query: str) -> None:
    lifecycle_context.response = _request(lifecycle_context, read, query=query)


@when(parsers.re(_READ_PATTERN + r' of network "(?P<network>[^"]+)" is requested'))
def _(lifecycle_context: LifecycleContext, read: str, network: str) -> None:
    lifecycle_context.response = _request(lifecycle_context, read, network=network)


@when(parsers.re(_READ_PATTERN + r" is requested"))
def _(lifecycle_context: LifecycleContext, read: str) -> None:
    lifecycle_context.response = _request(lifecycle_context, read)


def _list_result_series(results: dict[str, Any]) -> dict[str, list[Any]]:
    """Each output that holds a value per snapshot, keyed ``type.attribute.component``. A
    constant is one number, which no series read holds."""
    return {
        f"{token}.{attribute}.{component}": values
        for token, attributes in results["outputs"].items()
        for attribute, components in attributes.items()
        for component, values in components.items()
        if isinstance(values, list)
    }


def _flatten(series: dict[str, Any]) -> dict[str, Any]:
    return {
        f"{token}.{attribute}.{component}": held
        for token, attributes in series.items()
        for attribute, components in attributes.items()
        for component, held in components.items()
    }


def _read_text(context: LifecycleContext) -> str:
    assert context.response is not None, "no request has been sent"
    return context.response.content.decode("utf-8")


@then(parsers.parse('the answer is a CSV attachment named "{file_name}"'))
def _(lifecycle_context: LifecycleContext, file_name: str) -> None:
    response = lifecycle_context.response
    assert response is not None, "no request has been sent"
    assert response.headers["content-type"].split(";")[0] == "text/csv"
    assert response.headers["content-disposition"] == f'attachment; filename="{file_name}"'


@then(parsers.parse('the file\'s header is "{header}"'))
def _(lifecycle_context: LifecycleContext, header: str) -> None:
    assert _read_text(lifecycle_context).split("\r\n")[0] == header


@then(parsers.parse('the file\'s rows are "{rows}"'))
def _(lifecycle_context: LifecycleContext, rows: str) -> None:
    assert _read_text(lifecycle_context).split("\r\n")[1:] == rows.split(", ")


@then("every page answers 200 and names the network's current version, in its body and its ETag")
def _(lifecycle_context: LifecycleContext, output_series_context: OutputSeriesContext) -> None:
    current = _current_version(lifecycle_context)
    assert output_series_context.pages, "no page was read"
    for page in output_series_context.pages:
        assert page.status_code == 200, page.text
        assert page.json()["version_id"] == current
        assert page.headers["ETag"] == f'"{current}"'


@then("the pages joined hold exactly the series the results hold")
def _(output_series_context: OutputSeriesContext) -> None:
    joined: dict[str, list[Any]] = {}
    for page in output_series_context.pages:
        for identity, values in _flatten(page.json()["series"]).items():
            joined.setdefault(identity, []).extend(values)
    expected = _list_result_series(output_series_context.results)
    assert expected, "the results hold no series, so this test proves nothing"
    assert joined == expected


@then(
    parsers.parse(
        "the output index lists exactly the series the results hold, each {length:d} long"
    )
)
def _(
    lifecycle_context: LifecycleContext, output_series_context: OutputSeriesContext, length: int
) -> None:
    listed = _flatten(_body(lifecycle_context)["series"])
    expected = _list_result_series(output_series_context.results)
    assert listed == dict.fromkeys(expected, length)


@then(parsers.parse('the output read\'s timesteps are "{labels}"'))
def _(lifecycle_context: LifecycleContext, labels: str) -> None:
    assert _body(lifecycle_context)["timesteps"] == labels.split(", ")


@then(
    parsers.parse('the output read gives {component_type} "{component}" a {attribute} of {values}')
)
def _(
    lifecycle_context: LifecycleContext,
    component_type: str,
    component: str,
    attribute: str,
    values: str,
) -> None:
    series = _body(lifecycle_context)["series"]
    assert series[component_type][attribute][component] == json.loads(values), series


@then(parsers.parse("the output item holds {values}"))
def _(lifecycle_context: LifecycleContext, values: str) -> None:
    assert _body(lifecycle_context)["values"] == json.loads(values)


@then("the ETag names the remembered version")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None, "no request has been sent"
    assert lifecycle_context.response.headers["ETag"] == f'"{lifecycle_context.version_id}"'


@then("the response is cacheable for good")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None, "no request has been sent"
    assert (
        lifecycle_context.response.headers["Cache-Control"]
        == "private, max-age=31536000, immutable"
    )


@then("the earlier output read was cacheable for good only if its version id was not given again")
def _(lifecycle_context: LifecycleContext, output_series_context: OutputSeriesContext) -> None:
    earlier = output_series_context.earlier
    assert earlier is not None, "no earlier read was kept"
    if _current_version(lifecycle_context) != lifecycle_context.version_id:
        assert earlier.headers.get("Cache-Control") == "private, max-age=31536000, immutable"
        return
    assert "Cache-Control" not in earlier.headers
    assert lifecycle_context.response is not None, "no request has been sent"
    assert lifecycle_context.response.status_code == 200, lifecycle_context.response.text


@then("the response sets no cache policy")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None, "no request has been sent"
    assert "Cache-Control" not in lifecycle_context.response.headers
