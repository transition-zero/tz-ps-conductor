from __future__ import annotations

from dataclasses import dataclass

import pytest
from httpx import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_lifecycle import LifecycleContext


@dataclass
class FrameworkReadContext:
    first: Response | None = None


@pytest.fixture
def framework_read_context() -> FrameworkReadContext:
    return FrameworkReadContext()


def _send(context: LifecycleContext, url: str, if_none_match: str | None = None) -> Response:
    assert context.client is not None, "no API has been started"
    headers = {} if if_none_match is None else {"If-None-Match": if_none_match}
    response: Response = context.client.get(url, headers=headers)
    context.response = response
    return response


def _response(context: LifecycleContext) -> Response:
    assert context.response is not None, "no request has been sent"
    return context.response


def _first_etag(context: FrameworkReadContext) -> str:
    assert context.first is not None, "nothing was read first"
    return context.first.headers["ETag"]


def _as_form(etag: str, form: str) -> str:
    return {"strong": etag, "weak": f"W/{etag}"}[form]


@when(parsers.parse('framework "{segment}" is read'))
def _(
    lifecycle_context: LifecycleContext,
    framework_read_context: FrameworkReadContext,
    segment: str,
) -> None:
    framework_read_context.first = _send(lifecycle_context, f"/api/frameworks/{segment}")


@then(parsers.parse('the listing holds framework "{name}" at version "{version}"'))
def _(lifecycle_context: LifecycleContext, name: str, version: str) -> None:
    items = _response(lifecycle_context).json()["items"]
    matching = [item for item in items if item["name"] == name]
    assert len(matching) == 1, items
    assert (matching[0]["name"], matching[0]["version"]) == (name, version), matching[0]


@then("the response must be revalidated before it is reused")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _response(lifecycle_context).headers["Cache-Control"] == "no-cache"


@then("the response carries no body")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _response(lifecycle_context).content == b""


@then("the ETag is the one the first read was served")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    assert _response(lifecycle_context).headers["ETag"] == _first_etag(framework_read_context)
