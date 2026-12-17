from __future__ import annotations

import csv
import shutil
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

import anyio
import pytest
import tz_ps_pypsa
from mcp import Client
from mcp.types import CallToolResult, TextContent
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import DuckdbLimits
from tz_ps_http.mcp import McpSettings, build_mcp_server
from tz_ps_models import ComponentKey, CustomConstraint
from tz_ps_testing.paths import BACKEND
from tz_ps_testing.three_node import (
    THREE_NODE_TIMESTEPS,
    VIC_LOAD,
    build_three_node_components,
)

from tests.steps.api_client import get, network_url, poll_until_terminal, post
from tests.steps.api_lifecycle import LifecycleContext, _client
from tests.support.solve_process_stand_in import build_stand_in_settings_builder
from tests.support.waits import wait_until
from tz_ps_conductor import Network, Project, dependencies
from tz_ps_conductor.dependencies import clear_dependencies, discover_frameworks
from tz_ps_conductor.series_patch import open_limited_connection

_NETCDF = BACKEND / "tests" / "fixtures" / "example_3.nc"
_ENDED_IMPORTS = ("succeeded", "failed", "cancelled")
_ENDED_RUNS = _ENDED_IMPORTS
_HELD_CONSTRAINT = "sum(Generator.p_nom) <= 500"
_CHANGED_CONSTRAINT = "sum(Generator.p_nom) <= 900"
_FIXTURE_MEMORY_LIMIT_BYTES = 256 * 1024 * 1024


@dataclass
class McpContext:
    settings: McpSettings
    tools: dict[str, Any] = field(default_factory=dict)
    answer: dict[str, Any] = field(default_factory=dict)
    refusal: str = ""
    read_version_id: str = ""
    run: dict[str, Any] = field(default_factory=dict)
    file_columns: dict[str, list[float]] = field(default_factory=dict)
    component_files: list[dict[str, str]] = field(default_factory=list)
    series_files: list[dict[str, str]] = field(default_factory=list)
    progress: list[float] = field(default_factory=list)


@pytest.fixture
def mcp_context(tmp_path: Path) -> McpContext:
    folder = tmp_path / "mcp-imports"
    folder.mkdir()
    exports = tmp_path / "mcp-exports"
    exports.mkdir()
    return McpContext(McpSettings(import_folder=folder, export_folder=exports))


