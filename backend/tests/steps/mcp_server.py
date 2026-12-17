from __future__ import annotations

import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import anyio
import pytest
import tz_ps_pypsa
from mcp import Client
from mcp.types import CallToolResult, TextContent
from pytest_bdd import given, parsers, then, when
from tz_ps_http.mcp import McpSettings, build_mcp_server
from tz_ps_models import AuthoringStep, VersionId
from tz_ps_testing.paths import BACKEND
from tz_ps_testing.three_node import THREE_NODE_TIMESTEPS, build_three_node_components
from tz_ps_testing.workflow_runs import RAISE_GAS_FORM, build_raise_gas_workflow
from tz_ps_workflow import ProjectWorkflows, Var, Workflow
from tz_ps_workflow.steps import load, save

from tests.steps.api_client import get, network_url, poll_until_terminal, post
from tests.steps.api_lifecycle import LifecycleContext, _client
from tests.support.solve_process_stand_in import build_stand_in_settings_builder
from tests.support.waits import wait_until
from tz_ps_conductor import Network, Project, dependencies
from tz_ps_conductor.dependencies import clear_dependencies, discover_frameworks

_NETCDF = BACKEND / "tests" / "fixtures" / "example_3.nc"
_ENDED_IMPORTS = ("succeeded", "failed", "cancelled")
_ENDED_RUNS = _ENDED_IMPORTS


@dataclass
class McpContext:
    settings: McpSettings
    tools: dict[str, Any] = field(default_factory=dict)
    answer: dict[str, Any] = field(default_factory=dict)
    refusal: str = ""
    read_version_id: str = ""
    run: dict[str, Any] = field(default_factory=dict)
    progress: list[float] = field(default_factory=list)
    earlier_run_id: str = ""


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


@given(parsers.parse('an MCP client has read network "{network}" of "{project}"'))
def _(mcp_context: McpContext, network: str, project: str) -> None:
    read = _call(mcp_context, "get_network", {"project": project, "network": network})
    mcp_context.read_version_id = read["version_id"]


@given(parsers.parse('network "{network}" of "{project}" is edited in the UI'))
def _(network: str, project: str) -> None:
    held = Project.get(project).get_network_without_series_values(network)
    held.update_component("Generator", "wind", set={"p_nom": 20.0})
    held.save(title="edit in the UI")


@given(parsers.parse('the MCP storage holds project "{project}" with workflow "{workflow}"'))
def _(project: str, workflow: str) -> None:
    discover_frameworks()
    Project.create(project)
    ProjectWorkflows.get(project).add(build_raise_gas_workflow(workflow), title="create")


