from __future__ import annotations

from collections.abc import Callable

import tz_ps_pypsa  # noqa: F401
from mcp.types import CallToolResult, TextContent, Tool

from tz_ps_conductor import Network, Project


def _save_network(project: Project, name: str, timesteps: list[str]) -> None:
    network = Network(name=name, framework="PyPSA")
    network.timesteps = timesteps
    network.add_component("Bus", "north")
    project.save_network(network, title="create network")


def test_list_networks_answers_every_project_and_its_networks(
    call_tool: Callable[..., CallToolResult],
) -> None:
    # Arrange
    britain = Project.create("gb", "Great Britain")
    Project.create("fr")
    _save_network(britain, "zonal", ["2030-01-01 00:00", "2030-01-01 01:00"])

    # Act
    result = call_tool("list_networks")
    listing = result.structured_content

    # Assert
    assert [project["name"] for project in listing["projects"]] == ["fr", "gb"]
    gb = listing["projects"][1]
    assert gb["description"] == "Great Britain"
    [zonal] = gb["networks"]
    assert zonal["name"] == "zonal"
    assert zonal["framework"] == "pypsa"
    assert zonal["timestep_count"] == 2
    assert zonal["component_counts"] == {"Bus": 1}
    assert zonal["version_id"]


def test_list_networks_keeps_the_names_that_hold_the_text_in_any_case(
    call_tool: Callable[..., CallToolResult],
) -> None:
    # Arrange
    britain = Project.create("gb")
    _save_network(britain, "Zonal-2030", ["t1"])
    _save_network(britain, "nodal", ["t1"])
    Project.create("fr")

    # Act
    result = call_tool("list_networks", {"network": "zonal"})
    listing = result.structured_content

    # Assert
    assert [project["name"] for project in listing["projects"]] == ["gb"]
    assert [network["name"] for network in listing["projects"][0]["networks"]] == ["Zonal-2030"]


def test_list_projects_answers_every_project_without_its_networks(
    call_tool: Callable[..., CallToolResult],
) -> None:
    # Arrange
    britain = Project.create("gb", "Great Britain")
    Project.create("fr")
    _save_network(britain, "zonal", ["t1"])

    # Act
    listing = call_tool("list_projects").structured_content

    # Assert
    assert [project["name"] for project in listing["projects"]] == ["fr", "gb"]
    assert listing["projects"][1]["description"] == "Great Britain"
    assert listing["projects"][1]["network_count"] == 1
    assert listing["projects"][0]["network_count"] == 0
    assert "networks" not in listing["projects"][1]


def test_list_projects_is_read_only_and_publishes_its_output_shape(tools: dict[str, Tool]) -> None:
    tool = tools["list_projects"]

    assert tool.annotations is not None
    assert tool.annotations.read_only_hint is True
    assert tool.output_schema is not None
    assert tool.output_schema["properties"]["projects"]["type"] == "array"


def test_get_network_answers_one_network_without_its_values(
    call_tool: Callable[..., CallToolResult],
) -> None:
    # Arrange
    britain = Project.create("gb")
    _save_network(britain, "zonal", ["2030-01-01 00:00", "2030-01-01 01:00"])

    # Act
    network = call_tool("get_network", {"project": "gb", "network": "zonal"}).structured_content

    # Assert
    assert network["project"] == "gb"
    assert network["name"] == "zonal"
    assert network["framework"] == "pypsa"
    assert network["timestep_count"] == 2
    assert network["component_counts"] == {"Bus": 1}
    assert network["version_id"] == britain.get_network_record("zonal").version.version_id
    assert "components" not in network


def test_get_network_is_read_only_and_publishes_its_output_shape(tools: dict[str, Tool]) -> None:
    tool = tools["get_network"]

    assert tool.annotations is not None
    assert tool.annotations.read_only_hint is True
    assert tool.output_schema is not None
    assert set(tool.output_schema["properties"]) >= {"project", "name", "version_id"}


def test_list_networks_is_read_only_and_publishes_its_output_shape(tools: dict[str, Tool]) -> None:
    tool = tools["list_networks"]

    assert tool.annotations is not None
    assert tool.annotations.read_only_hint is True
    assert tool.output_schema is not None
    assert tool.output_schema["properties"]["projects"]["type"] == "array"


def test_get_network_reads_the_version_it_is_given(
    call_tool: Callable[..., CallToolResult],
) -> None:
    # Arrange
    britain = Project.create("gb")
    _save_network(britain, "zonal", ["t1"])
    first = britain.get_network_record("zonal").version.version_id
    network = britain.get_network("zonal")
    network.add_component("Bus", "south")
    britain.save_network(network, title="add south")

    # Act
    facts = call_tool(
        "get_network", {"project": "gb", "network": "zonal", "version_id": first}
    ).structured_content

    # Assert
    assert facts["version_id"] == first
    assert facts["component_counts"] == {"Bus": 1}


def test_get_network_reports_a_network_that_does_not_exist(
    call_tool: Callable[..., CallToolResult],
) -> None:
    # Arrange
    Project.create("gb")

    # Act
    result = call_tool("get_network", {"project": "gb", "network": "absent"})

    # Assert
    assert result.is_error
    assert "absent" in _read_text(result)


def test_get_network_reports_a_project_that_does_not_exist(
    call_tool: Callable[..., CallToolResult],
) -> None:
    # Act
    result = call_tool("get_network", {"project": "absent", "network": "zonal"})

    # Assert
    assert result.is_error
    assert "absent" in _read_text(result)


def test_get_network_reports_a_version_that_does_not_exist(
    call_tool: Callable[..., CallToolResult],
) -> None:
    # Arrange
    britain = Project.create("gb")
    _save_network(britain, "zonal", ["t1"])

    # Act
    result = call_tool(
        "get_network", {"project": "gb", "network": "zonal", "version_id": "no-such-version"}
    )

    # Assert
    assert result.is_error
    assert "no-such-version" in _read_text(result)


def _read_text(result: CallToolResult) -> str:
    [content] = result.content
    assert isinstance(content, TextContent)
    return content.text
