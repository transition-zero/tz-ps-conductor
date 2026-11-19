from __future__ import annotations

from typing import Any

import pytest
from pytest_bdd import parsers, then, when

from tests.steps.api_client import network_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client


def _parse_names(listed: str) -> list[str]:
    return [name.strip() for name in listed.split(",")]


def _parse_rows(listed: str) -> dict[str, list[float]]:
    rows = {}
    for entry in listed.split(","):
        component, values = entry.split(":")
        rows[component.strip()] = [float(value) for value in values.split("then")]
    return rows


def _validate_holds(cells: dict[str, Any], listed: str, dimensions: str | None) -> None:
    """Every row the list leaves out is a gap."""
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


_PREVIEW_MODES = {"derived value": "derived", "constraint": "constraint"}


@when(
    parsers.re(
        r'"(?P<reference>.+)" is previewed as an? (?P<mode>derived value|constraint)'
        r"(?: with a limit of (?P<limit>\d+))?$"
    )
)
def _(lifecycle_context: LifecycleContext, reference: str, mode: str, limit: str | None) -> None:
    body: dict[str, Any] = {
        "mode": _PREVIEW_MODES[mode],
        "reference": reference.replace('\\"', '"'),
    }
    if limit is not None:
        body["limit"] = int(limit)
    url = f"{network_url()}/expressions:preview"
    lifecycle_context.response = post(_client(lifecycle_context), url, body)


@then(parsers.parse('the preview matches {count:d} components: "{names}"'))
def _(lifecycle_context: LifecycleContext, count: int, names: str) -> None:
    body = _body(lifecycle_context)
    assert body["matched"] == count, body
    assert [held["component"] for held in body["components"]] == _parse_names(names), body


@then(parsers.parse('the preview holds "{listed}" over "{dimensions}"'))
def _(lifecycle_context: LifecycleContext, listed: str, dimensions: str) -> None:
    body = _body(lifecycle_context)
    assert body["problem"] is None, body
    _validate_holds(body["value"], listed, dimensions)


@then("the preview has no value")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert (body["value"], body["problem"]) == (None, None), body


@then(parsers.parse('the preview names the timesteps "{labels}"'))
def _(lifecycle_context: LifecycleContext, labels: str) -> None:
    assert _body(lifecycle_context)["timesteps"] == _parse_names(labels)


@then(parsers.parse('the preview is refused from {position:d} to {end:d} with "{message}"'))
def _(lifecycle_context: LifecycleContext, position: int, end: int, message: str) -> None:
    problem = _body(lifecycle_context)["problem"]
    found = (problem["position"], problem["end"], problem["message"])
    assert found == (position, end, message), problem
