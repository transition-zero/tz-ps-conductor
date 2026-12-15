from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
import tz_ps_pypsa
from mcp.types import CallToolResult, TextContent
from tz_ps_models import CustomConstraint

from tz_ps_conductor import Network, Project

CallTool = Callable[..., CallToolResult]
_NETWORK = {"project": "iberia", "network": "zonal"}
_SOLAR_CAP = {"name": "solar_cap", "expression": "sum(Generator.p_nom) <= 500", "description": ""}
_WIND_CAP = {"name": "wind_cap", "expression": "sum(Generator.p_nom) <= 300", "description": "W"}


def _text(result: CallToolResult) -> str:
    return " ".join(block.text for block in result.content if isinstance(block, TextContent))


def _content(result: CallToolResult) -> Any:
    assert not result.is_error, _text(result)
    return result.structured_content


def _edit(call_tool: CallTool, name: str, arguments: dict[str, Any]) -> CallToolResult:
    current = Project.get(arguments["project"]).get_network_record(arguments["network"])
    return call_tool(name, {"expected_version_id": str(current.version.version_id), **arguments})


@pytest.fixture
def held_network() -> Project:
    built = Network(name="zonal", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = ["t1", "t2", "t3", "t4"]
    built.add_component("Bus", "madrid")
    built.add_component("Generator", "solar", bus="madrid", p_max_pu=[0.1, 0.2, 0.3, 0.4])
    built.add_component("Generator", "wind", bus="madrid", p_max_pu=[0.5, 0.6, 0.7, 0.8])
    built.add_component("Generator", "gas", bus="madrid", p_max_pu=0.9)
    built.snapshot_weightings = {"objective": [1.0, 2.0, 2.0, 2.0]}
    built.constraints = [CustomConstraint(**_SOLAR_CAP), CustomConstraint(**_WIND_CAP)]
    owner = Project.create("iberia")
    owner.save_network(built, title="create network")
    return owner


def _held_constraints(owner: Project) -> list[dict[str, str]]:
    return [held.model_dump() for held in owner.get_network_record("zonal").constraints]


def test_list_constraints_answers_each_constraint_whole(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    page = _content(call_tool("list_constraints", _NETWORK))

    # Assert
    assert page["constraints"] == [_SOLAR_CAP, _WIND_CAP]
    assert (page["total"], page["offset"], page["next_offset"]) == (2, 0, None)
    assert page["version_id"] == str(held_network.get_network_record("zonal").version.version_id)


def test_list_constraints_reads_the_version_it_is_given(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    first = str(held_network.get_network_record("zonal").version.version_id)
    _content(_edit(call_tool, "update_constraints", {**_NETWORK, "remove": ["wind_cap"]}))

    # Act
    page = _content(call_tool("list_constraints", {**_NETWORK, "version_id": first}))

    # Assert
    assert [held["name"] for held in page["constraints"]] == ["solar_cap", "wind_cap"]
    assert page["version_id"] == first


def test_update_constraints_changes_one_constraint_and_keeps_the_others(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    changed = {"name": "solar_cap", "expression": "sum(Generator.p_nom) <= 900"}

    # Act
    saved = _content(_edit(call_tool, "update_constraints", {**_NETWORK, "set": [changed]}))

    # Assert
    assert saved["created"] is True
    assert _held_constraints(held_network) == [{**changed, "description": ""}, _WIND_CAP]


@pytest.mark.parametrize("fields, expected", [({}, "W"), ({"description": ""}, "")])
def test_update_constraints_keeps_a_description_unless_explicitly_cleared(
    call_tool: CallTool, held_network: Project, fields: dict[str, str], expected: str
) -> None:
    # Arrange
    changed = {"name": "wind_cap", "expression": "sum(Generator.p_nom) <= 900", **fields}

    # Act
    _content(_edit(call_tool, "update_constraints", {**_NETWORK, "set": [changed]}))

    # Assert
    assert _held_constraints(held_network)[1] == {**changed, "description": expected}


def test_update_constraints_keeps_the_description_of_a_constraint_named_in_another_case(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    changed = {"name": "WIND_CAP", "expression": "sum(Generator.p_nom) <= 900"}

    # Act
    _content(_edit(call_tool, "update_constraints", {**_NETWORK, "set": [changed]}))

    # Assert
    assert _held_constraints(held_network)[1] == {**changed, "description": "W"}


def test_update_constraints_adds_a_new_name_after_the_constraints_held(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    added = {"name": "gas_cap", "expression": "sum(Generator.p_nom) <= 100", "description": "G"}

    # Act
    _content(_edit(call_tool, "update_constraints", {**_NETWORK, "set": [added]}))

    # Assert
    assert _held_constraints(held_network) == [_SOLAR_CAP, _WIND_CAP, added]


def test_update_constraints_removes_only_the_names_it_is_given(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    saved = _content(_edit(call_tool, "update_constraints", {**_NETWORK, "remove": ["solar_cap"]}))

    # Assert
    assert saved["created"] is True
    assert _held_constraints(held_network) == [_WIND_CAP]


def test_update_constraints_refuses_to_remove_a_name_the_network_does_not_hold(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = _edit(call_tool, "update_constraints", {**_NETWORK, "remove": ["gas_cap"]})

    # Assert
    assert result.is_error
    assert "'gas_cap'" in _text(result)
    assert "solar_cap, wind_cap" in _text(result)
    assert _held_constraints(held_network) == [_SOLAR_CAP, _WIND_CAP]


@pytest.mark.parametrize(
    "edit",
    [
        {"set": [_SOLAR_CAP, _SOLAR_CAP]},
        {"set": [_SOLAR_CAP], "remove": ["solar_cap"]},
        {"remove": ["solar_cap", "solar_cap"]},
    ],
)
def test_update_constraints_refuses_a_name_sent_twice(
    call_tool: CallTool, held_network: Project, edit: dict[str, Any]
) -> None:
    # Act
    result = _edit(call_tool, "update_constraints", {**_NETWORK, **edit})

    # Assert
    assert result.is_error
    assert "'solar_cap' is named more than once" in _text(result)
    assert _held_constraints(held_network) == [_SOLAR_CAP, _WIND_CAP]


def test_update_constraints_that_changes_nothing_writes_no_version(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    same = _content(_edit(call_tool, "update_constraints", {**_NETWORK, "set": [_WIND_CAP]}))
    empty = _content(_edit(call_tool, "update_constraints", _NETWORK))

    # Assert
    assert same["created"] is False
    assert empty["created"] is False
    assert len(held_network.list_versions("zonal")) == 1


def test_read_input_series_answers_a_window_of_the_named_components(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    page = _content(
        call_tool(
            "read_input_series",
            {
                **_NETWORK,
                "component_type": "Generator",
                "attribute": "p_max_pu",
                "component_names": ["wind", "solar", "gas", "nuclear"],
                "limit": 2,
                "offset": 1,
            },
        )
    )

    # Assert
    assert page["type"] == "generators"
    assert page["timesteps"] == ["t2", "t3"]
    assert page["values"] == {"wind": [0.6, 0.7], "solar": [0.2, 0.3]}
    assert page["missing_components"] == ["gas", "nuclear"]
    assert (page["total"], page["offset"], page["next_offset"]) == (4, 1, 3)
    assert page["version_id"] == str(held_network.get_network_record("zonal").version.version_id)


def test_read_input_series_refuses_more_values_than_a_response_holds(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = call_tool(
        "read_input_series",
        {
            **_NETWORK,
            "component_type": "Generator",
            "attribute": "p_max_pu",
            "component_names": ["wind", "solar"],
            "limit": 4,
        },
        max_response_bytes=100,
    )

    # Assert
    assert result.is_error
    assert "send limit 2 or less" in _text(result)


def test_read_input_series_refuses_an_attribute_the_type_does_not_declare(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = call_tool(
        "read_input_series",
        {
            **_NETWORK,
            "component_type": "Generator",
            "attribute": "p_maximum",
            "component_names": ["wind"],
        },
    )

    # Assert
    assert result.is_error
    assert "'p_maximum'" in _text(result)


def test_read_timesteps_answers_the_count_and_the_ends_but_no_label_unless_asked(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    page = _content(call_tool("read_timesteps", _NETWORK))

    # Assert
    assert (page["total"], page["first"], page["last"]) == (4, "t1", "t4")
    assert page["timesteps"] == []
    assert page["next_offset"] is None
    assert page["version_id"] == str(held_network.get_network_record("zonal").version.version_id)


def test_read_timesteps_answers_a_window_of_labels_on_request(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    page = _content(call_tool("read_timesteps", {**_NETWORK, "limit": 2, "offset": 1}))

    # Assert
    assert page["timesteps"] == ["t2", "t3"]
    assert (page["offset"], page["next_offset"]) == (1, 3)


def test_read_timesteps_answers_an_equal_weighting_as_one_value_and_a_count(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    page = _content(call_tool("read_timesteps", {**_NETWORK, "limit": 2, "offset": 0}))

    # Assert
    weightings = page["weightings"]
    assert weightings["generators"] == {
        "counts": [{"value": 1.0, "count": 4}],
        "other_count": 0,
        "values": None,
    }
    assert weightings["objective"] == {
        "counts": [{"value": 2.0, "count": 3}, {"value": 1.0, "count": 1}],
        "other_count": 0,
        "values": [1.0, 2.0],
    }
    assert page["default_weightings"] == ["generators", "stores"]


def test_read_timesteps_counts_all_weights_but_returns_only_the_requested_window(
    call_tool: CallTool,
) -> None:
    # Arrange
    built = Network(name="zonal", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = [f"t{i}" for i in range(7)]
    built.snapshot_weightings = {"objective": [1, 2, 3, 4, 5, 6, 6]}
    Project.create("iberia").save_network(built, title="create network")

    # Act
    page = _content(call_tool("read_timesteps", {**_NETWORK, "offset": 4, "limit": 2}))

    # Assert
    assert page["weightings"]["objective"] == {
        "counts": [
            {"value": 6, "count": 2},
            {"value": 1, "count": 1},
            {"value": 2, "count": 1},
            {"value": 3, "count": 1},
            {"value": 4, "count": 1},
        ],
        "other_count": 1,
        "values": [5, 6],
    }


def test_read_timesteps_of_a_network_with_no_time_axis_answers_no_label(
    call_tool: CallTool,
) -> None:
    # Arrange
    Project.create("iberia").save_network(
        Network(name="zonal", framework=tz_ps_pypsa.FRAMEWORK_NAME), title="create network"
    )

    # Act
    page = _content(call_tool("read_timesteps", {**_NETWORK, "limit": 5}))

    # Assert
    assert (page["total"], page["first"], page["last"]) == (0, None, None)
    assert page["timesteps"] == []
