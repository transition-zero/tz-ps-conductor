from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.calliope_solve import CalliopeSolveContext
from tests.steps.run_measures import run_two_bus_network

_GAP = "gap"


@dataclass
class ComparisonContext:
    run_ids: dict[str, str] = field(default_factory=dict)
    """Each kept run's id, by the label the scenario gives it."""


@pytest.fixture
def comparison_context() -> ComparisonContext:
    return ComparisonContext()


def _parse_names(listed: str) -> list[str]:
    return [name.strip() for name in listed.split(",")]


def _compare(
    lifecycle_context: LifecycleContext,
    comparison_context: ComparisonContext,
    labels: str,
    **query: Any,
) -> None:
    runs = [comparison_context.run_ids.get(label, label) for label in _parse_names(labels)]
    lifecycle_context.response = post(
        _client(lifecycle_context), "/api/runs:compare", {"runs": runs, **query}
    )


def _find_measure(context: LifecycleContext, measure: str) -> dict[str, Any]:
    found: dict[str, Any] = next(
        held for held in _body(context)["measures"] if held["name"] == measure
    )
    return found


def _find_cells(context: LifecycleContext, measure: str, group: dict[str, str]) -> list[Any]:
    rows = _find_measure(context, measure)["rows"]
    matched = [row for row in rows if row["group"] == group]
    assert len(matched) == 1, rows
    cells: list[Any] = matched[0]["cells"]
    return cells


def _find_derived_value_results(context: LifecycleContext, name: str) -> list[Any]:
    compared = next(held for held in _body(context)["derived_values"] if held["name"] == name)
    results: list[Any] = compared["results"]
    return results


def _find_derived_value_rows(
    context: LifecycleContext, name: str, component: str | None = None
) -> list[dict[str, Any] | None]:
    rows: list[dict[str, Any] | None] = []
    for result in _find_derived_value_results(context, name):
        if result is None:
            rows.append(None)
            continue
        assert result["problem"] is None, result
        (row,) = [held for held in result["value"]["rows"] if held["component"] == component]
        rows.append(row)
    return rows


def _parse_totals(listed: str) -> list[float | None]:
    return [None if entry == _GAP else float(entry) for entry in _parse_names(listed)]


def _parse_series(listed: str) -> list[list[float]]:
    return [[float(value) for value in entry.split("then")] for entry in _parse_names(listed)]


def _assert_totals(cells: list[dict[str, Any] | None], listed: str) -> None:
    totals = [None if cell is None else cell["total"] for cell in cells]
    assert totals == [
        None if expected is None else pytest.approx(expected) for expected in _parse_totals(listed)
    ], cells


@given(
    parsers.parse(
        'a succeeded run of the two-bus network over "{labels}" in "{project}"/"{network}"'
    )
)
def _(lifecycle_context: LifecycleContext, labels: str, project: str, network: str) -> None:
    run_two_bus_network(lifecycle_context, project, network, timesteps=_parse_names(labels))


@given(parsers.parse('the run is kept as "{label}"'))
def _(
    lifecycle_context: LifecycleContext, comparison_context: ComparisonContext, label: str
) -> None:
    comparison_context.run_ids[label] = lifecycle_context.run_id


@when(parsers.parse('the Calliope run is kept as "{label}"'))
def _(
    comparison_context: ComparisonContext,
    calliope_solve_context: CalliopeSolveContext,
    label: str,
) -> None:
    comparison_context.run_ids[label] = calliope_solve_context.run_id


@when(parsers.parse('runs "{labels}" are compared'))
def _(
    lifecycle_context: LifecycleContext, comparison_context: ComparisonContext, labels: str
) -> None:
    _compare(lifecycle_context, comparison_context, labels)


@when(parsers.parse('runs "{labels}" are compared over time'))
def _(
    lifecycle_context: LifecycleContext, comparison_context: ComparisonContext, labels: str
) -> None:
    _compare(lifecycle_context, comparison_context, labels, over_time=True)


@when(parsers.parse('runs "{labels}" are compared by "{keys}"'))
def _(
    lifecycle_context: LifecycleContext,
    comparison_context: ComparisonContext,
    labels: str,
    keys: str,
) -> None:
    _compare(lifecycle_context, comparison_context, labels, group_by=_parse_names(keys))


@when(parsers.parse('runs "{labels}" are compared by nothing'))
def _(
    lifecycle_context: LifecycleContext, comparison_context: ComparisonContext, labels: str
) -> None:
    _compare(lifecycle_context, comparison_context, labels, group_by=[])


@then(parsers.parse('the comparison lists the runs "{labels}"'))
def _(
    lifecycle_context: LifecycleContext, comparison_context: ComparisonContext, labels: str
) -> None:
    listed = [compared["run"]["id"] for compared in _body(lifecycle_context)["runs"]]
    assert listed == [comparison_context.run_ids[label] for label in _parse_names(labels)]


