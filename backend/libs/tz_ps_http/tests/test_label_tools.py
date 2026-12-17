from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
import tz_ps_pypsa
from mcp.types import CallToolResult, TextContent, Tool
from tz_ps_datawarehouse import SolveResult
from tz_ps_models import (
    OBJECTIVE,
    DimensionLabel,
    NetworkDimension,
    NetworkKey,
    ObjectKey,
    RunAttempt,
    SeriesIdentity,
)
from tz_ps_ports import NetworkHandover
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import get_warehouse

CallTool = Callable[..., CallToolResult]
_NETWORK = {"project": "aus", "network": "grid"}
_TIMESTEPS = ("t0", "t1", "t2", "t3")
_SCENARIOS = [
    {
        "name": "scenario",
        "labels": [{"key": "low", "name": "Low"}, {"key": "high", "name": "High"}],
        "data": {"weight": [0.4, 0.6]},
    }
]
_GAS_OUTPUT = {"low": [1.0, 0.5, 0.0, 0.8], "high": [2.0, 1.8, 1.6, 1.8]}
_GAS_BUILT = {"low": 1.0, "high": 2.0}
_SOLAR_BUILT = {"low": 8.0, "high": 9.0}
_TAKE_COORDINATES = (
    "list_components",
    "summarise_series",
    "get_results_summary",
    "read_output_series",
)


def _text(result: CallToolResult) -> str:
    return " ".join(block.text for block in result.content if isinstance(block, TextContent))


def _content(result: CallToolResult) -> Any:
    assert not result.is_error, _text(result)
    return result.structured_content


def _build_network(*, has_scenarios: bool) -> Network:
    built = Network(name="grid", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = list(_TIMESTEPS)
    built.add_component("Bus", "DE")
    built.add_component("Load", "demand", bus="DE", p_set=1.0)
    built.add_component(
        "Generator",
        "solar",
        bus="DE",
        p_nom_extendable=True,
        p_max_pu=[0.0, 0.5, 1.0, 0.2],
        capital_cost=10.0,
        marginal_cost=0.01,
    )
    built.add_component(
        "Generator", "gas", bus="DE", p_nom_extendable=True, capital_cost=5.0, marginal_cost=60.0
    )
    if has_scenarios:
        built.dimensions = [
            NetworkDimension(
                name="scenario",
                labels=(
                    DimensionLabel(key="low", name="Low"),
                    DimensionLabel(key="high", name="High"),
                ),
                data={"weight": (0.4, 0.6)},
            )
        ]
        built.get_component_handle("Generator", "gas").set_member(
            "marginal_cost", 100.0, scenario="high"
        )
        built.get_component_handle("Load", "demand").set_member("p_set", 2.0, scenario="high")
        built.get_component_handle("Generator", "solar").set_member(
            "p_max_pu", [0.0, 0.1, 0.2, 0.1], scenario="high"
        )
    return built


def _save(*, has_scenarios: bool) -> str:
    saved = Project.create("aus").save_network(
        _build_network(has_scenarios=has_scenarios), title="create network"
    )
    return str(saved.version_id)


def _save_results(*, has_scenarios: bool) -> str:
    """Saves the network, then a version that holds results no solve ran for: with
    stochastic scenarios each output once for each label and none under its plain name,
    as a solve of such a network stores them."""
    parent = Project.create("aus").save_network(
        _build_network(has_scenarios=has_scenarios), title="create network"
    )
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("handover/job-1/0/output/topology.json"),
        series=ObjectKey("handover/job-1/0/output/series.parquet"),
    )
    series: dict[SeriesIdentity, list[float]] = {}
    for key in ("low", "high") if has_scenarios else ("high",):
        member = f"[scenario={key}]" if has_scenarios else ""
        series[SeriesIdentity("Generator", "gas", f"p{member}")] = _GAS_OUTPUT[key]
        series[SeriesIdentity("Generator", "gas", f"p_nom_opt{member}")] = [_GAS_BUILT[key]]
        series[SeriesIdentity("Generator", "solar", f"p_nom_opt{member}")] = [_SOLAR_BUILT[key]]
    write_solved_handover(handover, timesteps=_TIMESTEPS, metadata={OBJECTIVE: 10.0}, series=series)
    solved = get_warehouse().networks.update(
        NetworkKey(project="aus", name="grid"),
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1"), handover),
        "results",
        parent_version_id=parent.version_id,
    )
    return str(solved.version_id)