@given(parsers.parse('the MCP storage holds project "{project}" with network "{network}"'))
def _(project: str, network: str) -> None:
    built = Network(name=network, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = ["t1"]
    built.add_component("Bus", "north")
    built.add_component("Bus", "south")
    built.add_component("Generator", "wind", bus="north", p_nom=10.0)
    Project.create(project).save_network(built, title="create network")


@given(parsers.parse('the MCP storage holds project "{project}" with no network'))
def _(project: str) -> None:
    Project.create(project)


@given(parsers.parse('the MCP import folder holds the network file "{file_name}"'))
def _(mcp_context: McpContext, file_name: str) -> None:
    discover_frameworks()
    shutil.copyfile(_NETCDF, mcp_context.settings.import_folder / file_name)


@given("a network file beside the MCP import folder that cannot be read")
def _(mcp_context: McpContext) -> None:
    outside = mcp_context.settings.import_folder.parent / "outside.nc"
    shutil.copyfile(_NETCDF, outside)
    outside.chmod(0)


@given("a series file beside the MCP import folder that cannot be read")
def _(mcp_context: McpContext) -> None:
    outside = mcp_context.settings.import_folder.parent / "outside.csv"
    outside.write_text("timestep,vic_wind\nt0,0.5\n")
    outside.chmod(0)


@given(
    parsers.parse(
        'the MCP import folder holds the {file_type} file "{file_name}" giving generators '
        '"{first}" and "{second}" a value for each timestep'
    )
)
def _(mcp_context: McpContext, file_type: str, file_name: str, first: str, second: str) -> None:
    mcp_context.file_columns = {first: [0.2, 0.4, 0.6], second: [0.1, 0.3, 0.5]}
    _write_series_file(
        mcp_context.settings.import_folder / file_name,
        file_type,
        mcp_context.file_columns,
        DuckdbLimits(
            _FIXTURE_MEMORY_LIMIT_BYTES, mcp_context.settings.import_folder.parent / "duckdb-temp"
        ),
    )


@given("the MCP import folder holds the three-node network as component files and series files")
def _(mcp_context: McpContext) -> None:
    components, series = _split_three_node()
    folder = mcp_context.settings.import_folder
    mcp_context.component_files = _write_component_files(folder, components)
    mcp_context.series_files = _write_three_node_series_files(
        folder, series, DuckdbLimits(_FIXTURE_MEMORY_LIMIT_BYTES, folder.parent / "duckdb-temp")
    )


@given(
    parsers.parse(
        'the MCP import folder holds the component file "{file_name}" with a row whose '
        '"{attribute}" is "{cell}"'
    )
)
def _(mcp_context: McpContext, file_name: str, attribute: str, cell: str) -> None:
    (mcp_context.settings.import_folder / file_name).write_text(
        f"name,{attribute}\nnorth,400\nsouth,{cell}\n"
    )


@given(parsers.parse('an MCP client has read network "{network}" of "{project}"'))
def _(mcp_context: McpContext, network: str, project: str) -> None:
    read = _call(mcp_context, "get_network", {"project": project, "network": network})
    mcp_context.read_version_id = read["version_id"]


@given(parsers.parse('network "{network}" of "{project}" is edited in the UI'))
def _(network: str, project: str) -> None:
    held = Project.get(project).get_network_without_series_values(network)
    held.update_component("Generator", "wind", set={"p_nom": 20.0})
    held.save(title="edit in the UI")


@given(parsers.parse('network "{network}" of "{project}" holds the custom constraints "{names}"'))
def _(network: str, project: str, names: str) -> None:
    Project.get(project).update_constraints(
        network,
        [CustomConstraint(name=name, expression=_HELD_CONSTRAINT) for name in names.split(", ")],
        title="add constraints",
    )


@when(
    parsers.parse(
        'an MCP client changes the custom constraint "{name}" of network "{network}" of "{project}"'
    )
)
def _(mcp_context: McpContext, name: str, network: str, project: str) -> None:
    _call(
        mcp_context,
        "update_constraints",
        {
            "project": project,
            "network": network,
            "set": [{"name": name, "expression": _CHANGED_CONSTRAINT}],
        },
    )


@when(
    parsers.parse(
        'an MCP client keeps the first {count:d} timesteps it reads of network "{network}" '
        'of "{project}"'
    )
)
def _(mcp_context: McpContext, count: int, network: str, project: str) -> None:
    named = {"project": project, "network": network}
    read = _call(mcp_context, "read_timesteps", {**named, "limit": count})
    _call(mcp_context, "slice_timesteps", {**named, "keep": read["timesteps"]})


@then(parsers.parse('the MCP answer lists the custom constraints "{names}"'))
def _(mcp_context: McpContext, names: str) -> None:
    held = [constraint["name"] for constraint in mcp_context.answer["constraints"]]
    assert held == names.split(", ")


@then(parsers.parse('the MCP answer holds the changed custom constraint "{name}"'))
def _(mcp_context: McpContext, name: str) -> None:
    by_name = {
        constraint["name"]: constraint["expression"]
        for constraint in mcp_context.answer["constraints"]
    }
    assert by_name.pop(name) == _CHANGED_CONSTRAINT
    assert set(by_name.values()) == {_HELD_CONSTRAINT}


@then(
    parsers.parse('network "{network}" of "{project}" holds the first {count:d} of its timesteps')
)
def _(network: str, project: str, count: int) -> None:
    held = Project.get(project).get_network_record(network).timesteps
    assert held == tuple(THREE_NODE_TIMESTEPS[:count])


@when(
    parsers.parse(
        'an MCP client adds a bus to network "{network}" of "{project}" under the title "{title}"'
    )
)
def _(mcp_context: McpContext, network: str, project: str, title: str) -> None:
    mcp_context.answer = _call(
        mcp_context,
        "add_components",
        {
            "project": project,
            "network": network,
            "components": [{"type": "Bus", "name": "east", "attributes": {}}],
            "title": title,
        },
    )


@when(parsers.parse('an MCP client renames network "{network}" of "{project}" to "{new_name}"'))
def _(mcp_context: McpContext, network: str, project: str, new_name: str) -> None:
    mcp_context.answer = _call(
        mcp_context,
        "rename_network",
        {"project": project, "network": network, "new_name": new_name},
    )


@when("the MCP settings allow deletes")
def _(mcp_context: McpContext) -> None:
    mcp_context.settings = replace(mcp_context.settings, allows_deletes=True)


@when(parsers.parse('an MCP client deletes network "{network}" of "{project}"'))
def _(mcp_context: McpContext, network: str, project: str) -> None:
    mcp_context.answer = _call(
        mcp_context, "delete_network", {"project": project, "network": network}
    )


@then(parsers.parse('the MCP tools hold no "{name}"'))
def _(mcp_context: McpContext, name: str) -> None:
    assert name not in mcp_context.tools


@then(parsers.parse('the MCP answer names version {number:d} "{title}"'))
def _(mcp_context: McpContext, number: int, title: str) -> None:
    answer = mcp_context.answer
    assert (answer["version_number"], answer["version_title"]) == (number, title)


@when("an MCP client lists the tools")
def _(mcp_context: McpContext) -> None:
    async def read() -> dict[str, Any]:
        async with Client(build_mcp_server(mcp_context.settings)) as client:
            return {tool.name: tool for tool in (await client.list_tools()).tools}

    mcp_context.tools = anyio.run(read)


@when(parsers.parse('an MCP client calls "{tool}"'))
def _(mcp_context: McpContext, tool: str) -> None:
    mcp_context.answer = _call(mcp_context, tool, {})


@when(parsers.parse('an MCP client calls "{tool}" for network "{network}" of "{project}"'))
def _(mcp_context: McpContext, tool: str, network: str, project: str) -> None:
    mcp_context.answer = _call(mcp_context, tool, {"project": project, "network": network})


@when(
    parsers.parse('an MCP client builds the three-node network "{network}" in project "{project}"')
)
def _(mcp_context: McpContext, network: str, project: str) -> None:
    components, series = _split_three_node()
    _call(mcp_context, "create_project", {"name": project})
    _call(
        mcp_context,
        "create_network",
        {
            "project": project,
            "name": network,
            "framework": "PyPSA",
            "timesteps": list(THREE_NODE_TIMESTEPS),
        },
    )
    _call(
        mcp_context,
        "add_components",
        {"project": project, "network": network, "components": components},
    )
    _call(mcp_context, "write_series", {"project": project, "network": network, "series": series})


@when(
    parsers.parse(
        'an MCP client creates the empty three-node network "{network}" in project "{project}"'
    )
)
def _(mcp_context: McpContext, network: str, project: str) -> None:
    _call(mcp_context, "create_project", {"name": project})
    _call(
        mcp_context,
        "create_network",
        {
            "project": project,
            "name": network,
            "framework": "PyPSA",
            "timesteps": list(THREE_NODE_TIMESTEPS),
        },
    )


@when(
    parsers.parse(
        'an MCP client adds the components of network "{network}" of "{project}" from the '
        "component files"
    )
)
def _(mcp_context: McpContext, network: str, project: str) -> None:
    _call(
        mcp_context,
        "add_components",
        {"project": project, "network": network, "files": mcp_context.component_files},
    )


@when(
    parsers.parse(
        'an MCP client adds buses to network "{network}" of "{project}" from the file "{file_name}"'
    )
)
def _(mcp_context: McpContext, network: str, project: str, file_name: str) -> None:
    result = _call_tool(
        mcp_context,
        "add_components",
        {
            "project": project,
            "network": network,
            "files": [{"path": file_name, "type": "Bus"}],
        },
    )
    assert result.is_error, result.structured_content
    mcp_context.refusal = " ".join(
        block.text for block in result.content if isinstance(block, TextContent)
    )


@when(
    parsers.parse(
        'an MCP client writes the series of network "{network}" of "{project}" from the '
        "series files"
    )
)
def _(mcp_context: McpContext, network: str, project: str) -> None:
    _call(
        mcp_context,
        "write_series",
        {"project": project, "network": network, "files": mcp_context.series_files},
    )


@when(
    parsers.parse(
        'an MCP client imports "{path}" as network "{network}" of "{project}" and waits for it'
    )
)
def _(mcp_context: McpContext, path: str, network: str, project: str) -> None:
    mcp_context.answer = _call(
        mcp_context, "import_network_file", _import_arguments(path, network, project)
    )
    import_id = mcp_context.answer["import_id"]

    def has_ended() -> bool:
        if mcp_context.answer["status"] in _ENDED_IMPORTS:
            return True
        mcp_context.answer = _call(
            mcp_context, "get_import", {"import_id": import_id, "wait_seconds": 5}
        )
        return mcp_context.answer["status"] in _ENDED_IMPORTS

    wait_until(has_ended, "the import to end")


@when(parsers.parse('an MCP client imports "{path}" as network "{network}" of "{project}"'))
def _(mcp_context: McpContext, path: str, network: str, project: str) -> None:
    result = _call_tool(
        mcp_context, "import_network_file", _import_arguments(path, network, project)
    )
    assert result.is_error, result.structured_content
    mcp_context.refusal = " ".join(
        block.text for block in result.content if isinstance(block, TextContent)
    )


@when(
    parsers.parse(
        'an MCP client writes the series file "{file_name}" of "{attribute}" for generators of '
        'network "{network}" of "{project}"'
    )
)
def _(mcp_context: McpContext, file_name: str, attribute: str, network: str, project: str) -> None:
    result = _call_tool(
        mcp_context,
        "write_series",
        {
            "project": project,
            "network": network,
            "files": [{"path": file_name, "type": "Generator", "attribute": attribute}],
        },
    )
    mcp_context.refusal = (
        " ".join(block.text for block in result.content if isinstance(block, TextContent))
        if result.is_error
        else ""
    )


@when(
    parsers.parse(
        'an MCP client changes {count:d} components of network "{network}" of "{project}" '
        "in one call"
    )
)
def _(mcp_context: McpContext, count: int, network: str, project: str) -> None:
    arguments = _three_changes(project, network)
    assert len(arguments["components"]) == count
    mcp_context.answer = _call(mcp_context, "update_components", arguments)


@when(
    parsers.parse(
        'an MCP client changes {count:d} components of network "{network}" of "{project}" '
        "from the version it read"
    )
)
def _(mcp_context: McpContext, count: int, network: str, project: str) -> None:
    arguments = _three_changes(project, network)
    assert len(arguments["components"]) == count
    arguments["expected_version_id"] = mcp_context.read_version_id
    result = _call_tool(mcp_context, "update_components", arguments)
    assert result.is_error, result.structured_content
    mcp_context.refusal = " ".join(
        block.text for block in result.content if isinstance(block, TextContent)
    )


@then(parsers.parse('the MCP tools are "{names}"'))
def _(mcp_context: McpContext, names: str) -> None:
    assert sorted(mcp_context.tools) == names.split(", ")


@then(parsers.parse('the MCP tools "{names}" are read-only and publish their output shape'))
def _(mcp_context: McpContext, names: str) -> None:
    read_only = {
        name for name, tool in mcp_context.tools.items() if tool.annotations.read_only_hint
    }
    assert read_only == set(names.split(", "))
    for name in read_only:
        assert mcp_context.tools[name].output_schema is not None, name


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


@then(parsers.parse('the API reads network "{network}" of "{project}" with {count:d} components'))
def _(lifecycle_context: LifecycleContext, network: str, project: str, count: int) -> None:
    response = get(_client(lifecycle_context), network_url(project, network))
    assert response.status_code == 200, response.json()
    assert sum(response.json()["component_counts"].values()) == count


@then(parsers.parse('a solve of network "{network}" of "{project}" through the API succeeds'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    client = _client(lifecycle_context)
    started = post(client, f"{network_url(project, network)}/runs", None)
    assert started.status_code == 202, started.json()
    finished = poll_until_terminal(client, started.json()["id"])
    assert finished.json()["status"] == "succeeded", finished.json()


@then(parsers.parse("the MCP answer lists {count:d} versions"))
def _(mcp_context: McpContext, count: int) -> None:
    assert len(mcp_context.answer["versions"]) == count


@then(
    parsers.parse(
        'the MCP call is refused naming the current version of network "{network}" of "{project}"'
    )
)
def _(mcp_context: McpContext, network: str, project: str) -> None:
    current = Project.get(project).get_network_record(network).version.version_id
    assert str(current) in mcp_context.refusal


@then("the MCP import has succeeded")
def _(mcp_context: McpContext) -> None:
    assert mcp_context.answer["status"] == "succeeded", mcp_context.answer["detail"]


@then(parsers.parse('network "{network}" of "{project}" is at version {number:d}'))
def _(network: str, project: str, number: int) -> None:
    record = Project.get(project).get_network_record(network)
    assert record.version.version_number == number


@then(
    parsers.parse(
        'generators "{first}" and "{second}" of network "{network}" of "{project}" hold the '
        '"{attribute}" the file gave them'
    )
)
def _(
    mcp_context: McpContext, first: str, second: str, network: str, project: str, attribute: str
) -> None:
    assert not mcp_context.refusal, mcp_context.refusal
    held = Project.get(project).get_network(network).model
    for name in (first, second):
        generator = held.find_component(ComponentKey(name, "Generator"))
        assert generator is not None
        assert list(getattr(generator, attribute)) == mcp_context.file_columns[name]


@then(parsers.parse('the MCP call is refused because the file "{reason}"'))
def _(mcp_context: McpContext, reason: str) -> None:
    assert reason in mcp_context.refusal


@then(parsers.parse('the MCP storage holds no network "{network}" in project "{project}"'))
def _(network: str, project: str) -> None:
    assert not Project.get(project).has_network(network)


@when(
    parsers.parse('an MCP client solves network "{network}" of "{project}" and waits for the run')
)
def _(mcp_context: McpContext, network: str, project: str) -> None:
    current = _call(mcp_context, "get_network", {"project": project, "network": network})
    started = _call(
        mcp_context,
        "solve_network",
        {"project": project, "network": network, "version_id": current["version_id"]},
    )

    def has_ended() -> bool:
        mcp_context.run = _call(
            mcp_context, "get_run", {"run_id": started["run_id"], "wait_seconds": 50}
        )
        return mcp_context.run["status"] in _ENDED_RUNS

    wait_until(has_ended, "the run to end")


@given("each solve of the MCP server runs until its process ends")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    # The stop of the runner after the scenario ends the solve process.
    monkeypatch.setattr(
        dependencies, "build_solve_process_settings", build_stand_in_settings_builder("endless")
    )
    clear_dependencies()


@when(
    parsers.parse(
        'an MCP client solves network "{network}" of "{project}" and reads the run one time'
    )
)
def _(mcp_context: McpContext, network: str, project: str) -> None:
    current = _call(mcp_context, "get_network", {"project": project, "network": network})
    started = _call(
        mcp_context,
        "solve_network",
        {"project": project, "network": network, "version_id": current["version_id"]},
    )
    result = _call_tool(
        mcp_context, "get_run", {"run_id": started["run_id"]}, records_progress=True
    )
    assert not result.is_error, result.content
    mcp_context.run = result.structured_content or {}


@when("an MCP client exports the version the run wrote and waits for the file")
def _(mcp_context: McpContext) -> None:
    run = mcp_context.run
    started = _call(
        mcp_context,
        "export_results",
        {
            "project": run["project"],
            "network": run["network"],
            "version_id": run["output_version_id"],
        },
    )

    def has_ended() -> bool:
        mcp_context.answer = _call(
            mcp_context, "get_export", {"export_id": started["export_id"], "wait_seconds": 50}
        )
        return mcp_context.answer["status"] in _ENDED_IMPORTS

    wait_until(has_ended, "the export to end")


@then(
    parsers.parse(
        'the MCP run has succeeded and wrote a version of network "{network}" of "{project}" '
        "that holds results"
    )
)
def _(mcp_context: McpContext, network: str, project: str) -> None:
    run = mcp_context.run
    assert run["status"] == "succeeded", run
    assert run["writes"] == "results"
    assert run["output_version_id"] != run["input_version_id"]
    assert Project.get(project).has_results(network)


@then("the MCP run has not ended, and its read waited for nothing")
def _(mcp_context: McpContext) -> None:
    # A read that waits reports its progress before its first poll, however short the wait.
    assert (mcp_context.run["status"] not in _ENDED_RUNS, mcp_context.progress) == (True, [])


@then("the MCP summary names the version the run wrote, and holds an objective")
def _(mcp_context: McpContext) -> None:
    summary = mcp_context.answer
    assert summary["version_id"] == mcp_context.run["output_version_id"]
    assert isinstance(summary["objective"], float)
    assert {group["group"] for group in summary["groups"]} >= {"custom_constraints", "generators"}


@then(
    parsers.parse(
        'the MCP output "{attribute}" of generator "{generator}" of network "{network}" of '
        '"{project}" reads whole in pages of {limit:d} timesteps'
    )
)
def _(
    mcp_context: McpContext, attribute: str, generator: str, network: str, project: str, limit: int
) -> None:
    labels: list[str] = []
    values: list[float] = []
    offset: int | None = 0
    while offset is not None:
        page = _call(
            mcp_context,
            "read_output_series",
            {
                "project": project,
                "network": network,
                "version_id": mcp_context.run["output_version_id"],
                "component_type": "Generator",
                "attribute": attribute,
                "component_names": [generator],
                "limit": limit,
                "offset": offset,
            },
        )
        assert len(page["timesteps"]) <= limit
        labels += page["timesteps"]
        values += page["values"][generator]
        offset = page["next_offset"]
    assert labels == list(THREE_NODE_TIMESTEPS)
    assert len(values) == len(THREE_NODE_TIMESTEPS)


@when(
    parsers.parse(
        'an MCP client gives network "{network}" of "{project}" the stochastic scenarios '
        '"{names}" with more load in "{loaded}"'
    )
)
def _(mcp_context: McpContext, network: str, project: str, names: str, loaded: str) -> None:
    keys = names.split(", ")
    held = {"project": project, "network": network}
    _call(
        mcp_context,
        "set_dimensions",
        {
            **held,
            "dimensions": [
                {
                    "name": "scenario",
                    "labels": [{"name": key} for key in keys],
                    "data": {"weight": [1 / len(keys)] * len(keys)},
                }
            ],
        },
    )
    read = _call(mcp_context, "get_network", held)
    [dimension] = read["dimensions"]
    assert [label["key"] for label in dimension["labels"]] == keys
    _call(
        mcp_context,
        "write_series",
        {
            **held,
            "series": [
                {
                    "type": "Load",
                    "attribute": f"p_set[scenario={loaded}]",
                    "component": "vic_load",
                    "values": [value + 10.0 for value in VIC_LOAD],
                }
            ],
        },
    )


@then(
    parsers.parse(
        'an MCP read of the results of network "{network}" of "{project}" that names no '
        "stochastic scenario is refused"
    )
)
def _(mcp_context: McpContext, network: str, project: str) -> None:
    held = {"project": project, "network": network}
    version = mcp_context.run["output_version_id"]
    for tool, arguments in (
        ("get_results_summary", {}),
        (
            "read_output_series",
            {
                "version_id": version,
                "component_type": "Load",
                "attribute": "p",
                "component_names": ["vic_load"],
            },
        ),
        (
            "show_chart",
            {"expression": "Load.p", "chart_type": "column", "group_by": ["component"]},
        ),
    ):
        result = _call_tool(mcp_context, tool, {**held, **arguments})
        assert result.is_error, tool
        [block] = result.content
        assert isinstance(block, TextContent)
        assert "the dimension 'scenario'" in block.text, block.text


@then(
    parsers.parse(
        'the MCP results of network "{network}" of "{project}" differ between the stochastic '
        'scenarios "{first}" and "{second}"'
    )
)
def _(mcp_context: McpContext, network: str, project: str, first: str, second: str) -> None:
    held = {"project": project, "network": network}
    version = mcp_context.run["output_version_id"]

    def read_load(key: str) -> list[float]:
        coordinates = {"scenario": key}
        summary = _call(
            mcp_context,
            "get_results_summary",
            {**held, "group": "Load", "coordinates": coordinates},
        )
        assert summary["version_id"] == version
        [group] = summary["groups"]
        row = next(row for row in group["rows"] if row["name"] == "vic_load")
        assert row["series_lengths"]["p"] == len(THREE_NODE_TIMESTEPS), row
        page = _call(
            mcp_context,
            "read_output_series",
            {
                **held,
                "version_id": version,
                "component_type": "Load",
                "attribute": "p",
                "component_names": ["vic_load"],
                "coordinates": coordinates,
            },
        )
        values: list[float] = page["values"]["vic_load"]
        return values

    assert read_load(first) == pytest.approx(list(VIC_LOAD))
    assert read_load(second) == pytest.approx([value + 10.0 for value in VIC_LOAD])
    for key in (first, second):
        summary = _call(
            mcp_context, "get_results_summary", {**held, "coordinates": {"scenario": key}}
        )
        rows = [row for group in summary["groups"] for row in group["rows"]]
        named = [name for row in rows for name in (*row["outputs"], *row["series_lengths"])]
        assert not [name for name in named if "[" in name], named
        built = {row["name"]: row["outputs"].get("p_nom_opt") for row in rows}
        assert built["sa_gas"] == pytest.approx(200.0), built


@then("the MCP export folder holds that file and no other")
def _(mcp_context: McpContext) -> None:
    exported = mcp_context.answer
    assert exported["status"] == "succeeded", exported
    folder = mcp_context.settings.export_folder
    assert [str(held) for held in folder.rglob("*") if held.is_file()] == [exported["path"]]
    assert exported["size_bytes"] > 0


def _write_series_file(
    path: Path, file_type: str, columns: dict[str, list[float]], limits: DuckdbLimits
) -> None:
    labels = list(THREE_NODE_TIMESTEPS)
    if file_type == "CSV":
        rows = [",".join(["timestep", *columns])]
        for position, label in enumerate(labels):
            rows.append(",".join([label, *(str(values[position]) for values in columns.values())]))
        path.write_text("\n".join(rows) + "\n")
        return
    assert file_type == "Parquet"
    with open_limited_connection(limits) as connection:
        names = ", ".join(f'"{name}"' for name in columns)
        connection.execute(
            f"CREATE TABLE wide (timestep VARCHAR, {', '.join(f'"{n}" DOUBLE' for n in columns)})"
        )
        for position, label in enumerate(labels):
            marks = ", ".join("?" for _ in range(len(columns) + 1))
            connection.execute(
                f"INSERT INTO wide (timestep, {names}) VALUES ({marks})",
                [label, *(values[position] for values in columns.values())],
            )
        quoted = path.as_posix().replace("'", "''")
        connection.execute(f"COPY wide TO '{quoted}' (FORMAT parquet)")


def _split_three_node() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """A component holds no series, so each goes to write_series once it exists."""
    components: list[dict[str, Any]] = []
    series: list[dict[str, Any]] = []
    for component in build_three_node_components():
        type_name, name = component["component_type"], component["name"]
        attributes = {}
        for attribute, value in component.items():
            if attribute in ("component_type", "name"):
                continue
            if isinstance(value, list):
                series.append(
                    {"type": type_name, "attribute": attribute, "component": name, "values": value}
                )
            else:
                attributes[attribute] = value
        components.append({"type": type_name, "name": name, "attributes": attributes})
    return components, series


def _write_component_files(folder: Path, components: list[dict[str, Any]]) -> list[dict[str, str]]:
    by_type: dict[str, list[dict[str, Any]]] = {}
    for component in components:
        by_type.setdefault(component["type"], []).append(
            {"name": component["name"], **component["attributes"]}
        )
    files = []
    for type_name, rows in by_type.items():
        columns = list(dict.fromkeys(column for row in rows for column in row))
        with (folder / f"{type_name.lower()}.csv").open("w", newline="") as stream:
            writer = csv.writer(stream)
            writer.writerow(columns)
            writer.writerows([row.get(column, "") for column in columns] for row in rows)
        files.append({"path": f"{type_name.lower()}.csv", "type": type_name})
    return files


def _write_three_node_series_files(
    folder: Path, series: list[dict[str, Any]], limits: DuckdbLimits
) -> list[dict[str, str]]:
    by_file: dict[tuple[str, str], dict[str, list[float]]] = {}
    for entry in series:
        key = (entry["type"], entry["attribute"])
        by_file.setdefault(key, {})[entry["component"]] = entry["values"]
    files = []
    for (type_name, attribute), columns in by_file.items():
        name = f"{type_name.lower()}_{attribute}.csv"
        _write_series_file(folder / name, "CSV", columns, limits)
        files.append({"path": name, "type": type_name, "attribute": attribute})
    return files


def _three_changes(project: str, network: str) -> dict[str, Any]:
    return {
        "project": project,
        "network": network,
        "components": [
            {"type": "Bus", "name": "north", "attributes": {"v_nom": 400.0}},
            {"type": "Bus", "name": "south", "attributes": {"v_nom": 220.0}},
            {"type": "Generator", "name": "wind", "attributes": {"p_nom": 30.0}},
        ],
    }


def _import_arguments(path: str, network: str, project: str) -> dict[str, str]:
    return {"project": project, "name": network, "path": path, "framework": "PyPSA"}


def _call(mcp_context: McpContext, tool: str, arguments: dict[str, Any]) -> dict[str, Any]:
    result = _call_tool(mcp_context, tool, arguments)
    assert not result.is_error, result.content
    answer: dict[str, Any] = result.structured_content or {}
    return answer


_WRITES = frozenset(
    {
        "add_components",
        "update_components",
        "remove_components",
        "write_series",
        "update_constraints",
        "slice_timesteps",
        "set_dimensions",
        "rename_network",
        "delete_network",
    }
)


def _call_tool(
    mcp_context: McpContext,
    tool: str,
    arguments: dict[str, Any],
    *,
    records_progress: bool = False,
) -> CallToolResult:
    """A write is sent at the network's current version unless the step names one."""
    if tool in _WRITES and "expected_version_id" not in arguments:
        current = Project.get(arguments["project"]).get_network_record(arguments["network"])
        arguments = {**arguments, "expected_version_id": str(current.version.version_id)}

    async def record(progress: float, total: float | None, message: str | None) -> None:
        mcp_context.progress.append(progress)

    async def call() -> CallToolResult:
        async with Client(build_mcp_server(mcp_context.settings)) as client:
            return await client.call_tool(
                tool, arguments, progress_callback=record if records_progress else None
            )

    return anyio.run(call)