@then(parsers.parse('the comparison holds one derived value, named "{name}"'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    assert [held["name"] for held in _body(lifecycle_context)["derived_values"]] == [name]


@then(parsers.parse('compared derived value "{name}" is "{listed}"'))
def _(lifecycle_context: LifecycleContext, name: str, listed: str) -> None:
    _assert_totals(_find_derived_value_rows(lifecycle_context, name), listed)


@then(parsers.parse('the compared derived value "{name}" of generator "{component}" is "{listed}"'))
def _(lifecycle_context: LifecycleContext, name: str, component: str, listed: str) -> None:
    _assert_totals(_find_derived_value_rows(lifecycle_context, name, component), listed)


@then(
    parsers.parse(
        'compared derived value "{name}" is not compared, because the runs are on different '
        "time axes"
    )
)
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    results = _find_derived_value_results(lifecycle_context, name)
    assert results
    for result in results:
        assert result["value"] is None, result
        assert result["problem"]["severity"] == "warning", result
        assert "different time axes" in result["problem"]["message"], result


@then(parsers.parse('the problem of compared derived value "{name}" has no position and no end'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    for result in _find_derived_value_results(lifecycle_context, name):
        problem = result["problem"]
        assert (problem["position"], problem["end"]) == (None, None), result


@then(parsers.parse('compared derived value "{name}" is "{listed}" over time'))
def _(lifecycle_context: LifecycleContext, name: str, listed: str) -> None:
    rows = _find_derived_value_rows(lifecycle_context, name)
    assert [None if row is None else row["values"] for row in rows] == [
        pytest.approx(series) for series in _parse_series(listed)
    ], rows


@then(parsers.parse('the compared "{measure}" of generator "{name}" is "{listed}"'))
def _(lifecycle_context: LifecycleContext, measure: str, name: str, listed: str) -> None:
    group = {"component_type": "Generator", "component": name}
    _assert_totals(_find_cells(lifecycle_context, measure, group), listed)


@then(parsers.parse('the compared "{measure}" of generator "{name}" is "{listed}" over time'))
def _(lifecycle_context: LifecycleContext, measure: str, name: str, listed: str) -> None:
    group = {"component_type": "Generator", "component": name}
    cells = _find_cells(lifecycle_context, measure, group)
    assert [None if cell is None else cell["values"] for cell in cells] == [
        pytest.approx(series) for series in _parse_series(listed)
    ], cells


@then(parsers.parse('the compared "{measure}" of group "{listed_group}" is "{listed}"'))
def _(lifecycle_context: LifecycleContext, measure: str, listed_group: str, listed: str) -> None:
    group = dict(zip(_body(lifecycle_context)["group_by"], _parse_names(listed_group), strict=True))
    _assert_totals(_find_cells(lifecycle_context, measure, group), listed)


@then(
    parsers.parse(
        'the compared "{measure}" of the whole run holds a value for "{held}" and a gap for "{gap}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    comparison_context: ComparisonContext,
    measure: str,
    held: str,
    gap: str,
) -> None:
    order = [compared["run"]["id"] for compared in _body(lifecycle_context)["runs"]]
    cells = dict(zip(order, _find_cells(lifecycle_context, measure, {}), strict=True))
    assert cells[comparison_context.run_ids[held]] is not None, cells
    assert cells[comparison_context.run_ids[gap]] is None, cells


@then(parsers.parse('the "{measure}" is absent from "{label}" alone'))
def _(
    lifecycle_context: LifecycleContext,
    comparison_context: ComparisonContext,
    measure: str,
    label: str,
) -> None:
    absent = _find_measure(lifecycle_context, measure)["absent_from"]
    assert absent == [comparison_context.run_ids[label]], absent


@then("the compared runs share no time axis")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["timesteps"] is None


@then(parsers.parse('the compared runs share the timesteps "{labels}"'))
def _(lifecycle_context: LifecycleContext, labels: str) -> None:
    assert _body(lifecycle_context)["timesteps"] == _parse_names(labels)


@then("no compared measure holds values per timestep")
def _(lifecycle_context: LifecycleContext) -> None:
    measures = _body(lifecycle_context)["measures"]
    measure_values = [
        cell["values"]
        for measure in measures
        for row in measure["rows"]
        for cell in row["cells"]
        if cell is not None
    ]
    assert measure_values
    assert all(values is None for values in measure_values), measures


@then(parsers.parse('the compared "{measure}" is in "{units}"'))
def _(lifecycle_context: LifecycleContext, measure: str, units: str) -> None:
    held = _find_measure(lifecycle_context, measure)["units"]
    assert held == _parse_names(units), held
