from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from typing import Any

import anyio
import pytest
import tz_ps_pypsa  # noqa: F401
from mcp import Client
from mcp.types import CallToolResult, ListToolsResult, TextContent, Tool
from tz_ps_http.mcp import McpSettings, build_mcp_server, server, tool_support

from tz_ps_conductor import Network, Project


def _save_network(project: Project, name: str, timesteps: list[str]) -> None:
    network = Network(name=name, framework="PyPSA")
    network.timesteps = timesteps
    network.add_component("Bus", "north")
    project.save_network(network, title="create network")


def test_list_networks_answers_the_networks_of_every_project_by_project_then_name(
    call_tool: Callable[..., CallToolResult],
) -> None:
    # Arrange
    britain = Project.create("gb", "Great Britain")
    _save_network(britain, "zonal", ["2030-01-01 00:00", "2030-01-01 01:00"])
    _save_network(britain, "nodal", ["t1"])
    _save_network(Project.create("fr"), "zonal", ["t1"])
    Project.create("de")

    # Act
    listing = call_tool("list_networks").structured_content

    # Assert
    assert [(network["project"], network["name"]) for network in listing["networks"]] == [
        ("fr", "zonal"),
        ("gb", "nodal"),
        ("gb", "zonal"),
    ]
    assert (listing["total"], listing["offset"], listing["next_offset"]) == (3, 0, None)
    zonal = listing["networks"][2]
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
    _save_network(Project.create("fr"), "zonal", ["t1"])

    # Act
    listing = call_tool("list_networks", {"project": "GB", "network": "zonal"}).structured_content

    # Assert
    assert [(network["project"], network["name"]) for network in listing["networks"]] == [
        ("gb", "Zonal-2030")
    ]
    assert listing["total"] == 1


_LISTINGS = pytest.mark.parametrize(
    ("tool", "rows"), [("list_networks", "networks"), ("list_projects", "projects")]
)


def _save_three_projects_of_one_network() -> None:
    for name in ("de", "fr", "gb"):
        _save_network(Project.create(name), name, ["t1"])


@_LISTINGS
def test_a_listing_answers_the_page_that_limit_and_offset_name(
    call_tool: Callable[..., CallToolResult], tool: str, rows: str
) -> None:
    # Arrange
    _save_three_projects_of_one_network()

    # Act
    page = call_tool(tool, {"limit": 1, "offset": 1}).structured_content

    # Assert
    assert [row["name"] for row in page[rows]] == ["fr"]
    assert (page["total"], page["offset"], page["next_offset"]) == (3, 1, 2)


