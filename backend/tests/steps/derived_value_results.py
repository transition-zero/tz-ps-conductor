from __future__ import annotations

from typing import Any

import pytest
from pytest_bdd import parsers, then, when

from tests.steps.api_client import get, network_url
from tests.steps.api_lifecycle import LifecycleContext, _body, _client


def _find_derived_value(context: LifecycleContext, name: str) -> dict[str, Any]:
    found: dict[str, Any] = next(
        held for held in _body(context)["derived_values"] if held["name"] == name
    )
    return found


def _get_cells(context: LifecycleContext, name: str) -> dict[str, Any]:
    held = _find_derived_value(context, name)
    assert held["problem"] is None, held
    cells: dict[str, Any] = held["value"]
    return cells


def _get_only_row(context: LifecycleContext, name: str, dimensions: list[str]) -> dict[str, Any]:
    cells = _get_cells(context, name)
    assert cells["dimensions"] == dimensions, cells
    assert len(cells["rows"]) == 1, cells
    row: dict[str, Any] = cells["rows"][0]
    return row


def _parse_names(listed: str) -> list[str]:
    return [name.strip() for name in listed.split(",")]


def _parse_rows(listed: str) -> dict[str, list[float]]:
    rows = {}
    for entry in listed.split(","):
        component, values = entry.split(":")
        rows[component.strip()] = [float(value) for value in values.split("then")]
    return rows


@when("the derived values of the run are calculated")
def _(lifecycle_context: LifecycleContext) -> None:
    url = f"/api/runs/{lifecycle_context.run_id}/derived-values"
    lifecycle_context.response = get(_client(lifecycle_context), url)


@when(parsers.parse('the derived values of run "{run_id}" are calculated'))
def _(lifecycle_context: LifecycleContext, run_id: str) -> None:
    lifecycle_context.response = get(
        _client(lifecycle_context), f"/api/runs/{run_id}/derived-values"
    )


@when("the derived values of the network's results are calculated")
def _(lifecycle_context: LifecycleContext) -> None:
    url = f"{network_url()}/results/derived-values"
    lifecycle_context.response = get(_client(lifecycle_context), url)


@then(parsers.parse('derived value "{name}" is in "{unit}" over "{dimensions}"'))
def _(lifecycle_context: LifecycleContext, name: str, unit: str, dimensions: str) -> None:
    held = _find_derived_value(lifecycle_context, name)
    assert held["unit"] == unit, held
    assert _get_cells(lifecycle_context, name)["dimensions"] == _parse_names(dimensions), held


@then(
    parsers.re(
        r'derived value "(?P<name>[^"]+)" holds "(?P<listed>[^"]+)"'
        r'(?: over "(?P<dimensions>[^"]+)")?$'
    )
)
def _(lifecycle_context: LifecycleContext, name: str, listed: str, dimensions: str | None) -> None:
    """Every row the list leaves out is a gap."""
    cells = _get_cells(lifecycle_context, name)
    if dimensions is not None:
        assert cells["dimensions"] == _parse_names(dimensions), cells
    expected = _parse_rows(listed)
    for row in cells["rows"]:
        wanted = expected.pop(row["component"], None)
        if wanted is None:
            assert row["total"] is None, row
        elif row["values"] is None:
            assert [row["total"]] == pytest.approx(wanted), row
        else:
            assert row["values"] == pytest.approx(wanted), row
    assert not expected, (expected, cells)


@then(parsers.parse('derived value "{name}" is the number {value:g}'))
def _(lifecycle_context: LifecycleContext, name: str, value: float) -> None:
    row = _get_only_row(lifecycle_context, name, [])
    assert (row["component"], row["values"]) == (None, None), row
    assert row["total"] == pytest.approx(value), row


@then(parsers.parse('derived value "{name}" is {first:g} then {second:g} over time'))
def _(lifecycle_context: LifecycleContext, name: str, first: float, second: float) -> None:
    row = _get_only_row(lifecycle_context, name, ["time"])
    assert row["values"] == pytest.approx([first, second]), row
    assert row["total"] == pytest.approx(first + second), row


@then(parsers.parse('derived value "{name}" has the problem "{message}"'))
def _(lifecycle_context: LifecycleContext, name: str, message: str) -> None:
    held = _find_derived_value(lifecycle_context, name)
    assert held["value"] is None, held
    assert held["problem"]["message"] == message, held


@then(parsers.parse('derived value "{name}" has a gap for "{component}"'))
def _(lifecycle_context: LifecycleContext, name: str, component: str) -> None:
    rows = _get_cells(lifecycle_context, name)["rows"]
    row = next(row for row in rows if row["component"] == component)
    assert row["total"] is None, row


@then(parsers.parse('derived value "{name}" is a gap'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    assert _get_only_row(lifecycle_context, name, [])["total"] is None


@then(parsers.parse('derived value "{name}" has a total that is not a number'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    rows = _get_cells(lifecycle_context, name)["rows"]
    assert [row["total"] for row in rows] == ["NaN"], rows


@then(parsers.parse('the derived values name the timesteps "{labels}"'))
def _(lifecycle_context: LifecycleContext, labels: str) -> None:
    assert _body(lifecycle_context)["timesteps"] == _parse_names(labels)


@then(parsers.parse('the derived values are "{names}"'))
def _(lifecycle_context: LifecycleContext, names: str) -> None:
    answered = [held["name"] for held in _body(lifecycle_context)["derived_values"]]
    assert answered == _parse_names(names)


@then("the derived values name the version the network is at")
def _(lifecycle_context: LifecycleContext) -> None:
    current = get(_client(lifecycle_context), network_url()).json()["version_id"]
    assert _body(lifecycle_context)["version_id"] == current