def _read_generator_rows(call_tool: CallTool, **arguments: Any) -> list[dict[str, Any]]:
    summary = _content(
        call_tool("get_results_summary", {**_NETWORK, "group": "Generator", **arguments})
    )
    [group] = summary["groups"]
    rows: list[dict[str, Any]] = group["rows"]
    return rows


def _build_generator_rows(key: str) -> list[dict[str, Any]]:
    return [
        {"name": "gas", "outputs": {"p_nom_opt": _GAS_BUILT[key]}, "series_lengths": {"p": 4}},
        {"name": "solar", "outputs": {"p_nom_opt": _SOLAR_BUILT[key]}, "series_lengths": {}},
    ]


def _read_gas_output(call_tool: CallTool, solved: str, **arguments: Any) -> CallToolResult:
    return call_tool(
        "read_output_series",
        {
            **_NETWORK,
            "version_id": solved,
            "component_type": "Generator",
            "attribute": "p",
            "component_names": ["gas"],
            **arguments,
        },
    )


def _build_read(tool: str, solved: str, coordinates: dict[str, str]) -> dict[str, Any]:
    arguments: dict[str, Any] = {**_NETWORK, "coordinates": coordinates}
    if tool == "list_components":
        arguments["type"] = "Generator"
    if tool == "read_output_series":
        arguments |= {
            "version_id": solved,
            "component_type": "Generator",
            "attribute": "p",
            "component_names": ["gas"],
        }
    return arguments


def _edit(call_tool: CallTool, name: str, arguments: dict[str, Any]) -> CallToolResult:
    current = Project.get("aus").get_network_record("grid").version.version_id
    return call_tool(name, {**_NETWORK, "expected_version_id": str(current), **arguments})


def _read_dimensions() -> list[dict[str, Any]]:
    return [
        {
            "name": dimension.name,
            "labels": [{"key": label.key, "name": label.name} for label in dimension.labels],
            "data": {name: list(values) for name, values in dimension.data.items()},
        }
        for dimension in Project.get("aus").get_network_record("grid").dimensions
    ]


def _list_generator_attributes() -> dict[str, set[str]]:
    held = Project.get("aus").get_network("grid")
    return {
        component.name: {parameter.attribute for parameter in component.parameters}
        for component in held.model.components
        if component.component_type == "Generator"
    }


def test_get_network_answers_the_dimensions_and_their_labels(call_tool: CallTool) -> None:
    # Arrange
    _save(has_scenarios=True)

    # Act
    read = _content(call_tool("get_network", _NETWORK))

    # Assert
    assert read["dimensions"] == _SCENARIOS


def test_get_network_of_a_network_with_no_dimension_answers_no_dimensions(
    call_tool: CallTool,
) -> None:
    # Arrange
    _save(has_scenarios=False)

    # Act
    read = _content(call_tool("get_network", _NETWORK))

    # Assert
    assert "dimensions" not in read


@pytest.mark.parametrize(("key", "cost"), [("low", 60.0), ("high", 100.0)])
def test_list_components_answers_each_value_at_the_label_a_coordinate_names(
    call_tool: CallTool, key: str, cost: float
) -> None:
    # Arrange
    _save(has_scenarios=True)

    # Act
    page = _content(
        call_tool(
            "list_components", {**_NETWORK, "type": "Generator", "coordinates": {"scenario": key}}
        )
    )

    # Assert
    gas, solar = page["components"]
    assert (gas["name"], gas["marginal_cost"]) == ("gas", cost)
    assert solar["series_lengths"] == {"p_max_pu": 4}
    assert [name for body in page["components"] for name in body if "[" in name] == []
    assert page["members"] == (
        {"marginal_cost": ["gas"], "p_max_pu": ["solar"]} if key == "high" else {}
    )


def test_list_components_with_no_coordinate_answers_what_the_network_stores(
    call_tool: CallTool,
) -> None:
    # Arrange
    _save(has_scenarios=True)

    # Act
    page = _content(call_tool("list_components", {**_NETWORK, "type": "Generator"}))

    # Assert
    gas, solar = page["components"]
    assert gas["marginal_cost"] == 60.0
    assert solar["series_lengths"] == {"p_max_pu": 4, "p_max_pu[scenario=high]": 4}
    assert "members" not in page


