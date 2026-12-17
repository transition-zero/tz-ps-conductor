from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import StorageConfig, build_solved_network_writer
from tz_ps_ports import NetworkHandover
from tz_ps_runner import HandoverSpace, LocalProcessSolver

from tests.steps.api_client import (
    add_components,
    create_network,
    create_project,
    network_url,
    patch_bytes,
    poll_until_terminal,
    post,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import (
    get_config,
    get_measures_retry_token,
    get_object_store,
    get_runner,
    get_warehouse,
)
from tz_ps_conductor.measures_backfill import (
    MEASURES_JOB,
    MeasuresBackfill,
    list_failed_measures,
)

TWO_BUS_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "north"},
    {"component_type": "Bus", "name": "south"},
    {
        "component_type": "Generator",
        "name": "gas_north",
        "bus": "north",
        "carrier": "gas",
        "p_nom": 100.0,
        "marginal_cost": 50.0,
    },
    {
        "component_type": "Generator",
        "name": "gas_south",
        "bus": "south",
        "carrier": "gas",
        "p_nom": 100.0,
        "marginal_cost": 60.0,
    },
    {
        "component_type": "Generator",
        "name": "wind_north",
        "bus": "north",
        "carrier": "wind",
        "p_nom": 20.0,
        "marginal_cost": 0.0,
    },
    {"component_type": "Load", "name": "north_load", "bus": "north", "p_set": 30.0},
    {"component_type": "Load", "name": "south_load", "bus": "south", "p_set": 10.0},
    {
        "component_type": "Link",
        "name": "north_south",
        "bus0": "north",
        "bus1": "south",
        "p_nom": 100.0,
        "p_min_pu": -1.0,
    },
)


@dataclass
class MeasuresContext:
    by_component: dict[str, Any] = field(default_factory=dict)
    """The last query by component, kept to check a grouped query against."""


@pytest.fixture
def measures_context() -> MeasuresContext:
    return MeasuresContext()


def _query(context: LifecycleContext, body: dict[str, Any], run_id: str | None = None) -> None:
    url = f"/api/runs/{run_id or context.run_id}/measures:query"
    context.response = post(_client(context), url, body)


def _find_measure(context: LifecycleContext, measure: str) -> dict[str, Any]:
    found: dict[str, Any] = next(
        held for held in _body(context)["measures"] if held["name"] == measure
    )
    return found


def _find_row(context: LifecycleContext, measure: str, group: dict[str, str]) -> dict[str, Any]:
    rows = _find_measure(context, measure)["rows"]
    matched = [row for row in rows if row["group"] == group]
    assert len(matched) == 1, rows
    row: dict[str, Any] = matched[0]
    return row


def _parse_names(listed: str) -> list[str]:
    return [name.strip() for name in listed.split(",")]


def _build_group(context: LifecycleContext, listed: str) -> dict[str, str]:
    return dict(zip(_body(context)["group_by"], _parse_names(listed), strict=True))


@given(
    parsers.parse(
        'a succeeded run of the two-bus network in "{project}"/"{network}" solved before measures'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    project: str,
    network: str,
) -> None:
    """The solve's output handover names no run values object, as every one did before
    measures. The backfill the server queued at start-up listed no run, so it stays so."""
    build_output_handover = HandoverSpace.build_output_handover

    def build_without_run_values(
        space: HandoverSpace, job_id: str, attempt: int, **_: Any
    ) -> NetworkHandover:
        record = build_output_handover(space, job_id, attempt, holds_a_dimension=False).as_record()
        return space.build_handover_from_record(record.model_copy(update={"run_values": None}))

    with monkeypatch.context() as patched:
        patched.setattr(HandoverSpace, "build_output_handover", build_without_run_values)
        run_two_bus_network(lifecycle_context, project, network)


def _run_the_measures_job(backfill: MeasuresBackfill) -> None:
    """Every part of one firing, as the engine runs them."""
    while backfill.run_scheduled_job(MEASURES_JOB.name):
        pass


def _build_handovers() -> HandoverSpace:
    return HandoverSpace(get_object_store(), build_solved_network_writer(get_config(StorageConfig)))


@given("a backfill that could not work out the run's measures")
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(solver: LocalProcessSolver, request: object) -> None:
        raise RuntimeError("the solve process ran out of memory")

    runner = get_runner()
    backfill = MeasuresBackfill(
        get_warehouse(), runner.solvers, _build_handovers(), get_measures_retry_token()
    )
    key, version = runner.get_authored_version(lifecycle_context.run_id)
    with monkeypatch.context() as patched:
        patched.setattr(LocalProcessSolver, "write_measures", fail)
        _run_the_measures_job(backfill)
    assert list_failed_measures(
        runner.networks, key, version, runner.solvers, retry_token=get_measures_retry_token()
    )


@given("a backfill that works out the run's measures while the results are read")
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch) -> None:
    runner = get_runner()
    backfill = MeasuresBackfill(
        get_warehouse(), runner.solvers, _build_handovers(), get_measures_retry_token()
    )
    read_run_values = type(runner).read_run_values
    calculate_derived_values = Project.calculate_derived_values
    published: list[bool] = []

    def publish_once() -> None:
        if not published:
            published.append(True)
            _run_the_measures_job(backfill)

    def read_then_publish(self: Any, *args: Any, **kwargs: Any) -> Any:
        result = read_run_values(self, *args, **kwargs)
        publish_once()
        return result

    def calculate_then_publish(self: Any, *args: Any, **kwargs: Any) -> Any:
        result = calculate_derived_values(self, *args, **kwargs)
        publish_once()
        return result

    monkeypatch.setattr(type(runner), "read_run_values", read_then_publish)
    monkeypatch.setattr(Project, "calculate_derived_values", calculate_then_publish)


