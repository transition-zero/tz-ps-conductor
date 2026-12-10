from __future__ import annotations

import re
import shutil
import time
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa
from mcp.types import CallToolResult, TextContent
from tz_ps_http.mcp.errors import SeriesCsvError
from tz_ps_http.mcp.series_files import read_series_csv
from tz_ps_models import NetworkKey, ObjectKey

from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import get_object_store, get_warehouse
from tz_ps_conductor.series_patch import STAGING_KEY_PREFIX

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


def test_export_series_writes_a_column_for_each_component_that_holds_the_series(
    call_tool: CallTool, held_network: Project, export_folder: Path
) -> None:
    # Act
    written = _content(call_tool("export_series", {**_NETWORK, **_P_MAX_PU}))

    # Assert
    file = Path(written["path"])
    assert file.is_relative_to(export_folder)
    assert re.fullmatch(r"zonal-v1-generators-p_max_pu-[0-9a-f]{8}\.csv", file.name)
    header, *rows = _read_rows(written["path"])
    assert [cell.split(" [")[0] for cell in header] == ["timestep", "solar", "wind"]
    assert rows == [["t1", "0.1", "0.5"], ["t2", "0.2", "0.6"], ["t3", "0.3", "0.7"]]
    assert (written["timestep_count"], written["component_count"]) == (3, 2)
    assert written["size_bytes"] == file.stat().st_size
    assert written["version_id"] == str(held_network.get_network_record("zonal").version.version_id)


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


def test_write_series_refuses_an_empty_list_of_components_and_writes_nothing(
    call_tool: CallTool, held_network: Project, import_folder: Path
) -> None:
    # Arrange
    (import_folder / "p_max_pu.csv").write_text("timestep,solar\nt1,1\nt2,1\nt3,1\n", "utf-8")
    csv = {
        "path": "p_max_pu.csv",
        "type": "Generator",
        "attribute": "p_max_pu",
        "component_names": [],
    }

    # Act
    result = _edit(call_tool, "write_series", {**_NETWORK, "csv": csv})

    # Assert
    assert result.is_error
    assert _read_values(call_tool, ["solar"]) == {"solar": [0.1, 0.2, 0.3]}


