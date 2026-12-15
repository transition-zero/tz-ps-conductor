from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from typing import Any

import anyio
import pytest
import tz_ps_pypsa
from fastapi.testclient import TestClient
from mcp import Client
from mcp.client.extension import ClientExtension
from mcp.server.apps import APP_MIME_TYPE, EXTENSION_ID
from mcp.types import CallToolResult, TextContent, TextResourceContents
from tz_ps_http.app import build_app
from tz_ps_http.mcp import McpSettings, build_mcp_server
from tz_ps_http.mcp.chart_tools import CHART_VIEW_URI
from tz_ps_http.mcp.map_tools import MAP_COLUMNS_META_KEY, build_map_view_uri
from tz_ps_models import Framework

from tz_ps_conductor import Network, Project

CallTool = Callable[..., CallToolResult]
_NETWORK = {"project": "gb", "network": "grid"}
_VIEW = "<!doctype html><title>map</title>"
# What mapColumnsParams in frontend/src/features/map/map-reads.ts sends for the Map tab.
_MAP_TAB_READ = {
    "type": [
        "buses",
        "lines",
        "transformers",
        "links",
        "generators",
        "loads",
        "storage_units",
        "stores",
        "carriers",
    ],
    "attribute": [
        "buses.x",
        "buses.y",
        "buses.v_nom",
        "buses.carrier",
        "lines.s_nom",
        "lines.length",
        "lines.bus0",
        "lines.bus1",
        "transformers.s_nom",
        "transformers.bus0",
        "transformers.bus1",
        "links.p_nom",
        "links.bus0",
        "links.bus1",
        "links.carrier",
        "generators.p_nom",
        "generators.bus",
        "generators.carrier",
        "loads.p_set",
        "loads.bus",
        "storage_units.p_nom",
        "storage_units.bus",
        "storage_units.carrier",
        "stores.e_nom",
        "stores.bus",
        "stores.carrier",
        "carriers.color",
        "carriers.nice_name",
    ],
    "port_family": ["links.bus"],
    "aggregate": ["mean"],
}


class _ShowsViews(ClientExtension):
    identifier = EXTENSION_ID

    def settings(self) -> dict[str, Any]:
        return {"mimeTypes": [APP_MIME_TYPE]}


def _text(result: CallToolResult) -> str:
    return " ".join(block.text for block in result.content if isinstance(block, TextContent))


def _content(result: CallToolResult) -> Any:
    assert not result.is_error, _text(result)
    return result.structured_content


def _call(
    settings: McpSettings, arguments: dict[str, Any], *, shows_views: bool = True
) -> CallToolResult:
    async def run() -> CallToolResult:
        extensions = [_ShowsViews()] if shows_views else None
        async with Client(build_mcp_server(settings), extensions=extensions) as client:
            return await client.call_tool("show_map", arguments)

    return anyio.run(run)


