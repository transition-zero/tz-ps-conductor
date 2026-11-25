from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import (
    add_components,
    build_client_on,
    create_network,
    create_project,
    network_url,
    patch_bytes,
    post,
)
from tests.steps.api_lifecycle import LifecycleContext
from tests.steps.api_lifecycle import _start as start_lifecycle


@dataclass
class ValuesQueryContext:
    project: str = ""
    network: str = ""


@pytest.fixture
def values_query_context() -> ValuesQueryContext:
    return ValuesQueryContext()


_OVER_TIME = (
    {"name": "north", "component_type": "Bus"},
    {"name": "south", "component_type": "Bus"},
    {"name": "g1", "component_type": "Generator", "carrier": "gas", "bus": "north"},
    {
        "name": "g2",
        "component_type": "Generator",
        "carrier": "gas",
        "bus": "south",
        "p_max_pu": 0.5,
    },
    {"name": "g3", "component_type": "Generator", "carrier": "wind", "bus": "north"},
    {"name": "g4", "component_type": "Generator", "carrier": "wind", "bus": "north"},
    {"name": "g5", "component_type": "Generator", "carrier": "solar", "bus": "south"},
)

_OVER_TIME_SERIES = {
    "generators": {
        "p_max_pu": {
            "g1": [0.1, 0.2, 0.3, 0.4],
            "g3": [1.0, 0.0, 1.0, 0.0],
            "g5": [-0.2, 0.2, -0.2, 0.2],
        }
    }
}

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


def _assert_numbers(answered: list[float | None], expected: str) -> None:
    wanted = [_parse_number(value) for value in _parse_list(expected)]
    assert [value is None for value in answered] == [value is None for value in wanted]
    assert [value for value in answered if value is not None] == pytest.approx(
        [value for value in wanted if value is not None]
    )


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


def _read_body(context: LifecycleContext) -> dict[str, Any]:
    assert context.response is not None
    body: dict[str, Any] = context.response.json()
    return body


def _get_key(context: LifecycleContext, key: str) -> dict[str, Any]:
    keys = _read_body(context)["keys"]
    matching: list[dict[str, Any]] = [held for held in keys if held["by"] == key]
    assert matching, f"no key {key!r}; the answer holds {[held['by'] for held in keys]}"
    return matching[0]


def _get_series(context: LifecycleContext, groups: str) -> dict[str, Any]:
    wanted = [int(position) for position in _parse_list(groups)]
    series = _read_body(context)["series"]
    matching: list[dict[str, Any]] = [held for held in series if held["groups"] == wanted]
    assert matching, f"no series {wanted}; the answer holds {[held['groups'] for held in series]}"
    return matching[0]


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
    held = _get_key(lifecycle_context, key)
    assert held["values"] == [None if value == "none" else value for value in _parse_list(values)]
    assert held["has_other"] is False


@then(parsers.parse('the "{key}" groups are "{values}" and Other, of {total:d}'))
def _(lifecycle_context: LifecycleContext, key: str, values: str, total: int) -> None:
    held = _get_key(lifecycle_context, key)
    assert (held["values"], held["has_other"], held["total"]) == (_parse_list(values), True, total)


@then(parsers.parse('the "{key}" groups are "{values}", of {total:d}'))
def _(lifecycle_context: LifecycleContext, key: str, values: str, total: int) -> None:
    held = _get_key(lifecycle_context, key)
    assert (held["values"], held["has_other"], held["total"]) == (_parse_list(values), False, total)


@then(parsers.parse('the series "{groups}" holds "{values}"'))
def _(lifecycle_context: LifecycleContext, groups: str, values: str) -> None:
    _assert_numbers(_get_series(lifecycle_context, groups)["values"], values)


@then(parsers.parse('the only series holds "{values}"'))
def _(lifecycle_context: LifecycleContext, values: str) -> None:
    held = _get_series(lifecycle_context, "")
    assert held["values"] == [_parse_number(value) for value in _parse_list(values)]


@then(
    parsers.parse('the only series has positive parts "{values}" and negative parts "{negative}"')
)
def _(lifecycle_context: LifecycleContext, values: str, negative: str) -> None:
    held = _get_series(lifecycle_context, "")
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


@given(
    parsers.parse(
        "a running API against an empty {backend} warehouse that holds a series of more "
        "than {limit:d} values apart"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    backend: str,
    limit: int,
) -> None:
    storage = {**storage_by_backend[backend], "max_inline_series_length": limit}
    start_lifecycle(
        lifecycle_context, build_client_on(lifecycle_context.stack, monkeypatch, storage)
    )


@given(parsers.parse('the five generators over four snapshots in "{project}"/"{network}"'))
def _(
    lifecycle_context: LifecycleContext,
    values_query_context: ValuesQueryContext,
    project: str,
    network: str,
) -> None:
    client = lifecycle_context.client
    assert client is not None
    create_project(client, project)
    create_network(client, project, network, timesteps=("t0", "t1", "t2", "t3"))
    added = add_components(client, _OVER_TIME, project, network)
    assert all(response.status_code == 201 for response in added), [
        response.json() for response in added
    ]
    patched = patch_bytes(
        client,
        f"{network_url(project, network)}/series",
        json.dumps(_OVER_TIME_SERIES).encode("utf-8"),
        "application/json",
    )
    assert patched.is_success, patched.json()
    values_query_context.project, values_query_context.network = project, network


@when(parsers.parse('their "{attribute}" is grouped by "{keys}" in buckets starting "{starts}"'))
def _(
    lifecycle_context: LifecycleContext,
    values_query_context: ValuesQueryContext,
    attribute: str,
    keys: str,
    starts: str,
) -> None:
    bucket_starts = [int(start) for start in _parse_list(starts)]
    _query(
        lifecycle_context,
        values_query_context,
        attribute,
        keys,
        time={"bucket_starts": bucket_starts},
    )


@when(
    parsers.parse(
        'their "{attribute}" is grouped by "{keys}" as m4 of {points:d} column where '
        '"{key}" is "{value}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    values_query_context: ValuesQueryContext,
    attribute: str,
    keys: str,
    points: int,
    key: str,
    value: str,
) -> None:
    _query(
        lifecycle_context,
        values_query_context,
        attribute,
        keys,
        filters={key: [value]},
        time={"reduce": "m4", "max_points": points},
    )


@then(parsers.parse('the series "{groups}" holds "{values}" at "{at}"'))
def _(lifecycle_context: LifecycleContext, groups: str, values: str, at: str) -> None:
    held = _get_series(lifecycle_context, groups)
    _assert_numbers(held["values"], values)
    assert held["at"] == [int(index) for index in _parse_list(at)]


@then(
    parsers.parse(
        'the series "{groups}" has positive parts "{values}" and negative parts "{negative}"'
    )
)
def _(lifecycle_context: LifecycleContext, groups: str, values: str, negative: str) -> None:
    held = _get_series(lifecycle_context, groups)
    _assert_numbers(held["values"], values)
    _assert_numbers(held["negative"], negative)