def test_export_series_refuses_an_empty_list_of_components(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    result = call_tool("export_series", {**_NETWORK, **_P_MAX_PU, "component_names": []})

    # Assert
    assert result.is_error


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


@pytest.mark.parametrize(
    ("first", "second"),
    [
        (("iberia", "a:b"), ("iberia", "a_b-6783a31e")),
        (("iberia", "Coast"), ("iberia", "coast")),
        (("a:b", "zonal"), ("a_b", "zonal")),
    ],
    ids=["a replaced symbol", "case alone", "two projects"],
)
def test_export_series_gives_two_networks_two_files(
    call_tool: CallTool,
    held_network: Project,
    first: tuple[str, str],
    second: tuple[str, str],
) -> None:
    # Arrange
    for (project, name), value in ((first, 0.1), (second, 0.9)):
        built = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
        built.timesteps = ["t1"]
        built.add_component("Bus", "madrid")
        built.add_component("Generator", "solar", bus="madrid", p_max_pu=[value])
        owner = Project.get(project) if project == "iberia" else Project.create(project)
        owner.save_network(built, title="create network")

    # Act
    written = [
        _content(call_tool("export_series", {"project": project, "network": name, **_P_MAX_PU}))
        for project, name in (first, second)
    ]

    # Assert
    assert [_read_rows(file["path"])[1] for file in written] == [["t1", "0.1"], ["t1", "0.9"]]


@pytest.mark.parametrize(
    "tool",
    [("export_series", _P_MAX_PU), ("export_components", {"component_type": "Generator"})],
    ids=["export_series", "export_components"],
)
def test_an_export_gives_a_network_created_again_under_its_name_a_file_of_its_own(
    call_tool: CallTool,
    held_network: Project,
    monkeypatch: pytest.MonkeyPatch,
    tool: tuple[str, dict[str, str]],
) -> None:
    # Arrange
    name, arguments = tool
    first = _content(call_tool(name, {**_NETWORK, **arguments}))["path"]
    read = Project.get_network_record

    def read_as_created_again(self: Project, network: str, **options: Any) -> Any:
        record = read(self, network, **options)
        later = record.version.created_at + timedelta(days=1)
        return record.model_copy(
            update={"version": record.version.model_copy(update={"created_at": later})}
        )

    monkeypatch.setattr(Project, "get_network_record", read_as_created_again)

    # Act
    again = _content(call_tool(name, {**_NETWORK, **arguments}))["path"]
    repeated = _content(call_tool(name, {**_NETWORK, **arguments}))["path"]

    # Assert
    assert again != first
    assert repeated == again


def test_export_series_gives_two_versions_of_one_number_two_files(
    call_tool: CallTool, held_network: Project
) -> None:
    # Arrange
    key = NetworkKey(project="iberia", name="zonal")
    networks = get_warehouse().networks
    first = held_network.get_network_record("zonal").version.version_id
    model = networks.get_version(key, version_id=first).network
    branches = [
        networks.update(key, model, title, parent_version_id=first).version_id
        for title in ("Earlier branch", "Later branch")
    ]

    # Act
    written = [
        _content(call_tool("export_series", {**_NETWORK, **_P_MAX_PU, "version_id": branch}))
        for branch in branches
    ]

    # Assert
    assert written[0]["path"] != written[1]["path"]
    assert all(Path(file["path"]).exists() for file in written)


def test_export_series_gives_two_selections_of_components_two_files(
    call_tool: CallTool, held_network: Project
) -> None:
    # Act
    solar = _content(
        call_tool("export_series", {**_NETWORK, **_P_MAX_PU, "component_names": ["solar"]})
    )
    every = _content(call_tool("export_series", {**_NETWORK, **_P_MAX_PU}))

    # Assert
    assert solar["path"] != every["path"]
    assert _read_rows(solar["path"])[0] == ["timestep", "solar [per unit]"]


def test_export_series_replaces_the_file_of_an_earlier_export_of_the_same_series(
    call_tool: CallTool, held_network: Project, export_folder: Path
) -> None:
    # Act
    first = _content(call_tool("export_series", {**_NETWORK, **_P_MAX_PU}))
    second = _content(call_tool("export_series", {**_NETWORK, **_P_MAX_PU}))

    # Assert
    assert first["path"] == second["path"]
    assert [file.name for file in export_folder.rglob("*.csv")] == [Path(first["path"]).name]


def test_export_series_leaves_no_staged_series_when_it_cannot_write_its_folder(
    call_tool: CallTool, held_network: Project, export_folder: Path
) -> None:
    # Arrange: a file where the project's folder goes.
    (export_folder / "iberia").write_text("", encoding="utf-8")

    # Act
    result = call_tool("export_series", {**_NETWORK, **_P_MAX_PU})

    # Assert
    assert result.is_error
    assert not list(get_object_store().iterate_keys_under(ObjectKey(STAGING_KEY_PREFIX)))


def test_write_series_reads_back_a_label_that_starts_with_a_space(
    call_tool: CallTool, held_network: Project, import_folder: Path
) -> None:
    # Arrange
    spaced = {"project": "iberia", "network": "spaced"}
    built = Network(name="spaced", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = [" t1", "t2"]
    built.add_component("Bus", "madrid")
    built.add_component("Generator", "solar", bus="madrid", p_max_pu=[0.1, 0.2])
    held_network.save_network(built, title="create network")
    exported = _content(call_tool("export_series", {**spaced, **_P_MAX_PU}))
    text = Path(exported["path"]).read_text(encoding="utf-8").replace("0.2", "0.3")
    (import_folder / "spaced.csv").write_text(text, encoding="utf-8")
    csv = {"path": "spaced.csv", "type": "Generator", "attribute": "p_max_pu"}

    # Act
    written = _content(_edit(call_tool, "write_series", {**spaced, "csv": csv}))

    # Assert
    assert written["created"] is True


def test_write_series_keeps_a_bracket_in_a_component_name_that_is_not_the_unit(
    call_tool: CallTool, held_network: Project, import_folder: Path
) -> None:
    # Arrange
    roof = "solar [roof]"
    edited = held_network.get_network_without_series_values("zonal")
    edited.add_component("Generator", roof, bus="madrid")
    edited.save(title="add a component")

    # Act
    _content(_write_csv(call_tool, import_folder, f"timestep,{roof}\nt1,0.9\nt2,0.9\nt3,0.9\n"))

    # Assert
    assert _read_values(call_tool, ["solar", roof]) == {
        "solar": [0.1, 0.2, 0.3],
        roof: [0.9, 0.9, 0.9],
    }


def test_read_series_csv_refuses_a_long_cell_that_is_no_number_at_once(tmp_path: Path) -> None:
    # Arrange
    file = tmp_path / "p_set.csv"
    file.write_text(f"timestep,solar\nt1,1\nt2,{'1' * 20_000}x\n", encoding="utf-8")
    started = time.monotonic()

    # Act
    with pytest.raises(SeriesCsvError, match="Row 3 holds no number"):
        read_series_csv(file, ["t1", "t2"], None, "MW", list_held_names=lambda names: ())

    # Assert
    assert time.monotonic() - started < 1.0


@pytest.mark.parametrize("header", ["solar [MW]", "solar [MW] [MW]"], ids=["bare", "with-its-unit"])
def test_read_series_csv_reads_a_component_whose_name_ends_in_the_unit(
    tmp_path: Path, header: str
) -> None:
    # Arrange
    file = tmp_path / "p_set.csv"
    file.write_text(f"timestep,{header}\nt1,1\nt2,2\n", encoding="utf-8")

    # Act
    series = read_series_csv(
        file, ["t1", "t2"], ["solar [MW]"], "MW", list_held_names=lambda names: ()
    )

    # Assert
    assert series == {"solar [MW]": [1.0, 2.0]}


def test_read_series_csv_refuses_two_requested_names_that_find_one_column(tmp_path: Path) -> None:
    # Arrange
    file = tmp_path / "p_set.csv"
    file.write_text("timestep,solar [MW]\nt1,1\n", encoding="utf-8")

    # Act, Assert
    with pytest.raises(SeriesCsvError, match="the one column for 'solar' and 'solar \\[MW\\]'"):
        read_series_csv(
            file, ["t1"], ["solar", "solar [MW]"], "MW", list_held_names=lambda names: ()
        )


def test_read_series_csv_reads_two_requested_names_from_a_column_each(tmp_path: Path) -> None:
    # Arrange
    file = tmp_path / "p_set.csv"
    file.write_text("timestep,solar [MW],solar [MW] [MW]\nt1,1,2\n", encoding="utf-8")

    # Act
    series = read_series_csv(
        file, ["t1"], ["solar", "solar [MW]"], "MW", list_held_names=lambda names: ()
    )

    # Assert
    assert series == {"solar": [1.0], "solar [MW]": [2.0]}


def test_read_series_csv_keeps_a_newline_in_a_component_name(tmp_path: Path) -> None:
    # Arrange
    file = tmp_path / "series.csv"
    file.write_text('timestep,"solar\nwest [MW]"\nt1,1\n', encoding="utf-8")

    # Act
    series = read_series_csv(file, ["t1"], None, "MW", list_held_names=lambda names: ())

    # Assert
    assert series == {"solar\nwest": [1.0]}


def test_read_series_csv_keeps_names_that_share_a_prefix(tmp_path: Path) -> None:
    # Arrange
    file = tmp_path / "series.csv"
    file.write_text("timestep,tar [MW],targets [MW]\nt1,1,2\n", encoding="utf-8")
    held = {"tar", "targets"}

    # Act
    series = read_series_csv(file, ["t1"], None, "MW", list_held_names=held.intersection)

    # Assert
    assert series == {"tar": [1.0], "targets": [2.0]}


def test_write_series_refuses_a_bare_header_that_two_held_components_can_own(
    call_tool: CallTool, held_network: Project, import_folder: Path
) -> None:
    # Arrange
    edited = held_network.get_network_without_series_values("zonal")
    edited.add_component("Generator", "solar [per unit]", bus="madrid")
    edited.save(title="add a component")

    names = ["solar", "solar [per unit]"]
    before = _read_values(call_tool, names)

    # Act
    refused = _write_csv(
        call_tool, import_folder, "timestep,solar [per unit]\nt1,0.9\nt2,0.9\nt3,0.9\n"
    )

    # Assert
    assert refused.is_error
    assert "'solar [per unit]' or 'solar'" in _text(refused)
    assert _read_values(call_tool, names) == before


@pytest.mark.parametrize(
    "component_names", [None, ["solar [per unit]"]], ids=["every-column", "named"]
)
def test_write_series_reads_the_export_of_a_component_whose_name_ends_in_the_unit(
    call_tool: CallTool,
    held_network: Project,
    import_folder: Path,
    component_names: list[str] | None,
) -> None:
    # Arrange
    edited = held_network.get_network_without_series_values("zonal")
    edited.add_component("Generator", "solar [per unit]", bus="madrid")
    edited.save(title="add a component")
    (import_folder / "p_max_pu.csv").write_text(
        "timestep,solar [per unit],solar [per unit] [per unit]\n"
        "t1,0.4,0.9\nt2,0.4,0.9\nt3,0.4,0.9\n",
        encoding="utf-8",
    )
    csv = {"path": "p_max_pu.csv", "type": "Generator", "attribute": "p_max_pu"}

    # Act
    _content(
        _edit(
            call_tool,
            "write_series",
            {**_NETWORK, "csv": {**csv, "component_names": component_names}},
        )
    )

    # Assert
    assert _read_values(call_tool, ["solar", "solar [per unit]"]) == {
        "solar": [0.4, 0.4, 0.4] if component_names is None else [0.1, 0.2, 0.3],
        "solar [per unit]": [0.9, 0.9, 0.9],
    }
