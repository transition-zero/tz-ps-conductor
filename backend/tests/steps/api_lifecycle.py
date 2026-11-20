from __future__ import annotations

import time
from collections.abc import Generator
from contextlib import ExitStack
from dataclasses import dataclass, field
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from pytest_bdd import given, parsers, then, when

from tests.support.api_client import (
    build_client_on,
    create_network,
    create_project,
    get,
)


@dataclass
class LifecycleContext:
    stack: ExitStack
    client: TestClient | None = None
    response: Response | None = None
    recorded: list[Response] = field(default_factory=list)


@pytest.fixture
def lifecycle_context() -> Generator[LifecycleContext]:
    with ExitStack() as stack:
        yield LifecycleContext(stack)


def _client(context: LifecycleContext) -> TestClient:
    assert context.client is not None, "no API has been started"
    return context.client


def _body(context: LifecycleContext) -> Any:
    assert context.response is not None, "no request has been sent"
    return context.response.json()


@given(parsers.parse("a running API against an empty {backend} warehouse"))
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    backend: str,
) -> None:
    client = build_client_on(lifecycle_context.stack, monkeypatch, storage_by_backend[backend])
    _start(lifecycle_context, client)


def _start(context: LifecycleContext, client: TestClient) -> None:
    client.event_hooks = {"response": [lambda response: _record(context, response)]}
    context.client = client


def _record(context: LifecycleContext, response: Response) -> None:
    response.read()
    context.recorded.append(response)


@when(parsers.parse('project "{name}" is created'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    lifecycle_context.response = create_project(_client(lifecycle_context), name)


@when(parsers.parse('the projects are listed with "{query}"'))
def _(lifecycle_context: LifecycleContext, query: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/projects?{query}")


@when("the clock passes a whole second")
def _() -> None:
    time.sleep(1.0 - time.time() % 1.0 + 0.01)


@when("the projects are listed")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), "/api/projects")


@then(parsers.parse("the project listing reads {names}"))
def _(lifecycle_context: LifecycleContext, names: str) -> None:
    expected = [name.strip().strip('"') for name in names.split(",")]
    listed = [item["name"] for item in _body(lifecycle_context)["items"]]
    assert listed == expected, listed


@then("the project listing is empty")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert (body["items"], body["total"]) == ([], 0), body


@then(parsers.parse("the listing reports {total:d} projects in total"))
def _(lifecycle_context: LifecycleContext, total: int) -> None:
    assert _body(lifecycle_context)["total"] == total


@when(parsers.parse('network "{network}" is created in "{project}" on the "{framework}" framework'))
def _(lifecycle_context: LifecycleContext, network: str, project: str, framework: str) -> None:
    lifecycle_context.response = create_network(
        _client(lifecycle_context), project, network, framework
    )


@then(parsers.parse('the problem is a "{slug}"'))
def _(lifecycle_context: LifecycleContext, slug: str) -> None:
    assert _body(lifecycle_context)["type"] == f"/problems/{slug}", _body(lifecycle_context)


@then(parsers.parse("the API answers {status:d}"))
def _(lifecycle_context: LifecycleContext, status: int) -> None:
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.status_code == status, _body(lifecycle_context)


@then(parsers.parse("the response is served as {media_type}"))
def _(lifecycle_context: LifecycleContext, media_type: str) -> None:
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.headers["content-type"].startswith(media_type)
