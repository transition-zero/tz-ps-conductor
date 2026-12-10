from __future__ import annotations

import json
import math
import shutil
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import anyio
import pytest
import tz_ps_pypsa  # noqa: F401
from mcp import Client
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import CallToolResult, TextContent, Tool
from tz_ps_http.mcp import McpSettings, build_mcp_server
from tz_ps_http.mcp import server as server_module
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


def _edit(call_tool: CallTool, name: str, arguments: dict[str, Any]) -> CallToolResult:
    """Calls a tool that changes a network at the version it holds now, unless the
    arguments name one."""
    current = Project.get(arguments["project"]).get_network_record(arguments["network"])
    return call_tool(name, {"expected_version_id": str(current.version.version_id), **arguments})


def _create_network(call_tool: CallTool, hours: int = 3) -> None:
    _content(call_tool("create_project", {"name": "iberia"}))
    span = {**_DAY, "length": hours}
    _content(
        call_tool(
            "create_network",
            {"project": "iberia", "name": "zonal", "framework": "PyPSA", "span": span},
        )
    )


def _add_demand(call_tool: CallTool) -> None:
    _content(
        _edit(
            call_tool,
            "add_components",
            {
                "project": "iberia",
                "network": "zonal",
                "components": [
                    {"type": "Bus", "name": "madrid", "attributes": {}},
                    {"type": "Load", "name": "demand", "attributes": {"bus": "madrid"}},
                ],
            },
        )
    )


