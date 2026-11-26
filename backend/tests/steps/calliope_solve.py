"""Steps for solving a Calliope network. A run is submitted and read over HTTP; a network
is imported from a file through Python, because no route imports one, and a run with
params is submitted through ``Network.solve``, because the run route takes none."""

from __future__ import annotations

import json
import math
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import pytest
import tz_ps_calliope  # noqa: F401  (registers the framework, as discovery would)
from httpx import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_calliope.attribute_names import build_attribute_name, parse_attribute_name
from tz_ps_models import InvalidSolveParamsError

from tests.steps.api_client import (
    PROJECT,
    build_client,
    components_url,
    create_network,
    create_project,
    get,
    network_url,
    poll_until_terminal,
    post,
    put,
)
from tests.steps.api_lifecycle import LifecycleContext
from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import get_runner, get_series_staging_space, get_warehouse
from tz_ps_conductor.network import Network

FRAMEWORK = "calliope"

URL_TOKENS = {"Global": "globals", "Node": "nodes", "Tech": "techs", "TechNode": "tech_nodes"}

TIMESTEPS = tuple(f"2005-01-01 {hour:02d}:00" for hour in range(24)) + tuple(
    f"2005-01-02 {hour:02d}:00" for hour in range(24)
)

# The notebook's two-region model: a gas plant in region1 serving demand in region2 over
# one transmission line, so ac has no TechNode.
NOTEBOOK_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Global", "name": "global", "objective": "min_cost_optimisation"},
    {"component_type": "Node", "name": "region1", "latitude": 40.0, "longitude": -2.0},
    {"component_type": "Node", "name": "region2", "latitude": 40.0, "longitude": 1.0},
    {
        "component_type": "Tech",
        "name": "ccgt",
        "base_tech": "supply",
        "carrier_out[carriers=power]": True,
        "flow_out_eff": 0.5,
        "cost_flow_cap[costs=monetary]": 750.0,
        "cost_flow_out[costs=monetary]": 0.02,
    },
    {
        "component_type": "Tech",
        "name": "demand_power",
        "base_tech": "demand",
        "carrier_in[carriers=power]": True,
    },
    {
        "component_type": "Tech",
        "name": "ac",
        "base_tech": "transmission",
        "carrier_in[carriers=power]": True,
        "carrier_out[carriers=power]": True,
        "link_from": "region1",
        "link_to": "region2",
        "flow_cap_max": 10000.0,
    },
    {
        "component_type": "TechNode",
        "name": "ccgt@region1",
        "tech": "ccgt",
        "node": "region1",
        "flow_cap_max": 30000.0,
    },
    {
        "component_type": "TechNode",
        "name": "demand_power@region2",
        "tech": "demand_power",
        "node": "region2",
        "sink_use_equals": 1000.0,
    },
)

_FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "calliope"
_NETWORK = "baseline"
_DEMAND = "demand_power@region2"


@dataclass
class CalliopeSolveContext:
    fixture: str = ""
    run_id: str = ""
    run: dict[str, Any] = field(default_factory=dict)
    held_before: set[tuple[str, str]] = field(default_factory=set)
    capacity: float | None = None
    refusal: str = ""
    direct: _DirectSolve | None = None


@pytest.fixture
def calliope_solve_context() -> CalliopeSolveContext:
    return CalliopeSolveContext()


def _client(context: LifecycleContext) -> Any:
    if context.client is None:
        context.client = build_client(context.stack)
    return context.client


def _project() -> Project:
    return Project.build_factory(get_warehouse(), get_series_staging_space()).get(PROJECT)


def _list_held(context: LifecycleContext) -> set[tuple[str, str]]:
    return {
        (token, item["name"])
        for token in URL_TOKENS.values()
        for item in get(_client(context), components_url(token)).json()["items"]
    }


def _read_results(context: LifecycleContext, solve: CalliopeSolveContext) -> dict[str, Any]:
    response = get(_client(context), f"/api/runs/{solve.run_id}/results")
    assert response.status_code == 200, response.json()
    results: dict[str, Any] = response.json()
    return results


def _write_notebook_network(context: LifecycleContext, *, with_global: bool) -> None:
    """The notebook's network with its demand written as a 48-value series, as the
    notebook writes it: Calliope builds no model without a time-varying input."""
    client = _client(context)
    assert create_project(client).status_code == 201
    created = create_network(client, framework=FRAMEWORK, timesteps=TIMESTEPS)
    assert created.status_code == 201, created.json()
    for body in NOTEBOOK_COMPONENTS:
        if body["component_type"] == "Global" and not with_global:
            continue
        if body["name"] == _DEMAND:
            body = {key: value for key, value in body.items() if key != "sink_use_equals"}
        written = post(client, components_url(URL_TOKENS[body["component_type"]]), body)
        assert written.status_code == 201, written.json()
    url = f"{network_url()}/series/tech_nodes/sink_use_equals/{_DEMAND}"
    demand = put(client, url, {"values": [1000.0] * len(TIMESTEPS)})
    assert demand.status_code == 200, demand.json()