@pytest.mark.parametrize(("key", "peak"), [("low", 1.0), ("high", 0.2)])
def test_summarise_series_answers_the_series_at_the_label_a_coordinate_names(
    call_tool: CallTool, key: str, peak: float
) -> None:
    # Arrange
    _save(has_scenarios=True)

    # Act
    page = _content(call_tool("summarise_series", {**_NETWORK, "coordinates": {"scenario": key}}))

    # Assert
    assert [(held["component"], held["attribute"], held["maximum"]) for held in page["series"]] == [
        ("solar", "p_max_pu", peak)
    ]


def test_summarise_series_with_no_coordinate_answers_each_series_under_its_stored_name(
    call_tool: CallTool,
) -> None:
    # Arrange
    _save(has_scenarios=True)

    # Act
    page = _content(call_tool("summarise_series", _NETWORK))

    # Assert
    assert [(held["attribute"], held["maximum"]) for held in page["series"]] == [
        ("p_max_pu", 1.0),
        ("p_max_pu[scenario=high]", 0.2),
    ]


def test_summarise_series_refuses_a_member_of_the_dimension_a_coordinate_names(
    call_tool: CallTool,
) -> None:
    # Arrange
    _save(has_scenarios=True)

    # Act
    refused = call_tool(
        "summarise_series",
        {
            **_NETWORK,
            "attributes": ["p_max_pu[scenario=high]"],
            "coordinates": {"scenario": "low"},
        },
    )

    # Assert
    assert refused.is_error
    assert _text(refused).endswith(
        "'p_max_pu[scenario=high]' names a label of the dimension 'scenario', which a "
        "coordinate names too; name the label in one of the two"
    )


def test_get_results_summary_refuses_a_read_that_names_no_label(call_tool: CallTool) -> None:
    # Arrange
    _save_results(has_scenarios=True)

    # Act
    refused = call_tool("get_results_summary", _NETWORK)

    # Assert
    assert refused.is_error
    assert "must name a label of the dimension 'scenario'; pass coordinates" in _text(refused)


@pytest.mark.parametrize("key", ["low", "high"])
def test_get_results_summary_answers_the_results_of_the_label_a_coordinate_names(
    call_tool: CallTool, key: str
) -> None:
    # Arrange
    solved = _save_results(has_scenarios=True)

    # Act
    whole = _content(
        call_tool("get_results_summary", {**_NETWORK, "coordinates": {"scenario": key}})
    )
    rows = _read_generator_rows(call_tool, coordinates={"scenario": key})

    # Assert
    assert (whole["version_id"], whole["objective"]) == (solved, 10.0)
    assert (
        rows == next(group for group in whole["groups"] if group["group"] == "generators")["rows"]
    )
    assert rows == _build_generator_rows(key)


def test_read_output_series_refuses_a_plain_name_that_names_no_label(call_tool: CallTool) -> None:
    # Arrange
    solved = _save_results(has_scenarios=True)

    # Act
    refused = _read_gas_output(call_tool, solved)

    # Assert
    assert refused.is_error
    assert "'p' has no value of its own" in _text(refused)
    assert "must name a label of the dimension 'scenario'; pass coordinates" in _text(refused)


@pytest.mark.parametrize("key", ["low", "high"])
def test_read_output_series_answers_the_values_of_the_label_a_coordinate_names(
    call_tool: CallTool, key: str
) -> None:
    # Arrange
    solved = _save_results(has_scenarios=True)

    # Act
    page = _content(_read_gas_output(call_tool, solved, coordinates={"scenario": key}))

    # Assert
    assert (page["attribute"], page["values"]) == ("p", {"gas": _GAS_OUTPUT[key]})
    assert page["missing_components"] == []


def test_read_output_series_still_reads_a_member_by_its_whole_name(call_tool: CallTool) -> None:
    # Arrange
    solved = _save_results(has_scenarios=True)

    # Act
    page = _content(_read_gas_output(call_tool, solved, attribute="p[scenario=high]"))

    # Assert
    assert page["values"] == {"gas": _GAS_OUTPUT["high"]}