@given(
    parsers.parse(
        'the MCP storage holds workflow "{workflow}" of "{project}" that loads and saves '
        'network "{network}"'
    )
)
def _(workflow: str, project: str, network: str) -> None:
    discover_frameworks()
    built = (
        Workflow(workflow)
        .add_network_variable(network, framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_step("load", load, Var(network))
        .add_step("save", save, as_new_version_of=Var(network))
    )
    ProjectWorkflows.get(project).add(built, title="create")


@given(parsers.parse('an MCP client has read workflow "{workflow}" of "{project}"'))
def _(mcp_context: McpContext, workflow: str, project: str) -> None:
    read = _call(mcp_context, "get_workflow", {"project": project, "workflow": workflow})
    mcp_context.read_version_id = read["version_id"]


@given(parsers.parse('workflow "{workflow}" of "{project}" is saved in the editor'))
def _(workflow: str, project: str) -> None:
    workflows = ProjectWorkflows.get(project)
    built = build_raise_gas_workflow(workflow)
    built.add_variable("note", str, default="")
    current = workflows.get_record(workflow).version.version_id
    workflows.save(built, title="save in the editor", expected_version_id=VersionId(current))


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


@when(
    parsers.parse(
        'an MCP client saves workflow "{workflow}" of "{project}" from the version it read'
    )
)
def _(mcp_context: McpContext, workflow: str, project: str) -> None:
    arguments = {
        "project": project,
        "workflow": workflow,
        "expected_version_id": mcp_context.read_version_id,
        "form": {**RAISE_GAS_FORM, "name": workflow},
    }
    result = _call_tool(mcp_context, "save_workflow", arguments)
    assert result.is_error, result.structured_content
    mcp_context.refusal = " ".join(
        block.text for block in result.content if isinstance(block, TextContent)
    )


@when(
    parsers.parse(
        'an MCP client adds a step to workflow "{workflow}" of "{project}" that sets the '
        'capacity of "{generator}" to {capacity_mw:d} MW'
    )
)
def _(
    mcp_context: McpContext, workflow: str, project: str, generator: str, capacity_mw: int
) -> None:
    read = _call(mcp_context, "get_workflow", {"project": project, "workflow": workflow})
    keywords = {
        "component_type": "Generator",
        "name": generator,
        "p_nom": {"$set": float(capacity_mw)},
    }
    node = {"kind": "step", "step": "workflow.change", "keywords": keywords}
    _call(
        mcp_context,
        "edit_workflow",
        {
            "project": project,
            "workflow": workflow,
            "expected_version_id": read["version_id"],
            "operations": [{"op": "add_node", "node": node, "position": {"after": "load"}}],
        },
    )


@when(
    parsers.parse(
        'an MCP client puts that step of workflow "{workflow}" of "{project}" in a function that '
        "takes the capacity, and calls it with an input of {capacity_mw:d} MW"
    )
)
def _(mcp_context: McpContext, workflow: str, project: str, capacity_mw: int) -> None:
    read = _call(mcp_context, "get_workflow", {"project": project, "workflow": workflow})
    form = read["form"]
    [step_id] = [node["id"] for node in form["steps"] if node["id"] not in ("load", "save")]
    network = {"name": "net", "type": "Network"}
    # With no default, so a call that loses its argument is refused.
    parameter = {"name": "capacity_mw", "type": "float"}
    capacity = {**parameter, "default": capacity_mw}
    given = {"capacity_mw": {"$var": "capacity_mw"}}
    reads_capacity = {"p_nom": {"$set": {"$param": "capacity_mw"}}}
    _call(
        mcp_context,
        "edit_workflow",
        {
            "project": project,
            "workflow": workflow,
            "expected_version_id": read["version_id"],
            "operations": [
                {"op": "set_inputs", "inputs": [*form["variables"], capacity]},
                {
                    "op": "add_function",
                    "name": "set-capacity",
                    "parameters": [network, parameter],
                    "result": {"$param": "net"},
                },
                {
                    "op": "move_node",
                    "id": step_id,
                    "position": {"start": {"function": "set-capacity"}},
                },
                {"op": "update_node", "id": step_id, "set": {"keywords": reads_capacity}},
                {
                    "op": "update_function",
                    "name": "set-capacity",
                    "result": {"$output": step_id, "attributes": []},
                },
                {
                    "op": "add_node",
                    "node": {"kind": "call", "function": "set-capacity", "arguments": given},
                    "position": {"after": "load"},
                },
            ],
        },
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


@then(
    parsers.parse(
        'the MCP call is refused naming the current version of workflow "{workflow}" of "{project}"'
    )
)
def _(mcp_context: McpContext, workflow: str, project: str) -> None:
    current = ProjectWorkflows.get(project).get_record(workflow).version.version_id
    assert str(current) in mcp_context.refusal


@then(parsers.parse('workflow "{workflow}" of "{project}" is at version {number:d}'))
def _(workflow: str, project: str, number: int) -> None:
    record = ProjectWorkflows.get(project).get_record(workflow)
    assert record.version.version_number == number


@then("the MCP import has succeeded")
def _(mcp_context: McpContext) -> None:
    assert mcp_context.answer["status"] == "succeeded", mcp_context.answer["detail"]


@then(parsers.parse('network "{network}" of "{project}" is at version {number:d}'))
def _(network: str, project: str, number: int) -> None:
    record = Project.get(project).get_network_record(network)
    assert record.version.version_number == number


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


@when(
    parsers.parse(
        'an MCP client runs workflow "{workflow}" of "{project}" on network "{network}" and '
        "follows the run"
    )
)
def _(mcp_context: McpContext, workflow: str, project: str, network: str) -> None:
    read = _call(mcp_context, "get_workflow", {"project": project, "workflow": workflow})
    started = _call(
        mcp_context,
        "run_workflow",
        {
            "project": project,
            "workflow": workflow,
            "version_id": read["version_id"],
            "values": {network: {"project": project, "name": network}},
        },
    )

    def has_ended() -> bool:
        mcp_context.run = _call(
            mcp_context, "get_workflow_run", {"run_id": started["run_id"], "wait_seconds": 50}
        )
        return mcp_context.run["status"] not in ("queued", "running")

    wait_until(has_ended, "the workflow run to end")


@when(
    parsers.parse(
        'an MCP client runs workflow "{workflow}" of "{project}" again from step "{step_key}" '
        "and follows the run"
    )
)
def _(mcp_context: McpContext, workflow: str, project: str, step_key: str) -> None:
    mcp_context.earlier_run_id = mcp_context.run["run_id"]
    read = _call(mcp_context, "get_workflow", {"project": project, "workflow": workflow})
    started = _call(
        mcp_context,
        "run_workflow",
        {
            "project": project,
            "workflow": workflow,
            "version_id": read["version_id"],
            "from_run_id": mcp_context.earlier_run_id,
            "from_step_key": step_key,
        },
    )

    def has_ended() -> bool:
        mcp_context.run = _call(
            mcp_context, "get_workflow_run", {"run_id": started["run_id"], "wait_seconds": 50}
        )
        return mcp_context.run["status"] not in ("queued", "running")

    wait_until(has_ended, "the workflow run to end")


@then(
    parsers.parse(
        'the MCP workflow run has succeeded, reusing step "{step_key}" of the run before it'
    )
)
def _(mcp_context: McpContext, step_key: str) -> None:
    assert mcp_context.run["status"] == "succeeded", mcp_context.run
    page = _call(mcp_context, "list_workflow_run_steps", {"run_id": mcp_context.run["run_id"]})
    reused = {row["step_key"]: row["reused_from_run_id"] for row in page["steps"]}
    assert reused[step_key] == mcp_context.earlier_run_id, reused


@then(
    parsers.parse(
        'the MCP output of step "{step_key}" names the version of network "{network}" of '
        '"{project}" that the run wrote'
    )
)
def _(mcp_context: McpContext, step_key: str, network: str, project: str) -> None:
    run_id = mcp_context.run["run_id"]
    output = _call(
        mcp_context, "read_workflow_step_output", {"run_id": run_id, "step_key": step_key}
    )
    named = output["value"]
    record = Project.get(project).get_network_record(
        network, version_id=VersionId(named["version_id"])
    )
    assert (named["project"], named["name"]) == (project, network)
    assert record.version.authoring_step == AuthoringStep(workflow_run_id=run_id, step_key=step_key)


@then(
    parsers.parse(
        'generator "{generator}" of network "{network}" of "{project}" has a capacity of '
        "{capacity_mw:d} MW"
    )
)
def _(generator: str, network: str, project: str, capacity_mw: int) -> None:
    held = Project.get(project).get_network(network).find_component("Generator", generator)
    assert getattr(held, "p_nom", None) == capacity_mw


@then(parsers.parse("the MCP workflow run has succeeded with {count:d} steps"))
def _(mcp_context: McpContext, count: int) -> None:
    run = mcp_context.run
    assert (run["status"], run["steps"]["counts"]) == ("succeeded", {"succeeded": count}), run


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


@then("the MCP export folder holds that file and no other")
def _(mcp_context: McpContext) -> None:
    exported = mcp_context.answer
    assert exported["status"] == "succeeded", exported
    folder = mcp_context.settings.export_folder
    assert [str(held) for held in folder.rglob("*") if held.is_file()] == [exported["path"]]
    assert exported["size_bytes"] > 0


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


_WRITES = frozenset({"add_components", "update_components", "remove_components", "write_series"})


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