def _submit_and_poll(context: LifecycleContext, solve: CalliopeSolveContext) -> None:
    solve.held_before = _list_held(context)
    submitted = post(_client(context), f"{network_url()}/runs")
    assert submitted.status_code == 202, submitted.json()
    solve.run_id = submitted.json()["id"]
    solve.run = poll_until_terminal(_client(context), solve.run_id).json()


@dataclass(frozen=True)
class _DirectSolve:
    objective_name: str
    objective: float
    results: Any
    transmission: frozenset[str]


def _solve_directly(fixture: str) -> _DirectSolve:
    import calliope.model

    model = calliope.model.read_netcdf(_FIXTURES / f"{fixture}.nc")
    model.build(backend="highs")
    model.solve()
    base_tech = model.inputs["base_tech"].to_series()
    return _DirectSolve(
        objective_name=model.config.build.objective,
        objective=float(model.results[model.config.build.objective]),
        results=model.results,
        transmission=frozenset(base_tech[base_tech == "transmission"].index),
    )


def _read_direct_solve(solve: CalliopeSolveContext) -> _DirectSolve:
    if solve.direct is None:
        solve.direct = _solve_directly(solve.fixture)
    return solve.direct


@dataclass(frozen=True)
class _DirectValue:
    """One value of a direct solve's results, where Conductor places it: on a component of
    a url token, or in the solved version's metadata when ``token`` is None."""

    token: str | None
    component: str
    attribute: str
    values: list[float]


def _iterate_direct_values(direct: _DirectSolve) -> Iterator[_DirectValue]:
    for variable in direct.results.data_vars:
        array = direct.results[variable]
        # The objective is the run's, not a result placed on the network.
        if variable == direct.objective_name or not np.issubdtype(array.dtype, np.number):
            continue
        if not array.dims:
            yield _place(direct, str(variable), {}, [float(array)])
            continue
        dimensions = [name for name in array.dims if name != "timesteps"]
        flat = array.to_series()
        frame = flat.unstack("timesteps") if "timesteps" in array.dims else flat.to_frame()
        frame = frame.dropna(how="all")
        for index, row in frame.iterrows():
            labels = dict(
                zip(dimensions, index if isinstance(index, tuple) else (index,), strict=True)
            )
            yield _place(direct, str(variable), labels, [float(value) for value in row])


def _place(
    direct: _DirectSolve, variable: str, labels: dict[str, Any], values: list[float]
) -> _DirectValue:
    labels = {dimension: str(label) for dimension, label in labels.items()}
    tech, node = labels.pop("techs", None), labels.get("nodes")
    if tech is not None and node is not None and tech not in direct.transmission:
        labels.pop("nodes")
        token, component = URL_TOKENS["TechNode"], f"{tech}@{node}"
    elif tech is not None:
        token, component = URL_TOKENS["Tech"], tech
    elif node is not None:
        labels.pop("nodes")
        token, component = URL_TOKENS["Node"], node
    else:
        token, component = None, ""
    return _DirectValue(token, component, build_attribute_name(variable, labels), values)


@given(parsers.re(r'the Calliope example "(?P<fixture>[^"]+)" imported and saved(?:, with .+)?$'))
def _(
    lifecycle_context: LifecycleContext, calliope_solve_context: CalliopeSolveContext, fixture: str
) -> None:
    _client(lifecycle_context)
    network = Network.load_network_file("calliope", _FIXTURES / f"{fixture}.nc")
    network.name = _NETWORK
    project = Project.build_factory(get_warehouse(), get_series_staging_space()).create(PROJECT)
    project.save_network(network, title="import")
    calliope_solve_context.fixture = fixture


@given(
    parsers.re(
        r"the notebook network with its demand as a series, "
        r"(?P<variant>as the two-region notebook builds it|built without its Global)$"
    )
)
def _(lifecycle_context: LifecycleContext, variant: str) -> None:
    _write_notebook_network(
        lifecycle_context, with_global=variant == "as the two-region notebook builds it"
    )


def update_in_a_batch(
    context: LifecycleContext, token: str, name: str, patch: dict[str, Any]
) -> Response:
    operation = {"op": "update", "type": token, "name": name, "body": patch}
    return post(_client(context), f"{network_url()}/components:batch", {"operations": [operation]})


