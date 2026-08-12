from __future__ import annotations

from collections.abc import Callable, Generator
from contextlib import ExitStack
from dataclasses import dataclass
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_http.routes import warehouse_dependency

from tests.steps.api_client import (
    NETWORK,
    PROJECT,
    build_client,
    components_url,
    create_network,
    create_project,
    delete,
    get,
    network_url,
    networks_url,
    post,
    store_dispatch_network,
)

_UNMAPPED = "an unmapped failure"


@dataclass
class ProblemContext:
    stack: ExitStack
    client: TestClient | None = None
    response: Response | None = None


@pytest.fixture
def problem_context() -> Generator[ProblemContext, None, None]:
    with ExitStack() as stack:
        yield ProblemContext(stack)


def _client(context: ProblemContext) -> TestClient:
    assert context.client is not None, "no API has been started"
    return context.client


def _body(context: ProblemContext) -> Any:
    assert context.response is not None, "no request has been sent"
    return context.response.json()


class _BrokenWarehouse:
    """Stands in for a dependency that fails in a way nothing maps to a status code."""

    def __getattr__(self, name: str) -> Any:
        raise RuntimeError("the connection string names a host that does not exist")


def _unknown_project(client: TestClient) -> Response:
    return get(client, networks_url("ghost"))


def _unknown_network(client: TestClient) -> Response:
    create_project(client)
    return get(client, network_url(PROJECT, "ghost"))


def _unknown_run(client: TestClient) -> Response:
    return get(client, "/runs/does-not-exist")


def _unregistered_framework(client: TestClient) -> Response:
    create_project(client)
    return create_network(client, framework="acme-fw")


def _undeclared_component_type(client: TestClient) -> Response:
    store_dispatch_network(client)
    return post(client, components_url("widgets"), {"component_type": "widgets", "name": "thing"})


def _mismatched_discriminator(client: TestClient) -> Response:
    store_dispatch_network(client)
    return post(client, components_url("buses"), {"component_type": "generators", "name": "zone_2"})


def _duplicate_component(client: TestClient) -> Response:
    store_dispatch_network(client)
    return post(client, components_url("buses"), {"component_type": "buses", "name": "zone_1"})


def _duplicate_network(client: TestClient) -> Response:
    create_project(client)
    create_network(client)
    return create_network(client)


def _duplicate_project(client: TestClient) -> Response:
    create_project(client)
    return create_project(client)


def _results_before_the_end(client: TestClient) -> Response:
    store_dispatch_network(client)
    run_id = post(client, f"{network_url()}/runs").json()["id"]
    return get(client, f"/runs/{run_id}/results")


def _unparseable_body(client: TestClient) -> Response:
    return post(client, "/projects", {"description": "no name here"})


def _no_such_route(client: TestClient) -> Response:
    return get(client, "/nothing-serves-this")


def _wrong_method(client: TestClient) -> Response:
    return delete(client, f"/projects/{PROJECT}/networks/{NETWORK}")


def _unmapped(client: TestClient) -> Response:
    return get(client, networks_url())


_REQUEST_BY_CASE: dict[str, Callable[[TestClient], Response]] = {
    "an unknown project": _unknown_project,
    "an unknown network": _unknown_network,
    "an unknown run": _unknown_run,
    "a framework this deployment lacks": _unregistered_framework,
    "a component type nothing declares": _undeclared_component_type,
    "a body naming a different type": _mismatched_discriminator,
    "a component already in the network": _duplicate_component,
    "a network name already in the project": _duplicate_network,
    "a project name already in the warehouse": _duplicate_project,
    "results asked for before the run ends": _results_before_the_end,
    "a body that does not parse": _unparseable_body,
    "a path with no route": _no_such_route,
    "a method the path does not serve": _wrong_method,
    _UNMAPPED: _unmapped,
}


@given("an API to send failing requests to")
def _(problem_context: ProblemContext) -> None:
    problem_context.client = build_client(problem_context.stack)


@given("an API whose warehouse raises an error nobody mapped")
def _(problem_context: ProblemContext) -> None:
    problem_context.client = build_client(
        problem_context.stack, {warehouse_dependency: _BrokenWarehouse}
    )


@when(parsers.parse("the request that provokes {case} is sent"))
def _(problem_context: ProblemContext, case: str) -> None:
    problem_context.response = _REQUEST_BY_CASE[case](_client(problem_context))


@then(parsers.parse("the failure is {status:d}"))
def _(problem_context: ProblemContext, status: int) -> None:
    assert problem_context.response is not None
    assert problem_context.response.status_code == status, _body(problem_context)


@then("the failure is served as application/problem+json")
def _(problem_context: ProblemContext) -> None:
    assert problem_context.response is not None
    assert problem_context.response.headers["content-type"].startswith("application/problem+json")


@then("the failure carries a type, title, status and detail")
def _(problem_context: ProblemContext) -> None:
    assert {"type", "title", "status", "detail"} <= set(_body(problem_context))


@then(parsers.parse('the failure type reads "{problem_type}"'))
def _(problem_context: ProblemContext, problem_type: str) -> None:
    assert _body(problem_context)["type"] == problem_type


@then(parsers.parse("the failure status in the body is {status:d}"))
def _(problem_context: ProblemContext, status: int) -> None:
    assert problem_context.response is not None
    assert _body(problem_context)["status"] == problem_context.response.status_code == status


@then("the failure instance is a urn:uuid")
def _(problem_context: ProblemContext) -> None:
    assert _body(problem_context)["instance"].startswith("urn:uuid:")


@then("the failure lists the field that failed")
def _(problem_context: ProblemContext) -> None:
    errors = _body(problem_context)["errors"]
    assert [error["location"] for error in errors] == ["body.name"]
    assert errors[0]["message"]


@then("the failure detail names no exception")
def _(problem_context: ProblemContext) -> None:
    assert "host that does not exist" not in _body(problem_context)["detail"]