def test_read_output_series_refuses_a_member_of_the_dimension_a_coordinate_names(
    call_tool: CallTool,
) -> None:
    # Arrange
    solved = _save_results(has_scenarios=True)

    # Act
    refused = _read_gas_output(
        call_tool, solved, attribute="p[scenario=high]", coordinates={"scenario": "low"}
    )

    # Assert
    assert refused.is_error
    assert _text(refused).endswith(
        "'p[scenario=high]' names a label of the dimension 'scenario', which a coordinate "
        "names too; name the label in one of the two"
    )


@pytest.mark.parametrize("tool", _TAKE_COORDINATES)
@pytest.mark.parametrize(
    ("coordinates", "named"),
    [
        ({"scenario": "mid"}, "the dimension 'scenario' holds no label 'mid'"),
        ({"period": "2030"}, "the network holds no dimension 'period'"),
    ],
)
def test_a_read_refuses_a_label_or_a_dimension_the_network_does_not_hold_and_names_it(
    call_tool: CallTool, tool: str, coordinates: dict[str, str], named: str
) -> None:
    # Arrange
    solved = _save_results(has_scenarios=True)

    # Act
    refused = call_tool(tool, _build_read(tool, solved, coordinates))

    # Assert
    assert refused.is_error
    assert named in _text(refused)
    assert "internal" not in _text(refused).lower()


def test_list_components_of_a_type_with_no_component_refuses_a_label_the_network_does_not_hold(
    call_tool: CallTool,
) -> None:
    # Arrange
    _save(has_scenarios=True)

    # Act
    refused = call_tool(
        "list_components", {**_NETWORK, "type": "Line", "coordinates": {"scenario": "mid"}}
    )

    # Assert
    assert refused.is_error
    assert "the dimension 'scenario' holds no label 'mid'" in _text(refused)


@pytest.mark.parametrize("tool", _TAKE_COORDINATES)
def test_a_read_of_a_network_with_no_dimension_answers_the_same_with_and_without_coordinates(
    call_tool: CallTool, tool: str
) -> None:
    # Arrange
    solved = _save_results(has_scenarios=False)
    arguments = _build_read(tool, solved, {})

    # Act
    with_none = _content(call_tool(tool, arguments))
    without = _content(call_tool(tool, {**arguments, "coordinates": None}))
    left_out = _content(
        call_tool(tool, {key: value for key, value in arguments.items() if key != "coordinates"})
    )

    # Assert
    assert with_none == without == left_out
    assert "members" not in left_out


def test_the_results_of_a_network_with_no_dimension_read_as_before(call_tool: CallTool) -> None:
    # Arrange
    solved = _save_results(has_scenarios=False)

    # Act
    rows = _read_generator_rows(call_tool)
    page = _content(_read_gas_output(call_tool, solved))

    # Assert
    assert rows == _build_generator_rows("high")
    assert page["values"] == {"gas": _GAS_OUTPUT["high"]}


@pytest.mark.parametrize("tool", _TAKE_COORDINATES)
def test_a_read_of_a_network_with_no_dimension_refuses_a_coordinate_and_names_its_dimension(
    call_tool: CallTool, tool: str
) -> None:
    # Arrange
    solved = _save_results(has_scenarios=False)

    # Act
    refused = call_tool(tool, _build_read(tool, solved, {"scenario": "high"}))

    # Assert
    assert refused.is_error
    assert "the network holds no dimension 'scenario'" in _text(refused)


@pytest.mark.parametrize(
    ("expression", "group_by"), [("Generator.p", ["component"]), ("objective()", [])]
)
def test_show_chart_refuses_a_result_of_a_network_that_holds_a_dimension(
    call_tool: CallTool, expression: str, group_by: list[str]
) -> None:
    # Arrange
    _save_results(has_scenarios=True)

    # Act
    refused = call_tool(
        "show_chart",
        {**_NETWORK, "expression": expression, "chart_type": "column", "group_by": group_by},
    )

    # Assert
    assert refused.is_error
    assert "the dimension 'scenario'" in _text(refused)
    assert "read_output_series" in _text(refused)


