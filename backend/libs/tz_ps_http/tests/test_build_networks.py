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
from tz_ps_datawarehouse import VersionNotFoundError
from tz_ps_http.mcp import McpSettings, build_mcp_server
from tz_ps_http.mcp import server as server_module
from tz_ps_models import ComponentKey, NetworkKey
from tz_ps_testing.paths import BACKEND

from tz_ps_conductor import InlineSeriesPatch, Project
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
        "version_number": copied["source_version_number"],
        "version_title": copied["source_version_title"],
        "version_number_is_shared": False,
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
    assert (
        ended["version_number"],
        ended["version_title"],
        ended["version_number_is_shared"],
    ) == (1, record.version.title, False)
    assert started["version_number"] is None


def test_an_import_names_no_version_of_a_network_created_again_under_its_name(
    call_tool: CallTool, import_folder: Path, list_as_created_again: Callable[[str], None]
) -> None:
    # Arrange
    discover_frameworks()
    _content(call_tool("create_project", {"name": "iberia"}))
    file = import_folder / "baseline.nc"
    shutil.copyfile(_NETCDF, file)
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
    assert ended["status"] == "succeeded", ended["detail"]
    list_as_created_again("baseline")

    # Act
    read = _content(call_tool("get_import", {"import_id": started["import_id"]}))

    # Assert
    assert (read["version_number"], read["version_title"]) == (None, None)
    assert read["version_id"] == ended["version_id"]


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
        "list_constraints",
        "read_input_series",
        "read_timesteps",
    }
    for name in ("export_series", "export_components"):
        annotations = tools[name].annotations
        assert annotations is not None
        assert annotations.destructive_hint, name
        assert annotations.idempotent_hint, name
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


def _import_file(call_tool: CallTool, call_until_ended: CallTool, path: str) -> Any:
    started = _content(
        call_tool(
            "import_network_file",
            {"project": "iberia", "name": "imported", "path": path, "framework": "PyPSA"},
        )
    )
    return _content(call_until_ended("get_import", {"import_id": started["import_id"]}))


def test_the_import_of_a_solved_file_keeps_its_results_and_warns_of_nothing(
    call_tool: CallTool, call_until_ended: CallTool, import_folder: Path
) -> None:
    # Arrange
    import pandas as pd
    import pypsa

    discover_frameworks()
    _content(call_tool("create_project", {"name": "iberia"}))
    network = pypsa.Network(name="solved")
    network.set_snapshots(list(pd.date_range("2030-01-01", periods=3, freq="h")))
    network.add("Bus", "b0")
    network.add("Generator", "gas", bus="b0", p_nom=50.0)
    network.generators_t["p"] = pd.DataFrame({"gas": [10.0, 20.0, 30.0]}, index=network.snapshots)
    network.export_to_netcdf(import_folder / "solved.nc")

    # Act
    ended = _import_file(call_tool, call_until_ended, "solved.nc")

    # Assert
    assert ended["status"] == "succeeded", ended["detail"]
    assert ended["warnings"] == []
    assert Project.get("iberia").has_results("imported")


def test_the_import_of_values_that_are_not_finite_keeps_them_and_counts_them(
    call_tool: CallTool, call_until_ended: CallTool, import_folder: Path
) -> None:
    # Arrange
    import pandas as pd
    import pypsa

    discover_frameworks()
    _content(call_tool("create_project", {"name": "iberia"}))
    network = pypsa.Network(name="odd")
    network.set_snapshots(list(pd.date_range("2030-01-01", periods=3, freq="h")))
    network.add("Bus", "b0")
    network.add("Generator", "gas", bus="b0", p_nom=float("inf"), control="NOT_A_CONTROL")
    network.add("Load", "demand", bus="b0", p_set=[1.0, float("nan"), 3.0])
    network.export_to_netcdf(import_folder / "odd.nc")

    # Act
    ended = _import_file(call_tool, call_until_ended, "odd.nc")

    # Assert
    assert ended["status"] == "succeeded", ended["detail"]
    kept_one = "1 value is not finite (NaN or infinite). The import kept it."
    assert [
        (warning["component_type"], warning["attribute"], warning["message"])
        for warning in ended["warnings"]
    ] == [("Generator", "p_nom", kept_one), ("Load", "p_set", kept_one)]
    gas = Project.get("iberia").get_network_without_series_values("imported").components
    assert next(held for held in gas if held.name == "gas").metadata["control"] == "NOT_A_CONTROL"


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
    [[inline]] = handed_on
    assert isinstance(inline, InlineSeriesPatch)
    assert '"NaN"' in json.dumps(inline.content, allow_nan=False)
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