@pytest.fixture
def grid() -> None:
    """London and Leeds are placed. The other three buses are not: one holds no place, one
    a place off the globe, one a longitude with a latitude off it."""
    built = Network(name="grid", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = ["t0", "t1"]
    built.add_component("Carrier", "gas", color="#e05b09", nice_name="Gas")
    built.add_component("Bus", "London", x=-0.13, y=51.51, v_nom=400.0)
    built.add_component("Bus", "Leeds", x=-1.55, y=53.8, v_nom=400.0)
    built.add_component("Bus", "Nowhere")
    built.add_component("Bus", "Off the globe", x=500.0, y=10.0)
    built.add_component("Bus", "Too far north", x=10.0, y=95.0)
    built.add_component("Line", "London to Leeds", bus0="London", bus1="Leeds", s_nom=2000.0)
    built.add_component("Link", "Three ends", bus0="London", bus1="Leeds", bus2="Nowhere")
    built.add_component("Generator", "Gas", bus="London", carrier="gas", p_nom=800.0)
    built.add_component("Load", "City", bus="Leeds", p_set=[300.0, 500.0])
    Project.create("gb").save_network(built, title="create network")


@pytest.mark.usefixtures("grid")
def test_the_answer_counts_what_the_map_reads_and_names_each_component_it_cannot_place(
    call_tool: CallTool,
) -> None:
    # Act
    answered = _content(call_tool("show_map", _NETWORK))

    # Assert
    assert answered["project"] == "gb"
    assert answered["name"] == "grid"
    assert answered["counts"] == {
        "buses": 5,
        "lines": 1,
        "transformers": 0,
        "links": 1,
        "generators": 1,
        "loads": 1,
        "storage_units": 0,
        "stores": 0,
        "carriers": 1,
    }
    assert answered["placed_type"] == "buses"
    assert answered["unplaced"] == ["Nowhere", "Off the globe", "Too far north"]
    assert answered["unplaced_total"] == 3


@pytest.mark.usefixtures("grid")
def test_a_named_version_is_the_one_the_answer_reads(call_tool: CallTool) -> None:
    # Arrange
    owner = Project.get("gb")
    first = str(owner.get_network_record("grid").version.version_id)
    edited = owner.get_network("grid")
    edited.add_component("Bus", "Later", x=1.0, y=52.0)
    owner.save_network(edited, title="add a bus")

    # Act
    earlier = _content(call_tool("show_map", {**_NETWORK, "version_id": first}))
    current = _content(call_tool("show_map", _NETWORK))

    # Assert
    assert earlier["version_id"] == first
    assert earlier["counts"]["buses"] == 5
    assert current["version_id"] != first
    assert current["counts"]["buses"] == 6


@pytest.mark.usefixtures("grid")
def test_the_view_s_columns_are_what_the_rest_api_answers_the_map_tab(
    mcp_settings: McpSettings,
) -> None:
    # Act
    result = _call(replace(mcp_settings, map_view=_VIEW), _NETWORK)
    answer = TestClient(build_app()).get(
        "/api/projects/gb/networks/grid/components:columns", params=_MAP_TAB_READ
    )

    # Assert
    assert answer.status_code == 200, answer.text
    assert not result.is_error, _text(result)
    assert result.meta is not None
    assert result.meta[MAP_COLUMNS_META_KEY] == answer.json()
    assert answer.json()["types"]["links"]["columns"]["bus2"] == ["Nowhere"]
    assert answer.json()["aggregates"]["mean"]["loads"]["p_set"] == {"City": 400.0}


@pytest.mark.usefixtures("grid")
def test_the_columns_reach_the_view_alone_and_not_the_text_the_model_reads(
    mcp_settings: McpSettings,
) -> None:
    # Act
    result = _call(replace(mcp_settings, map_view=_VIEW), _NETWORK)

    # Assert
    assert "London to Leeds" not in _text(result)
    assert "types" not in _content(result)


@pytest.mark.usefixtures("grid")
def test_a_server_that_holds_no_view_sends_no_columns(call_tool: CallTool) -> None:
    # Act
    result = call_tool("show_map", _NETWORK)

    # Assert
    assert not result.is_error, _text(result)
    assert MAP_COLUMNS_META_KEY not in (result.meta or {})


def test_an_answer_over_the_response_cap_names_fewer_components_and_still_counts_them_all(
    mcp_settings: McpSettings,
) -> None:
    # Arrange
    built = Network(name="grid", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    for index in range(200):
        built.add_component("Bus", f"unplaced bus {index:03}")
    Project.create("gb").save_network(built, title="create network")
    settings = replace(mcp_settings, map_view=_VIEW, max_response_bytes=1000)

    # Act
    result = _call(settings, _NETWORK)
    answered = _content(result)

    # Assert
    assert len(_text(result).encode()) <= 1000
    assert 0 < len(answered["unplaced"]) < 200
    assert answered["unplaced"][0] == "unplaced bus 000"
    assert answered["unplaced_total"] == 200
    assert result.meta is not None
    assert len(result.meta[MAP_COLUMNS_META_KEY]["types"]["buses"]["name"]) == 200


def test_an_answer_whose_first_name_is_over_the_response_cap_names_none_and_still_counts_them(
    mcp_settings: McpSettings,
) -> None:
    # Arrange
    built = Network(name="grid", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.add_component("Bus", "b" * 2000)
    Project.create("gb").save_network(built, title="create network")
    settings = replace(mcp_settings, map_view=_VIEW, max_response_bytes=1000)

    # Act
    result = _call(settings, _NETWORK)

    # Assert
    assert not result.is_error, _text(result)
    answered = _content(result)
    assert answered["unplaced"] == []
    assert answered["unplaced_total"] == 1
    assert result.meta is not None
    assert result.meta[MAP_COLUMNS_META_KEY]["types"]["buses"]["name"] == ["b" * 2000]


def test_a_network_of_a_framework_that_declares_no_map_is_refused(
    call_tool: CallTool, register_stub_framework: Callable[..., Framework]
) -> None:
    # Arrange
    register_stub_framework("acme-fw")
    Project.create("gb").save_network(
        Network(name="grid", framework="acme-fw"), title="create network"
    )

    # Act
    result = call_tool("show_map", _NETWORK)

    # Assert
    assert result.is_error
    assert "the framework 'acme-fw' declares no map" in _text(result)


def test_the_tool_binds_the_view_only_on_a_server_that_holds_one(
    mcp_settings: McpSettings,
) -> None:
    # Arrange
    async def read(settings: McpSettings) -> tuple[Any, list[str]]:
        async with Client(build_mcp_server(settings)) as client:
            tools = {tool.name: tool for tool in (await client.list_tools()).tools}
            resources = [str(held.uri) for held in (await client.list_resources()).resources]
            return tools["show_map"].meta, resources

    # Act
    meta, resources = anyio.run(read, replace(mcp_settings, map_view=_VIEW))
    meta_without, resources_without = anyio.run(read, mcp_settings)

    # Assert
    assert meta == {"ui": {"resourceUri": build_map_view_uri(_VIEW)}}
    assert build_map_view_uri(_VIEW) in resources
    assert meta_without is None
    assert resources_without == []


def test_the_view_s_uri_moves_with_its_html() -> None:
    assert build_map_view_uri(_VIEW) != build_map_view_uri(_VIEW + "<p>changed</p>")
    assert build_map_view_uri(_VIEW) == build_map_view_uri(_VIEW)


def test_the_view_is_read_as_an_mcp_app_that_may_reach_the_basemap_host(
    mcp_settings: McpSettings,
) -> None:
    # Arrange
    async def read() -> Any:
        server = build_mcp_server(replace(mcp_settings, map_view=_VIEW))
        async with Client(server) as client:
            return (await client.read_resource(build_map_view_uri(_VIEW))).contents

    # Act
    (held,) = anyio.run(read)

    # Assert
    assert isinstance(held, TextResourceContents)
    assert held.text == _VIEW
    assert held.mime_type == APP_MIME_TYPE
    assert held.meta is not None
    assert held.meta["ui"]["csp"] == {
        "connectDomains": ["https://tiles.openfreemap.org"],
        "resourceDomains": ["https://tiles.openfreemap.org"],
    }


def test_a_server_that_holds_both_views_serves_both(mcp_settings: McpSettings) -> None:
    # Arrange
    async def read() -> list[str]:
        server = build_mcp_server(replace(mcp_settings, chart_view=_VIEW, map_view=_VIEW))
        async with Client(server) as client:
            return [str(held.uri) for held in (await client.list_resources()).resources]

    # Act
    resources = anyio.run(read)

    # Assert
    assert set(resources) >= {CHART_VIEW_URI, build_map_view_uri(_VIEW)}


@pytest.mark.usefixtures("grid")
@pytest.mark.parametrize(
    ("holds_view", "shows_views", "expected"),
    [(True, True, True), (True, False, False), (False, True, False)],
)
def test_client_shows_view_needs_a_view_and_a_client_that_declares_views(
    mcp_settings: McpSettings, holds_view: bool, shows_views: bool, expected: bool
) -> None:
    # Arrange
    settings = replace(mcp_settings, map_view=_VIEW if holds_view else None)

    # Act
    answered = _content(_call(settings, _NETWORK, shows_views=shows_views))

    # Assert
    assert answered["client_shows_view"] is expected
