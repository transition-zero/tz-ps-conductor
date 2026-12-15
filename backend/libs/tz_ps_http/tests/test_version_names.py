from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from typing import Any
from unittest.mock import patch

import anyio
import pytest
import tz_ps_pypsa
from mcp import Client
from mcp.types import CallToolResult, TextContent, Tool
from tz_ps_http.mcp import McpSettings, build_mcp_server
from tz_ps_models import NetworkKey, VersionId, VersionInfo

from tz_ps_conductor import Network, NetworkNotFoundError, Project
from tz_ps_conductor.dependencies import get_warehouse

CallTool = Callable[..., CallToolResult]
_NETWORK = {"project": "iberia", "network": "zonal"}
_KEY = NetworkKey(project="iberia", name="zonal")
_DISCARDING_TOOLS = ("remove_components", "set_timesteps", "slice_timesteps", "restore_version")


def _text(result: CallToolResult) -> str:
    return " ".join(block.text for block in result.content if isinstance(block, TextContent))


def _content(result: CallToolResult) -> Any:
    assert not result.is_error, _text(result)
    return result.structured_content


def _edit(call_tool: CallTool, name: str, arguments: dict[str, Any]) -> CallToolResult:
    current = Project.get(arguments["project"]).get_network_record(arguments["network"])
    return call_tool(name, {"expected_version_id": str(current.version.version_id), **arguments})


def _name(answer: dict[str, Any]) -> tuple[int, str, bool]:
    return answer["version_number"], answer["version_title"], answer["version_number_is_shared"]


def _read_instructions(settings: McpSettings) -> str:
    async def read() -> str:
        async with Client(build_mcp_server(settings)) as client:
            return client.instructions or ""

    return anyio.run(read)


def _read_tools(settings: McpSettings) -> dict[str, Tool]:
    async def read() -> dict[str, Tool]:
        async with Client(build_mcp_server(settings)) as client:
            return {tool.name: tool for tool in (await client.list_tools()).tools}

    return anyio.run(read)