def _add_industry(call_tool: CallTool) -> None:
    _content(
        _edit(
            call_tool,
            "add_components",
            {
                "project": "iberia",
                "network": "zonal",
                "components": [
                    {"type": "Load", "name": "industry", "attributes": {"bus": "madrid"}}
                ],
            },
        )
    )


def _read_load(name: str) -> list[float] | None:
    load = (
        Project.get("iberia").get_network("zonal").model.find_component(ComponentKey(name, "Load"))
    )
    assert load is not None
    held = getattr(load, "p_set")  # noqa: B009
    return None if held is None else list(held)


def _read_axis() -> list[str]:
    return list(Project.get("iberia").get_network_record("zonal").timesteps)


def _read_version_number() -> int:
    return Project.get("iberia").get_network_record("zonal").version.version_number


def _write_wide_csv(
    folder: Path, name: str, columns: dict[str, list[float]], labels: list[str] | None = None
) -> str:
    lines = [",".join(["timestep", *columns])]
    for position, label in enumerate(labels or _read_axis()):
        lines.append(",".join([label, *(str(values[position]) for values in columns.values())]))
    (folder / name).write_text("\n".join(lines) + "\n")
    return name


_FIXTURES = Path(__file__).parent / "fixtures"


def _copy_wide_parquet(folder: Path, fixture: str, name: str) -> str:
    """The fixtures are wide files of the three-timestep network ``_create_network`` builds,
    written once with DuckDB; ``demand_wrong_label.parquet`` holds ``not-a-timestep`` for
    its second label."""
    shutil.copyfile(_FIXTURES / fixture, folder / name)
    return name


def _write_files(call_tool: CallTool, files: list[dict[str, str]], **more: Any) -> CallToolResult:
    return _edit(
        call_tool, "write_series", {"project": "iberia", "network": "zonal", "files": files, **more}
    )


@pytest.mark.parametrize("file_format", ["csv", "parquet"])
def test_write_series_reads_each_column_of_a_file_as_a_components_series_in_one_version(
    call_tool: CallTool, import_folder: Path, file_format: str
) -> None:
    # Arrange
    _create_network(call_tool)
    _add_demand(call_tool)
    _add_industry(call_tool)
    columns = {"demand": [1.0, 2.0, 3.0], "industry": [4.0, 5.0, 6.0]}
    name = f"p_set.{file_format}"
    if file_format == "csv":
        _write_wide_csv(import_folder, name, columns)
    else:
        _copy_wide_parquet(import_folder, "demand_and_industry.parquet", name)
    before = _read_version_number()

    # Act
    result = _write_files(call_tool, [{"path": name, "type": "Load", "attribute": "p_set"}])

    # Assert
    assert _content(result)["created"] is True
    assert _read_load("demand") == [1.0, 2.0, 3.0]
    assert _read_load("industry") == [4.0, 5.0, 6.0]
    assert _read_version_number() == before + 1