def test_a_network_built_through_the_tools_holds_its_components_and_series(
    call_tool: CallTool,
) -> None:
    # Arrange
    _create_network(call_tool)

    # Act
    added = _content(
        _edit(
            call_tool,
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
        _edit(
            call_tool,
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
    result = _edit(
        call_tool,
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
        _edit(
            call_tool,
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
    read = _content(call_tool("get_network", {"project": "iberia", "network": "copy"}))
    assert {key: copied[key] for key in read} == read
    assert record.version.version_number == 1
    assert len(record.timesteps) == 3
    [listed] = _content(call_tool("list_versions", {"project": "iberia", "network": "copy"}))[
        "versions"
    ]
    assert listed["copied_from"] == {
        "project": "iberia",
        "network": "zonal",
        "version_id": copied["source_version_id"],
    }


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
    assert read_only == {
        "list_networks",
        "list_projects",
        "get_network",
        "get_import",
        "list_versions",
        "compare_versions",
        "list_components",
        "summarise_series",
        "get_run",
        "list_runs",
        "get_results_summary",
        "read_output_series",
        "read_constraint_cells",
        "show_chart",
    }
    for name in ("remove_components", "restore_version", "cancel_run"):
        annotations = tools[name].annotations
        assert annotations is not None
        assert annotations.destructive_hint, name


def test_a_file_name_is_read_from_the_import_folder(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    discover_frameworks()
    _content(call_tool("create_project", {"name": "iberia"}))
    shutil.copyfile(_NETCDF, import_folder / "baseline.nc")

    # Act
    started = _content(
        call_tool(
            "import_network_file",
            {"project": "iberia", "name": "baseline", "path": "baseline.nc", "framework": "PyPSA"},
        )
    )

    # Assert
    assert started["status"] in ("queued", "running", "succeeded")


@pytest.mark.skipif(sys.platform == "win32", reason="Windows chmod cannot deny reading")
def test_an_unreadable_file_in_the_import_folder_is_a_tool_error_that_names_it(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    discover_frameworks()
    _content(call_tool("create_project", {"name": "iberia"}))
    file = import_folder / "baseline.nc"
    shutil.copyfile(_NETCDF, file)
    file.chmod(0)

    # Act
    result = call_tool(
        "import_network_file",
        {"project": "iberia", "name": "baseline", "path": "baseline.nc", "framework": "PyPSA"},
    )

    # Assert
    assert result.is_error
    assert "cannot read" in _text(result)
    assert str(file.resolve()) in _text(result)


@pytest.mark.parametrize(
    ("component", "refusal"),
    [
        ({"type": "Bus", "name": "..", "attributes": {}}, "cannot be named"),
        ({"type": "Bus", "name": "madrid", "attributes": {"v_nom": [1.0, 2.0]}}, "series"),
    ],
)
def test_add_components_refuses_what_the_component_routes_refuse(
    call_tool: CallTool, component: dict[str, Any], refusal: str
) -> None:
    # Arrange
    _create_network(call_tool)

    # Act
    result = _edit(
        call_tool,
        "add_components",
        {"project": "iberia", "network": "zonal", "components": [component]},
    )

    # Assert
    assert result.is_error
    assert refusal in _text(result)
    assert Project.get("iberia").get_network_record("zonal").component_counts == {}


@pytest.mark.parametrize(
    ("series", "refusal"),
    [
        (
            [{"type": "Load", "attribute": "p_set", "component": "demand", "values": []}],
            "no values",
        ),
        (
            [
                {"type": "Load", "attribute": "p_set", "component": "demand", "values": [1.0] * 3},
                {"type": "loads", "attribute": "p_set", "component": "demand", "values": [2.0] * 3},
            ],
            "more than once",
        ),
    ],
)
def test_write_series_refuses_an_empty_series_and_a_series_named_twice(
    call_tool: CallTool, series: list[dict[str, Any]], refusal: str
) -> None:
    # Arrange
    _create_network(call_tool)
    _add_demand(call_tool)
    before = Project.get("iberia").get_network_record("zonal").version.version_id

    # Act
    result = _edit(
        call_tool, "write_series", {"project": "iberia", "network": "zonal", "series": series}
    )

    # Assert
    assert result.is_error
    assert refusal in _text(result)
    assert Project.get("iberia").get_network_record("zonal").version.version_id == before


def test_create_network_answers_what_get_network_reads(call_tool: CallTool) -> None:
    # Arrange
    _content(call_tool("create_project", {"name": "iberia"}))

    # Act
    created = _content(
        call_tool(
            "create_network",
            {"project": "iberia", "name": "zonal", "framework": "PyPSA", "span": _DAY},
        )
    )
    read = _content(call_tool("get_network", {"project": "iberia", "network": "zonal"}))

    # Assert
    assert {key: created[key] for key in read} == read


def test_add_components_refuses_a_number_that_is_not_finite(
    call_tool: CallTool, mcp_settings: McpSettings
) -> None:
    # Arrange
    _create_network(call_tool)
    component = {"type": "Bus", "name": "madrid", "attributes": {"v_nom": math.inf}}
    current = Project.get("iberia").get_network_record("zonal").version.version_id

    # Act
    refusal = _call_without_json(
        mcp_settings,
        "add_components",
        {
            "project": "iberia",
            "network": "zonal",
            "components": [component],
            "expected_version_id": str(current),
        },
    )

    # Assert
    assert "finite" in refusal
    assert Project.get("iberia").get_network_record("zonal").component_counts == {}


def test_get_import_refuses_a_wait_that_is_not_a_number(mcp_settings: McpSettings) -> None:
    # Act
    refusal = _call_without_json(
        mcp_settings, "get_import", {"import_id": "any", "wait_seconds": math.nan}
    )

    # Assert
    assert "finite number" in refusal


def _call_without_json(settings: McpSettings, tool: str, arguments: dict[str, Any]) -> str:
    """A client's JSON can carry a raw ``NaN`` or ``Infinity`` token, but the in-memory
    client writes each as null, so the call skips the transport."""

    async def call() -> None:
        await build_mcp_server(settings).call_tool(tool, arguments)

    with pytest.raises(ToolError) as refused:
        anyio.run(call)
    return str(refused.value)


def test_get_import_sends_progress_while_an_import_is_queued(
    monkeypatch: pytest.MonkeyPatch, mcp_settings: McpSettings, import_folder: Path
) -> None:
    # Arrange
    discover_frameworks()
    monkeypatch.setattr(server_module, "get_import_executor", _HeldImports)
    Project.create("iberia")
    shutil.copyfile(_NETCDF, import_folder / "baseline.nc")
    sent: list[float] = []

    async def record(progress: float, total: float | None, message: str | None) -> None:
        sent.append(progress)

    async def run() -> tuple[Any, Any]:
        async with Client(build_mcp_server(mcp_settings)) as client:
            started = await client.call_tool(
                "import_network_file",
                {
                    "project": "iberia",
                    "name": "baseline",
                    "path": "baseline.nc",
                    "framework": "PyPSA",
                },
            )
            assert started.structured_content is not None
            waited = await client.call_tool(
                "get_import",
                {"import_id": started.structured_content["import_id"], "wait_seconds": 1.2},
                progress_callback=record,
            )
            return started, waited

    # Act
    started, waited = anyio.run(run)

    # Assert
    assert _content(started)["status"] == "queued"
    assert _content(waited)["status"] == "queued"
    assert sent


class _HeldImports:
    """An executor that takes every import and runs none, so each stays queued."""

    def submit_import(self, import_id: str) -> None: ...

    def cancel_import(self, import_id: str) -> None: ...


def test_add_components_answers_the_first_component_it_cannot_add(
    call_tool: CallTool, mcp_settings: McpSettings
) -> None:
    """A number JSON cannot carry rides on its own component's edit, so an earlier
    component's refusal reaches the caller first."""
    # Arrange
    _create_network(call_tool)
    _edit(
        call_tool,
        "add_components",
        {
            "project": "iberia",
            "network": "zonal",
            "components": [{"type": "Bus", "name": "madrid", "attributes": {"v_nom": 220.0}}],
        },
    )

    current = Project.get("iberia").get_network_record("zonal").version.version_id

    # Act
    refusal = _call_without_json(
        mcp_settings,
        "add_components",
        {
            "project": "iberia",
            "network": "zonal",
            "components": [
                {"type": "Bus", "name": "madrid", "attributes": {"v_nom": 400.0}},
                {"type": "Bus", "name": "bilbao", "attributes": {"v_nom": math.inf}},
            ],
            "expected_version_id": str(current),
        },
    )

    # Assert
    assert "madrid" in refusal
    assert "finite" not in refusal


def test_a_refused_import_answers_its_problems(call_tool: CallTool, import_folder: Path) -> None:
    # Arrange
    import pandas as pd
    import pypsa

    discover_frameworks()
    _content(call_tool("create_project", {"name": "iberia"}))
    network = pypsa.Network(name="multi-period")
    network.add("Bus", "b0")
    network.snapshots = pd.MultiIndex.from_product(  # type: ignore[assignment]
        [[2030, 2040], pd.date_range("2030-01-01", periods=2, freq="h")],
        names=["period", "timestep"],
    )
    network.export_to_netcdf(import_folder / "multi-period.nc")

    # Act
    started = _content(
        call_tool(
            "import_network_file",
            {
                "project": "iberia",
                "name": "periods",
                "path": "multi-period.nc",
                "framework": "PyPSA",
            },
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
    assert ended["status"] == "failed"
    [problem] = ended["problems"]
    assert problem["type"] == "structured-timesteps"
    assert "more than one investment period" in problem["message"]


def _write_demand(call_tool: CallTool, entry: dict[str, Any]) -> CallToolResult:
    series = [{"type": "Load", "attribute": "p_set", "component": "demand", **entry}]
    return _edit(
        call_tool, "write_series", {"project": "iberia", "network": "zonal", "series": series}
    )


def _read_demand() -> list[float] | None:
    demand = (
        Project.get("iberia")
        .get_network("zonal")
        .model.find_component(ComponentKey("demand", "Load"))
    )
    assert demand is not None
    held = getattr(demand, "p_set")  # noqa: B009
    return None if held is None else list(held)


def test_write_series_repeats_a_scaled_pattern_across_the_axis(call_tool: CallTool) -> None:
    # Arrange
    _create_network(call_tool, hours=336)
    _add_demand(call_tool)
    day = [float(hour) for hour in range(24)]

    # Act
    result = _write_demand(call_tool, {"pattern": day, "scale": 2.0})

    # Assert
    assert _content(result)["created"] is True
    assert _read_demand() == [2.0 * value for value in day] * 14


def test_write_series_cuts_a_pattern_off_at_the_end_of_the_axis(call_tool: CallTool) -> None:
    # Arrange
    _create_network(call_tool, hours=5)
    _add_demand(call_tool)

    # Act
    result = _write_demand(call_tool, {"pattern": [1.0, 2.0, 3.0]})

    # Assert
    _content(result)
    assert _read_demand() == [1.0, 2.0, 3.0, 1.0, 2.0]


def test_write_series_takes_a_pattern_as_long_as_the_axis(call_tool: CallTool) -> None:
    # Arrange
    _create_network(call_tool, hours=3)
    _add_demand(call_tool)

    # Act
    result = _write_demand(call_tool, {"pattern": [4.0, 5.0, 6.0]})

    # Assert
    _content(result)
    assert _read_demand() == [4.0, 5.0, 6.0]


def test_write_series_keeps_a_non_finite_pattern_value_non_finite(call_tool: CallTool) -> None:
    # Arrange
    _create_network(call_tool, hours=4)
    _add_demand(call_tool)

    # Act
    result = _write_demand(call_tool, {"pattern": ["NaN", "Infinity"], "scale": 3.0})

    # Assert
    _content(result)
    held = _read_demand()
    assert held is not None
    assert [math.isnan(value) for value in held] == [True, False, True, False]
    assert held[1] == held[3] == math.inf


def test_write_series_hands_a_non_finite_scaled_value_on_as_its_spelling(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _create_network(call_tool, hours=5)
    _add_demand(call_tool)
    handed_on: list[Any] = []
    write_series = Project.write_series

    def record_the_patch(self: Project, network: str, content: Any, **kwargs: Any) -> Any:
        handed_on.append(content)
        return write_series(self, network, content, **kwargs)

    monkeypatch.setattr(Project, "write_series", record_the_patch)

    # Act
    result = _write_demand(call_tool, {"pattern": [1.0, 2.0, 3.0, 4.0, "NaN"], "scale": 2.0})

    # Assert
    _content(result)
    [patch] = handed_on
    assert '"NaN"' in json.dumps(patch, allow_nan=False)
    held = _read_demand()
    assert held is not None
    assert held[:4] == [2.0, 4.0, 6.0, 8.0]
    assert math.isnan(held[4])


@pytest.mark.parametrize(
    ("entry", "refusal"),
    [
        ({"pattern": [1.0] * 4}, "longer than the 3 timesteps"),
        ({"pattern": []}, "no values"),
        ({"values": [1.0] * 3, "pattern": [1.0]}, "both values and pattern"),
        ({"values": None, "pattern": [1.0]}, "both values and pattern"),
        ({"scale": 2.0}, "scale needs a pattern"),
        ({"values": [1.0] * 3, "scale": 2.0}, "scale needs a pattern"),
        ({}, "needs values or a pattern"),
        ({"pattern": [1.0], "scale": "Infinity"}, "scale must be finite"),
        ({"pattern": [1.0], "scale": "NaN"}, "scale must be finite"),
    ],
)
def test_write_series_refuses_a_pattern_it_cannot_expand(
    call_tool: CallTool, entry: dict[str, Any], refusal: str
) -> None:
    # Arrange
    _create_network(call_tool, hours=3)
    _add_demand(call_tool)
    before = Project.get("iberia").get_network_record("zonal").version.version_id

    # Act
    result = _write_demand(call_tool, entry)

    # Assert
    assert result.is_error
    assert refusal in _text(result)
    assert Project.get("iberia").get_network_record("zonal").version.version_id == before


def test_write_series_publishes_scale_as_a_plain_number(tools: dict[str, Tool]) -> None:
    # Arrange
    schema = tools["write_series"].input_schema

    # Act
    scale = schema["$defs"]["SeriesToWrite"]["properties"]["scale"]

    # Assert
    assert scale["type"] == "number"
    assert "anyOf" not in scale
    assert "enum" not in scale


def test_write_series_still_removes_a_series_with_null_values(call_tool: CallTool) -> None:
    # Arrange
    _create_network(call_tool, hours=3)
    _add_demand(call_tool)
    _content(_write_demand(call_tool, {"pattern": [5.0]}))

    # Act
    result = _write_demand(call_tool, {"values": None})

    # Assert
    _content(result)
    assert _read_demand() is None
