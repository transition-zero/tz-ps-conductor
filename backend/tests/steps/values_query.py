from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import add_components, create_network, create_project, network_url, post
from tests.steps.api_lifecycle import LifecycleContext


@dataclass
class ValuesQueryContext:
    project: str = ""
    network: str = ""


@pytest.fixture
def values_query_context() -> ValuesQueryContext:
    return ValuesQueryContext()


_GENERATORS = (
    {"name": "north", "component_type": "Bus"},
    {"name": "south", "component_type": "Bus"},
    {
        "name": "g1",
        "component_type": "Generator",
        "carrier": "gas",
        "bus": "north",
        "p_nom": 10.0,
        "committable": True,
    },
    {"name": "g2", "component_type": "Generator", "carrier": "gas", "bus": "south", "p_nom": -4.0},
    {"name": "g3", "component_type": "Generator", "carrier": "wind", "bus": "north", "p_nom": 6.0},
    {"name": "g4", "component_type": "Generator", "carrier": "wind", "bus": "north"},
    {"name": "g5", "component_type": "Generator", "bus": "south", "p_nom": 1.0},
)


def _parse_list(listed: str) -> list[str]:
    return [item.strip() for item in listed.split(",") if item.strip()]


def _parse_number(held: str) -> float | None:
    return None if held == "none" else float(held)


def _query(
    context: LifecycleContext, held: ValuesQueryContext, attribute: str, keys: str, **body: Any
) -> None:
    assert context.client is not None
    context.response = post(
        context.client,
        f"{network_url(held.project, held.network)}/values:query",
        {
            "component_type": "generators",
            "value": {"kind": "attribute", "name": attribute},
            "group_by": _parse_list(keys),
            **body,
        },
    )


def _body(context: LifecycleContext) -> dict[str, Any]:
    assert context.response is not None
    body: dict[str, Any] = context.response.json()
    return body


def _find_key(context: LifecycleContext, key: str) -> dict[str, Any]:
    return next(held for held in _body(context)["keys"] if held["by"] == key)


def _find_series(context: LifecycleContext, groups: str) -> dict[str, Any]:
    wanted = [int(position) for position in _parse_list(groups)]
    return next(held for held in _body(context)["series"] if held["groups"] == wanted)


@given(parsers.parse('the five generators in "{project}"/"{network}"'))
def _(
    lifecycle_context: LifecycleContext,
    values_query_context: ValuesQueryContext,
    project: str,
    network: str,
) -> None:
    client = lifecycle_context.client
    assert client is not None
    create_project(client, project)
    create_network(client, project, network)
    added = add_components(client, _GENERATORS, project, network)
    assert all(response.status_code == 201 for response in added), [
        response.json() for response in added
    ]
    values_query_context.project, values_query_context.network = project, network


@when(parsers.parse('their "{attribute}" is grouped by "{keys}"'))
def _(
    lifecycle_context: LifecycleContext,
    values_query_context: ValuesQueryContext,
    attribute: str,
    keys: str,
) -> None:
    _query(lifecycle_context, values_query_context, attribute, keys)


@when(parsers.parse('their "{attribute}" is grouped by "{keys}" as the "{aggregate}"'))
def _(
    lifecycle_context: LifecycleContext,
    values_query_context: ValuesQueryContext,
    attribute: str,
    keys: str,
    aggregate: str,
) -> None:
    _query(lifecycle_context, values_query_context, attribute, keys, aggregate=aggregate)


@when(
    parsers.parse(
        'their "{attribute}" is grouped by "{keys}" keeping the largest {count:d} "{key}" and Other'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    values_query_context: ValuesQueryContext,
    attribute: str,
    keys: str,
    count: int,
    key: str,
) -> None:
    _query(
        lifecycle_context,
        values_query_context,
        attribute,
        keys,
        limits={key: {"count": count, "other": True}},
    )


@when(
    parsers.parse(
        'their "{attribute}" is grouped by "{keys}" keeping the largest {count:d} "{key}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    values_query_context: ValuesQueryContext,
    attribute: str,
    keys: str,
    count: int,
    key: str,
) -> None:
    _query(lifecycle_context, values_query_context, attribute, keys, limits={key: {"count": count}})


@when(parsers.parse('their "{attribute}" is grouped by "{keys}" split by sign'))
def _(
    lifecycle_context: LifecycleContext,
    values_query_context: ValuesQueryContext,
    attribute: str,
    keys: str,
) -> None:
    _query(lifecycle_context, values_query_context, attribute, keys, split_by_sign=True)


@when(parsers.parse('their "{attribute}" is grouped by "{keys}" where "{key}" is "{value}"'))
def _(
    lifecycle_context: LifecycleContext,
    values_query_context: ValuesQueryContext,
    attribute: str,
    keys: str,
    key: str,
    value: str,
) -> None:
    _query(lifecycle_context, values_query_context, attribute, keys, filters={key: [value]})


@then(parsers.parse('the "{key}" groups are "{values}"'))
def _(lifecycle_context: LifecycleContext, key: str, values: str) -> None:
    held = _find_key(lifecycle_context, key)
    assert held["values"] == [None if value == "none" else value for value in _parse_list(values)]
    assert held["has_other"] is False


@then(parsers.parse('the "{key}" groups are "{values}" and Other, of {total:d}'))
def _(lifecycle_context: LifecycleContext, key: str, values: str, total: int) -> None:
    held = _find_key(lifecycle_context, key)
    assert (held["values"], held["has_other"], held["total"]) == (_parse_list(values), True, total)


@then(parsers.parse('the "{key}" groups are "{values}", of {total:d}'))
def _(lifecycle_context: LifecycleContext, key: str, values: str, total: int) -> None:
    held = _find_key(lifecycle_context, key)
    assert (held["values"], held["has_other"], held["total"]) == (_parse_list(values), False, total)


@then(parsers.parse('the series "{groups}" holds "{values}"'))
def _(lifecycle_context: LifecycleContext, groups: str, values: str) -> None:
    held = _find_series(lifecycle_context, groups)
    assert held["values"] == [_parse_number(value) for value in _parse_list(values)]


@then(parsers.parse('the only series holds "{values}"'))
def _(lifecycle_context: LifecycleContext, values: str) -> None:
    held = _find_series(lifecycle_context, "")
    assert held["values"] == [_parse_number(value) for value in _parse_list(values)]


@then(
    parsers.parse('the only series has positive parts "{values}" and negative parts "{negative}"')
)
def _(lifecycle_context: LifecycleContext, values: str, negative: str) -> None:
    held = _find_series(lifecycle_context, "")
    assert held["values"] == [_parse_number(value) for value in _parse_list(values)]
    assert held["negative"] == [_parse_number(value) for value in _parse_list(negative)]


@when(parsers.parse('the "{measure}" measure of "{project}"/"{network}" is grouped by "{keys}"'))
def _(
    lifecycle_context: LifecycleContext,
    values_query_context: ValuesQueryContext,
    measure: str,
    project: str,
    network: str,
    keys: str,
) -> None:
    values_query_context.project, values_query_context.network = project, network
    _query(
        lifecycle_context,
        values_query_context,
        measure,
        keys,
        value={"kind": "measure", "name": measure},
    )