def test_list_networks_reads_the_record_of_the_networks_of_its_page_alone(
    call_tool: Callable[..., CallToolResult], monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _save_three_projects_of_one_network()
    read: list[str] = []
    listed_whole: list[str] = []
    get_network_record = Project.get_network_record

    def get_and_note(self: Project, name: str, **options: Any) -> Any:
        read.append(name)
        return get_network_record(self, name, **options)

    def list_and_note(self: Project) -> Any:
        listed_whole.append(self.name)
        return []

    monkeypatch.setattr(Project, "get_network_record", get_and_note)
    monkeypatch.setattr(Project, "list_network_records", list_and_note)

    # Act
    page = call_tool("list_networks", {"limit": 1, "offset": 1}).structured_content

    # Assert
    assert [row["name"] for row in page["networks"]] == ["fr"]
    assert (page["total"], page["next_offset"]) == (3, 2)
    assert (read, listed_whole) == (["fr"], [])


def test_list_networks_reads_the_page_again_when_a_network_goes_before_its_record_read(
    call_tool: Callable[..., CallToolResult], monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _save_three_projects_of_one_network()
    get_network_record = Project.get_network_record

    def delete_then_get(self: Project, name: str, **options: Any) -> Any:
        if name == "fr" and self.has_network("fr"):
            self.delete_network("fr")
        return get_network_record(self, name, **options)

    monkeypatch.setattr(Project, "get_network_record", delete_then_get)

    # Act
    result = call_tool("list_networks", {"limit": 1, "offset": 1})

    # Assert
    assert not result.is_error, result.content
    page = result.structured_content
    assert [row["name"] for row in page["networks"]] == ["gb"]
    assert (page["total"], page["next_offset"]) == (2, None)


def test_list_networks_pages_the_networks_of_the_projects_whose_name_holds_the_text(
    call_tool: Callable[..., CallToolResult], monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    britain = Project.create("gb")
    _save_network(britain, "zonal", ["t1"])
    _save_network(britain, "nodal", ["t1"])
    _save_network(Project.create("fr"), "zonal", ["t1"])
    _save_network(Project.create("gr"), "island", ["t1"])
    monkeypatch.setattr(server, "_SUMMARY_READ_LIMIT", 1)
    read: list[str] = []
    get_network_record = Project.get_network_record

    def get_and_note(self: Project, name: str, **options: Any) -> Any:
        read.append(f"{self.name}/{name}")
        return get_network_record(self, name, **options)

    monkeypatch.setattr(Project, "get_network_record", get_and_note)

    # Act
    page = call_tool("list_networks", {"project": "G", "limit": 2, "offset": 1}).structured_content

    # Assert
    assert [(row["project"], row["name"]) for row in page["networks"]] == [
        ("gb", "zonal"),
        ("gr", "island"),
    ]
    assert (page["total"], page["offset"], page["next_offset"]) == (3, 1, None)
    assert read == ["gb/zonal", "gr/island"]


@_LISTINGS
def test_a_listing_answers_only_the_rows_whose_page_fits_the_byte_cap(
    call_tool: Callable[..., CallToolResult], tool: str, rows: str
) -> None:
    # Arrange
    _save_three_projects_of_one_network()
    whole = call_tool(tool).structured_content
    cap = tool_support.calculate_response_bytes(whole) - 1

    # Act
    capped = call_tool(tool, max_response_bytes=cap).structured_content

    # Assert
    assert [row["name"] for row in whole[rows]] == ["de", "fr", "gb"]
    assert [row["name"] for row in capped[rows]] == ["de", "fr"]
    assert (capped["next_offset"], capped["total"]) == (2, 3)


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
    assert (listing["total"], listing["offset"], listing["next_offset"]) == (2, 0, None)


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


# A client holds the whole list in the context of every session.
_MAX_TOOL_LIST_BYTES = 120_000


def test_the_tool_list_stays_under_its_byte_limit(mcp_settings: McpSettings) -> None:
    # Arrange
    settings = replace(mcp_settings, chart_view="<!doctype html>", allows_deletes=True)

    async def run() -> ListToolsResult:
        async with Client(build_mcp_server(settings)) as client:
            return await client.list_tools()

    # Act
    listed = anyio.run(run)

    # Assert
    size = len(listed.model_dump_json(by_alias=True, exclude_none=True).encode())
    assert size <= _MAX_TOOL_LIST_BYTES, (
        f"tools/list holds {size} bytes; shorten a description or an output shape, or "
        "raise the limit and the design document together"
    )


def test_list_networks_is_read_only_and_publishes_its_output_shape(tools: dict[str, Tool]) -> None:
    tool = tools["list_networks"]

    assert tool.annotations is not None
    assert tool.annotations.read_only_hint is True
    assert tool.output_schema is not None
    assert tool.output_schema["properties"]["networks"]["type"] == "array"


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


def test_the_instructions_say_how_many_rows_of_a_listing_to_show_the_user(
    mcp_settings: McpSettings,
) -> None:
    # Arrange
    async def read() -> str:
        async with Client(build_mcp_server(mcp_settings)) as client:
            return client.instructions or ""

    # Act
    instructions = anyio.run(read)

    # Assert
    assert "name at most ten rows, say how many there are from total" in instructions