def test_show_chart_still_charts_an_input_of_a_network_that_holds_a_dimension(
    call_tool: CallTool,
) -> None:
    # Arrange
    _save_results(has_scenarios=True)

    # Act
    chart = _content(
        call_tool(
            "show_chart",
            {
                **_NETWORK,
                "expression": "Generator.capital_cost",
                "chart_type": "column",
                "group_by": ["component"],
            },
        )
    )

    # Assert
    assert chart["values"]["results_run_id"] is None
    assert [series["values"] for series in chart["values"]["series"]] == [[10.0, 5.0]]
    assert chart["notes"] == [
        "the network holds the dimension 'scenario', and this chart shows the value stored "
        "under each attribute's own name; a value one label holds of its own, such as that "
        "of one stochastic scenario, is not charted"
    ]


def test_show_chart_still_charts_a_result_of_a_network_with_no_dimension(
    call_tool: CallTool,
) -> None:
    # Arrange
    _save_results(has_scenarios=False)

    # Act
    chart = _content(
        call_tool(
            "show_chart",
            {
                **_NETWORK,
                "expression": "Generator.p",
                "chart_type": "column",
                "group_by": ["component"],
            },
        )
    )

    # Assert
    assert chart["values"]["expression"] == "Generator.p"
    assert chart["values"]["series"]
    assert chart["notes"] == []


def test_write_series_writes_a_member_by_its_whole_name(call_tool: CallTool) -> None:
    # Arrange
    _save(has_scenarios=True)
    low = [0.0, 0.3, 0.3, 0.3]

    # Act
    saved = _content(
        _edit(
            call_tool,
            "write_series",
            {
                "series": [
                    {
                        "type": "Generator",
                        "attribute": "p_max_pu[scenario=low]",
                        "component": "solar",
                        "values": low,
                    }
                ]
            },
        )
    )

    # Assert
    assert saved["created"] is True
    page = _content(call_tool("summarise_series", {**_NETWORK, "coordinates": {"scenario": "low"}}))
    assert [(held["attribute"], held["total"]) for held in page["series"]] == [
        ("p_max_pu", pytest.approx(sum(low)))
    ]


def test_copy_component_values_copies_a_member_by_its_whole_name(call_tool: CallTool) -> None:
    # Arrange
    _save(has_scenarios=True)

    # Act
    saved = _content(
        _edit(
            call_tool,
            "copy_component_values",
            {
                "source": {"type": "Generator", "name": "solar"},
                "targets": [{"type": "Generator", "name": "gas"}],
                "attributes": ["p_max_pu[scenario=high]"],
            },
        )
    )

    # Assert
    assert saved["created"] is True
    page = _content(
        call_tool("summarise_series", {**_NETWORK, "attributes": ["p_max_pu[scenario=high]"]})
    )
    assert [(held["component"], held["maximum"]) for held in page["series"]] == [
        ("gas", 0.2),
        ("solar", 0.2),
    ]


def test_copy_component_values_refuses_a_member_that_holds_a_constant(call_tool: CallTool) -> None:
    # Arrange
    before = _save(has_scenarios=True)

    # Act
    refused = _edit(
        call_tool,
        "copy_component_values",
        {
            "source": {"type": "Generator", "name": "gas"},
            "targets": [{"type": "Generator", "name": "solar"}],
            "attributes": ["marginal_cost[scenario=high]"],
        },
    )

    # Assert
    assert refused.is_error
    assert str(Project.get("aus").get_network_record("grid").version.version_id) == before


def test_set_dimensions_declares_the_dimensions_of_a_network_as_a_new_version(
    call_tool: CallTool,
) -> None:
    # Arrange
    _save(has_scenarios=False)
    sent = [
        {
            "name": "scenario",
            "labels": [{"name": "Low"}, {"name": "High"}],
            "data": {"weight": [0.4, 0.6]},
        }
    ]

    # Act
    saved = _content(_edit(call_tool, "set_dimensions", {"dimensions": sent}))

    # Assert
    assert (saved["created"], saved["version_number"]) == (True, 2)
    assert saved["version_title"] == "set dimensions"
    assert _content(call_tool("get_network", _NETWORK))["dimensions"] == _SCENARIOS