@given("the measure failures appear only after the first read of them")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    networks_type = type(get_runner().networks)
    list_measure_failures = networks_type.list_measure_failures
    reads: list[bool] = []

    def list_after_first_read(self: Any, *args: Any, **kwargs: Any) -> Any:
        failures = list_measure_failures(self, *args, **kwargs)
        if not reads:
            reads.append(True)
            return []
        return failures

    monkeypatch.setattr(networks_type, "list_measure_failures", list_after_first_read)


def run_two_bus_network(
    lifecycle_context: LifecycleContext,
    project: str,
    network: str,
    extra_components: Sequence[dict[str, Any]] = (),
    series_change: dict[str, Any] | None = None,
    timesteps: Sequence[str] = ("t0", "t1"),
) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    create_network(client, project, network, timesteps=timesteps)
    added = add_components(client, (*TWO_BUS_COMPONENTS, *extra_components), project, network)
    assert all(response.status_code == 201 for response in added), [
        response.json() for response in added
    ]
    if series_change is not None:
        patched = patch_bytes(
            client,
            f"{network_url(project, network)}/series",
            json.dumps(series_change).encode("utf-8"),
            "application/json",
        )
        assert patched.is_success, patched.json()
    lifecycle_context.run_id = post(client, f"{network_url(project, network)}/runs").json()["id"]
    finished = poll_until_terminal(client, lifecycle_context.run_id)
    assert finished.json()["status"] == "succeeded", finished.json()


