from __future__ import annotations

from pytest_bdd import parsers, then, when

from tests.steps.api_client import get
from tests.steps.api_lifecycle import LifecycleContext, _body, _client


@when("every network is listed")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), "/api/networks")


@when(parsers.parse('every network is listed with "{query}"'))
def _(lifecycle_context: LifecycleContext, query: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/networks?{query}")


@then(parsers.parse("the network listing reads {pairs}"))
def _(lifecycle_context: LifecycleContext, pairs: str) -> None:
    expected = [pair.strip().replace('"', "") for pair in pairs.split(",")]
    items = _body(lifecycle_context)["items"]
    assert [f"{item['project']}/{item['name']}" for item in items] == expected, items


@then(parsers.parse("the network listing reports {total:d} networks in total"))
def _(lifecycle_context: LifecycleContext, total: int) -> None:
    assert _body(lifecycle_context)["total"] == total, _body(lifecycle_context)
