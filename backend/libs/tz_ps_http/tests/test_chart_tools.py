from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from dataclasses import replace
from typing import Any

import anyio
import pytest
import tz_ps_pypsa
from fastapi.testclient import TestClient
from mcp import Client
from mcp.client.extension import ClientExtension
from mcp.server.apps import APP_MIME_TYPE, EXTENSION_ID
from mcp.types import CallToolResult, TextContent, TextResourceContents, Tool
from tz_ps_http.app import build_app
from tz_ps_http.mcp import McpSettings, build_mcp_server
from tz_ps_http.mcp.chart_tools import CHART_VIEW_URI
from tz_ps_models import (
    Aggregate,
    Framework,
    GroupLook,
    Measure,
    OverTime,
    PanelQuery,
    ValueQuery,
    ViewPreset,
)
from tz_ps_models.query_body import ValueFilter
from tz_ps_testing.three_node import THREE_NODE_TIMESTEPS, build_three_node_components

from tz_ps_conductor import Network, Project, dependencies
from tz_ps_conductor.dependencies import get_read_limits
from tz_ps_conductor.errors import QueryTooLargeError
from tz_ps_conductor.read_limits import ReadBudget
from tz_ps_conductor.value_queries import PlannedValues

CallTool = Callable[..., CallToolResult]
_NETWORK = {"project": "aus", "network": "grid"}
_VIEW = "<!doctype html><title>view</title>"
_GAS = {"color": "#e05b09", "nice_name": "Gas"}


class _ShowsViews(ClientExtension):
    identifier = EXTENSION_ID

    def settings(self) -> dict[str, Any]:
        return {"mimeTypes": [APP_MIME_TYPE]}


def _text(result: CallToolResult) -> str:
    return " ".join(block.text for block in result.content if isinstance(block, TextContent))


def _content(result: CallToolResult) -> Any:
    assert not result.is_error, _text(result)
    return result.structured_content


def _find_group_values(values: dict[str, Any]) -> dict[str | None, float]:
    """Each group of the first key with its value, for an answer of one key."""
    (key,) = values["keys"]
    (series,) = values["series"]
    return dict(zip(key["values"], series["values"], strict=True))


