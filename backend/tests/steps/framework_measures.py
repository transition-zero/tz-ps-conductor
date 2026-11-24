from __future__ import annotations

from dataclasses import dataclass

import pytest
from httpx2 import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_client import get
from tests.steps.api_lifecycle import LifecycleContext, _body, _client


@dataclass
class FrameworkMeasuresContext:
    first: Response | None = None


@pytest.fixture
def framework_measures_context() -> FrameworkMeasuresContext:
    return FrameworkMeasuresContext()


def _measures_url(framework: str) -> str:
    return f"/api/frameworks/{framework}/measures"


def _split(listed: str) -> list[str]:
    return [entry.strip() for entry in listed.split(",") if entry.strip()]


@when(parsers.parse('the measures of framework "{framework}" are read'))
def _(
    lifecycle_context: LifecycleContext,
    framework_measures_context: FrameworkMeasuresContext,
    framework: str,
) -> None:
    response = get(_client(lifecycle_context), _measures_url(framework))
    lifecycle_context.response = response
    framework_measures_context.first = response


@when(
    parsers.parse(
        'the measures of framework "{framework}" are read again with the ETag they were served'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    framework_measures_context: FrameworkMeasuresContext,
    framework: str,
) -> None:
    assert framework_measures_context.first is not None, "nothing was read first"
    etag = framework_measures_context.first.headers["ETag"]
    lifecycle_context.response = _client(lifecycle_context).get(
        _measures_url(framework), headers={"If-None-Match": etag}
    )


@then(parsers.parse("the framework's {group} are"))
def _(lifecycle_context: LifecycleContext, group: str, datatable: list[list[str]]) -> None:
    header, *rows = datatable
    assert header == ["name", "unit", "dimensions"], header
    expected = [
        {"name": name, "unit": unit, "dimensions": _split(dimensions)}
        for name, unit, dimensions in rows
    ]
    body = _body(lifecycle_context)
    assert [
        {key: held[key] for key in ("name", "unit", "dimensions")} for held in body[_member(group)]
    ] == expected, body


@then(parsers.parse("the framework's {group} are described as"))
def _(lifecycle_context: LifecycleContext, group: str, datatable: list[list[str]]) -> None:
    header, *rows = datatable
    assert header == ["name", "arguments", "description"], header
    expected = [
        {"name": name, "arguments": _split(arguments), "description": description}
        for name, arguments, description in rows
    ]
    body = _body(lifecycle_context)
    assert [
        {key: held[key] for key in ("name", "arguments", "description")}
        for held in body[_member(group)]
    ] == expected, body


@then(parsers.parse("the framework's {group} have rows for"))
def _(lifecycle_context: LifecycleContext, group: str, datatable: list[list[str]]) -> None:
    """``any`` stands for null: rows of every component type."""
    header, *rows = datatable
    assert header == ["name", "component types"], header
    expected = [
        {"name": name, "component_types": None if types == "any" else _split(types)}
        for name, types in rows
    ]
    body = _body(lifecycle_context)
    assert [
        {key: held[key] for key in ("name", "component_types")} for held in body[_member(group)]
    ] == expected, body


@then(parsers.parse('the framework\'s {group} are named "{names}"'))
def _(lifecycle_context: LifecycleContext, group: str, names: str) -> None:
    body = _body(lifecycle_context)
    assert [held["name"] for held in body[_member(group)]] == _split(names), body


@then("the framework publishes no measures and no built-ins")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert body == {"measures": [], "built_ins": []}, body


def _member(group: str) -> str:
    return {"measures": "measures", "built-ins": "built_ins"}[group]
