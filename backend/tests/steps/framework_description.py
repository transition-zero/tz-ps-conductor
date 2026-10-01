from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

import pytest
from httpx import Response
from pytest_bdd import parsers, then, when
from tz_ps_models import Framework

from tests.steps.api_lifecycle import LifecycleContext

FRAMEWORKS_URL = "/api/frameworks"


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


@when("the frameworks are listed")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    framework_read_context.first = _send(lifecycle_context, FRAMEWORKS_URL)


@when(parsers.parse("the frameworks are listed again with the {form} ETag they were served"))
def _(
    lifecycle_context: LifecycleContext,
    framework_read_context: FrameworkReadContext,
    form: str,
) -> None:
    etag = _as_form(_first_etag(framework_read_context), form)
    _send(lifecycle_context, FRAMEWORKS_URL, etag)


@when(parsers.parse('framework "{segment}" is read'))
def _(
    lifecycle_context: LifecycleContext,
    framework_read_context: FrameworkReadContext,
    segment: str,
) -> None:
    framework_read_context.first = _send(lifecycle_context, f"{FRAMEWORKS_URL}/{segment}")


@when(parsers.parse('framework "{segment}" is read again with the {form} ETag it was served'))
def _(
    lifecycle_context: LifecycleContext,
    framework_read_context: FrameworkReadContext,
    segment: str,
    form: str,
) -> None:
    etag = _as_form(_first_etag(framework_read_context), form)
    _send(lifecycle_context, f"{FRAMEWORKS_URL}/{segment}", etag)


@when(parsers.parse("framework \"{segment}\" is read with the ETag '{etag}'"))
def _(lifecycle_context: LifecycleContext, segment: str, etag: str) -> None:
    _send(lifecycle_context, f"{FRAMEWORKS_URL}/{segment}", etag)


def _assert_names(body: dict[str, Any], name: str, version: str) -> None:
    assert (body["name"], body["version"]) == (name, version), body


@then(parsers.parse('the listing holds framework "{name}" at version "{version}"'))
def _(lifecycle_context: LifecycleContext, name: str, version: str) -> None:
    items = _response(lifecycle_context).json()["items"]
    matching = [item for item in items if item["name"] == name]
    assert len(matching) == 1, items
    _assert_names(matching[0], name, version)


@then("every listed framework carries a sha256 revision and a count of its component types")
def _(lifecycle_context: LifecycleContext) -> None:
    items = _response(lifecycle_context).json()["items"]
    assert items
    for item in items:
        assert re.fullmatch(r"sha256:[0-9a-f]{64}", item["revision"]), item
        declared = Framework.get(item["name"]).component_types
        assert item["component_type_count"] == len(declared), item


@then(parsers.parse('the framework body names "{name}" at version "{version}"'))
def _(lifecycle_context: LifecycleContext, name: str, version: str) -> None:
    _assert_names(_response(lifecycle_context).json(), name, version)


@then("the ETag is the framework's revision")
def _(lifecycle_context: LifecycleContext) -> None:
    response = _response(lifecycle_context)
    assert response.headers["ETag"] == f'"{response.json()["revision"]}"'


@then("the response must be revalidated before it is reused")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _response(lifecycle_context).headers["Cache-Control"] == "no-cache"


@then("the response carries no body")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _response(lifecycle_context).content == b""


@then("the ETag is the one the first read was served")
def _(lifecycle_context: LifecycleContext, framework_read_context: FrameworkReadContext) -> None:
    assert _response(lifecycle_context).headers["ETag"] == _first_etag(framework_read_context)
