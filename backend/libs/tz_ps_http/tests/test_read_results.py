from __future__ import annotations

import json
import math
from collections.abc import Callable
from typing import Any

import pytest
import tz_ps_pypsa
from mcp.types import CallToolResult, TextContent
from tz_ps_http.mcp import result_tools, tool_support
from tz_ps_http.mcp.config import DEFAULT_MAX_RESPONSE_BYTES
from tz_ps_http.mcp.errors import ResponseTooLargeError
from tz_ps_http.mcp.tool_support import ResponseCap
from tz_ps_models import CustomConstraint, RunValueGroup, RunValueTable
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


def test_the_summary_answers_the_whole_cost_and_the_fixed_part_inside_it(
    call_tool: CallTool, save_solved_network: Callable[..., str]
) -> None:
    """PyPSA reports the capital cost of capacity that already exists apart from the
    objective it reached, and the summary answers the two added, with that part beside
    it."""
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


def test_the_timesteps_of_a_cell_read_do_not_depend_on_the_order_of_its_fields() -> None:
    # Arrange
    over_time, one_number = _table((1.0, 2.0)), _table(None)

    # Act
    kept = [
        result_tools._list_kept_timesteps(tables, None)
        for tables in ([over_time, one_number], [one_number, over_time])
    ]

    # Assert
    assert kept == [[0, 1], [0, 1]]
    assert result_tools._list_kept_timesteps([one_number], None) == []