@given(
    parsers.re(
        r"the notebook network with its demand as a series, with ccgt flow_cap_max "
        r"(?P<capacity>[\d.]+) against a demand of 1000$"
    )
)
def _(lifecycle_context: LifecycleContext, capacity: str) -> None:
    _write_notebook_network(lifecycle_context, with_global=True)
    patched = update_in_a_batch(
        lifecycle_context, "tech_nodes", "ccgt@region1", {"flow_cap_max": float(capacity)}
    )
    assert patched.status_code == 200, patched.json()


@given(parsers.re(r"Global ensure_feasibility (?P<setting>true|false)$"))
def _(lifecycle_context: LifecycleContext, setting: str) -> None:
    body = {"ensure_feasibility": json.loads(setting)}
    patched = update_in_a_batch(lifecycle_context, "globals", "global", body)
    assert patched.status_code == 200, patched.json()


@when("a client submits a run for the Calliope network and polls it to completion")
def _(lifecycle_context: LifecycleContext, calliope_solve_context: CalliopeSolveContext) -> None:
    _submit_and_poll(lifecycle_context, calliope_solve_context)


@when(
    parsers.re(
        r"a run is submitted for the Calliope network with params (?P<params>\{.*\}) and "
        r"polled to completion$"
    )
)
def _(
    lifecycle_context: LifecycleContext, calliope_solve_context: CalliopeSolveContext, params: str
) -> None:
    network = _project().get_network(_NETWORK)
    calliope_solve_context.run_id = network.solve(params=json.loads(params)).run_id
    calliope_solve_context.run = poll_until_terminal(
        _client(lifecycle_context), calliope_solve_context.run_id
    ).json()


@when(
    parsers.re(
        r"a run is submitted for the Calliope network with params (?P<params>\{.*\}) and "
        r"refused$"
    )
)
def _(calliope_solve_context: CalliopeSolveContext, params: str) -> None:
    network = _project().get_network(_NETWORK)
    with pytest.raises(InvalidSolveParamsError) as refused:
        network.solve(params=json.loads(params))
    calliope_solve_context.refusal = str(refused.value)


@then(parsers.re(r'the submission names "(?P<named>[^"]+)"$'))
def _(calliope_solve_context: CalliopeSolveContext, named: str) -> None:
    assert named in calliope_solve_context.refusal, calliope_solve_context.refusal


@then("the Calliope run succeeds")
def _(calliope_solve_context: CalliopeSolveContext) -> None:
    assert calliope_solve_context.run["status"] == "succeeded", calliope_solve_context.run


@then(parsers.re(r'the Calliope run fails with failure reason "(?P<reason>[^"]+)"$'))
def _(calliope_solve_context: CalliopeSolveContext, reason: str) -> None:
    run = calliope_solve_context.run
    assert (run["status"], run["failure_reason"]) == ("failed", reason), run


@then(parsers.re(r'the run\'s error names "(?P<named>[^"]+)"$'))
def _(calliope_solve_context: CalliopeSolveContext, named: str) -> None:
    assert named in calliope_solve_context.run["error"], calliope_solve_context.run


@then("its objective equals a direct Calliope 0.7.0 HiGHS solve of the same file to 1e-6 relative")
def _(calliope_solve_context: CalliopeSolveContext) -> None:
    expected = _read_direct_solve(calliope_solve_context).objective
    objective = calliope_solve_context.run["objective"]
    assert objective == pytest.approx(expected, rel=1e-6), (objective, expected)


@then("every result it reads back equals the direct solve's to 1e-6 relative")
def _(lifecycle_context: LifecycleContext, calliope_solve_context: CalliopeSolveContext) -> None:
    outputs = _read_results(lifecycle_context, calliope_solve_context)["outputs"]
    metadata = _project().get_results(_NETWORK).model.metadata
    problems: list[str] = []
    expected_held: set[tuple[str, str, str]] = set()
    for value in _iterate_direct_values(_read_direct_solve(calliope_solve_context)):
        location = f"{value.token or 'metadata'}.{value.component}.{value.attribute}"
        reported = _find_reported(outputs, metadata, value)
        if any(math.isnan(number) for number in value.values):
            # The results read leaves out a series holding a NaN, whole.
            if reported is not None:
                problems.append(f"{location} holds a NaN and is reported")
            continue
        if value.token is not None:
            expected_held.add((value.token, value.attribute, value.component))
        if reported is None:
            problems.append(f"{location} is missing")
            continue
        if len(reported) != len(value.values):
            problems.append(f"{location} holds {len(reported)} values, not {len(value.values)}")
            continue
        mismatched = [
            index
            for index, (read, solved) in enumerate(zip(reported, value.values, strict=True))
            if read != pytest.approx(solved, rel=1e-6)
        ]
        if mismatched:
            first = mismatched[0]
            problems.append(
                f"{location} differs at {len(mismatched)} values, first at index {first}: "
                f"{reported[first]} against {value.values[first]}"
            )
    reported_held = {
        (token, attribute, component)
        for token, by_attribute in outputs.items()
        for attribute, by_component in by_attribute.items()
        for component in by_component
    }
    problems += [
        f"{token}.{component}.{attribute} is not in the direct results"
        for token, attribute, component in sorted(reported_held - expected_held)
    ]
    assert expected_held, "the direct results hold nothing to compare"
    assert problems == [], "\n".join(problems)


