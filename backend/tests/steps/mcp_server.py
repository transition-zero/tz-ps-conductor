from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import anyio
import pytest
import tz_ps_pypsa
from mcp import Client
from pytest_bdd import given, parsers, then, when
from tz_ps_http.mcp import McpSettings, build_mcp_server

from tz_ps_conductor import Network, Project

# The read tools these scenarios call never open the import folder.
_MCP_SETTINGS = McpSettings(import_folder=Path("imports"), max_import_bytes=1 << 20)


@dataclass
class McpContext:
    tools: dict[str, Any] = field(default_factory=dict)
    answer: dict[str, Any] = field(default_factory=dict)


@pytest.fixture
def mcp_context() -> McpContext:
    return McpContext()


@given(parsers.parse('the MCP storage holds project "{project}" with network "{network}"'))
def _(project: str, network: str) -> None:
    built = Network(name=network, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = ["t1"]
    built.add_component("Bus", "north")
    Project.create(project).save_network(built, title="create network")


@given(parsers.parse('the MCP storage holds project "{project}" with no network'))
def _(project: str) -> None:
    Project.create(project)


@when("an MCP client lists the tools")
def _(mcp_context: McpContext) -> None:
    async def read() -> dict[str, Any]:
        async with Client(build_mcp_server(_MCP_SETTINGS)) as client:
            return {tool.name: tool for tool in (await client.list_tools()).tools}

    mcp_context.tools = anyio.run(read)


@when(parsers.parse('an MCP client calls "{tool}"'))
def _(mcp_context: McpContext, tool: str) -> None:
    mcp_context.answer = _call(tool, {})


@when(parsers.parse('an MCP client calls "{tool}" for network "{network}" of "{project}"'))
def _(mcp_context: McpContext, tool: str, network: str, project: str) -> None:
    mcp_context.answer = _call(tool, {"project": project, "network": network})


@then(parsers.parse('the MCP tools "{names}" are read-only and publish their output shape'))
def _(mcp_context: McpContext, names: str) -> None:
    for name in names.split(", "):
        tool = mcp_context.tools[name]
        assert tool.annotations.read_only_hint is True, name
        assert tool.output_schema is not None, name


@then(parsers.parse('the MCP answer lists projects "{names}"'))
def _(mcp_context: McpContext, names: str) -> None:
    assert [project["name"] for project in mcp_context.answer["projects"]] == names.split(", ")


@then(parsers.parse('the MCP answer says project "{project}" holds {count:d} network'))
def _(mcp_context: McpContext, project: str, count: int) -> None:
    [listed] = [entry for entry in mcp_context.answer["projects"] if entry["name"] == project]
    assert listed["network_count"] == count


@then(parsers.parse('the MCP answer names network "{network}" of project "{project}"'))
def _(mcp_context: McpContext, network: str, project: str) -> None:
    assert (mcp_context.answer["project"], mcp_context.answer["name"]) == (project, network)


def _call(tool: str, arguments: dict[str, str]) -> dict[str, Any]:
    async def call() -> dict[str, Any]:
        async with Client(build_mcp_server(_MCP_SETTINGS)) as client:
            result = await client.call_tool(tool, arguments)
            assert not result.is_error, result.content
            answer: dict[str, Any] = result.structured_content
            return answer

    return anyio.run(call)
