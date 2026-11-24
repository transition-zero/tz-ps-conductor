from __future__ import annotations

from httpx2 import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_client import components_url
from tests.steps.api_lifecycle import LifecycleContext, _client
from tests.steps.framework_description import _response
from tests.steps.series_reads import _series_url

_ACCEPTS_GZIP = {"Accept-Encoding": "gzip"}


def _send_accepting_gzip(context: LifecycleContext, url: str) -> None:
    response: Response = _client(context).get(url, headers=_ACCEPTS_GZIP)
    context.response = response


@when(
    parsers.parse(
        'the "{segment}" of "{project}"/"{network}" are listed by a client that accepts gzip'
    )
)
def _(lifecycle_context: LifecycleContext, segment: str, project: str, network: str) -> None:
    _send_accepting_gzip(lifecycle_context, components_url(segment, project, network))


@when("the series of the read network are read by a client that accepts gzip")
def _(lifecycle_context: LifecycleContext) -> None:
    _send_accepting_gzip(lifecycle_context, _series_url())


@then("the response is gzip-encoded")
def _(lifecycle_context: LifecycleContext) -> None:
    headers = _response(lifecycle_context).headers
    assert headers.get("Content-Encoding") == "gzip", headers


@then("the response varies by Accept-Encoding")
def _(lifecycle_context: LifecycleContext) -> None:
    headers = _response(lifecycle_context).headers
    assert "Accept-Encoding" in headers.get("Vary", ""), headers
