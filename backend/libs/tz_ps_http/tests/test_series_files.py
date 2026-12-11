from __future__ import annotations

import json
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa
from mcp.types import CallToolResult, TextContent
from tz_ps_http.mcp import series_files
from tz_ps_http.mcp.errors import SeriesCsvError

from tz_ps_conductor import Network, Project

CallTool = Callable[..., CallToolResult]
_NETWORK = {"project": "iberia", "network": "zonal"}
_P_MAX_PU = {"component_type": "Generator", "attribute": "p_max_pu"}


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
    built.add_component("Generator", "solar", bus="madrid", p_max_pu=[0.1, 0.2, 0.3])
    built.add_component("Generator", "wind", bus="madrid", p_max_pu=[0.5, 0.6, 0.7])
    built.add_component("Generator", "gas", bus="madrid")
    owner = Project.create("iberia")
    owner.save_network(built, title="create network")
    return owner


def _read_rows(path: str) -> list[list[str]]:
    return [line.split(",") for line in Path(path).read_text(encoding="utf-8").splitlines()]


def _read_values(call_tool: CallTool, names: list[str]) -> dict[str, list[float]]:
    page = _content(
        call_tool("read_input_series", {**_NETWORK, **_P_MAX_PU, "component_names": names})
    )
    values: dict[str, list[float]] = page["values"]
    return values


def _write_csv(call_tool: CallTool, import_folder: Path, text: str) -> CallToolResult:
    (import_folder / "p_max_pu.csv").write_text(text, encoding="utf-8")
    return _edit(
        call_tool,
        "write_series",
        {**_NETWORK, "csv": {"path": "p_max_pu.csv", "type": "Generator", "attribute": "p_max_pu"}},
    )