@given(parsers.parse('a succeeded run of the two-bus network in "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    run_two_bus_network(lifecycle_context, project, network)


@given(parsers.parse('a later succeeded run of "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    """The run the scenario names stays the earlier one."""
    client = _client(lifecycle_context)
    later = post(client, f"{network_url(project, network)}/runs").json()["id"]
    finished = poll_until_terminal(client, later)
    assert finished.json()["status"] == "succeeded", finished.json()


@given(
    parsers.parse(
        "a succeeded run of the two-bus network with the extra components {extra} "
        'in "{project}"/"{network}"'
    )
)
def _(lifecycle_context: LifecycleContext, extra: str, project: str, network: str) -> None:
    run_two_bus_network(lifecycle_context, project, network, json.loads(extra))


@given(
    parsers.parse(
        "a succeeded run of the two-bus network with the series change {series} "
        'and the extra components {extra} in "{project}"/"{network}"'
    )
)
def _(
    lifecycle_context: LifecycleContext, series: str, extra: str, project: str, network: str
) -> None:
    run_two_bus_network(lifecycle_context, project, network, json.loads(extra), json.loads(series))


@when(parsers.parse('the run\'s "{measure}" is queried by component'))
def _(lifecycle_context: LifecycleContext, measures_context: MeasuresContext, measure: str) -> None:
    _query(lifecycle_context, {"measures": [measure]})
    if lifecycle_context.response is not None and lifecycle_context.response.is_success:
        measures_context.by_component = _body(lifecycle_context)


@when(parsers.parse('the run\'s "{measure}" is queried by "{keys}" where "{key}" is "{value}"'))
def _(lifecycle_context: LifecycleContext, measure: str, keys: str, key: str, value: str) -> None:
    body = {"measures": [measure], "group_by": _parse_names(keys), "filters": {key: [value]}}
    _query(lifecycle_context, body)


@when(parsers.parse('the run\'s "{measure}" is queried by "{keys}" over time'))
def _(lifecycle_context: LifecycleContext, measure: str, keys: str) -> None:
    body = {"measures": [measure], "group_by": _parse_names(keys), "over_time": True}
    _query(lifecycle_context, body)


@when("every measure of the run is queried")
def _(lifecycle_context: LifecycleContext) -> None:
    _query(lifecycle_context, {})


@when(parsers.parse('the measures of run "{run_id}" are queried'))
def _(lifecycle_context: LifecycleContext, run_id: str) -> None:
    _query(lifecycle_context, {}, run_id)


@then(parsers.parse('the "{measure}" is in "{unit}" over "{dimensions}"'))
def _(lifecycle_context: LifecycleContext, measure: str, unit: str, dimensions: str) -> None:
    held = _find_measure(lifecycle_context, measure)
    assert (held["unit"], held["dimensions"]) == (unit, _parse_names(dimensions)), held


@then(parsers.parse('generator "{name}" has a "{measure}" of {total:g}'))
def _(lifecycle_context: LifecycleContext, name: str, measure: str, total: float) -> None:
    group = {"component_type": "Generator", "component": name}
    assert _find_row(lifecycle_context, measure, group)["total"] == pytest.approx(total)


@then(parsers.parse('group "{listed}" has a "{measure}" of {first:g} then {second:g}'))
def _(
    lifecycle_context: LifecycleContext, listed: str, measure: str, first: float, second: float
) -> None:
    row = _find_row(lifecycle_context, measure, _build_group(lifecycle_context, listed))
    assert row["values"] == pytest.approx([first, second]), row


@then(parsers.parse('group "{listed}" has a "{measure}" of {total:g}'))
def _(lifecycle_context: LifecycleContext, listed: str, measure: str, total: float) -> None:
    row = _find_row(lifecycle_context, measure, _build_group(lifecycle_context, listed))
    assert row["total"] == pytest.approx(total), row


@then(parsers.parse('group "{listed}" has an "{measure}" of {total:g} and no values per timestep'))
def _(lifecycle_context: LifecycleContext, listed: str, measure: str, total: float) -> None:
    row = _find_row(lifecycle_context, measure, _build_group(lifecycle_context, listed))
    assert (row["total"], row["values"]) == (pytest.approx(total), None), row


@then(parsers.parse("each group's \"{measure}\" is the sum of its components' rows"))
def _(lifecycle_context: LifecycleContext, measures_context: MeasuresContext, measure: str) -> None:
    keys = _body(lifecycle_context)["group_by"]
    attributes = {
        (component["component_type"], component["name"]): component
        for component in TWO_BUS_COMPONENTS
    }
    component_rows = next(
        held for held in measures_context.by_component["measures"] if held["name"] == measure
    )["rows"]
    grouped = _find_measure(lifecycle_context, measure)["rows"]
    assert grouped
    for row in grouped:
        summed = sum(
            component["total"]
            for component in component_rows
            if {
                key: attributes[
                    (component["group"]["component_type"], component["group"]["component"])
                ].get(key)
                for key in keys
            }
            == row["group"]
        )
        assert row["total"] == pytest.approx(summed), (row, component_rows)


@then(parsers.parse('the measures name the timesteps "{labels}"'))
def _(lifecycle_context: LifecycleContext, labels: str) -> None:
    assert _body(lifecycle_context)["timesteps"] == _parse_names(labels)


@then(parsers.parse('the measures are "{names}"'))
def _(lifecycle_context: LifecycleContext, names: str) -> None:
    answered = [held["name"] for held in _body(lifecycle_context)["measures"]]
    assert answered == _parse_names(names)


@then("the measures are in these units")
def _(lifecycle_context: LifecycleContext, datatable: list[list[str]]) -> None:
    header, *rows = datatable
    assert header == ["measure", "unit"], header
    answered = [[held["name"], held["unit"]] for held in _body(lifecycle_context)["measures"]]
    assert answered == rows, answered


@then(parsers.parse('the "{measure}" has one group for each of "{values}"'))
def _(lifecycle_context: LifecycleContext, measure: str, values: str) -> None:
    (key,) = _body(lifecycle_context)["group_by"]
    groups = [row["group"][key] for row in _find_measure(lifecycle_context, measure)["rows"]]
    assert groups == _parse_names(values), groups


@then(parsers.parse('every "{measure}" group\'s "{key}" is "{value}"'))
def _(lifecycle_context: LifecycleContext, measure: str, key: str, value: str) -> None:
    rows = _find_measure(lifecycle_context, measure)["rows"]
    assert rows
    assert {row["group"][key] for row in rows} == {value}, rows


@then(parsers.parse('the measures still being computed are "{measures}"'))
def _(lifecycle_context: LifecycleContext, measures: str) -> None:
    assert _body(lifecycle_context)["measures_computing"] == _parse_names(measures)


@then("no measure is unavailable")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["measures_unavailable"] == []


@then("no measure is still being computed")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["measures_computing"] == []


@then(parsers.parse('the "{measure}" has no rows'))
def _(lifecycle_context: LifecycleContext, measure: str) -> None:
    assert _find_measure(lifecycle_context, measure)["rows"] == []


@then(
    parsers.parse(
        'the measures unavailable are "{measures}", each for the reason "{reason}" saying '
        '"{detail}"'
    )
)
def _(lifecycle_context: LifecycleContext, measures: str, reason: str, detail: str) -> None:
    unavailable = _body(lifecycle_context)["measures_unavailable"]
    assert [held["name"] for held in unavailable] == _parse_names(measures)
    assert {held["reason"] for held in unavailable} == {reason}
    assert all(detail in held["detail"] for held in unavailable), unavailable


@then("no measure is both still being computed and unavailable")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    unavailable = {held["name"] for held in body["measures_unavailable"]}
    assert not unavailable & set(body["measures_computing"]), body