def _find_reported(
    outputs: dict[str, Any], metadata: dict[str, Any], value: _DirectValue
) -> list[float] | None:
    if value.token is None:
        held = metadata.get(value.attribute)
        return None if held is None else [float(held)]
    found: float | list[float] | None = (
        outputs.get(value.token, {}).get(value.attribute, {}).get(value.component)
    )
    return [found] if isinstance(found, float | int) else found


@then(
    "each TechNode reads back flow_cap and a flow_out series for every carrier its Tech "
    "holds true in carrier_out"
)
def _(lifecycle_context: LifecycleContext, calliope_solve_context: CalliopeSolveContext) -> None:
    client = _client(lifecycle_context)
    techs = {item["name"]: item for item in get(client, components_url("techs")).json()["items"]}
    tech_nodes = get(client, components_url("tech_nodes")).json()["items"]
    results = _read_results(lifecycle_context, calliope_solve_context)
    outputs = results["outputs"]["tech_nodes"]
    checked = 0
    for tech_node in tech_nodes:
        for carrier in _list_carriers_out(techs[tech_node["tech"]]):
            capacity = outputs[f"flow_cap[carriers={carrier}]"][tech_node["name"]]
            flows = outputs[f"flow_out[carriers={carrier}]"][tech_node["name"]]
            assert len(flows) == len(results["snapshots"])
            assert isinstance(capacity, float | int), capacity
            checked += 1
    assert checked > 0


def _list_carriers_out(tech: dict[str, Any]) -> list[str]:
    carriers = []
    for attribute, value in tech.items():
        if attribute.startswith("carrier_out[") and value is True:
            carriers.append(dict(parse_attribute_name(attribute).dimensions)["carriers"])
    return carriers


@then(parsers.re(r'"(?P<attribute>[^"]+)" is a numeric metadata entry of the solved version$'))
def _(calliope_solve_context: CalliopeSolveContext, attribute: str) -> None:
    solved = _project().get_results(_NETWORK)
    value = solved.model.metadata[attribute]
    assert isinstance(value, float) and math.isfinite(value), value


@then(parsers.re(r'the run result lists "(?P<attribute>[^"]+)" as a run attribute$'))
def _(calliope_solve_context: CalliopeSolveContext, attribute: str) -> None:
    result = get_runner().get_result(calliope_solve_context.run_id)
    assert isinstance(result.attribute(attribute), float)


@then("no component was added by the solve")
def _(lifecycle_context: LifecycleContext, calliope_solve_context: CalliopeSolveContext) -> None:
    assert _list_held(lifecycle_context) == calliope_solve_context.held_before


@then(
    parsers.re(
        r'Tech "(?P<tech>[^"]+)" reads back "(?P<first>[^"]+)" and "(?P<second>[^"]+)" with '
        r"different values$"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    calliope_solve_context: CalliopeSolveContext,
    tech: str,
    first: str,
    second: str,
) -> None:
    outputs = _read_results(lifecycle_context, calliope_solve_context)["outputs"]["techs"]
    assert outputs[first][tech] != outputs[second][tech]


@then(parsers.re(r'every output of Tech "(?P<tech>[^"]+)" naming nodes names region1 or region2$'))
def _(
    lifecycle_context: LifecycleContext, calliope_solve_context: CalliopeSolveContext, tech: str
) -> None:
    outputs = _read_results(lifecycle_context, calliope_solve_context)["outputs"]["techs"]
    named = {
        dict(parse_attribute_name(attribute).dimensions).get("nodes")
        for attribute, by_component in outputs.items()
        if tech in by_component
    }
    assert named - {None} == {"region1", "region2"}


@then(
    parsers.re(
        r'the Calliope run succeeds and Node "(?P<node>[^"]+)" reads back an '
        r'"(?P<attribute>[^"]+)" series with a value above 0$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    calliope_solve_context: CalliopeSolveContext,
    node: str,
    attribute: str,
) -> None:
    assert calliope_solve_context.run["status"] == "succeeded", calliope_solve_context.run
    outputs = _read_results(lifecycle_context, calliope_solve_context)["outputs"]["nodes"]
    assert max(outputs[attribute][node]) > 0
