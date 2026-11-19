from __future__ import annotations

import json
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_testing.three_node import THREE_NODE_TIMESTEPS, build_three_node_components

from tests.steps.api_client import (
    URL_TOKENS,
    add_components,
    build_client,
    create_network,
    create_project,
    get,
    network_url,
    patch,
    poll_until_terminal,
    post,
    put,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client, _start
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies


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


@given(parsers.parse('a succeeded run of the three-node network in "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    _solve_three_node(lifecycle_context, project, network, build_three_node_components(), None)


@given(
    parsers.parse(
        'a succeeded run of the three-node network in "{project}"/"{network}" with {gas:g} MW '
        "of gas at VIC already built, holding its fixed cost apart from the objective"
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str, gas: float) -> None:
    components = [
        {**component, "p_nom": gas} if component["name"] == "vic_gas" else component
        for component in build_three_node_components()
    ]
    params = {"solve_params": {"include_objective_constant": True}}
    _solve_three_node(lifecycle_context, project, network, components, params)


def _solve_three_node(
    context: LifecycleContext,
    project: str,
    network: str,
    components: list[dict[str, Any]],
    body: dict[str, Any] | None,
) -> None:
    client = _client(context)
    create_project(client, project)
    create_network(client, project, network, timesteps=THREE_NODE_TIMESTEPS)
    bodies, series = _split_series(components)
    added = add_components(client, bodies, project, network)
    assert all(response.status_code == 201 for response in added), [
        response.json() for response in added
    ]
    patched = patch(client, f"{network_url(project, network)}/series", series)
    assert patched.status_code == 200, patched.json()
    context.run_id = post(client, f"{network_url(project, network)}/runs", body).json()["id"]
    finished = poll_until_terminal(client, context.run_id)
    assert finished.json()["status"] == "succeeded", finished.json()


@then(parsers.parse("the run reports an objective of {value:g}"))
def _(lifecycle_context: LifecycleContext, value: float) -> None:
    run = get(_client(lifecycle_context), f"/api/runs/{lifecycle_context.run_id}").json()
    assert run["objective"] == pytest.approx(value), run


def _split_series(
    components: list[dict[str, Any]],
) -> tuple[tuple[dict[str, Any], ...], dict[str, Any]]:
    """A component body holds no series, so each goes in one series patch instead."""
    bodies = []
    series: dict[str, Any] = {}
    for component in components:
        token = URL_TOKENS[component["component_type"]]
        for attribute, value in component.items():
            if isinstance(value, list):
                held = series.setdefault(token, {}).setdefault(attribute, {})
                held[component["name"]] = value
        bodies.append(
            {key: value for key, value in component.items() if not isinstance(value, list)}
        )
    return tuple(bodies), series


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
    _validate_holds(_get_cells(lifecycle_context, name), listed, dimensions)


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


@then(
    parsers.parse('derived value "{name}" has the problem "{message}" from {position:d} to {end:d}')
)
def _(
    lifecycle_context: LifecycleContext, name: str, message: str, position: int, end: int
) -> None:
    held = _find_derived_value(lifecycle_context, name)
    assert held["value"] is None, held
    problem = held["problem"]
    assert (problem["message"], problem["position"], problem["end"]) == (message, position, end)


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


@given(
    parsers.parse(
        "a running API against an empty versioned warehouse whose live evaluation takes at most "
        "{values:d} values and {components:d} components"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, str]],
    values: int,
    components: int,
) -> None:
    config = {
        "storage": storage_by_backend["versioned"],
        "http_server": {
            "live_evaluation_max_values": values,
            "live_evaluation_max_components": components,
        },
    }
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()
    _start(lifecycle_context, build_client(lifecycle_context.stack))


def _draft(context: LifecycleContext, run_id: str, derived: str) -> None:
    url = f"/api/runs/{run_id}/derived-values:calculate"
    body = {"derived_values": json.loads(derived)}
    context.response = post(_client(context), url, body)


@when(parsers.re(r"the derived values (?P<derived>\[.*\]) are drafted against the run$"))
def _(lifecycle_context: LifecycleContext, derived: str) -> None:
    _draft(lifecycle_context, lifecycle_context.run_id, derived)


@when(
    parsers.re(r'the derived values (?P<derived>\[.*\]) are drafted against run "(?P<run>[^"]+)"$')
)
def _(lifecycle_context: LifecycleContext, derived: str, run: str) -> None:
    _draft(lifecycle_context, run, derived)


@then(
    parsers.parse('derived value "{name}" is refused from {position:d} to {end:d} with "{message}"')
)
def _(
    lifecycle_context: LifecycleContext, name: str, position: int, end: int, message: str
) -> None:
    held = _find_derived_value(lifecycle_context, name)
    assert held["value"] is None, held
    expected = {"severity": "error", "message": message, "position": position, "end": end}
    assert held["problem"] == expected, held


@then(parsers.parse('derived value "{name}" has a problem'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    held = _find_derived_value(lifecycle_context, name)
    assert (held["value"] is None) and held["problem"] is not None, held


@then(parsers.parse("the drafts are {liveness}"))
def _(lifecycle_context: LifecycleContext, liveness: str) -> None:
    assert _body(lifecycle_context)["is_live"] is (liveness == "live")


@when(parsers.re(r"the derived values of the network are replaced with (?P<derived>\[.*\])$"))
def _(lifecycle_context: LifecycleContext, derived: str) -> None:
    url = f"{network_url()}/derived-values"
    lifecycle_context.response = put(
        _client(lifecycle_context), url, {"derived_values": json.loads(derived)}
    )


@when(parsers.re(r"the derived values (?P<derived>\[.*\]) are checked against the network$"))
def _(lifecycle_context: LifecycleContext, derived: str) -> None:
    url = f"{network_url()}/derived-values:check"
    lifecycle_context.response = post(
        _client(lifecycle_context), url, {"derived_values": json.loads(derived)}
    )


@then(parsers.parse('the derived values check refuses "{message}" from {position:d} to {end:d}'))
def _(lifecycle_context: LifecycleContext, message: str, position: int, end: int) -> None:
    problems = _body(lifecycle_context)["derived_values"][0]["problems"]
    expected = {"severity": "error", "message": message, "position": position, "end": end}
    assert problems == [expected], problems
