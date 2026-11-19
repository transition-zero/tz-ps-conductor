from __future__ import annotations

import json
from typing import Any

import pytest
from pytest_bdd import parsers, then, when
from tz_ps_models import OBJECTIVE

from tests.steps.api_client import get, network_url, post, put
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.calliope_solve import _NETWORK, CalliopeSolveContext, _project


@when("the Calliope run is the run read")
def _(lifecycle_context: LifecycleContext, calliope_solve_context: CalliopeSolveContext) -> None:
    lifecycle_context.run_id = calliope_solve_context.run_id


@then(
    parsers.parse(
        'derived value "{name}" of "{component}" is Calliope\'s own systemwide capacity '
        'factor of "{tech}"'
    )
)
def _(lifecycle_context: LifecycleContext, name: str, component: str, tech: str) -> None:
    solved = _project().get_results(_NETWORK).model
    (held,) = [found for found in solved.list_components("Tech") if found.name == tech]
    expected = held.find_value("systemwide_capacity_factor[carriers=power]")
    (row,) = [
        row for row in _get_cells(lifecycle_context, name)["rows"] if row["component"] == component
    ]
    assert row["total"] == pytest.approx(expected), (row, expected)


@then(parsers.parse('derived value "{name}" is the Calliope run\'s objective'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    objective = _project().get_results(_NETWORK).model.metadata[OBJECTIVE]
    assert _get_only_row(lifecycle_context, name, [])["total"] == pytest.approx(objective)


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


@when(parsers.re(r"the derived values of the network are replaced with (?P<derived>\[.*\])$"))
def _(lifecycle_context: LifecycleContext, derived: str) -> None:
    url = f"{network_url()}/derived-values"
    lifecycle_context.response = put(
        _client(lifecycle_context), url, {"derived_values": json.loads(derived)}
    )


@when("the derived values of the run are calculated")
def _(lifecycle_context: LifecycleContext) -> None:
    url = f"/api/runs/{lifecycle_context.run_id}/derived-values"
    lifecycle_context.response = get(_client(lifecycle_context), url)


@when(parsers.re(r"the derived values (?P<derived>\[.*\]) are drafted against the run$"))
def _(lifecycle_context: LifecycleContext, derived: str) -> None:
    url = f"/api/runs/{lifecycle_context.run_id}/derived-values:calculate"
    body = {"derived_values": json.loads(derived)}
    lifecycle_context.response = post(_client(lifecycle_context), url, body)


@then(parsers.parse('derived value "{name}" is the number {value:g}'))
def _(lifecycle_context: LifecycleContext, name: str, value: float) -> None:
    row = _get_only_row(lifecycle_context, name, [])
    assert (row["component"], row["values"]) == (None, None), row
    assert row["total"] == pytest.approx(value), row


@then(parsers.parse('derived value "{name}" has a problem'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    held = _find_derived_value(lifecycle_context, name)
    assert (held["value"] is None) and held["problem"] is not None, held


@then(parsers.parse("the drafts are {liveness}"))
def _(lifecycle_context: LifecycleContext, liveness: str) -> None:
    assert _body(lifecycle_context)["is_live"] is (liveness == "live")


@then(parsers.parse('the derived values are "{names}"'))
def _(lifecycle_context: LifecycleContext, names: str) -> None:
    answered = [held["name"] for held in _body(lifecycle_context)["derived_values"]]
    assert answered == [name.strip() for name in names.split(",")]
