from __future__ import annotations

import json
import math
from collections.abc import Callable
from typing import Any

import pytest
import tz_ps_pypsa
from mcp.types import CallToolResult, TextContent, Tool
from tz_ps_http.mcp import result_tools, tool_support
from tz_ps_http.mcp.config import DEFAULT_MAX_RESPONSE_BYTES
from tz_ps_http.mcp.errors import ResponseTooLargeError
from tz_ps_http.mcp.tool_support import ResponseCap
from tz_ps_models import CustomConstraint, RunValueGroup, RunValueKind, RunValueTable
from tz_ps_runner.fold import build_run_result
from tz_ps_testing.three_node import THREE_NODE_TIMESTEPS, build_three_node_components

from tz_ps_conductor import Network, Project

CallTool = Callable[..., CallToolResult]
_NETWORK = {"project": "aus", "network": "grid"}


def _text(result: CallToolResult) -> str:
    return " ".join(block.text for block in result.content if isinstance(block, TextContent))


def _content(result: CallToolResult) -> Any:
    assert not result.is_error, _text(result)
    return result.structured_content


@pytest.fixture
def solved(call_tool: CallTool, call_until_ended: CallTool) -> str:
    """The version a solve of the three-node network wrote."""
    built = Network(name="grid", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = list(THREE_NODE_TIMESTEPS)
    for body in build_three_node_components():
        attributes = {
            key: value for key, value in body.items() if key not in ("component_type", "name")
        }
        built.add_component(body["component_type"], body["name"], **attributes)
    built.snapshot_weightings = {"objective": [1.0, 2.0, 3.0]}
    built.constraints = [
        CustomConstraint(name="gas_cap", expression="sum(Generator.p_nom) <= 1000"),
        CustomConstraint(name="each_p", expression="Generator.p <= 60"),
    ]
    owner = Project.create("aus")
    saved = owner.save_network(built, title="create network")
    started = _content(
        call_tool("solve_network", {**_NETWORK, "version_id": str(saved.version_id)})
    )
    ended = _content(call_until_ended("get_run", {"run_id": started["run_id"]}))
    assert ended["status"] == "succeeded", ended
    return str(ended["output_version_id"])


def _group(summary: dict[str, Any], name: str) -> dict[str, Any]:
    return next(group for group in summary["groups"] if group["group"] == name)


def _read_series(call_tool: CallTool, solved: str, **arguments: Any) -> Any:
    return _content(
        call_tool(
            "read_output_series",
            {
                **_NETWORK,
                "version_id": solved,
                "component_type": "Generator",
                "attribute": "p",
                "component_names": ["vic_gas", "sa_solar"],
                **arguments,
            },
        )
    )


def _read_cells(call_tool: CallTool, solved: str, **arguments: Any) -> CallToolResult:
    return call_tool(
        "read_constraint_cells",
        {**_NETWORK, "version_id": solved, "name": "each_p", "fields": ["value"], **arguments},
    )


def test_the_summary_answers_the_objective_the_constraints_and_each_group_s_total(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    summary = _content(call_tool("get_results_summary", _NETWORK))

    # Assert
    assert summary["version_id"] == solved
    assert summary["selection_reason"] == "current_version"
    assert isinstance(summary["objective"], float)
    assert [group["group"] for group in summary["groups"]][:2] == [
        "custom_constraints",
        "global_constraints",
    ]
    by_name = {row["name"]: row for row in _group(summary, "custom_constraints")["rows"]}
    assert by_name["gas_cap"]["is_binding"] is False
    assert by_name["gas_cap"]["slack"] == pytest.approx(1000 - by_name["gas_cap"]["value"])
    assert by_name["each_p"]["row_count"] == 4
    assert by_name["each_p"]["binding_count"] == 4
    assert by_name["each_p"]["top_rows"][0] == {
        "component_type": "Generator",
        "component": "sa_solar",
        "location": "SA",
        "binding_count": 2,
    }
    generators = _group(summary, "generators")
    assert generators["total"] == 4
    assert all("p_nom_opt" in row["outputs"] for row in generators["rows"])
    assert generators["rows"][0]["series_lengths"]["p"] == 3


def test_a_bus_whose_name_differs_from_another_only_in_letter_case_keeps_its_outputs(
    call_tool: CallTool, solve_network: Callable[..., str], letter_case_network: Network
) -> None:
    # Arrange
    solved = solve_network(letter_case_network)

    # Act
    buses = _group(
        _content(call_tool("get_results_summary", {**_NETWORK, "group": "buses"})), "buses"
    )
    prices = _read_series(
        call_tool,
        solved,
        component_type="Bus",
        attribute="marginal_price",
        component_names=["bus A", "bus B", "bus a"],
    )

    # Assert
    lengths = {row["name"]: row["series_lengths"].get("marginal_price") for row in buses["rows"]}
    assert lengths == {"bus A": 3, "bus B": 3, "bus a": 3}
    assert prices["missing_components"] == []
    assert prices["values"] == {
        "bus A": [10.0, 10.0, 10.0],
        "bus B": [30.0, 30.0, 30.0],
        "bus a": [50.0, 50.0, 50.0],
    }


def test_one_group_pages_from_its_offset_until_next_offset_is_null(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    first = _group(
        _content(call_tool("get_results_summary", {**_NETWORK, "group": "generators", "limit": 3})),
        "generators",
    )
    second = _group(
        _content(
            call_tool(
                "get_results_summary",
                {**_NETWORK, "group": "Generator", "limit": 3, "offset": first["next_offset"]},
            )
        ),
        "generators",
    )

    # Assert
    assert first["next_offset"] == 3
    assert second["next_offset"] is None
    assert [row["name"] for row in first["rows"] + second["rows"]] == [
        "sa_gas",
        "sa_solar",
        "vic_gas",
        "vic_wind",
    ]


def test_a_group_the_response_has_no_room_for_answers_its_total_and_no_rows(
    call_tool: CallTool, solved: str
) -> None:
    # Arrange
    whole = _content(call_tool("get_results_summary", _NETWORK))
    cap = tool_support.calculate_response_bytes(whole) - 1

    # Act
    summary = _content(call_tool("get_results_summary", _NETWORK, max_response_bytes=cap))

    # Assert
    emptied = [group for group in summary["groups"] if group["total"] and not group["rows"]]
    assert emptied
    assert all(group["next_offset"] == 0 for group in emptied)
    assert [group["total"] for group in summary["groups"]] == [
        group["total"] for group in whole["groups"]
    ]
    assert _group(summary, "custom_constraints")["rows"]
    assert tool_support.calculate_response_bytes(summary) <= cap


def test_an_edit_after_the_solve_leaves_the_summary_on_the_solved_version(
    call_tool: CallTool, solved: str
) -> None:
    # Arrange
    held = Project.get("aus").get_network_without_series_values("grid")
    held.update_component("Generator", "sa_gas", set={"p_nom": 150.0})
    edited = str(held.save(title="edit after the solve").version_id)

    # Act
    summary = _content(call_tool("get_results_summary", _NETWORK))
    refused = call_tool("get_results_summary", {**_NETWORK, "version_id": edited})

    # Assert
    assert summary["version_id"] == solved
    assert summary["current_version_id"] == edited
    assert summary["selection_reason"] == "latest_successful_results"
    assert refused.is_error
    assert "no results" in _text(refused)


def test_two_windows_of_an_output_series_hold_each_cell_once(
    call_tool: CallTool, solved: str
) -> None:
    # Arrange
    whole = _read_series(call_tool, solved)

    # Act
    first = _read_series(call_tool, solved, limit=2)
    second = _read_series(call_tool, solved, limit=2, offset=first["next_offset"])

    # Assert
    assert whole["timesteps"] == ["t0", "t1", "t2"]
    assert first["next_offset"] == 2
    assert second["next_offset"] is None
    assert first["timesteps"] + second["timesteps"] == whole["timesteps"]
    for name in ("vic_gas", "sa_solar"):
        assert first["values"][name] + second["values"][name] == whole["values"][name]


def test_the_largest_page_of_an_exact_read_reaches_the_client_within_the_byte_cap(
    call_tool: CallTool, save_solved_network: Callable[..., str]
) -> None:
    # Arrange
    timesteps = tuple(f"2030-01-01T{index:05d}" for index in range(150))
    names = [f"generator-{index:02d}" for index in range(result_tools.MAX_NAMED_ROWS)]
    full_precision = [-(1 + index * 1e-9) / 3e8 for index in range(len(timesteps))]
    solved = save_solved_network(timesteps=timesteps, p={name: full_precision for name in names})

    # Act
    result = call_tool(
        "read_output_series",
        {
            **_NETWORK,
            "version_id": solved,
            "component_type": "Generator",
            "attribute": "p",
            "component_names": names,
            "limit": len(timesteps),
        },
    )

    # Assert
    page = _content(result)
    [block] = result.content
    assert isinstance(block, TextContent)
    assert json.loads(block.text) == page
    assert len(block.text.encode()) == tool_support.calculate_response_bytes(page)
    assert len(block.text.encode()) <= DEFAULT_MAX_RESPONSE_BYTES
    assert page["next_offset"] == len(page["timesteps"]) < len(timesteps)
    assert page["values"][names[-1]] == full_precision[: len(page["timesteps"])]


def test_a_window_answers_its_own_weights_and_names_the_ones_left_at_the_default(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    window = _read_series(call_tool, solved, offset=1, limit=2)

    # Assert
    assert window["weights"] == {"objective": [2.0, 3.0], "generators": 1.0, "stores": 1.0}
    assert window["default_weights"] == ["generators", "stores"]


def test_a_component_with_no_such_series_is_named_as_missing(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    read = _read_series(call_tool, solved, component_names=["sa_solar", "nobody"])

    # Assert
    assert list(read["values"]) == ["sa_solar"]
    assert read["missing_components"] == ["nobody"]


def test_more_values_than_a_response_holds_are_refused_naming_the_limit_that_fits(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    result = call_tool(
        "read_output_series",
        {
            **_NETWORK,
            "version_id": solved,
            "component_type": "Generator",
            "attribute": "p",
            "component_names": [f"g{number}" for number in range(20)],
            "limit": 500,
        },
    )

    # Assert
    assert result.is_error
    assert "limit 150" in _text(result)


def test_a_smaller_response_cap_permits_fewer_values_in_one_read(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    result = call_tool(
        "read_output_series",
        {
            **_NETWORK,
            "version_id": solved,
            "component_type": "Generator",
            "attribute": "p",
            "component_names": ["vic_gas", "sa_solar"],
            "limit": 100,
        },
        max_response_bytes=2_000,
    )

    # Assert
    assert result.is_error
    assert "limit 50" in _text(result)


def test_each_constraint_cell_equals_the_cell_the_results_hold(
    call_tool: CallTool, solved: str
) -> None:
    # Arrange
    owner = Project.get("aus")
    results = build_run_result(
        owner.get_results("grid").model,
        lambda query: owner.read_run_values("grid", query),
    )
    held = next(constraint for constraint in results.constraints if constraint.name == "each_p")
    expected = {row.component: list(row.values) for row in held.value.rows}  # type: ignore[union-attr, arg-type]

    # Act
    cells = _content(_read_cells(call_tool, solved))

    # Assert
    assert cells["timesteps"] == ["t0", "t1", "t2"]
    assert {row["component"]: row["cells"]["value"] for row in cells["rows"]} == expected
    assert {row["location"] for row in cells["rows"]} == {"SA", "VIC"}


@pytest.mark.parametrize(
    ("location_key", "solar_location"), [("carrier", "solar"), (None, None)], ids=["other", "none"]
)
def test_a_constraint_row_s_location_is_read_by_the_framework_s_key(
    call_tool: CallTool,
    solved: str,
    monkeypatch: pytest.MonkeyPatch,
    location_key: str | None,
    solar_location: str | None,
) -> None:
    # Arrange
    monkeypatch.setattr(tz_ps_pypsa.PyPSAFramework, "location_key", location_key)

    # Act
    cells = _content(_read_cells(call_tool, solved))
    summary = _content(call_tool("get_results_summary", {**_NETWORK, "version_id": solved}))

    # Assert
    (row,) = [row for row in cells["rows"] if row["component"] == "sa_solar"]
    each_p = next(
        held for held in _group(summary, "custom_constraints")["rows"] if held["name"] == "each_p"
    )
    assert row["location"] == solar_location
    assert each_p["top_rows"][0]["location"] == solar_location


def test_only_binding_keeps_the_timesteps_at_which_a_row_read_binds(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    cells = _content(
        _read_cells(
            call_tool,
            solved,
            component_type="Generator",
            component_names=["sa_solar"],
            only_binding=True,
        )
    )

    # Assert
    assert cells["timestep_indexes"] == [1, 2]
    assert cells["timesteps"] == ["t1", "t2"]
    assert cells["total"] == 2
    assert [row["component"] for row in cells["rows"]] == ["sa_solar"]
    assert cells["rows"][0]["cells"]["value"] == [60.0, 60.0]


def test_a_constraint_with_one_row_is_refused_naming_the_summary(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    result = _read_cells(call_tool, solved, name="gas_cap")

    # Assert
    assert result.is_error
    assert "get_results_summary" in _text(result)


def test_a_constraint_of_more_rows_than_one_read_takes_is_refused_naming_how_to_narrow_it(
    call_tool: CallTool, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(result_tools, "MAX_NAMED_ROWS", 3)

    # Act
    result = _read_cells(call_tool, solved)

    # Assert
    assert result.is_error
    assert "holds 4 rows" in _text(result)
    assert "component_names" in _text(result)


def test_component_names_without_their_type_are_refused(call_tool: CallTool, solved: str) -> None:
    # Act
    result = _read_cells(call_tool, solved, component_names=["sa_solar"])

    # Assert
    assert result.is_error
    assert "component_type" in _text(result)


def test_a_constraint_read_of_a_version_with_no_results_is_refused(
    call_tool: CallTool, solved: str
) -> None:
    # Arrange
    unsolved = _content(call_tool("list_versions", _NETWORK))["versions"][-1]["version_id"]

    # Act
    result = _read_cells(call_tool, unsolved)

    # Assert
    assert result.is_error
    assert "no results" in _text(result)


def test_the_summary_answers_the_total_objective_and_the_constant_inside_it(
    call_tool: CallTool, save_solved_network: Callable[..., str]
) -> None:
    # Arrange
    save_solved_network(objective=65_532.28, objective_constant=200.0)

    # Act
    summary = _content(call_tool("get_results_summary", _NETWORK))

    # Assert
    assert summary["objective"] == pytest.approx(65_732.28)
    assert summary["objective_constant"] == pytest.approx(200.0)


def test_a_number_that_is_not_finite_comes_back_as_it_is_stored(
    call_tool: CallTool, save_solved_network: Callable[..., str]
) -> None:
    # Arrange
    save_solved_network(objective=math.inf, p_nom_opt=math.inf)

    # Act
    summary = _content(call_tool("get_results_summary", _NETWORK))

    # Assert
    assert summary["objective"] == "Infinity"
    assert _group(summary, "generators")["rows"] == [
        {"name": "wind", "outputs": {"p_nom_opt": "Infinity"}, "series_lengths": {}}
    ]


def test_a_page_over_the_byte_cap_comes_back_with_fewer_whole_rows() -> None:
    # Act
    result = ResponseCap(60_000).build_result_within_cap(
        lambda count: {"rows": ["x" * 1000] * count}, 100
    )

    # Assert
    page = _content(result)
    assert 1 <= len(page["rows"]) < 100
    assert len(page["rows"]) * 1000 <= 60_000


def test_one_row_over_the_byte_cap_is_refused() -> None:
    # Act
    with pytest.raises(ResponseTooLargeError):
        ResponseCap(60_000).build_result_within_cap(
            lambda count: {"rows": ["x" * 60_001] * count}, 5
        )


def test_one_group_s_page_and_the_fields_around_it_fit_the_byte_cap(
    call_tool: CallTool, solved: str
) -> None:
    # Arrange
    arguments = {**_NETWORK, "group": "generators", "limit": 4}
    whole = _content(call_tool("get_results_summary", arguments))
    cap = tool_support.calculate_response_bytes(whole) - 1

    # Act
    capped = _content(call_tool("get_results_summary", arguments, max_response_bytes=cap))

    # Assert
    rows = _group(capped, "generators")["rows"]
    assert 1 <= len(rows) < len(_group(whole, "generators")["rows"])
    assert tool_support.calculate_response_bytes(capped) <= cap
    assert _group(capped, "generators")["next_offset"] == len(rows)


def test_a_group_s_page_cut_to_the_byte_cap_reads_its_group_once(
    call_tool: CallTool, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    arguments = {**_NETWORK, "group": "generators", "limit": 4}
    whole = _content(call_tool("get_results_summary", arguments))
    cap = tool_support.calculate_response_bytes(whole) - 1
    read = result_tools._build_component_group
    reads: list[int] = []

    def count_the_read(*arguments: Any) -> Any:
        reads.append(arguments[-1])
        return read(*arguments)

    monkeypatch.setattr(result_tools, "_build_component_group", count_the_read)

    # Act
    capped = _content(call_tool("get_results_summary", arguments, max_response_bytes=cap))

    # Assert
    assert len(_group(capped, "generators")["rows"]) < 4
    assert reads == [4]


_SUMMARY: Any = {"project": "aus", "name": "grid", "groups": []}


def _build_group(name: str, offset: int, count: int) -> Any:
    return {"group": name, "total": 1, "offset": offset, "next_offset": None, "rows": ["x" * 300]}


def _summarise_first_pages(cap: int) -> Any:
    return _content(
        result_tools._build_summary_of_first_pages(
            _SUMMARY, _build_group, ["a", "b"], 20, ResponseCap(cap)
        )
    )


def test_a_summary_one_byte_over_the_cap_with_every_row_drops_the_rows_of_its_last_group() -> None:
    # Arrange
    whole = tool_support.calculate_response_bytes(
        {**_SUMMARY, "groups": [_build_group("a", 0, 20), _build_group("b", 0, 20)]}
    )

    # Act
    at_the_cap = _summarise_first_pages(whole)
    one_over = _summarise_first_pages(whole - 1)

    # Assert
    assert [bool(group["rows"]) for group in at_the_cap["groups"]] == [True, True]
    assert [bool(group["rows"]) for group in one_over["groups"]] == [True, False]
    assert one_over["groups"][1]["next_offset"] == 0
    assert tool_support.calculate_response_bytes(one_over) <= whole - 1


def test_a_first_group_that_leaves_no_room_for_the_totals_after_it_gives_up_its_rows() -> None:
    # Arrange
    rowless = {**_build_group("b", 0, 20), "rows": [], "next_offset": 0}
    one_short = (
        tool_support.calculate_response_bytes(
            {**_SUMMARY, "groups": [_build_group("a", 0, 20), rowless]}
        )
        - 1
    )

    # Act
    summary = _summarise_first_pages(one_short)

    # Assert
    assert [group["rows"] for group in summary["groups"]] == [[], []]
    assert [group["next_offset"] for group in summary["groups"]] == [0, 0]
    assert [group["total"] for group in summary["groups"]] == [1, 1]


def test_a_summary_too_large_with_no_rows_at_all_is_refused() -> None:
    # Act
    with pytest.raises(ResponseTooLargeError):
        _summarise_first_pages(tool_support.calculate_response_bytes(_SUMMARY))


def _table(*values: tuple[float, ...] | None) -> RunValueTable:
    return RunValueTable(
        framework_name="PyPSA",
        timesteps=("t0", "t1"),
        groups=tuple(
            RunValueGroup(name="each_p", group=("Generator", "wind", None), total=1.0, values=held)
            for held in values
        ),
    )


def test_a_cell_read_keeps_every_timestep_only_when_a_row_varies_over_time() -> None:
    # Arrange
    over_time, one_number = _table(None, (1.0, 0.0)), _table(None)

    # Act
    kept = [
        result_tools._list_kept_timesteps(binding, only_binding=False)
        for binding in (over_time, one_number)
    ]

    # Assert
    assert kept == [[0, 1], []]


def test_the_objective_holds_the_cost_of_capacity_that_exists_and_the_constant_stands_apart(
    call_tool: CallTool, solve_network: Callable[..., str], letter_case_network: Network
) -> None:
    # Arrange
    letter_case_network.update_component("Generator", "build B", set={"p_nom_min": 20.0})
    solve_network(letter_case_network)

    # Act
    summary = _content(call_tool("get_results_summary", _NETWORK))

    # Assert
    energy_cost = 60.0 * (10.0 + 30.0 + 50.0)
    assert summary["objective"] == pytest.approx(energy_cost + 20.0 * 10.0)
    assert summary["objective_constant"] == pytest.approx(20.0 * 10.0)


def test_the_summary_s_description_says_which_number_holds_the_constant(
    tools: dict[str, Tool],
) -> None:
    # Act
    description = " ".join((tools["get_results_summary"].description or "").split())

    # Assert
    assert "``objective`` already includes ``objective_constant``" in description
    assert "do not add the two" in description


def test_the_group_of_global_constraints_is_listed_one_time_with_each_constraint_s_result(
    call_tool: CallTool, solve_network: Callable[..., str], letter_case_network: Network
) -> None:
    # Arrange
    solve_network(letter_case_network)

    # Act
    summary = _content(call_tool("get_results_summary", _NETWORK))
    one_group = _content(
        call_tool("get_results_summary", {**_NETWORK, "group": "GlobalConstraint"})
    )
    refusal = call_tool("get_results_summary", {**_NETWORK, "group": "nothing"})

    # Assert
    names = [group["group"] for group in summary["groups"]]
    assert names.count("global_constraints") == 1
    (row,) = _group(summary, "global_constraints")["rows"]
    assert (row["name"], row["is_applied"], row["is_binding"]) == ("co2_cap", True, False)
    assert row["slack"] == pytest.approx(1000.0 - row["value"])
    assert [group["group"] for group in one_group["groups"]] == ["global_constraints"]
    assert _text(refusal).count("global_constraints") == 1


def test_an_attribute_that_is_no_output_of_the_type_is_refused_naming_the_outputs(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    result = call_tool(
        "read_output_series",
        {
            **_NETWORK,
            "version_id": solved,
            "component_type": "Generator",
            "attribute": "p_max_pu",
            "component_names": ["sa_solar"],
        },
    )

    # Assert
    assert result.is_error
    assert "'p_max_pu' is not an output of Generator" in _text(result)
    assert "p_nom_opt" in _text(result)


def test_a_constraint_the_version_does_not_hold_is_refused_naming_the_ones_it_holds(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    result = _read_cells(call_tool, solved, name="nobody")

    # Assert
    assert result.is_error
    assert "holds no constraint 'nobody'; it holds gas_cap, each_p" in _text(result)


def test_a_constraint_the_version_does_not_hold_is_refused_before_a_run_value_is_read(
    call_tool: CallTool, solved: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    def refuse_read(*_: object, **__: object) -> None:
        raise AssertionError("read the run values before the name was checked")

    monkeypatch.setattr(Project, "read_run_values", refuse_read)

    # Act
    cells = _read_cells(call_tool, solved, name="nobody")
    rows = call_tool("get_results_summary", {**_NETWORK, "constraint": "nobody"})

    # Assert
    assert "holds no constraint 'nobody'" in _text(cells)
    assert "holds no constraint 'nobody'" in _text(rows)


def test_a_global_constraint_s_cells_are_refused_naming_the_summary(
    call_tool: CallTool, solve_network: Callable[..., str], letter_case_network: Network
) -> None:
    # Arrange
    solved = solve_network(letter_case_network)

    # Act
    cells = _read_cells(call_tool, solved, name="co2_cap")
    rows = call_tool("get_results_summary", {**_NETWORK, "constraint": "co2_cap"})

    # Assert
    assert "constraint 'co2_cap' holds no row for each cell" in _text(cells)
    assert "constraint 'co2_cap' holds no row for each cell" in _text(rows)


def test_a_filter_that_matches_no_row_is_refused_naming_the_filter(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    result = _read_cells(call_tool, solved, component_type="Generator", component_names=["nobody"])

    # Assert
    assert result.is_error
    assert "constraint 'each_p' holds no row of Generator named nobody" in _text(result)


def test_a_name_prefix_with_a_constraint_is_refused(call_tool: CallTool, solved: str) -> None:
    # Act
    result = call_tool(
        "get_results_summary", {**_NETWORK, "constraint": "each_p", "name_prefix": "sa_"}
    )

    # Assert
    assert result.is_error
    assert "send no name_prefix with it" in _text(result)


def test_a_row_that_varies_over_time_answers_no_dual_in_its_totals(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    cells = _content(_read_cells(call_tool, solved, fields=["value", "dual", "binding"]))

    # Assert
    row = cells["rows"][0]
    assert sorted(row["totals"]) == ["binding", "value"]
    assert len(row["cells"]["dual"]) == 3
    assert row["totals"]["value"] == pytest.approx(sum(row["cells"]["value"]))


def test_a_row_that_does_not_vary_over_time_keeps_its_dual_in_its_totals() -> None:
    # Arrange
    tables = {RunValueKind.DUAL: _table(None)}

    # Act
    (row,) = result_tools._list_constraint_rows(_table(None), tables, [])

    # Assert
    assert row["totals"] == {"dual": 1.0}
    assert row["cells"] == {"dual": None}


def _read_constraint_rows(call_tool: CallTool, **arguments: Any) -> Any:
    summary = _content(
        call_tool("get_results_summary", {**_NETWORK, "constraint": "each_p", **arguments})
    )
    (group,) = summary["groups"]
    return group


def test_the_rows_of_one_constraint_page_by_their_binding_count(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    first = _read_constraint_rows(call_tool, limit=3)
    second = _read_constraint_rows(call_tool, limit=3, offset=first["next_offset"])

    # Assert
    assert (first["group"], first["constraint"], first["total"]) == (
        "custom_constraints",
        "each_p",
        4,
    )
    assert (first["next_offset"], second["next_offset"]) == (3, None)
    rows = first["rows"] + second["rows"]
    assert rows[0] == {
        "component_type": "Generator",
        "component": "sa_solar",
        "location": "SA",
        "binding_count": 2,
    }
    counts = [row["binding_count"] for row in rows]
    assert counts == sorted(counts, reverse=True)
    assert sorted(row["component"] for row in rows) == ["sa_gas", "sa_solar", "vic_gas", "vic_wind"]


def test_the_rows_of_a_constraint_with_one_row_are_refused(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    result = call_tool("get_results_summary", {**_NETWORK, "constraint": "gas_cap"})

    # Assert
    assert result.is_error
    assert "holds no row for each cell" in _text(result)


def test_the_rows_of_a_constraint_are_refused_under_another_group(
    call_tool: CallTool, solved: str
) -> None:
    # Act
    result = call_tool(
        "get_results_summary", {**_NETWORK, "constraint": "each_p", "group": "generators"}
    )

    # Assert
    assert result.is_error
    assert "custom_constraints" in _text(result)


@pytest.fixture
def solved_with_integer_variables(
    solve_network: Callable[..., str], letter_case_network: Network
) -> str:
    """The version a solve wrote of a network with a committable generator, so the
    problem has no duals."""
    letter_case_network.update_component(
        "Generator", "gas at bus B", set={"committable": True, "p_min_pu": 0.1}
    )
    letter_case_network.constraints = [
        CustomConstraint(name="each_p", expression="Generator.p <= 60")
    ]
    return solve_network(letter_case_network)


def test_a_solve_with_integer_variables_answers_null_duals_and_says_why_in_the_summary(
    call_tool: CallTool, solved_with_integer_variables: str
) -> None:
    # Act
    summary = _content(call_tool("get_results_summary", _NETWORK))

    # Assert
    assert "integer variables" in summary["dual_detail"]
    (co2_cap,) = _group(summary, "global_constraints")["rows"]
    assert co2_cap["dual"] is None
    assert co2_cap["value"] == pytest.approx(180 * 0.2)
    lengths = [row["series_lengths"] for row in _group(summary, "buses")["rows"]]
    assert all("marginal_price" not in held and "p" in held for held in lengths)


def test_a_dual_series_of_a_solve_with_integer_variables_is_null_not_zero(
    call_tool: CallTool, solved_with_integer_variables: str
) -> None:
    # Act
    prices = _read_series(
        call_tool,
        solved_with_integer_variables,
        component_type="Bus",
        attribute="marginal_price",
        component_names=["bus A", "nobody"],
    )

    # Assert
    assert prices["values"] == {"bus A": None}
    assert prices["missing_components"] == ["nobody"]
    assert "integer variables" in prices["dual_detail"]


def test_a_constraint_cell_s_dual_of_a_solve_with_integer_variables_is_null_not_zero(
    call_tool: CallTool, solved_with_integer_variables: str
) -> None:
    # Act
    cells = _content(
        _read_cells(call_tool, solved_with_integer_variables, fields=["value", "dual"])
    )

    # Assert
    assert len(cells["rows"]) == 4
    assert all(row["cells"]["dual"] is None for row in cells["rows"])
    assert all(sorted(row["totals"]) == ["value"] for row in cells["rows"])
    assert all(len(row["cells"]["value"]) == 3 for row in cells["rows"])
    assert "integer variables" in cells["dual_detail"]


def test_a_dual_only_read_of_a_solve_with_integer_variables_answers_every_timestep(
    call_tool: CallTool, solved_with_integer_variables: str
) -> None:
    # Act
    cells = _content(_read_cells(call_tool, solved_with_integer_variables, fields=["dual"]))

    # Assert
    assert cells["total"] == 3
    assert cells["timestep_indexes"] == [0, 1, 2]
    assert len(cells["rows"]) == 4
    assert all(row["cells"]["dual"] is None for row in cells["rows"])


def test_a_solve_that_reports_its_duals_answers_no_dual_detail(
    call_tool: CallTool, save_solved_network: Callable[..., str]
) -> None:
    # Arrange
    save_solved_network()

    # Act
    summary = _content(call_tool("get_results_summary", _NETWORK))

    # Assert
    assert summary["dual_detail"] is None


@pytest.fixture
def solved_with_a_rolling_window(
    solve_network: Callable[..., str], letter_case_network: Network
) -> str:
    """Each load is 10, 20 then 30 MW, so the cheapest generator at each bus makes 30 MWh in
    the first window of two timesteps and 50 MWh in the second, where the limit binds."""
    letter_case_network.constraints = [
        CustomConstraint(name="rolling_p", expression="sum(Generator.p, over=rolling(2)) <= 50")
    ]
    return solve_network(letter_case_network)


def test_the_cells_of_a_rolling_constraint_sit_at_each_window_s_first_timestep_with_no_totals(
    call_tool: CallTool, solved_with_a_rolling_window: str
) -> None:
    # Act
    cells = _content(
        _read_cells(
            call_tool,
            solved_with_a_rolling_window,
            name="rolling_p",
            fields=["value", "slack", "dual", "binding"],
        )
    )

    # Assert
    by_component = {row["component"]: row for row in cells["rows"]}
    assert sorted(by_component) == ["build B", "gas at bus A", "gas at bus B", "gas at bus a"]
    assert cells["timesteps"] == ["t0", "t1", "t2"]
    assert by_component["gas at bus A"]["cells"]["value"] == [30.0, 50.0, None]
    assert by_component["gas at bus A"]["cells"]["binding"] == [0.0, 1.0, None]
    assert [row["totals"] for row in cells["rows"]] == [{}, {}, {}, {}]


def test_only_binding_keeps_the_first_timestep_of_a_rolling_window_that_binds(
    call_tool: CallTool, solved_with_a_rolling_window: str
) -> None:
    # Act
    cells = _content(
        _read_cells(call_tool, solved_with_a_rolling_window, name="rolling_p", only_binding=True)
    )

    # Assert
    assert cells["timesteps"] == ["t1"]


def test_a_filter_that_matches_no_row_of_a_rolling_constraint_is_refused_naming_the_filter(
    call_tool: CallTool, solved_with_a_rolling_window: str
) -> None:
    # Act
    result = _read_cells(
        call_tool,
        solved_with_a_rolling_window,
        name="rolling_p",
        component_type="Generator",
        component_names=["nobody"],
    )

    # Assert
    assert result.is_error
    assert "nobody" in _text(result)


def test_the_summary_counts_the_rows_and_the_binding_cells_of_a_rolling_constraint(
    call_tool: CallTool, solved_with_a_rolling_window: str
) -> None:
    # Act
    summary = _content(call_tool("get_results_summary", _NETWORK))

    # Assert
    (rolling,) = _group(summary, "custom_constraints")["rows"]
    assert (rolling["row_count"], rolling["binding_count"]) == (4, 3)
    assert [row["binding_count"] for row in rolling["top_rows"]] == [1, 1, 1, 0]


def test_the_rows_of_a_rolling_constraint_page_by_their_binding_count(
    call_tool: CallTool, solved_with_a_rolling_window: str
) -> None:
    # Act
    summary = _content(call_tool("get_results_summary", {**_NETWORK, "constraint": "rolling_p"}))

    # Assert
    (group,) = summary["groups"]
    assert group["total"] == 4
    assert [(row["component"], row["binding_count"]) for row in group["rows"]][-1] == ("build B", 0)


def test_the_description_of_a_cell_read_says_a_rolling_window_has_no_totals(
    tools: dict[str, Tool],
) -> None:
    # Act
    description = " ".join((tools["read_constraint_cells"].description or "").split())

    # Assert
    assert "A constraint over a rolling window holds no ``totals``" in description
    assert "Its cell at a timestep holds the window that starts there" in description
    assert "one fewer than the window's size, are null" in description
