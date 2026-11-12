from __future__ import annotations

from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import build_client
from tests.steps.api_lifecycle import LifecycleContext, _client

_ALLOW_ORIGIN = "access-control-allow-origin"


@given("an API allowing no origin")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.client = build_client(lifecycle_context.stack)


@given(parsers.parse('an API allowing the origin "{origin}"'))
def _(lifecycle_context: LifecycleContext, origin: str) -> None:
    lifecycle_context.client = build_client(lifecycle_context.stack, allowed_origins=[origin])


@when(parsers.parse('the projects are listed from the origin "{origin}"'))
def _(lifecycle_context: LifecycleContext, origin: str) -> None:
    lifecycle_context.response = _client(lifecycle_context).get(
        "/api/projects", headers={"Origin": origin}
    )


@when(parsers.parse('a POST carrying an idempotency key is preflighted from the origin "{origin}"'))
def _(lifecycle_context: LifecycleContext, origin: str) -> None:
    lifecycle_context.response = _client(lifecycle_context).options(
        "/api/projects",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, idempotency-key",
        },
    )


@then(parsers.parse('the response grants the origin "{origin}"'))
def _(lifecycle_context: LifecycleContext, origin: str) -> None:
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.headers[_ALLOW_ORIGIN] == origin


@then("the response grants no origin")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    assert _ALLOW_ORIGIN not in lifecycle_context.response.headers


@then("the preflight allows POST and the Idempotency-Key header")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    headers = lifecycle_context.response.headers
    assert "POST" in headers["access-control-allow-methods"]
    assert "idempotency-key" in headers["access-control-allow-headers"].lower()
