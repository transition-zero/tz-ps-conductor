from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
import tz_ps_pypsa
from mcp.types import CallToolResult, TextContent

from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import get_runner

CallTool = Callable[..., CallToolResult]
_NETWORK = {"project": "iberia", "network": "zonal"}
_P_MAX_PU = {"type": "Generator", "attribute": "p_max_pu", "component": "solar"}


def _text(result: CallToolResult) -> str:
    return " ".join(block.text for block in result.content if isinstance(block, TextContent))


def _content(result: CallToolResult) -> Any:
    assert not result.is_error, _text(result)
    return result.structured_content


def _edit(call_tool: CallTool, name: str, arguments: dict[str, Any]) -> CallToolResult:
    current = Project.get(arguments["project"]).get_network_record(arguments["network"])
    return call_tool(name, {"expected_version_id": str(current.version.version_id), **arguments})


@pytest.fixture
def held_network() -> Project:
    built = Network(name="zonal", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = ["t1", "t2", "t3"]
    built.add_component("Bus", "madrid")
    built.add_component("Load", "demand", bus="madrid", p_set=10.0)
    built.add_component("Generator", "solar", bus="madrid", p_nom=100.0)
    built.add_component("StorageUnit", "battery", bus="madrid")
    owner = Project.create("iberia")
    owner.save_network(built, title="create network")
    return owner


def _version_id(owner: Project) -> str:
    return str(owner.get_network_record("zonal").version.version_id)


def test_create_project_refuses_an_empty_name_and_writes_nothing(call_tool: CallTool) -> None:
    # Act
    result = call_tool("create_project", {"name": ""})

    # Assert
    assert result.is_error
    assert _text(result) == "Error executing tool create_project: name must be non-empty"
    assert _content(call_tool("list_projects", {}))["total"] == 0


def test_create_project_refuses_a_name_of_spaces_with_the_same_text(call_tool: CallTool) -> None:
    # Act
    result = call_tool("create_project", {"name": "   "})

    # Assert
    assert result.is_error
    assert _text(result) == "Error executing tool create_project: name must be non-empty"


def test_create_project_accepts_a_name_of_300_characters(call_tool: CallTool) -> None:
    # Act
    created = _content(call_tool("create_project", {"name": "x" * 300}))

    # Assert
    assert created["name"] == "x" * 300
    assert _content(call_tool("list_projects", {}))["projects"][0]["name"] == "x" * 300


def test_create_network_names_the_timestep_label_that_repeats(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = call_tool(
        "create_network",
        {
            "project": "iberia",
            "name": "repeated",
            "framework": tz_ps_pypsa.FRAMEWORK_NAME,
            "timesteps": ["2030-01-01", "2030-01-02", "2030-01-01"],
        },
    )

    # Assert
    assert result.is_error
    assert "'2030-01-01' is named more than once" in _text(result)
    assert not held_network.has_network("repeated")


def test_update_constraints_names_the_constraint_that_repeats(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = _edit(
        call_tool,
        "update_constraints",
        {
            **_NETWORK,
            "set": [
                {"name": "cap", "expression": "sum(Generator.p_nom) <= 5"},
                {"name": "cap", "expression": "sum(Generator.p_nom) <= 6"},
            ],
        },
    )

    # Assert
    assert result.is_error
    assert "constraint 'cap' is named more than once" in _text(result)
    assert len(held_network.list_versions("zonal")) == 1


@pytest.mark.parametrize(
    ("series", "cause"),
    [
        (
            {**_P_MAX_PU, "values": [0.1, 0.2]},
            "Generator.solar.p_max_pu: the series holds 2 value(s) and this network has "
            "3 timestep(s)",
        ),
        (
            {**_P_MAX_PU, "component": "ghost", "values": [0.1, 0.2, 0.3]},
            "Generator.ghost.p_max_pu: Generator 'ghost' is not a component of this network",
        ),
        (
            {**_P_MAX_PU, "attribute": "p_nom", "values": [1.0, 2.0, 3.0]},
            "Generator.solar.p_nom: a Generator takes no series for 'p_nom' outside a solve",
        ),
    ],
    ids=["wrong-number-of-values", "component-not-held", "attribute-that-holds-no-series"],
)
def test_write_series_names_the_cause_of_each_series_it_refuses(
    call_tool: CallTool, held_network: Project, series: dict[str, Any], cause: str
) -> None:
    # Act
    result = _edit(call_tool, "write_series", {**_NETWORK, "series": [series]})

    # Assert
    assert result.is_error
    assert cause in _text(result)
    assert len(held_network.list_versions("zonal")) == 1


def test_write_series_names_the_first_causes_and_counts_the_rest(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    series = [
        {**_P_MAX_PU, "component": f"ghost-{number:02}", "values": [0.1, 0.2, 0.3]}
        for number in range(12)
    ]

    # Act
    result = _edit(call_tool, "write_series", {**_NETWORK, "series": series})

    # Assert
    text = _text(result)
    assert "12 series cannot be written" in text
    assert "'ghost-09' is not a component" in text
    assert "ghost-10" not in text
    assert "and 2 more" in text


@pytest.mark.parametrize("method", ["optimize", "pf"])
def test_solve_network_lists_the_options_of_the_method_beside_a_name_it_refuses(
    call_tool: CallTool, held_network: Project, method: str
) -> None:
    # Arrange
    offered = get_runner().build_method_options(tz_ps_pypsa.FRAMEWORK_NAME, method)
    names = [option.name for option in offered.options]

    # Act
    result = call_tool(
        "solve_network",
        {
            **_NETWORK,
            "version_id": _version_id(held_network),
            "method": method,
            "params": {"solver_name": "highs"},
        },
    )

    # Assert
    assert names
    assert result.is_error
    text = _text(result)
    assert "solver_name is not a solve option" in text
    assert f"the options are: {', '.join(names)}" in text


def test_remove_components_says_a_component_is_named_twice(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = _edit(
        call_tool,
        "remove_components",
        {
            **_NETWORK,
            "components": [
                {"type": "StorageUnit", "name": "battery"},
                {"type": "StorageUnit", "name": "battery"},
            ],
        },
    )

    # Assert
    assert result.is_error
    assert "StorageUnit 'battery' is named more than once" in _text(result)
    assert "holds no" not in _text(result)
    assert "cascade" not in _text(result)
    assert len(held_network.list_versions("zonal")) == 1


@pytest.mark.parametrize(
    ("name", "arguments", "text"),
    [
        ("create_project", {}, "Error executing tool create_project: name: Field required"),
        (
            "list_components",
            {**_NETWORK, "type": "Bus", "limit": 201},
            "Error executing tool list_components: limit: Input should be less than or equal "
            "to 200",
        ),
        (
            "create_network",
            {"project": "iberia", "framework": tz_ps_pypsa.FRAMEWORK_NAME, "csv": {"path": "a"}},
            "Error executing tool create_network: name: Field required; csv.column: Field required",
        ),
    ],
    ids=["an-argument-left-out", "a-number-over-its-limit", "two-arguments"],
)
def test_a_call_its_schema_refuses_answers_each_argument_and_what_it_takes(
    call_tool: CallTool, name: str, arguments: dict[str, Any], text: str
) -> None:
    # Act
    result = call_tool(name, arguments)

    # Assert
    assert result.is_error
    assert _text(result) == text


def test_solve_network_names_a_method_that_cannot_run_as_plain_text(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = call_tool(
        "solve_network",
        {**_NETWORK, "version_id": _version_id(held_network), "method": "fix_optimal_dispatch"},
    )

    # Assert
    assert result.is_error
    assert "method 'fix_optimal_dispatch' cannot run on this version" in _text(result)


def test_a_validator_sentence_that_names_no_argument_keeps_the_argument_in_front(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = _edit(
        call_tool,
        "update_constraints",
        {
            **_NETWORK,
            "set": [
                {"name": "cap", "expression": "sum(Generator.p_nom) <= 5", "description": "a\x00b"}
            ],
        },
    )

    # Assert
    assert result.is_error
    assert "description: 'a\\x00b' holds the NUL character" in _text(result)
