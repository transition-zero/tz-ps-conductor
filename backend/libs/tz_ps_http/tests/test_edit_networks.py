from __future__ import annotations

from collections.abc import Callable
from typing import Any

import anyio
import pytest
import tz_ps_pypsa
from mcp import Client
from mcp.types import CallToolResult, TextContent
from tz_ps_http.mcp import McpSettings, build_mcp_server, tool_support
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    CustomConstraint,
    DerivedValue,
    NetworkModel,
    Parameter,
    ValueKind,
)

from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import get_warehouse

CallTool = Callable[..., CallToolResult]
_NETWORK = {"project": "iberia", "network": "zonal"}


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


@pytest.fixture
def held_network() -> Project:
    built = Network(name="zonal", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = ["t1", "t2", "t3"]
    built.add_component("Bus", "madrid")
    built.add_component("Bus", "lisbon")
    built.add_component("Load", "demand", bus="madrid")
    built.add_component("Generator", "solar", bus="madrid", p_nom=100.0)
    built.add_component("Generator", "wind", bus="lisbon", p_nom=50.0)
    owner = Project.create("iberia")
    owner.save_network(built, title="create network")
    return owner


def _version_numbers(owner: Project) -> list[int]:
    return [version.version_number for version in owner.list_versions("zonal")]


def test_three_changes_in_one_call_make_one_version(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    saved = _content(
        _edit(
            call_tool,
            "update_components",
            {
                **_NETWORK,
                "components": [
                    {"type": "Generator", "name": "solar", "attributes": {"p_nom": 120.0}},
                    {"type": "generators", "name": "wind", "attributes": {"p_nom": 80.0}},
                    {"type": "Bus", "name": "lisbon", "attributes": {"v_nom": 400.0}},
                ],
            },
        )
    )

    # Assert
    assert saved["created"] is True
    assert _version_numbers(held_network) == [1, 2]
    listed = _content(call_tool("list_versions", _NETWORK))
    second, first = (version["version_id"] for version in listed["versions"])
    assert second == saved["version_id"]
    difference = _content(
        call_tool(
            "compare_versions",
            {**_NETWORK, "from_version_id": first, "to_version_id": second},
        )
    )
    assert [
        (change["group"], change["change"], change["name"]) for change in difference["changes"]
    ] == [
        ("buses", "changed", "lisbon"),
        ("generators", "changed", "solar"),
        ("generators", "changed", "wind"),
    ]


def test_a_stale_expected_version_is_refused_naming_the_current_version(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    read = _content(call_tool("get_network", _NETWORK))["version_id"]
    edited_in_the_ui = held_network.get_network_without_series_values("zonal")
    edited_in_the_ui.update_component("Generator", "solar", set={"p_nom": 90.0})
    current = edited_in_the_ui.save(title="edit in the UI").version_id

    # Act
    result = _edit(
        call_tool,
        "update_components",
        {
            **_NETWORK,
            "components": [{"type": "Generator", "name": "wind", "attributes": {"p_nom": 1.0}}],
            "expected_version_id": read,
        },
    )

    # Assert
    assert result.is_error
    assert str(current) in _text(result)
    assert _version_numbers(held_network) == [1, 2]


def test_remove_components_refuses_a_bus_a_load_requires_unless_it_cascades(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    bus = {"type": "Bus", "name": "madrid"}

    # Act
    refused = _edit(call_tool, "remove_components", {**_NETWORK, "components": [bus]})
    removed = _content(
        _edit(call_tool, "remove_components", {**_NETWORK, "components": [bus], "cascade": True})
    )

    # Assert
    assert refused.is_error
    assert {(gone["type"], gone["name"]) for gone in removed["removed"]} == {
        ("buses", "madrid"),
        ("loads", "demand"),
        ("generators", "solar"),
    }
    assert _version_numbers(held_network) == [1, 2]


def test_restore_version_saves_the_earlier_content_on_top(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    first = _content(call_tool("get_network", _NETWORK))["version_id"]
    _content(
        _edit(
            call_tool,
            "remove_components",
            {**_NETWORK, "components": [{"type": "Generator", "name": "wind"}]},
        )
    )

    # Act
    restored = _content(_edit(call_tool, "restore_version", {**_NETWORK, "version_id": first}))

    # Assert
    assert _version_numbers(held_network) == [1, 2, 3]
    record = held_network.get_network_record("zonal")
    assert record.version.version_id == restored["version_id"]
    assert record.version.restored_from == first
    assert record.component_counts["Generator"] == 2


def test_update_components_refuses_an_attribute_that_holds_a_series(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _content(
        _edit(
            call_tool,
            "write_series",
            {
                **_NETWORK,
                "series": [
                    {
                        "type": "Load",
                        "attribute": "p_set",
                        "component": "demand",
                        "values": [1.0, 2.0, 3.0],
                    }
                ],
            },
        )
    )

    # Act
    result = _edit(
        call_tool,
        "update_components",
        {
            **_NETWORK,
            "components": [{"type": "Load", "name": "demand", "attributes": {"p_set": 5.0}}],
        },
    )

    # Assert
    assert result.is_error
    assert "hold a series" in _text(result)


def test_slice_timesteps_keeps_only_the_labels_named(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    sliced = _content(_edit(call_tool, "slice_timesteps", {**_NETWORK, "keep": ["t1", "t3"]}))

    # Assert
    assert sliced["created"] is True
    assert held_network.get_network_record("zonal").timesteps == ("t1", "t3")


def test_slice_timesteps_warns_of_a_gap_and_of_a_capital_cost_charged_in_full(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _edit(
        call_tool,
        "update_components",
        {
            **_NETWORK,
            "components": [
                {
                    "type": "Generator",
                    "name": "solar",
                    "attributes": {"p_nom_extendable": True, "capital_cost": 90_000.0},
                }
            ],
        },
    )

    # Act
    sliced = _content(_edit(call_tool, "slice_timesteps", {**_NETWORK, "keep": ["t1", "t3"]}))

    # Assert
    assert sliced["warnings"] == [
        "investment costs are charged in full, and the timesteps now stand for 2 hours, "
        "down from 3",
        "the kept timesteps leave a gap at 1 place, so a limit that links one timestep to "
        "the next, such as a storage level or a ramp limit, links timesteps that were not "
        "next to each other",
    ]


def test_slice_timesteps_answers_the_warning_of_a_constraint_whose_period_it_cuts(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    labels = [f"2030-01-{day:02d} {hour:02d}:00" for day in (1, 2) for hour in (0, 6, 12, 18)]
    dated = Network(name="dated", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    dated.timesteps = labels
    dated.snapshot_weightings = {"generators": [6.0] * 8}
    dated.add_component("Bus", "madrid")
    dated.add_component("Generator", "gas", bus="madrid", p_nom=100.0)
    dated.constraints = [
        CustomConstraint(name="daily", expression="sum(Generator.p, over=day) <= 1600")
    ]
    held_network.save_network(dated, title="create")

    # Act
    sliced = _content(
        _edit(
            call_tool,
            "slice_timesteps",
            {"project": "iberia", "network": "dated", "keep": labels[2:]},
        )
    )

    # Assert
    assert sliced["warnings"] == [
        "`daily`: The first day starts part-way through, at `2030-01-01 12:00`, so its limit "
        "covers only part of a day."
    ]


def test_update_constraints_adds_a_constraint_one_time(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    constraint = {"name": "solar_cap", "expression": "sum(Generator.p_nom) <= 500"}

    # Act
    saved = _content(_edit(call_tool, "update_constraints", {**_NETWORK, "set": [constraint]}))
    unchanged = _content(_edit(call_tool, "update_constraints", {**_NETWORK, "set": [constraint]}))

    # Assert
    assert saved["created"] is True
    assert unchanged["created"] is False
    held = held_network.get_network_without_series_values("zonal").constraints
    assert [held_constraint.name for held_constraint in held] == ["solar_cap"]


def test_update_constraints_dry_run_answers_the_check_and_saves_no_version(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    before = _version_numbers(held_network)
    constraints = [
        {"name": "cap", "expression": "sum(Generator.p_nom) <= 500"},
        {"name": "broken", "expression": "sum(Generator.p_nom <= 500"},
    ]

    # Act
    checked = _content(
        _edit(call_tool, "update_constraints", {**_NETWORK, "set": constraints, "dry_run": True})
    )

    # Assert
    assert checked["created"] is False
    assert _version_numbers(held_network) == before
    cap, broken = checked["checked"]
    assert cap["problems"] == []
    assert [(count["quantity"], count["constants"]) for count in cap["quantities"]] == [
        ("Generator.p_nom", 2)
    ]
    assert [problem["severity"] for problem in broken["problems"]] == ["error"]
    assert broken["problems"][0]["position"] is not None


def test_update_constraints_replaces_a_constraint_named_in_another_case(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _content(
        _edit(
            call_tool,
            "update_constraints",
            {**_NETWORK, "set": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5"}]},
        )
    )

    # Act
    _content(
        _edit(
            call_tool,
            "update_constraints",
            {**_NETWORK, "set": [{"name": "CAP", "expression": "sum(Generator.p_nom) <= 6"}]},
        )
    )

    # Assert
    held = held_network.get_network_without_series_values("zonal").constraints
    assert [(constraint.name, constraint.expression) for constraint in held] == [
        ("CAP", "sum(Generator.p_nom) <= 6")
    ]


def test_update_constraints_removes_a_constraint_named_in_another_case(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _content(
        _edit(
            call_tool,
            "update_constraints",
            {**_NETWORK, "set": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5"}]},
        )
    )

    # Act
    _content(_edit(call_tool, "update_constraints", {**_NETWORK, "remove": ["CAP"]}))

    # Assert
    assert held_network.get_network_without_series_values("zonal").constraints == ()


def test_update_constraints_refuses_one_constraint_named_in_two_cases(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = _edit(
        call_tool,
        "update_constraints",
        {
            **_NETWORK,
            "set": [{"name": "cap", "expression": "sum(Generator.p_nom) <= 5"}],
            "remove": ["CAP"],
        },
    )

    # Assert
    assert result.is_error
    assert "constraint 'cap' is named more than once" in _text(result)


def test_list_components_reads_the_values_an_edit_will_change(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _content(
        _edit(
            call_tool,
            "write_series",
            {
                **_NETWORK,
                "series": [
                    {
                        "type": "Load",
                        "attribute": "p_set",
                        "component": "demand",
                        "values": [1.0, 2.0, 3.0],
                    }
                ],
            },
        )
    )

    # Act
    loads = _content(call_tool("list_components", {**_NETWORK, "type": "Load"}))
    generators = _content(call_tool("list_components", {**_NETWORK, "type": "generators"}))

    # Assert
    assert loads["version_id"] == str(held_network.get_network_record("zonal").version.version_id)
    [demand] = loads["components"]
    assert demand["bus"] == "madrid"
    assert demand["series_lengths"] == {"p_set": 3}
    assert "p_set" not in demand
    assert {component["name"]: component["p_nom"] for component in generators["components"]} == {
        "solar": 100.0,
        "wind": 50.0,
    }


def test_list_components_pages_the_names_a_prefix_keeps(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    first = _content(call_tool("list_components", {**_NETWORK, "type": "Generator", "limit": 1}))
    second = _content(
        call_tool("list_components", {**_NETWORK, "type": "Generator", "limit": 1, "offset": 1})
    )
    kept = _content(
        call_tool("list_components", {**_NETWORK, "type": "Generator", "name_prefix": "W"})
    )

    # Assert
    assert (first["total"], second["total"]) == (2, 2)
    assert (first["next_offset"], second["next_offset"]) == (1, None)
    assert [component["name"] for component in first["components"]] == ["solar"]
    assert [component["name"] for component in second["components"]] == ["wind"]
    assert [component["name"] for component in kept["components"]] == ["wind"]
    assert kept["total"] == 1


def test_list_components_refuses_a_page_over_its_limit(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = call_tool("list_components", {**_NETWORK, "type": "Bus", "limit": 201})

    # Assert
    assert result.is_error


def _write_series(
    call_tool: CallTool, type_name: str, attribute: str, component: str, values: list[Any]
) -> None:
    _content(
        _edit(
            call_tool,
            "write_series",
            {
                **_NETWORK,
                "series": [
                    {
                        "type": type_name,
                        "attribute": attribute,
                        "component": component,
                        "values": values,
                    }
                ],
            },
        )
    )


def _held_generator(owner: Project, name: str) -> Any:
    held = owner.get_network("zonal").model.find_component(ComponentKey(name, "Generator"))
    assert held is not None
    return held


def test_copy_component_values_copies_a_static_value_and_a_series_as_one_version(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _write_series(call_tool, "Generator", "p_max_pu", "solar", [0.1, 0.5, 0.9])
    _content(
        _edit(
            call_tool,
            "update_components",
            {
                **_NETWORK,
                "components": [
                    {"type": "Generator", "name": "solar", "attributes": {"marginal_cost": 7.0}}
                ],
            },
        )
    )

    # Act
    copied = _content(
        _edit(
            call_tool,
            "copy_component_values",
            {
                **_NETWORK,
                "source": {"type": "Generator", "name": "solar"},
                "targets": [{"type": "generators", "name": "wind"}],
                "attributes": ["p_nom", "marginal_cost", "p_max_pu"],
            },
        )
    )

    # Assert
    assert copied["created"] is True
    assert _version_numbers(held_network) == [1, 2, 3, 4]
    wind = _held_generator(held_network, "wind")
    assert wind.p_nom == 100.0
    assert wind.marginal_cost == 7.0
    assert list(wind.p_max_pu) == [0.1, 0.5, 0.9]


def test_copy_component_values_clears_what_the_source_leaves_unset(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _content(
        _edit(
            call_tool,
            "update_components",
            {
                **_NETWORK,
                "components": [
                    {"type": "Generator", "name": "wind", "attributes": {"efficiency": 0.4}}
                ],
            },
        )
    )

    # Act
    _content(
        _edit(
            call_tool,
            "copy_component_values",
            {
                **_NETWORK,
                "source": {"type": "Generator", "name": "solar"},
                "targets": [{"type": "Generator", "name": "wind"}],
                "attributes": ["efficiency"],
            },
        )
    )

    # Assert
    listed = _content(
        call_tool("list_components", {**_NETWORK, "type": "Generator", "name_prefix": "wind"})
    )
    [wind] = listed["components"]
    assert "efficiency" not in wind


def test_copy_component_values_replaces_a_target_series_with_the_source_constant(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _write_series(call_tool, "Generator", "p_max_pu", "wind", [0.2, 0.3, 0.4])
    _content(
        _edit(
            call_tool,
            "update_components",
            {
                **_NETWORK,
                "components": [
                    {"type": "Generator", "name": "solar", "attributes": {"p_max_pu": 0.8}}
                ],
            },
        )
    )

    # Act
    _content(
        _edit(
            call_tool,
            "copy_component_values",
            {
                **_NETWORK,
                "source": {"type": "Generator", "name": "solar"},
                "targets": [{"type": "Generator", "name": "wind"}],
                "attributes": ["p_max_pu"],
            },
        )
    )

    # Assert
    listed = _content(
        call_tool("list_components", {**_NETWORK, "type": "Generator", "name_prefix": "wind"})
    )
    [wind] = listed["components"]
    assert wind["p_max_pu"] == 0.8
    assert wind["series_lengths"] == {}
    assert _held_generator(held_network, "wind").p_max_pu == 0.8


def test_summarise_series_answers_each_series_statistics_without_its_values(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _write_series(call_tool, "Generator", "p_max_pu", "solar", [0.1, 0.5, 0.9])
    _write_series(call_tool, "Load", "p_set", "demand", [1.0, 2.0, "NaN"])

    # Act
    everything = _content(call_tool("summarise_series", _NETWORK))
    generators = _content(call_tool("summarise_series", {**_NETWORK, "types": ["Generator"]}))
    first = _content(call_tool("summarise_series", {**_NETWORK, "limit": 1}))

    # Assert
    by_component = {entry["component"]: entry for entry in everything["series"]}
    assert everything["total"] == 2
    assert by_component["solar"] == {
        "type": "generators",
        "attribute": "p_max_pu",
        "component": "solar",
        "length": 3,
        "non_finite_count": 0,
        "minimum": 0.1,
        "maximum": 0.9,
        "mean": pytest.approx(0.5),
        "total": pytest.approx(1.5),
    }
    assert by_component["demand"]["non_finite_count"] == 1
    assert by_component["demand"]["mean"] == pytest.approx(1.5)
    assert [entry["component"] for entry in generators["series"]] == ["solar"]
    assert (first["total"], len(first["series"])) == (2, 1)
    assert (first["next_offset"], everything["next_offset"]) == (1, None)


def test_summarise_series_on_a_network_with_no_series_answers_none(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    summarised = _content(call_tool("summarise_series", _NETWORK))

    # Assert
    assert (summarised["total"], summarised["series"]) == (0, [])


def test_the_instructions_name_the_types_the_ui_keeps_under_advanced_fields(
    mcp_settings: McpSettings,
) -> None:
    # Arrange
    async def read() -> str:
        async with Client(build_mcp_server(mcp_settings)) as client:
            return client.instructions or ""

    # Act
    instructions = anyio.run(read)

    # Assert
    pypsa = instructions.split("Under Show advanced types: PyPSA: ")[1].split(";")[0]
    listed = pypsa.split(", ")
    assert "LineType (under Line)" in listed
    assert "TransformerType (under Transformer)" in listed
    assert "Line" not in listed
    assert "ask the user which they mean" in instructions


def test_list_components_says_whether_the_ui_lists_the_type_under_advanced_fields(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    line_types = _content(call_tool("list_components", {**_NETWORK, "type": "LineType"}))
    buses = _content(call_tool("list_components", {**_NETWORK, "type": "Bus"}))

    # Assert
    assert (line_types["advanced"], line_types["listed_under"]) == (True, "lines")
    assert (buses["advanced"], buses["listed_under"]) == (False, None)


def test_an_edit_without_the_version_it_read_is_refused(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = call_tool(
        "update_components",
        {
            **_NETWORK,
            "components": [{"type": "Generator", "name": "wind", "attributes": {"p_nom": 1.0}}],
        },
    )

    # Assert
    assert result.is_error
    assert "expected_version_id: Field required" in _text(result)
    assert _version_numbers(held_network) == [1]


def test_update_components_refuses_clearing_an_attribute_that_holds_a_series(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _write_series(call_tool, "Load", "p_set", "demand", [1.0, 2.0, 3.0])

    # Act
    result = _edit(
        call_tool,
        "update_components",
        {**_NETWORK, "components": [{"type": "Load", "name": "demand", "clear": ["p_set"]}]},
    )

    # Assert
    assert result.is_error
    assert "hold a series" in _text(result)
    assert _version_numbers(held_network) == [1, 2]


def test_a_cascade_batch_passes_over_a_component_an_earlier_entry_removed(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    removed = _content(
        _edit(
            call_tool,
            "remove_components",
            {
                **_NETWORK,
                "components": [
                    {"type": "Bus", "name": "madrid"},
                    {"type": "Load", "name": "demand"},
                ],
                "cascade": True,
            },
        )
    )

    # Assert
    assert sorted((gone["type"], gone["name"]) for gone in removed["removed"]) == [
        ("buses", "madrid"),
        ("generators", "solar"),
        ("loads", "demand"),
    ]
    assert _version_numbers(held_network) == [1, 2]


def test_remove_components_removes_a_component_stored_under_another_casing_of_its_type(
    call_tool: CallTool,
) -> None:
    # Arrange
    _store_bus_typed_in_lower_case()

    # Act
    removed = _content(
        _edit(
            call_tool,
            "remove_components",
            {**_NETWORK, "components": [{"type": "Bus", "name": "madrid"}]},
        )
    )

    # Assert
    assert [gone["name"] for gone in removed["removed"]] == ["madrid"]
    assert Project.get("iberia").get_network_record("zonal").component_counts == {}


def test_list_components_answers_only_the_components_whose_page_fits_the_byte_cap(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    arguments = {**_NETWORK, "type": "Generator"}
    whole = _content(call_tool("list_components", arguments))
    cap = tool_support.calculate_response_bytes(whole) - 1

    # Act
    capped = _content(call_tool("list_components", arguments, max_response_bytes=cap))

    # Assert
    assert [component["name"] for component in whole["components"]] == ["solar", "wind"]
    assert [component["name"] for component in capped["components"]] == ["solar"]
    assert (capped["next_offset"], capped["total"]) == (1, 2)


def test_summarise_series_answers_only_the_series_whose_page_fits_the_byte_cap(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _write_series(call_tool, "Generator", "p_max_pu", "solar", [0.1, 0.5, 0.9])
    _write_series(call_tool, "Load", "p_set", "demand", [1.0, 2.0, 3.0])
    whole = _content(call_tool("summarise_series", _NETWORK))
    cap = tool_support.calculate_response_bytes(whole) - 1

    # Act
    capped = _content(call_tool("summarise_series", _NETWORK, max_response_bytes=cap))

    # Assert
    assert len(whole["series"]) == 2
    assert capped["series"] == whole["series"][:1]
    assert (capped["next_offset"], capped["total"]) == (1, 2)


def _store_bus_typed_in_lower_case() -> None:
    Project.create("iberia")
    stored = NetworkModel(
        name="zonal", project_name="iberia", framework_name=tz_ps_pypsa.FRAMEWORK_NAME
    )
    # set_components, because adding one refuses a type not in its declared spelling,
    # which an imported or older document can still hold.
    stored.set_components([ComponentModel(component_type="bus", name="madrid")])
    get_warehouse().networks.add(stored, "create network")


def test_update_components_updates_a_component_stored_under_another_casing_of_its_type(
    call_tool: CallTool,
) -> None:
    # Arrange
    _store_bus_typed_in_lower_case()

    # Act
    updated = _edit(
        call_tool,
        "update_components",
        {
            **_NETWORK,
            "components": [{"type": "Bus", "name": "madrid", "attributes": {"v_nom": 400.0}}],
        },
    )

    # Assert
    listed = _content(call_tool("list_components", {**_NETWORK, "type": "Bus"}))
    assert _content(updated)["created"] is True
    assert [bus["v_nom"] for bus in listed["components"]] == [400.0]


def test_remove_components_warns_of_an_advisory_reference_it_leaves_naming_nothing(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _content(
        _edit(
            call_tool,
            "add_components",
            {**_NETWORK, "components": [{"type": "Carrier", "name": "sun"}]},
        )
    )
    _content(
        _edit(
            call_tool,
            "update_components",
            {
                **_NETWORK,
                "components": [
                    {"type": "Generator", "name": "solar", "attributes": {"carrier": "sun"}}
                ],
            },
        )
    )

    # Act
    removed = _content(
        _edit(
            call_tool,
            "remove_components",
            {**_NETWORK, "components": [{"type": "Carrier", "name": "sun"}]},
        )
    )

    # Assert
    assert len(removed["warnings"]) == 1
    assert "solar" in removed["warnings"][0]


def test_remove_components_refuses_a_component_named_twice_without_cascade(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = _edit(
        call_tool,
        "remove_components",
        {
            **_NETWORK,
            "components": [
                {"type": "Load", "name": "demand"},
                {"type": "Load", "name": "demand"},
            ],
        },
    )

    # Assert
    assert result.is_error
    assert _version_numbers(held_network) == [1]


def test_copy_component_values_copies_a_constant_the_source_holds_as_a_parameter(
    call_tool: CallTool,
) -> None:
    # Arrange
    built = Network(name="zonal", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = ["t1", "t2", "t3"]
    built.add_component("Bus", "madrid")
    built.add_component("Generator", "solar", bus="madrid", marginal_cost=3.0)
    built.add_component("Generator", "wind", bus="madrid", marginal_cost=9.0)
    solar = built.model.find_component(ComponentKey(name="solar", component_type="Generator"))
    assert solar is not None
    solar.set_parameter(
        Parameter(attribute="marginal_cost", value_kind=ValueKind.CONSTANT, values=(5.0,)),
        check_capability=False,
    )
    owner = Project.create("iberia")
    owner.save_network(built, title="create network")

    # Act
    _content(
        _edit(
            call_tool,
            "copy_component_values",
            {
                **_NETWORK,
                "source": {"type": "Generator", "name": "solar"},
                "targets": [{"type": "Generator", "name": "wind"}],
                "attributes": ["marginal_cost"],
            },
        )
    )

    # Assert
    assert _held_generator(owner, "wind").marginal_cost == 5.0


def test_copy_component_values_refuses_an_attribute_the_target_type_does_not_declare(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = _edit(
        call_tool,
        "copy_component_values",
        {
            **_NETWORK,
            "source": {"type": "Generator", "name": "solar"},
            "targets": [{"type": "Generator", "name": "wind"}],
            "attributes": ["p_max_pux"],
        },
    )

    # Assert
    assert result.is_error
    assert "p_max_pux" in _text(result)
    assert _version_numbers(held_network) == [1]


def _save_three_edits(call_tool: CallTool) -> dict[str, Any]:
    """Three more versions of the held network, and the arguments that compare its first
    version with its last: two buses added, a generator removed, a generator changed and
    a series added."""
    first = Project.get("iberia").get_network_record("zonal").version.version_id
    _content(
        _edit(
            call_tool,
            "add_components",
            {
                **_NETWORK,
                "components": [{"type": "Bus", "name": "porto"}, {"type": "Bus", "name": "faro"}],
            },
        )
    )
    _content(
        _edit(
            call_tool,
            "remove_components",
            {**_NETWORK, "components": [{"type": "Generator", "name": "wind"}]},
        )
    )
    _content(
        _edit(
            call_tool,
            "update_components",
            {
                **_NETWORK,
                "components": [
                    {"type": "Generator", "name": "solar", "attributes": {"p_nom": 120.0}}
                ],
            },
        )
    )
    _write_series(call_tool, "Load", "p_set", "demand", [1.0, 2.0, 3.0])
    last = Project.get("iberia").get_network_record("zonal").version.version_id
    return {**_NETWORK, "from_version_id": str(first), "to_version_id": str(last)}


_BUSES_ADDED = [
    {"group": "buses", "change": "added", "name": "faro"},
    {"group": "buses", "change": "added", "name": "porto"},
]
_GENERATOR_REMOVED = {"group": "generators", "change": "removed", "name": "wind"}
_GENERATOR_CHANGED = {
    "group": "generators",
    "change": "changed",
    "name": "solar",
    "fields": [{"field": "p_nom", "from_value": 100.0, "to_value": 120.0}],
}
_SERIES_ADDED = {
    "group": "series",
    "change": "added",
    "type": "loads",
    "attribute": "p_set",
    "component": "demand",
}


def test_list_versions_answers_the_newest_version_first(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _save_three_edits(call_tool)

    # Act
    listed = _content(call_tool("list_versions", _NETWORK))

    # Assert
    assert (listed["project"], listed["name"]) == ("iberia", "zonal")
    assert [version["version_number"] for version in listed["versions"]] == [5, 4, 3, 2, 1]
    assert (listed["total"], listed["offset"], listed["next_offset"]) == (5, 0, None)


def test_list_versions_answers_the_page_that_limit_and_offset_name(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _save_three_edits(call_tool)

    # Act
    listed = _content(call_tool("list_versions", {**_NETWORK, "limit": 2, "offset": 1}))

    # Assert
    assert [version["version_number"] for version in listed["versions"]] == [4, 3]
    assert (listed["total"], listed["offset"], listed["next_offset"]) == (5, 1, 3)


def test_list_versions_answers_only_the_versions_whose_page_fits_the_byte_cap(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    _save_three_edits(call_tool)
    whole = _content(call_tool("list_versions", _NETWORK))
    cap = tool_support.calculate_response_bytes(whole) - 1

    # Act
    capped = _content(call_tool("list_versions", _NETWORK, max_response_bytes=cap))

    # Assert
    assert capped["versions"] == whole["versions"][:4]
    assert (capped["next_offset"], capped["total"]) == (4, 5)


def test_compare_versions_answers_each_change_as_a_row_and_counts_them_by_group(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    arguments = _save_three_edits(call_tool)

    # Act
    difference = _content(call_tool("compare_versions", arguments))

    # Assert
    assert difference["changes"] == [
        *_BUSES_ADDED,
        _GENERATOR_REMOVED,
        _GENERATOR_CHANGED,
        _SERIES_ADDED,
    ]
    assert difference["counts"] == {
        "buses": {"added": 2},
        "generators": {"removed": 1, "changed": 1},
        "series": {"added": 1},
    }
    assert (difference["total"], difference["offset"], difference["next_offset"]) == (5, 0, None)


def test_compare_versions_lists_a_constraint_by_name_in_its_own_group(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    first = held_network.get_network_record("zonal").version.version_id
    constraint = {"name": "solar_cap", "expression": "sum(Generator.p_nom) <= 500"}
    saved = _content(_edit(call_tool, "update_constraints", {**_NETWORK, "set": [constraint]}))

    # Act
    difference = _content(
        call_tool(
            "compare_versions",
            {**_NETWORK, "from_version_id": str(first), "to_version_id": saved["version_id"]},
        )
    )

    # Assert
    assert difference["changes"] == [
        {"group": "custom_constraints", "change": "added", "name": "solar_cap"}
    ]
    assert difference["counts"] == {"custom_constraints": {"added": 1}}


def test_compare_versions_keeps_the_changes_of_the_group_it_is_given(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    arguments = _save_three_edits(call_tool)

    # Act
    difference = _content(call_tool("compare_versions", {**arguments, "group": "Generator"}))

    # Assert
    assert difference["changes"] == [_GENERATOR_REMOVED, _GENERATOR_CHANGED]
    assert difference["total"] == 2
    assert set(difference["counts"]) == {"buses", "generators", "series"}


def test_compare_versions_refuses_an_unknown_group_and_names_the_groups_it_takes(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    arguments = _save_three_edits(call_tool)

    # Act
    result = call_tool("compare_versions", {**arguments, "group": "constraints"})

    # Assert
    assert result.is_error
    assert _text(result).endswith(
        "'constraints' is not a group of changes; send a component type, or one of "
        "'series', 'custom_constraints', 'derived_values', 'snapshot_weightings'"
    )


def test_compare_versions_answers_the_page_that_limit_and_offset_name(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    arguments = _save_three_edits(call_tool)

    # Act
    difference = _content(call_tool("compare_versions", {**arguments, "limit": 2, "offset": 1}))

    # Assert
    assert difference["changes"] == [_BUSES_ADDED[1], _GENERATOR_REMOVED]
    assert (difference["total"], difference["offset"], difference["next_offset"]) == (5, 1, 3)


def test_compare_versions_answers_only_the_changes_whose_page_fits_the_byte_cap(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    arguments = _save_three_edits(call_tool)
    whole = _content(call_tool("compare_versions", arguments))
    cap = tool_support.calculate_response_bytes(whole) - 1

    # Act
    capped = _content(call_tool("compare_versions", arguments, max_response_bytes=cap))

    # Assert
    assert capped["changes"] == [*_BUSES_ADDED, _GENERATOR_REMOVED, _GENERATOR_CHANGED]
    assert (capped["next_offset"], capped["total"]) == (4, 5)
    assert capped["counts"] == whole["counts"]


def _write_p_max_pu(call_tool: CallTool, values: dict[str, list[float]]) -> str:
    series = [
        {"type": "Generator", "attribute": "p_max_pu", "component": name, "values": held}
        for name, held in values.items()
    ]
    saved = _content(_edit(call_tool, "write_series", {**_NETWORK, "series": series}))
    return str(saved["version_id"])


def test_compare_versions_names_a_series_whose_values_alone_changed_when_asked(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    first = _write_p_max_pu(call_tool, {"solar": [0.1, 0.2, 0.3], "wind": [0.5, 0.5, 0.5]})
    second = _write_p_max_pu(call_tool, {"solar": [0.1, 0.5, 0.6]})
    versions = {**_NETWORK, "from_version_id": first, "to_version_id": second}

    # Act
    unasked = _content(call_tool("compare_versions", versions))
    asked = _content(
        call_tool(
            "compare_versions",
            {**versions, "series_values": {"type": "Generator", "attribute": "p_max_pu"}},
        )
    )

    # Assert
    assert unasked["changes"] == []
    (change,) = asked["changes"]
    difference = change.pop("difference")
    assert change == {
        "group": "series",
        "change": "changed_values",
        "type": "generators",
        "attribute": "p_max_pu",
        "component": "solar",
    }
    assert difference == {
        "changed_count": 2,
        "first_changed_timestep": "t2",
        "last_changed_timestep": "t3",
        "max_absolute_difference": pytest.approx(0.3),
        "mean_difference": pytest.approx(0.2),
    }
    assert asked["counts"] == {"series": {"changed_values": 1}}


def test_compare_versions_distinguishes_equal_values_from_an_unmatched_selection(
    call_tool: CallTool, held_network: Project
) -> None:
    version = _write_p_max_pu(call_tool, {"solar": [0.1, 0.2, 0.3]})
    versions = {**_NETWORK, "from_version_id": version, "to_version_id": version}
    for attribute in ("p_max_pu", "p_min_pu"):
        result = _content(
            call_tool(
                "compare_versions",
                {
                    **versions,
                    "series_values": {"type": "Generator", "attribute": attribute},
                },
            )
        )
        assert result["changes"] == []
        assert ("series_values_note" in result) == (attribute == "p_min_pu")


def test_compare_versions_compares_the_values_of_only_the_components_named(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    first = _write_p_max_pu(call_tool, {"solar": [0.1, 0.2, 0.3], "wind": [0.5, 0.5, 0.5]})
    second = _write_p_max_pu(call_tool, {"solar": [0.1, 0.5, 0.6], "wind": [0.5, 0.5, 0.9]})
    compared = {"type": "generators", "attribute": "p_max_pu", "components": ["wind"]}

    # Act
    difference = _content(
        call_tool(
            "compare_versions",
            {
                **_NETWORK,
                "from_version_id": first,
                "to_version_id": second,
                "series_values": compared,
            },
        )
    )

    # Assert
    assert [change["component"] for change in difference["changes"]] == ["wind"]


def test_compare_versions_refuses_an_unknown_series_attribute(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    first = _write_p_max_pu(call_tool, {"solar": [0.1, 0.2, 0.3]})
    second = _write_p_max_pu(call_tool, {"solar": [0.1, 0.5, 0.6]})

    # Act
    result = call_tool(
        "compare_versions",
        {
            **_NETWORK,
            "from_version_id": first,
            "to_version_id": second,
            "series_values": {"type": "Generator", "attribute": "pmax_pu"},
        },
    )

    # Assert
    assert result.is_error
    assert "Generator declares no attribute 'pmax_pu'" in _text(result)


def test_compare_versions_refuses_to_compare_values_over_two_time_axes(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    first = _write_p_max_pu(call_tool, {"solar": [0.1, 0.2, 0.3]})
    sliced = _content(_edit(call_tool, "slice_timesteps", {**_NETWORK, "keep": ["t1", "t3"]}))

    # Act
    result = call_tool(
        "compare_versions",
        {
            **_NETWORK,
            "from_version_id": first,
            "to_version_id": sliced["version_id"],
            "series_values": {"type": "Generator", "attribute": "p_max_pu"},
        },
    )

    # Assert
    assert result.is_error
    assert "hold different timesteps" in _text(result)


def test_compare_versions_lists_a_derived_value_by_name_in_its_own_group(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    first = held_network.get_network_record("zonal").version.version_id
    added = held_network.update_derived_values(
        "zonal",
        [DerivedValue(name="capacity", expression="sum(Generator.p_nom)", unit="MW")],
        title="add a derived value",
    )
    changed = held_network.update_derived_values(
        "zonal",
        [DerivedValue(name="capacity", expression="sum(Generator.p_nom)", unit="GW")],
        title="change a derived value",
    )

    # Act
    created = _content(
        call_tool(
            "compare_versions",
            {**_NETWORK, "from_version_id": str(first), "to_version_id": str(added.version_id)},
        )
    )
    edited = _content(
        call_tool(
            "compare_versions",
            {
                **_NETWORK,
                "from_version_id": str(added.version_id),
                "to_version_id": str(changed.version_id),
                "group": "derived_values",
            },
        )
    )

    # Assert
    assert created["changes"] == [
        {"group": "derived_values", "change": "added", "name": "capacity"}
    ]
    assert edited["changes"] == [
        {
            "group": "derived_values",
            "change": "changed",
            "name": "capacity",
            "fields": [{"field": "unit", "from_value": "MW", "to_value": "GW"}],
        }
    ]


def test_compare_versions_lists_a_changed_weighting_with_the_count_of_each_value(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    first = held_network.get_network_record("zonal").version.version_id
    weighted = held_network.update_snapshot_weightings(
        "zonal", {"objective": [1.0, 24.0, 24.0]}, title="weigh the snapshots"
    )

    # Act
    difference = _content(
        call_tool(
            "compare_versions",
            {
                **_NETWORK,
                "from_version_id": str(first),
                "to_version_id": str(weighted.version_id),
            },
        )
    )

    # Assert
    assert difference["changes"] == [
        {
            "group": "snapshot_weightings",
            "change": "changed",
            "name": "objective",
            "fields": [
                {
                    "field": "values",
                    "from_value": {"counts": [{"value": 1.0, "count": 3}], "other_count": 0},
                    "to_value": {
                        "counts": [{"value": 24.0, "count": 2}, {"value": 1.0, "count": 1}],
                        "other_count": 0,
                    },
                }
            ],
        }
    ]
    assert difference["counts"] == {"snapshot_weightings": {"changed": 1}}


def test_write_series_refuses_an_attribute_its_type_does_not_declare_and_still_removes_one(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    held_network.write_series(
        "zonal", {"generators": {"p_typo": {"solar": [1.0, 2.0, 3.0]}}}, title="a stray series"
    )
    kept = _version_numbers(held_network)

    # Act
    refused, removed = (
        _edit(
            call_tool,
            "write_series",
            {
                **_NETWORK,
                "series": [
                    {
                        "type": "Generator",
                        "attribute": attribute,
                        "component": "solar",
                        "values": values,
                    }
                ],
            },
        )
        for attribute, values in (("p_mx_pu", [0.1, 0.5, 0.9]), ("p_typo", None))
    )

    # Assert
    assert refused.is_error
    assert "Generator declares no attribute 'p_mx_pu'" in _text(refused)
    assert not removed.is_error, _text(removed)
    assert _version_numbers(held_network) == [*kept, kept[-1] + 1]
    assert not held_network.get_series_index("zonal").series