@pytest.fixture
def three_node() -> None:
    built = Network(name="grid", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = list(THREE_NODE_TIMESTEPS)
    built.add_component("Carrier", "gas", **_GAS)
    for body in build_three_node_components():
        attributes = {
            key: value for key, value in body.items() if key not in ("component_type", "name")
        }
        built.add_component(body["component_type"], body["name"], **attributes)
    Project.create("aus").save_network(built, title="create network")


def _call_with_view(
    settings: McpSettings, arguments: dict[str, Any], *, shows_views: bool
) -> CallToolResult:
    async def run() -> CallToolResult:
        extensions = [_ShowsViews()] if shows_views else None
        async with Client(build_mcp_server(settings), extensions=extensions) as client:
            return await client.call_tool("show_chart", arguments)

    return anyio.run(run)


@pytest.mark.usefixtures("three_node")
def test_an_input_is_grouped_by_the_first_key(call_tool: CallTool) -> None:
    # Act
    chart = _content(
        call_tool(
            "show_chart",
            {
                **_NETWORK,
                "expression": "Generator.p_nom",
                "chart_type": "column",
                "group_by": ["carrier"],
            },
        )
    )

    # Assert
    assert chart["values"]["unit"] == "MW"
    assert chart["values"]["results_run_id"] is None
    assert _find_group_values(chart["values"]) == {"gas": 200.0, "solar": 0.0, "wind": 0.0}
    assert chart["bucket_labels"] is None
    assert chart["bucket_maxima"] is None
    assert chart["notes"] == []


class _RecordedBudget(ReadBudget):
    def __init__(self, total_bytes: int) -> None:
        super().__init__(total_bytes)
        self.reserved: list[int] = []

    async def run_read[T](self, size_bytes: int, read: Callable[[], T]) -> T:
        self.reserved.append(size_bytes)
        return await super().run_read(size_bytes, read)


@pytest.mark.usefixtures("three_node")
def test_a_chart_reserves_its_read_from_the_read_budget_as_a_value_query_does(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    limits = get_read_limits()
    budget = _RecordedBudget(limits.budget_bytes)
    monkeypatch.setattr(dependencies, "_read_budget", budget)
    arguments = {"expression": "Generator.p_nom", "chart_type": "column", "group_by": ["carrier"]}

    # Act
    chart = _content(call_tool("show_chart", {**_NETWORK, **arguments}))

    # Assert
    carriers = len(chart["values"]["keys"][0]["values"])
    assert budget.reserved == [limits.calculate_reservation_bytes(carriers)]


@pytest.mark.usefixtures("three_node")
def test_a_period_longer_than_max_points_is_cut_into_buckets_of_means(
    call_tool: CallTool,
) -> None:
    # Act
    chart = _content(
        call_tool(
            "show_chart",
            {
                **_NETWORK,
                "expression": "Load.p_set",
                "chart_type": "line",
                "group_by": ["time"],
                "over_time": "mean",
                "max_points": 2,
            },
        )
    )

    # Assert
    time = chart["values"]["time"]
    assert time["starts"] == [0, 1]
    assert time["reduced_by"] == "mean"
    (series,) = chart["values"]["series"]
    assert series["values"] == [80.0, 100.0]
    assert chart["bucket_labels"] == ["t0", "t1"]


@pytest.mark.usefixtures("three_node")
def test_a_period_no_longer_than_max_points_keeps_every_timestep(call_tool: CallTool) -> None:
    # Act
    chart = _content(
        call_tool(
            "show_chart",
            {
                **_NETWORK,
                "expression": "Load.p_set",
                "chart_type": "line",
                "group_by": ["time"],
                "max_points": 3,
            },
        )
    )

    # Assert
    (series,) = chart["values"]["series"]
    assert series["values"] == [80.0, 120.0, 80.0]
    assert chart["bucket_labels"] == list(THREE_NODE_TIMESTEPS)
    assert chart["bucket_maxima"] is None


_LOAD_IN_TWO_BUCKETS = {
    **_NETWORK,
    "expression": "Load.p_set",
    "chart_type": "line",
    "over_time": "mean",
    "max_points": 2,
}


@pytest.mark.usefixtures("three_node")
def test_a_bucketed_chart_answers_the_highest_timestep_of_each_bucket(
    call_tool: CallTool,
) -> None:
    # Act
    chart = _content(call_tool("show_chart", {**_LOAD_IN_TWO_BUCKETS, "group_by": ["time"]}))

    # Assert
    (series,) = chart["values"]["series"]
    assert series["values"] == [80.0, 100.0]
    assert chart["bucket_maxima"] == [[80.0, 120.0]]


@pytest.mark.usefixtures("three_node")
def test_the_bucket_maxima_are_in_the_order_of_the_series(call_tool: CallTool) -> None:
    # Act
    chart = _content(call_tool("show_chart", {**_LOAD_IN_TWO_BUCKETS, "group_by": ["time", "bus"]}))

    # Assert
    (buses,) = chart["values"]["keys"]
    maxima = {
        buses["values"][series["groups"][0]]: highest
        for series, highest in zip(chart["values"]["series"], chart["bucket_maxima"], strict=True)
    }
    assert maxima == {"VIC": [50.0, 80.0], "SA": [30.0, 40.0]}


@pytest.mark.usefixtures("three_node")
def test_the_bucket_maxima_of_a_stacked_sum_are_of_the_whole_value(call_tool: CallTool) -> None:
    # Arrange
    arguments = {
        **_LOAD_IN_TWO_BUCKETS,
        "expression": "Load.p_set - 60",
        "chart_type": "stacked-area",
        "over_time": "sum",
        "group_by": ["time"],
    }

    # Act
    chart = _content(call_tool("show_chart", arguments))

    # Assert
    (series,) = chart["values"]["series"]
    assert series["negative"] is not None
    assert chart["bucket_maxima"] == [[-40.0, 0.0]]


@pytest.mark.usefixtures("three_node")
def test_a_bucketed_chart_reserves_a_read_for_its_maxima_too(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    limits = get_read_limits()
    budget = _RecordedBudget(limits.budget_bytes)
    monkeypatch.setattr(dependencies, "_read_budget", budget)

    # Act
    _content(call_tool("show_chart", {**_LOAD_IN_TWO_BUCKETS, "group_by": ["time"]}))

    # Assert
    assert len(budget.reserved) == 2


@pytest.mark.usefixtures("three_node")
def test_maxima_too_large_to_read_are_left_out_and_a_note_says_so(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    read_value_plan = Project.read_value_plan

    def refuse_every_timestep(self: Project, name: str, query: ValueQuery, **named: Any) -> Any:
        if query.time.bucket_starts is None:
            raise QueryTooLargeError("the answer holds too many numbers")
        return read_value_plan(self, name, query, **named)

    monkeypatch.setattr(Project, "read_value_plan", refuse_every_timestep)

    # Act
    chart = _content(call_tool("show_chart", {**_LOAD_IN_TWO_BUCKETS, "group_by": ["time"]}))

    # Assert
    (series,) = chart["values"]["series"]
    assert series["values"] == [80.0, 100.0]
    assert chart["bucket_maxima"] is None
    (note,) = chart["notes"]
    assert "the answer holds too many numbers" in note


@pytest.mark.usefixtures("three_node")
def test_maxima_refused_during_the_read_leave_the_chart_usable(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    original = Project.read_planned_values

    def read(self: Project, plan: PlannedValues) -> Any:
        if plan.query.time.bucket_starts is None:
            raise QueryTooLargeError("maxima exceed the read budget")
        return original(self, plan)

    monkeypatch.setattr(Project, "read_planned_values", read)
    chart = _content(call_tool("show_chart", {**_LOAD_IN_TWO_BUCKETS, "group_by": ["time"]}))
    assert chart["bucket_maxima"] is None
    assert chart["values"]["series"][0]["values"] == [80, 100]
    assert "maxima exceed the read budget" in chart["notes"][0]


def test_bucket_maxima_cover_every_group_selected_by_the_bucket_means(call_tool: CallTool) -> None:
    built = Network(name="grid", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = ["t0", "t1", "t2"]
    built.add_component("Bus", "bus")
    for index in range(12):
        built.add_component("Load", f"peak-{index}", bus="bus", p_set=[4, 0, 0])
    built.add_component("Load", "steady", bus="bus", p_set=[0, 3, 3])
    Project.create("aus").save_network(built, title="create network")

    chart = _content(
        call_tool(
            "show_chart",
            {**_LOAD_IN_TWO_BUCKETS, "group_by": ["time", "component_type", "component"]},
        )
    )
    assert chart["bucket_maxima"] == [[4, 0]] * 12


def test_a_result_is_read_from_the_version_named_not_the_current_one(
    call_tool: CallTool, save_solved_network: Callable[..., str]
) -> None:
    # Arrange
    solved = save_solved_network(timesteps=("t0", "t1"), p={"gas": [3.0, 4.0]})
    project = Project.get("aus")
    edited = project.get_network("grid")
    edited.add_component("Bus", "south")
    project.save_network(edited, title="add a bus")
    arguments = {
        **_NETWORK,
        "expression": "Generator.p",
        "chart_type": "stacked-area",
        "group_by": ["time", "component"],
    }

    # Act
    chart = _content(call_tool("show_chart", {**arguments, "version_id": solved}))
    current = call_tool("show_chart", arguments)

    # Assert
    values = chart["values"]
    assert values["version_id"] == solved
    gas = values["keys"][0]["values"].index("gas")
    (series,) = [held for held in values["series"] if held["groups"] == [gas]]
    assert series["values"] == [3.0, 4.0]
    assert current.is_error, "the edit left the current version with no results"


@pytest.mark.usefixtures("three_node")
def test_a_result_of_a_version_with_no_results_is_refused(call_tool: CallTool) -> None:
    # Act
    result = call_tool(
        "show_chart",
        {
            **_NETWORK,
            "expression": "Generator.p",
            "chart_type": "line",
            "group_by": ["time"],
        },
    )

    # Assert
    assert result.is_error
    assert "has no results to report" in _text(result)


@pytest.mark.usefixtures("three_node")
def test_a_stacked_sum_splits_its_values_by_sign_and_a_column_does_not(
    call_tool: CallTool,
) -> None:
    # Arrange
    arguments = {**_NETWORK, "expression": "Generator.p_nom", "group_by": ["bus", "carrier"]}

    # Act
    stacked = _content(call_tool("show_chart", {**arguments, "chart_type": "stacked-column"}))
    column = _content(call_tool("show_chart", {**arguments, "chart_type": "column"}))

    # Assert
    assert all(series["negative"] is not None for series in stacked["values"]["series"])
    assert all(series["negative"] is None for series in column["values"]["series"])


@pytest.mark.usefixtures("three_node")
def test_a_key_no_component_holds_a_value_of_gets_a_note(call_tool: CallTool) -> None:
    # Act
    chart = _content(
        call_tool(
            "show_chart",
            {
                **_NETWORK,
                "expression": "Load.p_set",
                "chart_type": "column",
                "group_by": ["carrier"],
            },
        )
    )

    # Assert
    (note,) = chart["notes"]
    assert "'carrier'" in note


@pytest.mark.usefixtures("three_node")
def test_a_chart_grouped_by_carrier_answers_each_carrier_s_colour_and_name(
    call_tool: CallTool,
) -> None:
    # Arrange
    arguments = {**_NETWORK, "expression": "Generator.p_nom", "chart_type": "column"}

    # Act
    by_carrier = _content(call_tool("show_chart", {**arguments, "group_by": ["carrier"]}))
    by_bus = _content(call_tool("show_chart", {**arguments, "group_by": ["bus"]}))

    # Assert
    assert by_carrier["looks"] == [
        {"key": "carrier", "name": "gas", "color": "#e05b09", "label": "Gas"}
    ]
    assert by_bus["looks"] == []


@pytest.mark.usefixtures("three_node")
def test_the_looks_are_read_by_each_key_the_framework_declares(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    project = Project.get("aus")
    network = project.get_network("grid")
    network.add_component("Bus", "far", unit="#112233", location="Far away")
    network.add_component("Bus", "unused", unit="#445566", location="Unused")
    network.add_component("Generator", "far gas", bus="far", p_nom=1.0)
    project.save_network(network, title="add a generator")
    looks = {"bus": GroupLook("Bus", "unit", "location")}
    monkeypatch.setattr(tz_ps_pypsa.PyPSAFramework, "group_looks", looks)

    # Act
    chart = _content(
        call_tool(
            "show_chart",
            {
                **_NETWORK,
                "expression": "Generator.p_nom",
                "chart_type": "column",
                "group_by": ["bus", "carrier"],
            },
        )
    )

    # Assert
    assert {look["key"] for look in chart["looks"]} == {"bus"}
    assert {"key": "bus", "name": "far", "color": "#112233", "label": "Far away"} in chart["looks"]
    assert "unused" not in {look["name"] for look in chart["looks"]}


def test_a_framework_without_chart_filters_refuses_a_filtered_chart(
    register_stub_framework: Callable[..., Framework], call_tool: CallTool
) -> None:
    framework = register_stub_framework("acme-fw")
    Project.create("aus").save_network(Network("grid", framework.name), title="create")
    result = call_tool(
        "show_chart",
        {
            **_NETWORK,
            "chart_type": "column",
            "group_by": ["component"],
            "expression": "Panel.output",
            "filter": _GAS_AT_SA,
        },
    )
    assert result.is_error
    assert "acme-fw does not support chart filters" in _text(result)


def test_the_expressions_resource_holds_each_framework_s_own_measures_and_charts(
    register_stub_framework: Callable[..., Framework],
    monkeypatch: pytest.MonkeyPatch,
    ask_mcp: Callable[[Callable[[Client], Awaitable[Any]]], Any],
) -> None:
    # Arrange
    acme = register_stub_framework("acme-fw")
    sunshine = Measure(name="sunshine", description="", unit="MWh", is_over_time=True)
    output = ViewPreset(
        id="output",
        title="Output by zone",
        query=PanelQuery(expression="Panel.output", group_by=["zone"], aggregate=Aggregate.MEAN),
    )
    monkeypatch.setattr(type(acme), "measures", (sunshine,))
    counted = output.query.model_copy(update={"aggregate": Aggregate.COUNT})
    over_time = output.query.model_copy(update={"over_time": OverTime.MEAN})
    filtered = output.query.model_copy(update={"filter": ValueFilter(component_type="Panel")})
    presets = (
        output,
        output.model_copy(update={"title": "Counted", "query": counted}),
        output.model_copy(update={"title": "Filtered", "query": filtered}),
        output.model_copy(update={"title": "Reduced", "query": over_time}),
    )
    monkeypatch.setattr(type(acme), "view_presets", presets)

    async def read(client: Client) -> Any:
        [content] = (
            await client.read_resource("conductor://frameworks/acme-fw/expressions")
        ).contents
        assert isinstance(content, TextResourceContents)
        return json.loads(content.text)

    # Act
    resource = ask_mcp(read)

    # Assert
    assert [measure["name"] for measure in resource["measures"]] == ["sunshine"]
    assert resource["chart_examples"] == [
        "Output by zone = mean of Panel.output by zone",
        "Reduced = mean of Panel.output by zone, over_time mean",
    ]


@pytest.mark.usefixtures("three_node")
def test_the_schema_offers_every_aggregate_but_count_and_a_count_is_refused(
    call_tool: CallTool, tools: dict[str, Tool]
) -> None:
    # Act
    offered = tools["show_chart"].input_schema["properties"]["aggregate"]["enum"]
    result = call_tool(
        "show_chart",
        {
            **_NETWORK,
            "expression": "Generator.p_nom",
            "chart_type": "column",
            "aggregate": "count",
        },
    )

    # Assert
    assert offered == ["sum", "mean", "max", "min"]
    assert result.is_error


@pytest.mark.usefixtures("three_node")
def test_the_values_are_what_the_rest_api_answers_for_the_same_query(
    call_tool: CallTool,
) -> None:
    # Arrange
    query = {"expression": "Generator.p_nom", "group_by": ["carrier", "bus"]}

    # Act
    chart = _content(call_tool("show_chart", {**_NETWORK, **query, "chart_type": "stacked-column"}))
    answer = TestClient(build_app()).post(
        "/api/projects/aus/networks/grid/values:query",
        json={**query, "limits": {"carrier": {"count": 100}}, "split_by_sign": True},
    )

    # Assert
    assert answer.status_code == 200, answer.text
    assert chart["values"] == answer.json()


_GAS_AT_SA = {
    "component_type": "Generator",
    "conditions": [
        {"key": "carrier", "operator": "in", "values": ["gas"]},
        {"key": "bus", "operator": "in", "values": ["SA"]},
    ],
}


@pytest.mark.usefixtures("three_node")
def test_a_filter_keeps_only_the_components_that_meet_its_conditions(
    call_tool: CallTool,
) -> None:
    # Arrange
    query = {"expression": "Generator.marginal_cost", "group_by": ["component"]}

    # Act
    every = _content(call_tool("show_chart", {**_NETWORK, **query, "chart_type": "column"}))
    kept = _content(
        call_tool("show_chart", {**_NETWORK, **query, "chart_type": "column", "filter": _GAS_AT_SA})
    )

    # Assert
    assert set(_find_group_values(every["values"])) == {
        "sa_gas",
        "sa_solar",
        "vic_gas",
        "vic_wind",
    }
    assert _find_group_values(kept["values"]) == {"sa_gas": 70.0}


@pytest.mark.usefixtures("three_node")
def test_a_filter_answers_what_the_rest_api_answers_for_the_same_filter(
    call_tool: CallTool,
) -> None:
    # Arrange
    query = {
        "expression": "Generator.marginal_cost",
        "group_by": ["component"],
        "filter": {**_GAS_AT_SA, "match": "any"},
    }

    # Act
    chart = _content(call_tool("show_chart", {**_NETWORK, **query, "chart_type": "column"}))
    answer = TestClient(build_app()).post(
        "/api/projects/aus/networks/grid/values:query",
        json={**query, "limits": {"component": {"count": 100}}},
    )

    # Assert
    assert answer.status_code == 200, answer.text
    assert chart["values"] == answer.json()
    assert set(_find_group_values(chart["values"])) == {"sa_gas", "sa_solar", "vic_gas"}


@pytest.mark.usefixtures("three_node")
def test_a_filter_of_a_key_its_type_does_not_hold_is_refused_and_names_the_key(
    call_tool: CallTool,
) -> None:
    # Act
    result = call_tool(
        "show_chart",
        {
            **_NETWORK,
            "expression": "Generator.marginal_cost",
            "chart_type": "column",
            "group_by": ["component"],
            "filter": {
                "component_type": "Generator",
                "conditions": [{"key": "colour", "operator": "in", "values": ["red"]}],
            },
        },
    )

    # Assert
    assert result.is_error
    assert "colour" in _text(result)


@pytest.mark.usefixtures("three_node")
@pytest.mark.parametrize("chart_type", ["pie", "treemap"])
@pytest.mark.parametrize("group_by", [[], ["carrier", "bus"], ["time"]])
def test_a_share_chart_without_exactly_one_key_that_is_not_time_is_refused(
    call_tool: CallTool, chart_type: str, group_by: list[str]
) -> None:
    # Arrange
    arguments = {**_NETWORK, "expression": "Generator.p_nom", "chart_type": chart_type}

    # Act
    result = call_tool("show_chart", {**arguments, "group_by": group_by})
    by_carrier = _content(call_tool("show_chart", {**arguments, "group_by": ["carrier"]}))

    # Assert
    assert result.is_error
    assert f"a {chart_type} draws one part for each group of one key" in _text(result)
    assert _find_group_values(by_carrier["values"]) == {"gas": 200.0, "solar": 0.0, "wind": 0.0}


def test_the_first_key_keeps_its_100_largest_groups(call_tool: CallTool) -> None:
    # Arrange
    built = Network(name="grid", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.add_component("Bus", "north")
    for index in range(101):
        built.add_component("Generator", f"g{index}", bus="north", p_nom=float(index + 1))
    Project.create("aus").save_network(built, title="create network")

    # Act
    chart = _content(
        call_tool(
            "show_chart",
            {
                **_NETWORK,
                "expression": "Generator.p_nom",
                "chart_type": "bar",
                "group_by": ["component"],
            },
        )
    )

    # Assert
    (key,) = chart["values"]["keys"]
    assert len(key["values"]) == 100
    assert key["total"] == 101
    assert "g0" not in key["values"]


@pytest.mark.usefixtures("three_node")
def test_an_answer_over_the_response_cap_is_refused_and_names_what_to_send(
    call_tool: CallTool,
) -> None:
    # Act
    result = call_tool(
        "show_chart",
        {
            **_NETWORK,
            "expression": "Generator.p_nom",
            "chart_type": "column",
            "group_by": ["component"],
        },
        max_response_bytes=100,
    )

    # Assert
    assert result.is_error
    assert "over the 100 a response may hold" in _text(result)
    assert "max_points" in _text(result)


def test_the_tool_binds_the_view_only_on_a_server_that_holds_one(
    mcp_settings: McpSettings,
) -> None:
    # Arrange
    async def read(settings: McpSettings) -> tuple[Any, list[str]]:
        async with Client(build_mcp_server(settings)) as client:
            tools = {tool.name: tool for tool in (await client.list_tools()).tools}
            resources = [str(held.uri) for held in (await client.list_resources()).resources]
            return tools["show_chart"].meta, resources

    # Act
    meta, resources = anyio.run(read, replace(mcp_settings, chart_view=_VIEW))
    meta_without, resources_without = anyio.run(read, mcp_settings)

    # Assert
    assert meta == {"ui": {"resourceUri": CHART_VIEW_URI}}
    assert CHART_VIEW_URI in resources
    assert meta_without is None
    assert CHART_VIEW_URI not in resources_without


def test_the_view_is_read_as_an_mcp_app(mcp_settings: McpSettings) -> None:
    # Arrange
    async def read() -> Any:
        server = build_mcp_server(replace(mcp_settings, chart_view=_VIEW))
        async with Client(server) as client:
            return (await client.read_resource(CHART_VIEW_URI)).contents

    # Act
    (held,) = anyio.run(read)

    # Assert
    assert isinstance(held, TextResourceContents)
    assert held.text == _VIEW
    assert held.mime_type == APP_MIME_TYPE


@pytest.mark.usefixtures("three_node")
@pytest.mark.parametrize(
    ("holds_view", "shows_views", "expected"),
    [(True, True, True), (True, False, False), (False, True, False)],
)
def test_client_shows_view_needs_a_view_and_a_client_that_declares_views(
    mcp_settings: McpSettings, holds_view: bool, shows_views: bool, expected: bool
) -> None:
    # Arrange
    settings = replace(mcp_settings, chart_view=_VIEW if holds_view else None)
    arguments = {**_NETWORK, "expression": "Generator.p_nom", "chart_type": "column"}

    # Act
    chart = _content(_call_with_view(settings, arguments, shows_views=shows_views))

    # Assert
    assert chart["client_shows_view"] is expected