def test_set_dimensions_renames_a_label_and_adds_one_and_keeps_each_member(
    call_tool: CallTool,
) -> None:
    # Arrange
    _save(has_scenarios=True)
    sent = [
        {
            "name": "scenario",
            "labels": [
                {"key": "low", "name": "Cheap gas"},
                {"key": "high", "name": "High"},
                {"name": "Mid"},
            ],
            "data": {"weight": [0.2, 0.5, 0.3]},
        }
    ]

    # Act
    _content(_edit(call_tool, "set_dimensions", {"dimensions": sent}))

    # Assert
    [held] = _read_dimensions()
    assert held["labels"] == [
        {"key": "low", "name": "Cheap gas"},
        {"key": "high", "name": "High"},
        {"key": "mid", "name": "Mid"},
    ]
    assert held["data"] == {"weight": [0.2, 0.5, 0.3]}
    assert "marginal_cost[scenario=high]" in _list_generator_attributes()["gas"]


def test_set_dimensions_refuses_to_leave_out_a_label_the_network_holds_and_writes_nothing(
    call_tool: CallTool,
) -> None:
    # Arrange
    before = _save(has_scenarios=True)
    sent = [
        {"name": "scenario", "labels": [{"key": "low", "name": "Low"}], "data": {"weight": [1.0]}}
    ]

    # Act
    refused = _edit(call_tool, "set_dimensions", {"dimensions": sent})

    # Assert
    assert refused.is_error
    assert "the label 'high' of the dimension 'scenario' is left out" in _text(refused)
    assert "remove_labels" in _text(refused)
    assert str(Project.get("aus").get_network_record("grid").version.version_id) == before


def test_set_dimensions_refuses_weights_that_the_framework_refuses_and_says_why(
    call_tool: CallTool,
) -> None:
    # Arrange
    _save(has_scenarios=False)
    sent = [
        {
            "name": "scenario",
            "labels": [{"name": "Low"}, {"name": "High"}],
            "data": {"weight": [0.4, 0.4]},
        }
    ]

    # Act
    refused = _edit(call_tool, "set_dimensions", {"dimensions": sent})

    # Assert
    assert refused.is_error
    assert "dimensions refused: scenario.data.weight: " in _text(refused)
    assert "must sum to 1" in _text(refused)
    assert _read_dimensions() == []


def test_set_dimensions_refuses_a_version_that_is_not_the_current_one(call_tool: CallTool) -> None:
    # Arrange
    first = _save(has_scenarios=False)
    _content(
        _edit(
            call_tool,
            "add_components",
            {"components": [{"type": "Bus", "name": "FR", "attributes": {}}]},
        )
    )

    # Act
    refused = call_tool(
        "set_dimensions", {**_NETWORK, "expected_version_id": first, "dimensions": _SCENARIOS}
    )

    # Assert
    assert refused.is_error
    assert _read_dimensions() == []


def test_remove_labels_removes_a_label_and_each_member_that_names_it(call_tool: CallTool) -> None:
    # Arrange
    _save(has_scenarios=True)

    # Act
    saved = _content(
        _edit(
            call_tool,
            "remove_labels",
            {"dimension": "scenario", "keys": ["high"], "data": {"weight": [1.0]}},
        )
    )

    # Assert
    assert (saved["created"], saved["version_title"]) == (True, "remove 1 label(s) of scenario")
    assert _read_dimensions() == [
        {"name": "scenario", "labels": [{"key": "low", "name": "Low"}], "data": {"weight": [1.0]}}
    ]
    attributes = _list_generator_attributes()
    assert [name for held in attributes.values() for name in held if "[" in name] == []
    gas, _ = _content(call_tool("list_components", {**_NETWORK, "type": "Generator"}))["components"]
    assert gas["marginal_cost"] == 60.0
    assert saved["removed"] == [{"key": "high", "member_count": 3}]
    page = _content(call_tool("summarise_series", _NETWORK))
    assert [held["attribute"] for held in page["series"]] == ["p_max_pu"]


def test_remove_labels_of_every_label_removes_the_dimension(call_tool: CallTool) -> None:
    # Arrange
    _save(has_scenarios=True)

    # Act
    _content(_edit(call_tool, "remove_labels", {"dimension": "scenario", "keys": ["low", "high"]}))

    # Assert
    assert _read_dimensions() == []
    assert "dimensions" not in _content(call_tool("get_network", _NETWORK))


