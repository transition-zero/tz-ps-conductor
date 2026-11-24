from __future__ import annotations

from typing import Any

import anyio
import tz_ps_pypsa  # noqa: F401
from mcp import Client
from tz_ps_http.mcp import build_mcp_server

from tz_ps_conductor import Network, Project


def _save_network(project: Project, name: str, timesteps: list[str]) -> None:
    network = Network(name=name, framework="PyPSA")
    network.timesteps = timesteps
    network.add_component("Bus", "north")
    project.save_network(network, title="create network")


def _call_list_networks(**arguments: str) -> Any:
    return _call_tool("list_networks", **arguments)


def _call_tool(name: str, **arguments: str) -> Any:
    result = _call_tool_result(name, **arguments)
    assert not result.is_error, result.content
    return result.structured_content


def _call_tool_result(name: str, **arguments: str) -> Any:
    async def call() -> Any:
        async with Client(build_mcp_server()) as client:
            return await client.call_tool(name, arguments)

    return anyio.run(call)


def _list_tools() -> dict[str, Any]:
    async def read() -> dict[str, Any]:
        async with Client(build_mcp_server()) as client:
            return {tool.name: tool for tool in (await client.list_tools()).tools}

    return anyio.run(read)


def test_list_networks_answers_every_project_and_its_networks() -> None:
    # Arrange
    britain = Project.create("gb", "Great Britain")
    Project.create("fr")
    _save_network(britain, "zonal", ["2030-01-01 00:00", "2030-01-01 01:00"])

    # Act
    listing = _call_list_networks()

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


def test_list_networks_keeps_the_names_that_hold_the_text_in_any_case() -> None:
    # Arrange
    britain = Project.create("gb")
    _save_network(britain, "Zonal-2030", ["t1"])
    _save_network(britain, "nodal", ["t1"])
    Project.create("fr")

    # Act
    listing = _call_list_networks(network="zonal")

    # Assert
    assert [project["name"] for project in listing["projects"]] == ["gb"]
    assert [network["name"] for network in listing["projects"][0]["networks"]] == ["Zonal-2030"]


def test_list_projects_answers_every_project_without_its_networks() -> None:
    # Arrange
    britain = Project.create("gb", "Great Britain")
    Project.create("fr")
    _save_network(britain, "zonal", ["t1"])

    # Act
    listing = _call_tool("list_projects")

    # Assert
    assert [project["name"] for project in listing["projects"]] == ["fr", "gb"]
    assert listing["projects"][1]["description"] == "Great Britain"
    assert listing["projects"][1]["network_count"] == 1
    assert listing["projects"][0]["network_count"] == 0
    assert "networks" not in listing["projects"][1]


def test_list_projects_is_read_only_and_publishes_its_output_shape() -> None:
    tool = _list_tools()["list_projects"]

    assert tool.annotations.read_only_hint is True
    assert tool.output_schema["properties"]["projects"]["type"] == "array"


def test_list_networks_is_read_only_and_publishes_its_output_shape() -> None:
    tool = _list_tools()["list_networks"]

    assert tool.annotations.read_only_hint is True
    assert tool.output_schema["properties"]["projects"]["type"] == "array"


def test_get_network_answers_one_networks_facts_and_its_project() -> None:
    # Arrange
    britain = Project.create("gb")
    _save_network(britain, "zonal", ["t1", "t2"])

    # Act
    facts = _call_tool("get_network", project="gb", network="zonal")

    # Assert
    assert facts["project"] == "gb"
    assert facts["name"] == "zonal"
    assert facts["timestep_count"] == 2
    assert facts["component_counts"] == {"Bus": 1}
    assert facts["version_id"] == britain.get_network_record("zonal").version.version_id


def test_get_network_reads_the_version_it_is_given() -> None:
    # Arrange
    britain = Project.create("gb")
    _save_network(britain, "zonal", ["t1"])
    first = britain.get_network_record("zonal").version.version_id
    network = britain.get_network("zonal")
    network.add_component("Bus", "south")
    britain.save_network(network, title="add south")

    # Act
    facts = _call_tool("get_network", project="gb", network="zonal", version_id=first)

    # Assert
    assert facts["version_id"] == first
    assert facts["component_counts"] == {"Bus": 1}


def test_get_network_reports_a_network_that_does_not_exist() -> None:
    # Arrange
    Project.create("gb")

    # Act
    result = _call_tool_result("get_network", project="gb", network="absent")

    # Assert
    assert result.is_error
    assert "absent" in result.content[0].text


def test_get_network_reports_a_project_that_does_not_exist() -> None:
    # Act
    result = _call_tool_result("get_network", project="absent", network="zonal")

    # Assert
    assert result.is_error
    assert "absent" in result.content[0].text


def test_get_network_reports_a_version_that_does_not_exist() -> None:
    # Arrange
    britain = Project.create("gb")
    _save_network(britain, "zonal", ["t1"])

    # Act
    result = _call_tool_result(
        "get_network", project="gb", network="zonal", version_id="no-such-version"
    )

    # Assert
    assert result.is_error
    assert "no-such-version" in result.content[0].text


def test_get_network_is_read_only_and_publishes_its_output_shape() -> None:
    tool = _list_tools()["get_network"]

    assert tool.annotations.read_only_hint is True
    assert tool.output_schema["properties"]["project"]["type"] == "string"
