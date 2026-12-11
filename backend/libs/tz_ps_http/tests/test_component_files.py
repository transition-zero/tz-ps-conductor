from __future__ import annotations

import csv
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa
from mcp.types import CallToolResult, TextContent
from tz_ps_http.mcp import component_table
from tz_ps_models import Framework

from tz_ps_conductor import Network, Project

CallTool = Callable[..., CallToolResult]
_NETWORK = {"project": "iberia", "network": "zonal"}
_GENERATORS = {**_NETWORK, "component_type": "Generator"}


def _text(result: CallToolResult) -> str:
    return " ".join(block.text for block in result.content if isinstance(block, TextContent))


def _content(result: CallToolResult) -> Any:
    assert not result.is_error, _text(result)
    return result.structured_content


def _read_table(path: str) -> tuple[list[str], dict[str, dict[str, str]]]:
    """The header, and each row by its name as a mapping of column to cell."""
    with Path(path).open(encoding="utf-8", newline="") as file:
        header, *rows = csv.reader(file)
    return header, {row[0]: dict(zip(header, row, strict=True)) for row in rows}


@pytest.fixture
def held_network() -> Project:
    built = Network(name="zonal", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = ["t1", "t2", "t3"]
    built.add_component("Bus", "madrid")
    built.add_component("Bus", "lisbon")
    built.add_component("Bus", "heat")
    built.add_component(
        "Generator",
        "wind",
        bus="madrid",
        p_nom=200.0,
        p_nom_extendable=True,
        p_max_pu=[0.5, 0.6, 0.7],
    )
    built.get_component_handle("Generator", "wind").set_curve(capital_cost={0.0: 10.0, 100.0: 8.0})
    built.add_component("Generator", "gas", bus="madrid", carrier="=gas", marginal_cost=0.00001)
    built.add_component(
        "Link", "chp", bus0="madrid", bus1="lisbon", bus2="heat", efficiency=0.4, efficiency2=0.5
    )
    owner = Project.create("iberia")
    owner.save_network(built, title="create network")
    return owner


def test_export_components_writes_a_row_for_each_component_with_what_it_holds(
    call_tool: CallTool, held_network: Project, export_folder: Path
) -> None:
    # Act
    written = _content(call_tool("export_components", _GENERATORS))

    # Assert
    file = Path(written["path"])
    assert file.parent == export_folder / "iberia"
    assert re.fullmatch(r"zonal-v1-generators-[0-9a-f]{8}\.csv", file.name)
    header, rows = _read_table(written["path"])
    assert list(rows) == ["gas", "wind"]
    assert rows["wind"]["bus"] == "madrid"
    assert rows["wind"]["p_nom"] == "200"
    assert rows["wind"]["p_nom_extendable"] == "true"
    assert rows["wind"]["p_max_pu"] == "series · 3"
    assert rows["wind"]["capital_cost"] == "curve · 2 points"
    assert rows["gas"]["marginal_cost"] == "0.00001"
    assert (rows["gas"]["p_nom"], rows["gas"]["p_max_pu"]) == ("", "")
    assert written["columns"] == header
    assert (written["component_count"], written["type"]) == (2, "generators")
    assert written["size_bytes"] == file.stat().st_size
    assert written["version_id"] == str(held_network.get_network_record("zonal").version.version_id)


def test_the_columns_are_the_name_then_each_input_by_its_group_then_its_rank(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    generator = Framework.get(tz_ps_pypsa.FRAMEWORK_NAME).get_component_type("Generator")
    inputs = {field.name for field in generator.parameter_types if not field.is_output_field}
    outputs = {field.name for field in generator.parameter_types if field.is_output_field}

    # Act
    header = _content(call_tool("export_components", _GENERATORS))["columns"]

    # Assert
    assert header[0] == "name"
    assert set(header[1:]) == inputs - {"name"}
    assert outputs.isdisjoint(header)
    assert header.index("bus") < header.index("p_nom") < header.index("marginal_cost")


def test_a_port_the_components_hold_gets_a_column_after_the_port_before_it(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    written = _content(call_tool("export_components", {**_NETWORK, "component_type": "Link"}))

    # Assert
    header, rows = _read_table(written["path"])
    assert header[header.index("bus1") + 1] == "bus2"
    assert header[header.index("efficiency") + 1] == "efficiency2"
    assert "bus3" not in header
    assert (rows["chp"]["bus2"], rows["chp"]["efficiency2"]) == ("heat", "0.5")


def test_a_text_a_spreadsheet_would_run_as_a_formula_gets_a_leading_quote(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    written = _content(call_tool("export_components", _GENERATORS))

    # Assert
    _, rows = _read_table(written["path"])
    assert rows["gas"]["carrier"] == "'=gas"


def test_a_solved_version_gets_a_column_for_each_output_after_the_inputs(
    call_tool: CallTool, save_solved_network: Callable[..., str], export_folder: Path
) -> None:
    # Arrange
    solved = save_solved_network(timesteps=("t0", "t1"), p={"gas": [1.0, 2.0]})
    unsolved = str(Project.get("aus").list_versions("grid")[0].version_id)
    generators = {"project": "aus", "network": "grid", "component_type": "Generator"}

    # Act
    with_results = _content(call_tool("export_components", {**generators, "version_id": solved}))
    inputs_only = _content(call_tool("export_components", {**generators, "version_id": unsolved}))

    # Assert
    assert re.fullmatch(r"grid-v2-generators-[0-9a-f]{8}\.csv", Path(with_results["path"]).name)
    assert re.fullmatch(r"grid-v1-generators-[0-9a-f]{8}\.csv", Path(inputs_only["path"]).name)
    header, rows = _read_table(with_results["path"])
    assert header[: len(inputs_only["columns"])] == inputs_only["columns"]
    assert {"p_nom_opt", "p"} <= set(header[len(inputs_only["columns"]) :])
    assert (rows["wind"]["p_nom_opt"], rows["wind"]["p"]) == ("5", "")
    assert (rows["gas"]["p_nom_opt"], rows["gas"]["p"]) == ("", "series · 2")
    assert "p_nom_opt" not in inputs_only["columns"]


def test_a_later_call_for_the_same_table_replaces_the_file(
    call_tool: CallTool, held_network: Project, export_folder: Path
) -> None:
    # Act
    first = _content(call_tool("export_components", _GENERATORS))
    second = _content(call_tool("export_components", _GENERATORS))

    # Assert
    assert first["path"] == second["path"]
    assert [file.name for file in export_folder.rglob("*.*")] == [Path(first["path"]).name]


def test_export_components_gives_two_networks_whose_names_differ_by_case_two_files(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    for name, p_nom in (("Coast", 10.0), ("coast", 90.0)):
        built = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
        built.timesteps = ["t1"]
        built.add_component("Bus", "madrid")
        built.add_component("Generator", "solar", bus="madrid", p_nom=p_nom)
        Project.get("iberia").save_network(built, title="create network")

    # Act
    written = [
        _content(
            call_tool(
                "export_components",
                {"project": "iberia", "network": name, "component_type": "Generator"},
            )
        )
        for name in ("Coast", "coast")
    ]

    # Assert
    assert [_read_table(file["path"])[1]["solar"]["p_nom"] for file in written] == ["10", "90"]


def test_export_components_refuses_a_type_the_network_holds_no_component_of(
    call_tool: CallTool, held_network: Project, export_folder: Path
) -> None:
    # Act
    result = call_tool("export_components", {**_NETWORK, "component_type": "Load"})

    # Assert
    assert result.is_error
    assert "holds no Load" in _text(result)
    assert not list(export_folder.rglob("*.csv"))


def test_export_components_refuses_a_type_the_framework_does_not_declare(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = call_tool("export_components", {**_NETWORK, "component_type": "Turbine"})

    # Assert
    assert result.is_error
    assert "Turbine" in _text(result)


@pytest.mark.parametrize(
    ("number", "text"),
    [
        (200.0, "200"),
        (200, "200"),
        (-5.5, "-5.5"),
        (0.1, "0.1"),
        (-0.0, "0"),
        (0.00001, "0.00001"),
        (0.000001, "0.000001"),
        (1e-7, "1e-7"),
        (1.5e-10, "1.5e-10"),
        (1e16, "10000000000000000"),
        (123456789.125, "123456789.125"),
        (1e21, "1e+21"),
        (1.25e25, "1.25e+25"),
        (float("inf"), "Infinity"),
        (float("-inf"), "-Infinity"),
        (float("nan"), "NaN"),
    ],
)
def test_a_number_is_written_as_the_ui_s_export_writes_it(number: float, text: str) -> None:
    assert component_table.build_number_text(number) == text


@pytest.mark.parametrize(
    ("held", "written"),
    [("=1+1", "'=1+1"), ("-coal", "'-coal"), ("'=1", "''=1"), ("gas", "gas"), ("'gas", "'gas")],
)
def test_a_formula_start_takes_one_more_quote(held: str, written: str) -> None:
    assert component_table.build_cell_text(held, None) == written