@pytest.mark.parametrize(
    ("arguments", "named"),
    [
        (
            {"dimension": "scenario", "keys": ["mid"]},
            "the dimension 'scenario' holds no label 'mid'",
        ),
        ({"dimension": "period", "keys": ["2030"]}, "the network holds no dimension 'period'"),
    ],
)
def test_remove_labels_refuses_a_label_or_a_dimension_the_network_does_not_hold(
    call_tool: CallTool, arguments: dict[str, Any], named: str
) -> None:
    # Arrange
    before = _save(has_scenarios=True)

    # Act
    refused = _edit(call_tool, "remove_labels", arguments)

    # Assert
    assert refused.is_error
    assert named in _text(refused)
    assert str(Project.get("aus").get_network_record("grid").version.version_id) == before


def test_remove_labels_refuses_data_left_for_the_labels_that_the_framework_refuses(
    call_tool: CallTool,
) -> None:
    # Arrange
    before = _save(has_scenarios=True)

    # Act
    refused = _edit(call_tool, "remove_labels", {"dimension": "scenario", "keys": ["high"]})

    # Assert
    assert refused.is_error
    assert "dimensions refused: scenario.data.weight: " in _text(refused)
    assert "must sum to 1" in _text(refused)
    assert str(Project.get("aus").get_network_record("grid").version.version_id) == before


def test_remove_labels_of_every_label_refuses_data_and_writes_nothing(call_tool: CallTool) -> None:
    # Arrange
    before = _save(has_scenarios=True)

    # Act
    refused = _edit(
        call_tool,
        "remove_labels",
        {"dimension": "scenario", "keys": ["low", "high"], "data": {"weight": [1.0]}},
    )

    # Assert
    assert refused.is_error
    assert "scenario.data: no label of the dimension stays, so it takes no data" in _text(refused)
    assert str(Project.get("aus").get_network_record("grid").version.version_id) == before


def test_remove_labels_saves_the_title_and_the_description_it_is_given(
    call_tool: CallTool,
) -> None:
    # Arrange
    _save(has_scenarios=True)

    # Act
    saved = _content(
        _edit(
            call_tool,
            "remove_labels",
            {
                "dimension": "scenario",
                "keys": ["high"],
                "data": {"weight": [1.0]},
                "title": "Keep the low case",
                "description": "The user asked for it.",
            },
        )
    )

    # Assert
    assert saved["version_title"] == "Keep the low case"
    version = Project.get("aus").get_network_record("grid").version
    assert (version.title, version.description) == (
        "Keep the low case",
        "The user asked for it.",
    )


def test_the_tools_that_change_dimensions_say_what_they_replace_and_remove(
    tools: dict[str, Tool],
) -> None:
    # Assert
    replaces, removes = tools["set_dimensions"], tools["remove_labels"]
    assert replaces.annotations is not None
    assert removes.annotations is not None
    assert (replaces.annotations.destructive_hint, replaces.annotations.idempotent_hint) == (
        True,
        True,
    )
    assert (removes.annotations.destructive_hint, removes.annotations.idempotent_hint) == (
        True,
        False,
    )
    assert "stochastic scenario" in (replaces.description or "")
    assert "remove_labels" in (replaces.description or "")
    assert "member" in (removes.description or "")


@pytest.mark.parametrize("tool", _TAKE_COORDINATES)
def test_each_tool_that_takes_coordinates_says_what_a_coordinate_is(
    tools: dict[str, Tool], tool: str
) -> None:
    # Assert
    described = tools[tool].input_schema["properties"]["coordinates"]["description"]
    assert "stochastic scenario" in described
    assert '{"scenario": "high"}' in described
    assert "get_network" in described
    assert "coordinates" not in tools[tool].input_schema.get("required", [])


@pytest.mark.parametrize("tool", ["get_results_summary", "read_output_series", "show_chart"])
def test_each_tool_that_reads_a_result_says_when_a_label_is_required(
    tools: dict[str, Tool], tool: str
) -> None:
    # Assert
    described = " ".join((tools[tool].description or "").split())
    assert "a network that holds a dimension holds each result once for each label" in described


@pytest.mark.parametrize("tool", ["write_series", "copy_component_values", "read_output_series"])
def test_each_tool_that_takes_a_member_s_name_says_how_one_is_written(
    tools: dict[str, Tool], tool: str
) -> None:
    # Assert
    assert "attribute[dimension=key]" in (tools[tool].description or "")