def test_write_series_writes_a_file_and_inline_entries_as_one_version(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    _create_network(call_tool)
    _add_demand(call_tool)
    _add_industry(call_tool)
    name = _write_wide_csv(import_folder, "p_set.csv", {"demand": [1.0, 2.0, 3.0]})
    before = _read_version_number()
    inline = [{"type": "Load", "attribute": "p_set", "component": "industry", "pattern": [7.0]}]

    # Act
    result = _write_files(
        call_tool, [{"path": name, "type": "Load", "attribute": "p_set"}], series=inline
    )

    # Assert
    assert _content(result)["created"] is True
    assert _read_load("demand") == [1.0, 2.0, 3.0]
    assert _read_load("industry") == [7.0, 7.0, 7.0]
    assert _read_version_number() == before + 1


@pytest.mark.parametrize("relative", ["../p_set.csv", "linked.csv"])
def test_write_series_refuses_a_path_outside_the_import_folder_without_reading_it(
    call_tool: CallTool, import_folder: Path, relative: str
) -> None:
    # Arrange
    _create_network(call_tool)
    _add_demand(call_tool)
    outside = import_folder.parent / "p_set.csv"
    _write_wide_csv(import_folder.parent, outside.name, {"demand": [1.0, 2.0, 3.0]})
    outside.chmod(0)
    (import_folder / "linked.csv").symlink_to(outside)
    before = _read_version_number()

    # Act
    result = _write_files(
        call_tool, [{"path": str(import_folder / relative), "type": "Load", "attribute": "p_set"}]
    )

    # Assert
    assert result.is_error
    assert "not inside the import folder" in _text(result)
    assert _read_version_number() == before


def test_write_series_refuses_a_series_named_in_both_series_and_a_file(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    _create_network(call_tool)
    _add_demand(call_tool)
    name = _write_wide_csv(import_folder, "p_set.csv", {"demand": [1.0, 2.0, 3.0]})
    inline = [{"type": "Load", "attribute": "p_set", "component": "demand", "values": [9.0] * 3}]
    before = _read_version_number()

    # Act
    result = _write_files(
        call_tool, [{"path": name, "type": "Load", "attribute": "p_set"}], series=inline
    )

    # Assert
    assert result.is_error
    assert "Load.demand.p_set: the change names this series 2 times" in _text(result)
    assert _read_version_number() == before


def test_write_series_refuses_a_series_two_files_name(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    _create_network(call_tool)
    _add_demand(call_tool)
    first = _write_wide_csv(import_folder, "first.csv", {"demand": [1.0, 2.0, 3.0]})
    second = _copy_wide_parquet(import_folder, "demand_second.parquet", "second.parquet")
    before = _read_version_number()

    # Act
    result = _write_files(
        call_tool,
        [
            {"path": first, "type": "Load", "attribute": "p_set"},
            {"path": second, "type": "Load", "attribute": "p_set"},
        ],
    )

    # Assert
    assert result.is_error
    assert "Load.demand.p_set: the change names this series 2 times" in _text(result)
    assert _read_version_number() == before


def test_write_series_refuses_a_file_it_cannot_read_by_its_extension(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    _create_network(call_tool)
    _add_demand(call_tool)
    (import_folder / "p_set.xlsx").write_text("timestep,demand\n")
    before = _read_version_number()

    # Act
    result = _write_files(call_tool, [{"path": "p_set.xlsx", "type": "Load", "attribute": "p_set"}])

    # Assert
    assert result.is_error
    assert ".csv" in _text(result)
    assert ".parquet" in _text(result)
    assert _read_version_number() == before


def test_write_series_refuses_a_call_that_gives_neither_series_nor_files(
    call_tool: CallTool,
) -> None:
    # Arrange
    _create_network(call_tool)
    _add_demand(call_tool)
    before = _read_version_number()

    # Act
    result = _edit(call_tool, "write_series", {"project": "iberia", "network": "zonal"})

    # Assert
    assert result.is_error
    assert "series or files" in _text(result)
    assert _read_version_number() == before


@pytest.mark.parametrize("file_format", ["csv", "parquet"])
def test_write_series_refuses_a_file_whose_timesteps_miss_the_axis_and_writes_nothing(
    call_tool: CallTool, import_folder: Path, file_format: str
) -> None:
    # Arrange
    _create_network(call_tool)
    _add_demand(call_tool)
    name = f"p_set.{file_format}"
    if file_format == "csv":
        wrong = [_read_axis()[0], "not-a-timestep", _read_axis()[2]]
        _write_wide_csv(import_folder, name, {"demand": [1.0, 2.0, 3.0]}, wrong)
    else:
        _copy_wide_parquet(import_folder, "demand_wrong_label.parquet", name)
    before = _read_version_number()

    # Act
    result = _write_files(call_tool, [{"path": name, "type": "Load", "attribute": "p_set"}])

    # Assert
    assert result.is_error
    assert name in _text(result)
    assert "not-a-timestep" in _text(result)
    assert _read_version_number() == before


def test_write_series_publishes_its_files_and_describes_them(tools: dict[str, Tool]) -> None:
    # Arrange
    tool = tools["write_series"]

    # Act
    description = " ".join((tool.description or "").split())
    schema = tool.input_schema

    # Assert
    assert ".csv" in description
    assert ".parquet" in description
    for phrase in (
        "with a script when you can run one",
        "the user's own file as it stands",
        "send values inline",
        "only where the values truly repeat",
    ):
        assert phrase in description
    assert "otherwise a pattern" not in description
    assert "A Parquet null is refused in a column that also holds values" in description
    assert "a column that is null throughout writes nothing" in description
    for delimiter in ("comma", "semicolon", "tab", "pipe"):
        assert delimiter in description
    assert "decimal comma" in description
    assert "reset_index()" in description
    assert "one row for each of the network's timesteps, in any order" in description
    assert "labelled exactly as the network labels it" in description
    assert "``to_csv()``, pass ``index=False`` when the labels are already a column" in description
    assert "a column that is NaN throughout writes nothing" in description
    assert "use a CSV with a literal NaN" in description
    assert "exact timestep labels the first column, as text" in description
    assert "PyPSA" not in description
    assert "A blank cell in any other column is refused" in description
    assert description.count("decimal comma") == 1
    assert set(schema["$defs"]["SeriesFileToRead"]["properties"]) == {"path", "type", "attribute"}
    assert set(schema["required"]) == {"project", "network", "expected_version_id"}


def test_write_series_names_the_resolved_path_of_a_file_it_cannot_read_by_its_extension(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    _create_network(call_tool)
    _add_demand(call_tool)
    (import_folder / "p_set.txt").write_text("timestep,demand\n")
    (import_folder / "p_set.csv").symlink_to(import_folder / "p_set.txt")

    # Act
    result = _write_files(call_tool, [{"path": "p_set.csv", "type": "Load", "attribute": "p_set"}])

    # Assert
    assert result.is_error
    assert "p_set.txt is not a series file" in _text(result)


def test_write_series_names_ten_refused_series_and_counts_the_rest(call_tool: CallTool) -> None:
    # Arrange
    _create_network(call_tool)
    _add_demand(call_tool)
    series = [
        {
            "type": "Load",
            "attribute": "p_set",
            "component": f"ghost{number:02}",
            "values": [1.0] * 3,
        }
        for number in range(1, 13)
    ]

    # Act
    result = _edit(
        call_tool, "write_series", {"project": "iberia", "network": "zonal", "series": series}
    )

    # Assert
    assert result.is_error
    assert "Load.ghost10.p_set" in _text(result)
    assert "Load.ghost11.p_set" not in _text(result)
    assert "and 2 more" in _text(result)


def test_write_series_refuses_a_column_that_names_no_component_of_the_type(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    _create_network(call_tool)
    _add_demand(call_tool)
    name = _write_wide_csv(import_folder, "p_set.csv", {"madrid": [1.0, 2.0, 3.0]})
    before = _read_version_number()

    # Act
    result = _write_files(call_tool, [{"path": name, "type": "Load", "attribute": "p_set"}])

    # Assert
    assert result.is_error
    assert "madrid" in _text(result)
    assert "no component" in _text(result)
    assert _read_version_number() == before


def test_write_series_refuses_a_cell_that_is_not_a_number_locating_it(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    _create_network(call_tool)
    _add_demand(call_tool)
    first, second, third = _read_axis()
    (import_folder / "p_set.csv").write_text(
        f"timestep,demand\n{first},1.0\n{second},abc\n{third},3.0\n"
    )
    before = _read_version_number()

    # Act
    result = _write_files(call_tool, [{"path": "p_set.csv", "type": "Load", "attribute": "p_set"}])

    # Assert
    assert result.is_error
    assert "p_set.csv" in _text(result)
    assert f"timestep {second!r}" in _text(result)
    assert "('demand') holds no number" in _text(result)
    assert _read_version_number() == before


def test_write_series_refuses_as_stale_when_the_version_it_read_is_gone_before_the_names_are_read(
    call_tool: CallTool, import_folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _create_network(call_tool)
    _add_demand(call_tool)
    name = _write_wide_csv(import_folder, "p_set.csv", {"demand": [1.0, 2.0, 3.0]})
    read = Project.read_component_columns
    seen: dict[str, Any] = {}

    def lose_the_version(self: Project, network: str, request: Any, **kwargs: Any) -> Any:
        held = self.get_network_without_series_values(network)
        held.update_component("Bus", "madrid", set={"v_nom": 400.0})
        held.save(title="edit in the UI")
        seen["current"] = self.get_network_record(network).version.version_id
        raise VersionNotFoundError(NetworkKey("iberia", network), kwargs["version_id"])

    monkeypatch.setattr(Project, "read_component_columns", lose_the_version)
    before = _read_version_number()

    # Act
    result = _write_files(call_tool, [{"path": name, "type": "Load", "attribute": "p_set"}])

    # Assert
    monkeypatch.setattr(Project, "read_component_columns", read)
    assert result.is_error
    assert f"at version {seen['current']}" in _text(result)
    assert _read_version_number() == before + 1


def _add_files(call_tool: CallTool, **more: Any) -> CallToolResult:
    return _edit(call_tool, "add_components", {"project": "iberia", "network": "zonal", **more})


def _count_components() -> dict[str, int]:
    return dict(Project.get("iberia").get_network_record("zonal").component_counts)


def test_add_components_adds_each_row_of_a_file_and_the_inline_components_as_one_version(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    _create_network(call_tool)
    (import_folder / "buses.csv").write_text("name,v_nom\nmadrid,220\nbilbao,400.5\n")
    inline = [{"type": "Generator", "name": "solar", "attributes": {"bus": "madrid", "p_nom": 5.0}}]
    before = _read_version_number()

    # Act
    result = _add_files(call_tool, files=[{"path": "buses.csv", "type": "Bus"}], components=inline)

    # Assert
    assert _content(result)["created"] is True
    assert _count_components() == {"Bus": 2, "Generator": 1}
    assert _read_version_number() == before + 1
    assert Project.get("iberia").list_versions("zonal")[-1].title == "add 3 component(s)"
    bilbao = (
        Project.get("iberia")
        .get_network("zonal")
        .model.find_component(ComponentKey("bilbao", "Bus"))
    )
    assert bilbao is not None
    assert getattr(bilbao, "v_nom") == 400.5  # noqa: B009


def test_add_components_reads_a_file_alone(call_tool: CallTool, import_folder: Path) -> None:
    # Arrange
    _create_network(call_tool)
    (import_folder / "buses.csv").write_text("name\nmadrid\n")

    # Act
    result = _add_files(call_tool, files=[{"path": "buses.csv", "type": "buses"}])

    # Assert
    assert _content(result)["created"] is True
    assert _count_components() == {"Bus": 1}


def test_add_components_refuses_a_cell_that_does_not_convert_naming_its_row_and_column(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    _create_network(call_tool)
    (import_folder / "buses.csv").write_text("name,v_nom\nmadrid,220\nbilbao,abc\n")
    inline = [{"type": "Bus", "name": "valencia", "attributes": {}}]
    before = _read_version_number()

    # Act
    result = _add_files(call_tool, files=[{"path": "buses.csv", "type": "Bus"}], components=inline)

    # Assert
    assert result.is_error
    assert "buses.csv" in _text(result)
    assert "row 3, column 2 ('v_nom')" in _text(result)
    assert _count_components() == {}
    assert _read_version_number() == before


@pytest.mark.parametrize("relative", ["../buses.csv", "linked.csv"])
def test_add_components_refuses_a_path_outside_the_import_folder_without_reading_it(
    call_tool: CallTool, import_folder: Path, relative: str
) -> None:
    # Arrange
    _create_network(call_tool)
    outside = import_folder.parent / "buses.csv"
    outside.write_text("name\nmadrid\n")
    outside.chmod(0)
    (import_folder / "linked.csv").symlink_to(outside)
    before = _read_version_number()

    # Act
    result = _add_files(call_tool, files=[{"path": str(import_folder / relative), "type": "Bus"}])

    # Assert
    assert result.is_error
    assert "not inside the import folder" in _text(result)
    assert _read_version_number() == before


@pytest.mark.parametrize("extension", [".parquet", ".xlsx", ""])
def test_add_components_refuses_a_file_that_is_not_a_csv(
    call_tool: CallTool, import_folder: Path, extension: str
) -> None:
    # Arrange
    _create_network(call_tool)
    name = f"buses{extension}"
    (import_folder / name).write_text("name\nmadrid\n")
    before = _read_version_number()

    # Act
    result = _add_files(call_tool, files=[{"path": name, "type": "Bus"}])

    # Assert
    assert result.is_error
    assert ".csv" in _text(result)
    assert "component file" in _text(result)
    assert _read_version_number() == before


def test_add_components_names_the_resolved_path_of_a_file_that_is_not_a_csv(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    _create_network(call_tool)
    (import_folder / "buses.txt").write_text("name\nmadrid\n")
    (import_folder / "buses.csv").symlink_to(import_folder / "buses.txt")

    # Act
    result = _add_files(call_tool, files=[{"path": "buses.csv", "type": "Bus"}])

    # Assert
    assert result.is_error
    assert "buses.txt is not a component file" in _text(result)


@pytest.mark.parametrize("arguments", [{}, {"components": []}, {"files": []}])
def test_add_components_refuses_a_call_that_gives_neither_components_nor_files(
    call_tool: CallTool, arguments: dict[str, Any]
) -> None:
    # Arrange
    _create_network(call_tool)
    before = _read_version_number()

    # Act
    result = _add_files(call_tool, **arguments)

    # Assert
    assert result.is_error
    assert "components or files" in _text(result)
    assert _read_version_number() == before


def test_add_components_refuses_a_file_row_the_component_routes_refuse(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    _create_network(call_tool)
    (import_folder / "buses.csv").write_text("name\nmadrid\n..\n")
    before = _read_version_number()

    # Act
    result = _add_files(call_tool, files=[{"path": "buses.csv", "type": "Bus"}])

    # Assert
    assert result.is_error
    assert "cannot be named" in _text(result)
    assert _read_version_number() == before


@pytest.mark.parametrize("source", ["file", "inline"])
def test_add_components_refuses_a_name_a_file_repeats_and_writes_nothing(
    call_tool: CallTool, import_folder: Path, source: str
) -> None:
    # Arrange
    _create_network(call_tool)
    (import_folder / "buses.csv").write_text(
        "name\nmadrid\n" + ("madrid\n" if source == "file" else "")
    )
    inline = [] if source == "file" else [{"type": "Bus", "name": "madrid", "attributes": {}}]
    before = _read_version_number()

    # Act
    result = _add_files(call_tool, files=[{"path": "buses.csv", "type": "Bus"}], components=inline)

    # Assert
    assert result.is_error
    assert "madrid" in _text(result)
    assert _read_version_number() == before


def test_add_components_refuses_a_call_whose_only_file_holds_no_component(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    _create_network(call_tool)
    (import_folder / "buses.csv").write_text("name\n")
    before = _read_version_number()

    # Act
    result = _add_files(call_tool, files=[{"path": "buses.csv", "type": "Bus"}])

    # Assert
    assert result.is_error
    assert "components or files" in _text(result)
    assert _read_version_number() == before


def test_add_components_adds_the_inline_components_beside_a_file_that_holds_none(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    _create_network(call_tool)
    (import_folder / "buses.csv").write_text("name\n")
    inline = [{"type": "Bus", "name": "madrid", "attributes": {}}]

    # Act
    result = _add_files(call_tool, files=[{"path": "buses.csv", "type": "Bus"}], components=inline)

    # Assert
    assert _content(result)["created"] is True
    assert _count_components() == {"Bus": 1}


def test_add_components_takes_one_name_for_components_of_different_types(
    call_tool: CallTool, import_folder: Path
) -> None:
    # Arrange
    _create_network(call_tool)
    (import_folder / "buses.csv").write_text("name\nmadrid\n")
    inline = [{"type": "Generator", "name": "madrid", "attributes": {"bus": "madrid"}}]

    # Act
    result = _add_files(call_tool, files=[{"path": "buses.csv", "type": "Bus"}], components=inline)

    # Assert
    assert _content(result)["created"] is True
    assert _count_components() == {"Bus": 1, "Generator": 1}


def test_add_components_publishes_its_files_and_describes_them(tools: dict[str, Tool]) -> None:
    # Arrange
    tool = tools["add_components"]

    # Act
    description = " ".join((tool.description or "").split())
    schema = tool.input_schema

    # Assert
    assert set(schema["$defs"]["ComponentFileToRead"]["properties"]) == {"path", "type"}
    assert set(schema["required"]) == {"project", "network", "expected_version_id"}
    assert "Give ``components``, ``files`` or both" in description
    assert "a ``.csv`` file in the import folder" in description
    assert "a ``name`` column" in description
    assert "with a script when you can run one" in description
    assert "the user's own file as it stands" in description
    assert "send components inline" in description
    assert "a decimal comma" in description
    assert 'astype("Int64")' in description
    assert "``index=False`` when ``name`` is already a column" in description
    assert '``index_label="name"`` when the names are the index' in description
    assert "A name repeated within the same type" in description
    assert "a Bus and a Generator may share a name" in description
    assert "PyPSA" not in description
