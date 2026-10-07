from __future__ import annotations

from pytest_bdd import parsers, then, when

from tests.steps.api_client import get, network_url
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.series_reads import SeriesReadContext


def _index_url(project: str = "acme", network: str = "baseline") -> str:
    return f"{network_url(project, network)}/series:index"


@when("the series index of the read network is read")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), _index_url())


@when(parsers.parse('the series index of the read network is read with "{query}"'))
def _(lifecycle_context: LifecycleContext, query: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"{_index_url()}?{query}")


@when("the series index of the read network is read at the remembered version")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.version_id, "no version was remembered"
    url = f"{_index_url()}?version={lifecycle_context.version_id}"
    lifecycle_context.response = get(_client(lifecycle_context), url)


@when(parsers.parse('the series index of network "{network}" of "{project}" is read'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), _index_url(project, network))


@then("the index gives every written series its length")
def _(lifecycle_context: LifecycleContext, series_read_context: SeriesReadContext) -> None:
    expected = {
        token: {
            attribute: {name: len(values) for name, values in components.items()}
            for attribute, components in attributes.items()
        }
        for token, attributes in series_read_context.written.items()
    }
    assert _body(lifecycle_context)["series"] == expected, _body(lifecycle_context)