def test_csv_patch_preserves_labels_and_streams_each_column_across_batches(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(series_files, "_BATCH_BYTES", 2)
    path = tmp_path / "values.csv"
    path.write_text(
        'time,gas,wind,empty\n" t1 ",+.5,NaN,\nt2,０００１.,-Infinity,\n', encoding="utf-8"
    )
    chunks = series_files.read_series_csv(path, [" t1 ", "t2"], None, "generators", "p", None, set)
    assert json.loads(b"".join(chunks)) == {
        "generators": {"p": {"gas": [0.5, 1], "wind": ["NaN", "-Infinity"]}}
    }


def test_a_bracketed_component_name_can_only_name_one_component(tmp_path: Path) -> None:
    file = tmp_path / "series.csv"
    file.write_text("timestep,solar [roof]\nt1,3\n")
    names = {"solar", "solar [roof]"}

    def read(unit: str) -> bytes:
        return b"".join(
            series_files.read_series_csv(
                file, ["t1"], None, "generators", "p", unit, names.intersection
            )
        )

    assert json.loads(read("MW"))["generators"]["p"] == {"solar [roof]": [3]}
    with pytest.raises(SeriesCsvError, match="could name either"):
        read("roof")


def test_two_selections_keep_separate_export_files(
    call_tool: CallTool, held_network: Project
) -> None:
    def export(name: str) -> Path:
        return Path(
            _content(
                call_tool("export_series", {**_NETWORK, **_P_MAX_PU, "component_names": [name]})
            )["path"]
        )

    first = export("solar")
    content = first.read_bytes()
    second = export("wind")
    assert first != second
    assert first.read_bytes() == content
    assert export("solar") == first


def test_export_series_writes_a_column_for_each_component_that_holds_the_series(
    call_tool: CallTool, held_network: Project, export_folder: Path
) -> None:
    # Act
    written = _content(call_tool("export_series", {**_NETWORK, **_P_MAX_PU}))

    # Assert
    file = Path(written["path"])
    assert file.is_relative_to(export_folder)
    assert file.match("zonal-v1-generators-p_max_pu-*.csv")
    header, *rows = _read_rows(written["path"])
    assert [cell.split(" [")[0] for cell in header] == ["timestep", "solar", "wind"]
    assert rows == [["t1", "0.1", "0.5"], ["t2", "0.2", "0.6"], ["t3", "0.3", "0.7"]]
    assert (written["timestep_count"], written["component_count"]) == (3, 2)
    assert written["size_bytes"] == file.stat().st_size
    assert written["version_id"] == str(held_network.get_network_record("zonal").version.version_id)


def test_export_series_checks_the_destination_before_staging_a_read(
    call_tool: CallTool, held_network: Project, export_folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (export_folder / "iberia").touch()
    reads = []
    monkeypatch.setattr(Project, "read_series_csv", lambda *args, **kwargs: reads.append(args))
    result = call_tool("export_series", {**_NETWORK, **_P_MAX_PU})
    assert result.is_error
    assert reads == []


def test_export_series_gives_a_named_component_with_no_series_an_empty_column(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    written = _content(
        call_tool("export_series", {**_NETWORK, **_P_MAX_PU, "component_names": ["gas", "wind"]})
    )

    # Assert
    header, first, *_ = _read_rows(written["path"])
    assert [cell.split(" [")[0] for cell in header] == ["timestep", "gas", "wind"]
    assert first == ["t1", "", "0.5"]


def test_export_series_refuses_an_attribute_no_component_holds_a_series_for(
    call_tool: CallTool, held_network: Project, export_folder: Path
) -> None:
    # Act
    result = call_tool(
        "export_series", {**_NETWORK, "component_type": "Generator", "attribute": "p_min_pu"}
    )

    # Assert
    assert result.is_error
    assert "holds a series for p_min_pu" in _text(result)
    assert not list(export_folder.rglob("*.csv"))


def test_write_series_reads_back_the_file_export_series_wrote(
    call_tool: CallTool, held_network: Project, import_folder: Path
) -> None:
    # Arrange
    exported = _content(call_tool("export_series", {**_NETWORK, **_P_MAX_PU}))
    shutil.copyfile(exported["path"], import_folder / "p_max_pu.csv")
    csv = {"path": "p_max_pu.csv", "type": "Generator", "attribute": "p_max_pu"}

    # Act
    unchanged = _content(_edit(call_tool, "write_series", {**_NETWORK, "csv": csv}))
    text = (import_folder / "p_max_pu.csv").read_text(encoding="utf-8")
    (import_folder / "p_max_pu.csv").write_text(text.replace("0.2,0.6", "0.25,0.6"), "utf-8")
    changed = _content(_edit(call_tool, "write_series", {**_NETWORK, "csv": csv}))

    # Assert
    assert unchanged["created"] is False
    assert changed["created"] is True
    assert _read_values(call_tool, ["solar", "wind"]) == {
        "solar": [0.1, 0.25, 0.3],
        "wind": [0.5, 0.6, 0.7],
    }


def test_write_series_from_a_csv_writes_only_the_columns_that_hold_values(
    call_tool: CallTool, held_network: Project, import_folder: Path
) -> None:
    # Act
    saved = _content(
        _write_csv(call_tool, import_folder, "timestep,gas,wind\nt1,0.9,\nt2,0.8,\nt3,0.7,\n")
    )

    # Assert
    assert saved["created"] is True
    assert _read_values(call_tool, ["gas", "wind"]) == {
        "gas": [0.9, 0.8, 0.7],
        "wind": [0.5, 0.6, 0.7],
    }


def test_write_series_from_a_csv_writes_only_the_components_it_names(
    call_tool: CallTool, held_network: Project, import_folder: Path
) -> None:
    # Arrange
    (import_folder / "p_max_pu.csv").write_text(
        "timestep,solar,wind\nt1,1,1\nt2,1,1\nt3,1,1\n", encoding="utf-8"
    )
    csv = {
        "path": "p_max_pu.csv",
        "type": "Generator",
        "attribute": "p_max_pu",
        "component_names": ["wind"],
    }

    # Act
    _content(_edit(call_tool, "write_series", {**_NETWORK, "csv": csv}))

    # Assert
    assert _read_values(call_tool, ["solar", "wind"]) == {
        "solar": [0.1, 0.2, 0.3],
        "wind": [1.0, 1.0, 1.0],
    }


@pytest.mark.parametrize(
    ("text", "refusal"),
    [
        ("timestep,solar\nt1,1\nt3,1\nt2,1\n", "Row 3 holds the label 't3'"),
        ("timestep,solar\nt1,1\nt2,1\n", "2 rows of values, and the network holds 3 timesteps"),
        ("timestep,solar\nt1,1\nt2,high\nt3,1\n", "Row 3 holds no number in column 'solar'"),
        ("timestep,solar\nt1,1\nt2,\nt3,1\n", "Row 3 holds no number in column 'solar'"),
        ("timestep,solar,solar\nt1,1,1\nt2,1,1\nt3,1,1\n", "more than one column for 'solar'"),
        ("timestep,solar\nt1,\nt2,\nt3,\n", "holds no values"),
        ("timestep\nt1\nt2\nt3\n", "holds no values"),
    ],
)
def test_write_series_refuses_a_csv_it_cannot_read_as_the_network_series(
    call_tool: CallTool, held_network: Project, import_folder: Path, text: str, refusal: str
) -> None:
    # Act
    result = _write_csv(call_tool, import_folder, text)

    # Assert
    assert result.is_error
    assert refusal in _text(result)
    assert len(held_network.list_versions("zonal")) == 1


def test_write_series_refuses_a_csv_with_no_column_for_a_component_it_names(
    call_tool: CallTool, held_network: Project, import_folder: Path
) -> None:
    # Arrange
    (import_folder / "p_max_pu.csv").write_text("timestep,solar\nt1,1\nt2,1\nt3,1\n", "utf-8")
    csv = {
        "path": "p_max_pu.csv",
        "type": "Generator",
        "attribute": "p_max_pu",
        "component_names": ["wind"],
    }

    # Act
    result = _edit(call_tool, "write_series", {**_NETWORK, "csv": csv})

    # Assert
    assert result.is_error
    assert "no column for 'wind'" in _text(result)


def test_write_series_refuses_a_csv_outside_the_import_folder(
    call_tool: CallTool, held_network: Project, tmp_path: Path
) -> None:
    # Arrange
    outside = tmp_path / "outside.csv"
    outside.write_text("timestep,solar\nt1,1\nt2,1\nt3,1\n", encoding="utf-8")
    csv = {"path": str(outside), "type": "Generator", "attribute": "p_max_pu"}

    # Act
    result = _edit(call_tool, "write_series", {**_NETWORK, "csv": csv})

    # Assert
    assert result.is_error
    assert "not inside the import folder" in _text(result)


@pytest.mark.parametrize(
    "arguments",
    [
        {},
        {
            "series": [
                {"type": "Generator", "attribute": "p_max_pu", "component": "gas", "values": None}
            ],
            "csv": {"path": "p_max_pu.csv", "type": "Generator", "attribute": "p_max_pu"},
        },
    ],
)
def test_write_series_takes_exactly_one_of_series_and_a_csv(
    call_tool: CallTool, held_network: Project, arguments: dict[str, Any]
) -> None:
    # Act
    result = _edit(call_tool, "write_series", {**_NETWORK, **arguments})

    # Assert
    assert result.is_error
    assert "Pass one of series or csv" in _text(result)