@pytest.fixture
def held_network() -> Project:
    built = Network(name="zonal", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = ["t1", "t2", "t3"]
    built.add_component("Bus", "madrid")
    built.add_component("Bus", "lisbon")
    built.add_component("Generator", "solar", bus="madrid", p_nom=100.0)
    built.add_component("Generator", "wind", bus="lisbon", p_nom=50.0)
    owner = Project.create("iberia")
    owner.save_network(built, title="Build the zones")
    return owner


@pytest.fixture
def two_versions_of_one_number(held_network: Project) -> tuple[str, str]:
    """Version 1 with two versions saved on it, so both are version 2. The second is the
    current version."""
    networks = get_warehouse().networks
    first = held_network.get_network_record("zonal").version.version_id
    model = networks.get_version(_KEY, version_id=first).network
    earlier = networks.update(_KEY, model, "Earlier branch", parent_version_id=first)
    later = networks.update(_KEY, model, "Later branch", parent_version_id=first)
    return str(earlier.version_id), str(later.version_id)


def test_a_network_read_names_its_version_by_number_and_title(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    read = _content(call_tool("get_network", _NETWORK))
    [listed] = _content(call_tool("list_networks"))["networks"]
    page = _content(call_tool("list_components", {**_NETWORK, "type": "Generator"}))

    # Assert
    assert _name(read) == (1, "Build the zones", False)
    assert _name(listed) == (1, "Build the zones", False)
    assert _name(page) == (1, "Build the zones", False)


_EDITS: dict[str, dict[str, Any]] = {
    "add_components": {"components": [{"type": "Bus", "name": "porto", "attributes": {}}]},
    "update_components": {
        "components": [{"type": "Generator", "name": "solar", "attributes": {"p_nom": 120.0}}]
    },
    "remove_components": {"components": [{"type": "Generator", "name": "wind"}]},
    "write_series": {
        "series": [
            {
                "type": "Generator",
                "attribute": "p_max_pu",
                "component": "solar",
                "values": [0.1, 0.5, 0.2],
            }
        ]
    },
    "set_timesteps": {"timesteps": ["a", "b"]},
    "slice_timesteps": {"keep": ["t1", "t2"]},
    "update_constraints": {
        "set": [{"name": "solar_cap", "expression": "sum(Generator.p_nom) <= 500"}]
    },
    "copy_component_values": {
        "source": {"type": "Generator", "name": "solar"},
        "targets": [{"type": "Generator", "name": "wind"}],
        "attributes": ["p_nom"],
    },
}


@pytest.mark.parametrize("tool", sorted(_EDITS))
def test_an_edit_saves_the_title_and_the_description_it_is_given_and_answers_them(
    call_tool: CallTool, held_network: Project, tool: str
) -> None:
    # Act
    saved = _content(
        _edit(
            call_tool,
            tool,
            {
                **_NETWORK,
                **_EDITS[tool],
                "title": "Try a smaller system",
                "description": "The user asked for it.",
            },
        )
    )

    # Assert
    assert saved["created"] is True
    assert _name(saved) == (2, "Try a smaller system", False)
    version = held_network.get_network_record("zonal").version
    assert (version.title, version.description) == (
        "Try a smaller system",
        "The user asked for it.",
    )


@pytest.mark.parametrize("tool", sorted(_EDITS))
def test_an_edit_with_no_title_takes_a_general_title_and_answers_it(
    call_tool: CallTool, held_network: Project, tool: str
) -> None:
    # Act
    saved = _content(_edit(call_tool, tool, {**_NETWORK, **_EDITS[tool]}))

    # Assert
    version = held_network.get_network_record("zonal").version
    assert version.title
    assert saved["version_title"] == version.title
    assert saved["version_number"] == 2


def test_a_title_of_two_lines_is_refused_and_writes_nothing(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    refused = _edit(
        call_tool,
        "slice_timesteps",
        {**_NETWORK, "keep": ["t1"], "title": "one\ntwo"},
    )

    # Assert
    assert refused.is_error
    assert "title" in _text(refused)
    assert [info.version_number for info in held_network.list_versions("zonal")] == [1]


def test_an_edit_that_writes_nothing_answers_the_version_it_read(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    unchanged = _content(
        _edit(call_tool, "slice_timesteps", {**_NETWORK, "keep": ["t1", "t2", "t3"]})
    )

    # Assert
    assert unchanged["created"] is False
    assert _name(unchanged) == (1, "Build the zones", False)


@pytest.mark.parametrize("tool", list(_EDITS))
def test_an_edit_answers_without_reading_history_after_the_write(
    call_tool: CallTool, held_network: Project, monkeypatch: pytest.MonkeyPatch, tool: str
) -> None:
    original = Project.list_versions
    before = held_network.get_network_record("zonal").version.version_id

    def read_history(project: Project, network: str) -> list[VersionInfo]:
        assert project.get_network_record(network).version.version_id == before
        return original(project, network)

    monkeypatch.setattr(Project, "list_versions", read_history)
    saved = _content(_edit(call_tool, tool, {**_NETWORK, **_EDITS[tool], "title": "Review edit"}))
    assert _name(saved) == (2, "Review edit", False)


def _lose_each_version_from_the_listing(monkeypatch: pytest.MonkeyPatch) -> None:
    """As a warehouse that keeps one version lists only the newer version once another
    write lands between an edit's write and its answer."""
    monkeypatch.setattr(Project, "list_versions", lambda self, network, **filters: [])


@pytest.mark.parametrize(
    "tool",
    [
        "set_timesteps",
        "slice_timesteps",
        "update_constraints",
        "write_series",
        "add_components",
        "update_components",
        "remove_components",
        "copy_component_values",
    ],
)
def test_an_edit_answers_the_version_its_write_returned_when_the_listing_lost_it(
    call_tool: CallTool, held_network: Project, monkeypatch: pytest.MonkeyPatch, tool: str
) -> None:
    # Arrange
    _lose_each_version_from_the_listing(monkeypatch)

    # Act
    saved = _content(
        _edit(call_tool, tool, {**_NETWORK, **_EDITS[tool], "title": "Try a smaller system"})
    )

    # Assert
    assert _name(saved) == (2, "Try a smaller system", False)


def test_each_read_marks_a_version_number_that_two_versions_hold(
    call_tool: CallTool, two_versions_of_one_number: tuple[str, str]
) -> None:
    # Arrange
    earlier, later = two_versions_of_one_number

    # Act
    read = _content(call_tool("get_network", _NETWORK))
    older = _content(call_tool("get_network", {**_NETWORK, "version_id": earlier}))
    [listed] = _content(call_tool("list_networks"))["networks"]
    page = _content(call_tool("list_components", {**_NETWORK, "type": "Generator"}))
    versions = _content(call_tool("list_versions", _NETWORK))["versions"]
    difference = _content(
        call_tool(
            "compare_versions", {**_NETWORK, "from_version_id": earlier, "to_version_id": later}
        )
    )

    # Assert
    assert _name(read) == (2, "Later branch", True)
    assert _name(older) == (2, "Earlier branch", True)
    assert _name(listed) == (2, "Later branch", True)
    assert _name(page) == (2, "Later branch", True)
    assert [
        (version["version_number"], version["title"], version["version_number_is_shared"])
        for version in versions
    ] == [(2, "Later branch", True), (2, "Earlier branch", True), (1, "Build the zones", False)]
    assert difference["from_version"]["version_number_is_shared"] is True
    assert difference["to_version"]["version_number_is_shared"] is True


def test_an_edit_marks_the_number_its_version_shares_and_the_next_edit_does_not(
    call_tool: CallTool, two_versions_of_one_number: tuple[str, str]
) -> None:
    # Act
    unchanged = _content(
        _edit(call_tool, "slice_timesteps", {**_NETWORK, "keep": ["t1", "t2", "t3"]})
    )
    saved = _content(_edit(call_tool, "slice_timesteps", {**_NETWORK, "keep": ["t1", "t2"]}))

    # Assert
    assert _name(unchanged) == (2, "Later branch", True)
    assert _name(saved) == (3, "slice timesteps", False)


def test_list_versions_marks_a_shared_number_whatever_the_filter_keeps(
    call_tool: CallTool, save_solved_network: Callable[..., str]
) -> None:
    # Arrange
    save_solved_network()
    key = NetworkKey(project="aus", name="grid")
    networks = get_warehouse().networks
    first = networks.list_versions(key)[0].version_id
    model = networks.get_version(key, version_id=first).network
    networks.update(key, model, "Edit made during the solve", parent_version_id=first)

    # Act
    with patch.object(
        Project, "list_versions", autospec=True, side_effect=Project.list_versions
    ) as list_versions:
        solved = _content(
            call_tool("list_versions", {"project": "aus", "network": "grid", "solved": True})
        )

    # Assert
    list_versions.assert_called_once()
    [results] = solved["versions"]
    assert (results["title"], results["version_number"]) == ("results", 2)
    assert results["version_number_is_shared"] is True


def test_list_networks_lists_the_versions_of_the_networks_of_its_page_alone(
    call_tool: CallTool, held_network: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    other = Network(name="nodal", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    held_network.save_network(other, title="Build the nodes")
    listed: list[str] = []
    list_versions = Project.list_versions

    def list_and_note(self: Project, name: str, **filters: Any) -> Any:
        listed.append(name)
        return list_versions(self, name, **filters)

    monkeypatch.setattr(Project, "list_versions", list_and_note)

    # Act
    page = _content(call_tool("list_networks", {"limit": 1, "offset": 1}))

    # Assert
    assert [network["name"] for network in page["networks"]] == ["zonal"]
    assert page["total"] == 2
    assert listed == ["zonal"]


def test_rename_network_keeps_every_version_under_the_new_name(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _content(_edit(call_tool, "slice_timesteps", {**_NETWORK, "keep": ["t1", "t2"]}))
    before = [info.version_id for info in held_network.list_versions("zonal")]

    # Act
    renamed = _content(_edit(call_tool, "rename_network", {**_NETWORK, "new_name": "nodal"}))

    # Assert
    assert (renamed["project"], renamed["name"]) == ("iberia", "nodal")
    assert _name(renamed) == (3, "Rename network", False)
    assert [info.version_id for info in held_network.list_versions("nodal")][:2] == before
    assert not held_network.has_network("zonal")


@pytest.mark.parametrize(
    ("tool", "arguments"),
    [("rename_network", {"new_name": "nodal"}), ("set_timesteps", _EDITS["set_timesteps"])],
)
def test_a_write_answers_its_version_when_the_network_goes_before_the_history_read(
    call_tool: CallTool,
    held_network: Project,
    monkeypatch: pytest.MonkeyPatch,
    tool: str,
    arguments: dict[str, Any],
) -> None:
    # Arrange
    read_versions = Project.list_versions
    reads: list[str] = []

    def lose_the_network(self: Project, network: str, **filters: Any) -> Any:
        reads.append(network)
        if len(reads) > 1:
            raise NetworkNotFoundError(NetworkKey(project=self.name, name=network))
        return read_versions(self, network, **filters)

    edit = {**_NETWORK, **arguments}
    current = held_network.get_network_record("zonal").version.version_id
    monkeypatch.setattr(Project, "list_versions", lose_the_network)

    # Act
    answer = _content(call_tool(tool, {"expected_version_id": str(current), **edit}))

    # Assert
    assert answer["version_id"] != str(current)
    assert answer["version_number_is_shared"] is False


def test_rename_network_refuses_a_name_in_use_and_a_version_that_is_not_current(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    other = Network(name="nodal", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    held_network.save_network(other, title="Build the nodes")

    # Act
    taken = _edit(call_tool, "rename_network", {**_NETWORK, "new_name": "nodal"})
    stale = call_tool(
        "rename_network", {**_NETWORK, "new_name": "free", "expected_version_id": "0" * 8}
    )

    # Assert
    assert taken.is_error
    assert "nodal" in _text(taken)
    assert stale.is_error
    assert "is at version" in _text(stale)
    assert held_network.has_network("zonal")
    assert not held_network.has_network("free")


def test_delete_network_is_no_tool_unless_the_settings_allow_deletes(
    mcp_settings: McpSettings,
) -> None:
    # Act
    by_default = _read_tools(mcp_settings)
    allowed = _read_tools(replace(mcp_settings, allows_deletes=True))

    # Assert
    assert "delete_network" not in by_default
    assert "delete_network" in allowed
    annotations = allowed["delete_network"].annotations
    assert annotations is not None
    assert annotations.destructive_hint is True
    assert annotations.read_only_hint is False


def test_delete_network_removes_the_network_and_counts_its_versions(
    mcp_settings: McpSettings, held_network: Project, two_versions_of_one_number: tuple[str, str]
) -> None:
    # Arrange
    settings = replace(mcp_settings, allows_deletes=True)
    current = str(held_network.get_network_record("zonal").version.version_id)

    async def delete(expected: str) -> CallToolResult:
        async with Client(build_mcp_server(settings)) as client:
            return await client.call_tool(
                "delete_network", {**_NETWORK, "expected_version_id": expected}
            )

    # Act
    stale = anyio.run(delete, "0" * 8)
    held_after_the_refusal = held_network.has_network("zonal")
    deleted = _content(anyio.run(delete, current))

    # Assert
    assert stale.is_error
    assert held_after_the_refusal
    assert deleted == {"project": "iberia", "name": "zonal", "deleted_version_count": 3}
    with pytest.raises(NetworkNotFoundError):
        held_network.get_network_record("zonal")


def test_each_tool_that_discards_data_carries_the_destructive_hint(
    tools: dict[str, Tool],
) -> None:
    # Assert
    for name in _DISCARDING_TOOLS:
        annotations = tools[name].annotations
        assert annotations is not None
        assert annotations.destructive_hint is True, name
    renames = tools["rename_network"].annotations
    assert renames is not None
    assert renames.destructive_hint is False


def test_the_instructions_name_the_tools_that_discard_data_and_say_to_confirm(
    mcp_settings: McpSettings,
) -> None:
    # Act
    instructions = _read_instructions(mcp_settings)
    with_deletes = _read_instructions(replace(mcp_settings, allows_deletes=True))

    # Assert
    assert (
        "remove_components, set_timesteps and slice_timesteps discard data the next version "
        "does not hold, and restore_version replaces the current inputs: before you call "
        "one, tell the user what it discards and confirm."
    ) in instructions
    assert "No tool deletes a network or a project" in instructions
    assert "delete_network" not in instructions
    assert "mcp.allow_deletes" not in instructions
    assert "No tool deletes a network" not in with_deletes
    assert (
        "delete_network removes a network and every version of it, and no version undoes "
        "that: confirm with the user each time"
    ) in with_deletes


def test_the_instructions_say_how_to_title_a_change_and_how_to_name_a_version(
    mcp_settings: McpSettings,
) -> None:
    # Act
    instructions = _read_instructions(mcp_settings)

    # Assert
    assert "Give each change a title that says what it changes" in instructions
    assert (
        "Name a version to the user by its version_number and title, as that tab does "
        "(v3 - Raise the gas price), and not by its version_id; get_network, list_networks "
        "and each edit answer the title as version_title."
    ) in instructions
    assert (
        "Where version_number_is_shared is true, another version holds the same number: "
        "name the time the version was made as well, which list_versions answers as "
        "created_at."
    ) in instructions


def test_the_instructions_identify_the_failed_solve_when_the_current_version_changes(
    mcp_settings: McpSettings,
) -> None:
    # Act
    instructions = _read_instructions(mcp_settings)

    # Assert
    assert (
        "A solve that fails or finds no solution also saves a version, which holds no "
        "results. It becomes the current version unless the solve read an older version "
        "or an edit was saved meanwhile. "
        "Use the run's output_version_id to identify the saved version."
    ) in instructions


_READS: dict[str, dict[str, Any]] = {
    "summarise_series": {"type": "Generator"},
    "list_constraints": {},
    "read_input_series": {
        "component_type": "Generator",
        "attribute": "p_max_pu",
        "component_names": ["hydro"],
    },
    "read_timesteps": {},
    "export_series": {"component_type": "Generator", "attribute": "p_max_pu"},
    "export_components": {"component_type": "Generator"},
}


@pytest.fixture
def held_series(held_network: Project) -> Project:
    built = held_network.get_network("zonal")
    built.add_component("Generator", "hydro", bus="madrid", p_max_pu=[0.1, 0.5, 0.2])
    held_network.save_network(built, title="Add hydro with a profile")
    return held_network


@pytest.mark.parametrize("tool", sorted(_READS))
def test_a_read_of_the_inputs_names_its_version_by_number_and_title(
    call_tool: CallTool, held_series: Project, tool: str
) -> None:
    # Arrange
    first = str(held_series.list_versions("zonal")[0].version_id)

    # Act
    current = _content(call_tool(tool, {**_NETWORK, **_READS[tool]}))
    older = _content(call_tool("read_timesteps", {**_NETWORK, "version_id": first}))

    # Assert
    assert _name(current) == (2, "Add hydro with a profile", False)
    assert _name(older) == (1, "Build the zones", False)


def test_a_read_of_the_inputs_marks_a_version_number_that_two_versions_hold(
    call_tool: CallTool, two_versions_of_one_number: tuple[str, str]
) -> None:
    # Arrange
    earlier, _ = two_versions_of_one_number

    # Act
    read = _content(call_tool("read_timesteps", {**_NETWORK, "version_id": earlier}))

    # Assert
    assert _name(read) == (2, "Earlier branch", True)


def _names(answer: dict[str, Any], prefix: str) -> tuple[int | None, str | None, bool | None]:
    return (
        answer[f"{prefix}version_number"],
        answer[f"{prefix}version_title"],
        answer[f"{prefix}version_number_is_shared"],
    )


def test_a_read_of_results_names_its_version_its_input_version_and_the_current_version(
    call_tool: CallTool, save_solved_network: Callable[..., str]
) -> None:
    # Arrange
    solved = save_solved_network(p={"gas": [1.0]})
    owner = Project.get("aus")
    edited = owner.get_network("grid", version_id=VersionId(solved))
    edited.add_component("Bus", "south")
    owner.save_network(edited, title="Add the south bus")
    source = {"project": "aus", "network": "grid"}

    # Act
    summary = _content(call_tool("get_results_summary", source))
    series = _content(
        call_tool(
            "read_output_series",
            {
                **source,
                "version_id": solved,
                "component_type": "Generator",
                "attribute": "p",
                "component_names": ["gas"],
            },
        )
    )

    # Assert
    for answer in (summary, series):
        assert _name(answer) == (2, "results", False)
        assert _names(answer, "input_") == (1, "create network", False)
        assert _names(answer, "current_") == (3, "Add the south bus", False)


def test_copy_network_names_the_version_it_copied(
    call_tool: CallTool, held_series: Project
) -> None:
    # Arrange
    first = str(held_series.list_versions("zonal")[0].version_id)

    # Act
    copied = _content(
        call_tool(
            "copy_network",
            {"project": "iberia", "name": "zonal", "to_name": "nodal", "version_id": first},
        )
    )

    # Assert
    assert _names(copied, "source_") == (1, "Build the zones", False)


def test_an_export_names_its_version_until_its_names_reach_no_network(
    call_tool: CallTool, call_until_ended: CallTool, save_solved_network: Callable[..., str]
) -> None:
    # Arrange
    solved = save_solved_network()

    # Act
    started = _content(
        call_tool("export_network", {"project": "aus", "network": "grid", "version_id": solved})
    )
    ended = _content(call_until_ended("get_export", {"export_id": started["export_id"]}))
    Project.get("aus").rename("oceania")
    renamed = _content(call_tool("get_export", {"export_id": started["export_id"]}))

    # Assert
    assert _name(started) == (2, "results", False)
    assert _name(ended) == (2, "results", False)
    assert _names(renamed, "") == (None, None, None)
    assert renamed["path"] == ended["path"]


def test_an_export_names_no_version_of_a_network_created_again_under_its_name(
    call_tool: CallTool,
    call_until_ended: CallTool,
    save_solved_network: Callable[..., str],
    list_as_created_again: Callable[[str], None],
) -> None:
    # Arrange
    solved = save_solved_network()
    started = _content(
        call_tool("export_network", {"project": "aus", "network": "grid", "version_id": solved})
    )
    _content(call_until_ended("get_export", {"export_id": started["export_id"]}))
    list_as_created_again("grid")

    # Act
    read = _content(call_tool("get_export", {"export_id": started["export_id"]}))

    # Assert
    assert _names(read, "") == (None, None, None)


def test_a_copy_names_no_version_of_a_source_created_again_under_its_name(
    call_tool: CallTool, held_series: Project, list_as_created_again: Callable[[str], None]
) -> None:
    # Arrange
    _content(call_tool("copy_network", {"project": "iberia", "name": "zonal", "to_name": "nodal"}))
    list_as_created_again("zonal")

    # Act
    [copied] = _content(call_tool("list_versions", {"project": "iberia", "network": "nodal"}))[
        "versions"
    ]

    # Assert
    assert _names(copied["copied_from"], "") == (None, None, None)


def test_list_versions_names_the_parent_the_restored_and_the_copied_version(
    call_tool: CallTool, held_series: Project
) -> None:
    # Arrange
    first = str(held_series.list_versions("zonal")[0].version_id)
    _content(_edit(call_tool, "restore_version", {**_NETWORK, "version_id": first}))
    restore = held_series.get_network_record("zonal").version
    _content(call_tool("copy_network", {"project": "iberia", "name": "zonal", "to_name": "nodal"}))
    copy = {"project": "iberia", "network": "nodal"}

    # Act
    restored, _, oldest = _content(call_tool("list_versions", _NETWORK))["versions"]
    [copied] = _content(call_tool("list_versions", copy))["versions"]
    _content(_edit(call_tool, "rename_network", {**_NETWORK, "new_name": "regional"}))
    [left] = _content(call_tool("list_versions", copy))["versions"]

    # Assert
    assert _names(restored, "parent_") == (2, "Add hydro with a profile", False)
    assert _names(restored, "restored_from_") == (1, "Build the zones", False)
    assert _names(oldest, "parent_") == (None, None, None)
    assert _names(oldest, "restored_from_") == (None, None, None)
    assert _names(copied["copied_from"], "") == (3, restore.title, False)
    assert _names(left["copied_from"], "") == (None, None, None)
    assert left["copied_from"]["version_id"] == copied["copied_from"]["version_id"]


# The version itself, whose title is ``title``.
_NAMES_BY_ID: dict[tuple[Any, str], tuple[str, ...]] = {
    ("ListedVersion", "version_id"): ("version_number", "title", "version_number_is_shared")
}


def _list_names(key: str) -> tuple[str, ...]:
    prefix = "restored_from_" if key == "restored_from" else key.removesuffix("version_id")
    return tuple(
        f"{prefix}{suffix}"
        for suffix in ("version_number", "version_title", "version_number_is_shared")
    )


def _list_shapes(schema: Any) -> list[dict[str, Any]]:
    if isinstance(schema, list):
        return [shape for part in schema for shape in _list_shapes(part)]
    if not isinstance(schema, dict):
        return []
    shapes = [shape for part in schema.values() for shape in _list_shapes(part)]
    return [schema, *shapes] if isinstance(schema.get("properties"), dict) else shapes


def test_each_answer_that_holds_a_version_id_holds_its_number_and_title(
    mcp_settings: McpSettings,
) -> None:
    # Act
    tools = _read_tools(replace(mcp_settings, chart_view="<!doctype html>", allows_deletes=True))

    # Assert
    unnamed = [
        f"{name}: {shape.get('title')}.{key}"
        for name, tool in tools.items()
        for shape in _list_shapes(tool.output_schema)
        for key in shape["properties"]
        if key.endswith("version_id") or key == "restored_from"
        for named in _NAMES_BY_ID.get((shape.get("title"), key), _list_names(key))
        if named not in shape["properties"]
    ]
    assert unnamed == []


def test_the_instructions_say_never_to_show_a_version_id_to_the_user(
    mcp_settings: McpSettings,
) -> None:
    # Act
    instructions = _read_instructions(mcp_settings)

    # Assert
    assert (
        "Never write a version_id in a reply to the user: Conductor's UI shows none, and "
        "an id is only what a tool takes as an argument."
    ) in instructions
