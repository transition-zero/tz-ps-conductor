from __future__ import annotations

import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa  # noqa: F401
from mcp.types import CallToolResult, TextContent, Tool
from tz_ps_models import ComponentKey
from tz_ps_testing.paths import BACKEND

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import discover_frameworks

_NETCDF = BACKEND / "tests" / "fixtures" / "example_3.nc"
_DAY = {
    "start": "2030-01-01T00:00",
    "connector": "for",
    "step": "hourly",
    "length": 3,
    "length_unit": "hours",
}

CallTool = Callable[..., CallToolResult]


def _text(result: CallToolResult) -> str:
    return " ".join(block.text for block in result.content if isinstance(block, TextContent))


def _content(result: CallToolResult) -> Any:
    assert not result.is_error, _text(result)
    return result.structured_content


def _create_network(call_tool: CallTool) -> None:
    _content(call_tool("create_project", {"name": "iberia"}))
    _content(
        call_tool(
            "create_network",
            {"project": "iberia", "name": "zonal", "framework": "PyPSA", "span": _DAY},
        )
    )


def test_a_network_built_through_the_tools_holds_its_components_and_series(
    call_tool: CallTool,
) -> None:
    # Arrange
    _create_network(call_tool)

    # Act
    added = _content(
        call_tool(
            "add_components",
            {
                "project": "iberia",
                "network": "zonal",
                "components": [
                    {"type": "Bus", "name": "madrid", "attributes": {}},
                    {"type": "loads", "name": "demand", "attributes": {"bus": "madrid"}},
                    {
                        "type": "Generator",
                        "name": "solar",
                        "attributes": {"bus": "madrid", "p_nom": 100.0},
                    },
                ],
            },
        )
    )
    written = _content(
        call_tool(
            "write_series",
            {
                "project": "iberia",
                "network": "zonal",
                "series": [
                    {
                        "type": "Load",
                        "attribute": "p_set",
                        "component": "demand",
                        "values": [10.0, 20.0, 30.0],
                    }
                ],
            },
        )
    )

    # Assert
    assert added["created"] is True
    assert written["created"] is True
    owner = Project.get("iberia")
    record = owner.get_network_record("zonal")
    assert record.component_counts == {"Bus": 1, "Load": 1, "Generator": 1}
    assert len(record.timesteps) == 3
    assert [version.version_number for version in owner.list_versions("zonal")] == [1, 2, 3]
    demand = owner.get_network("zonal").model.find_component(ComponentKey("demand", "Load"))
    assert demand is not None
    assert list(getattr(demand, "p_set")) == [10.0, 20.0, 30.0]  # noqa: B009


def test_add_components_refuses_the_whole_batch_when_one_component_is_refused(
    call_tool: CallTool,
) -> None:
    # Arrange
    _create_network(call_tool)

    # Act
    result = call_tool(
        "add_components",
        {
            "project": "iberia",
            "network": "zonal",
            "components": [
                {"type": "Bus", "name": "madrid", "attributes": {}},
                {"type": "Generator", "name": "solar", "attributes": {"p_nom": True}},
            ],
        },
    )

    # Assert
    assert result.is_error
    assert Project.get("iberia").get_network_record("zonal").component_counts == {}


def test_set_timesteps_replaces_the_axis_as_a_new_version(call_tool: CallTool) -> None:
    # Arrange
    _create_network(call_tool)

    # Act
    saved = _content(
        call_tool(
            "set_timesteps",
            {"project": "iberia", "network": "zonal", "timesteps": ["2040-01-01 00:00"]},
        )
    )

    # Assert
    assert saved["created"] is True
    record = Project.get("iberia").get_network_record("zonal")
    assert record.timesteps == ("2040-01-01 00:00",)


def test_create_project_refuses_a_name_already_in_use(call_tool: CallTool) -> None:
    # Arrange
    _content(call_tool("create_project", {"name": "iberia", "description": "first"}))

    # Act
    result = call_tool("create_project", {"name": "iberia"})

    # Assert
    assert result.is_error
    assert Project.get("iberia").description == "first"


def test_copy_network_saves_the_source_as_version_1_of_a_new_network(call_tool: CallTool) -> None:
    # Arrange
    _create_network(call_tool)

    # Act
    copied = _content(
        call_tool("copy_network", {"project": "iberia", "name": "zonal", "to_name": "copy"})
    )

    # Assert
    record = Project.get("iberia").get_network_record("copy")
    assert copied["version_id"] == str(record.version.version_id)
    assert record.version.version_number == 1
    assert len(record.timesteps) == 3


def test_a_netcdf_file_in_the_import_folder_imports_as_version_1(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    discover_frameworks()
    _content(call_tool("create_project", {"name": "iberia"}))
    file = import_folder / "baseline.nc"
    shutil.copyfile(_NETCDF, file)

    # Act
    started = _content(
        call_tool(
            "import_network_file",
            {"project": "iberia", "name": "baseline", "path": str(file), "framework": "PyPSA"},
        )
    )
    ended = started
    for _ in range(10):
        ended = _content(
            call_tool("get_import", {"import_id": started["import_id"], "wait_seconds": 30})
        )
        if ended["status"] not in ("queued", "running"):
            break

    # Assert
    assert ended["status"] == "succeeded", ended["detail"]
    record = Project.get("iberia").get_network_record("baseline")
    assert ended["version_id"] == str(record.version.version_id)
    assert record.version.version_number == 1


@pytest.mark.parametrize("relative", ["../baseline.nc", "linked.nc"])
def test_a_path_outside_the_import_folder_is_refused_and_not_read(
    call_tool: CallTool, import_folder: Path, relative: str
) -> None:
    # Arrange
    _content(call_tool("create_project", {"name": "iberia"}))
    outside = import_folder.parent / "baseline.nc"
    shutil.copyfile(_NETCDF, outside)
    outside.chmod(0)
    (import_folder / "linked.nc").symlink_to(outside)

    # Act
    result = call_tool(
        "import_network_file",
        {
            "project": "iberia",
            "name": "baseline",
            "path": str(import_folder / relative),
            "framework": "PyPSA",
        },
    )

    # Assert
    assert result.is_error
    assert "not inside the import folder" in _text(result)
    assert not Project.get("iberia").has_network("baseline")


def test_every_tool_declares_its_annotations_and_output_shape(tools: dict[str, Tool]) -> None:
    for tool in tools.values():
        assert tool.annotations is not None, tool.name
        assert tool.output_schema is not None, tool.name
    read_only = {
        name
        for name, tool in tools.items()
        if tool.annotations is not None and tool.annotations.read_only_hint
    }
    assert read_only == {"list_networks", "list_projects", "get_network", "get_import"}
