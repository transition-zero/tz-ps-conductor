from __future__ import annotations

import math
import time
from collections.abc import Collection
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import SeriesChangeRefusedError
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ExtendedFloat,
    NetworkKey,
    NetworkModel,
    ProjectModel,
    SeriesIdentity,
    VersionId,
)

from tz_ps_conductor import (
    InlineSeriesPatch,
    MalformedSeriesChangeError,
    Project,
    SeriesStagingSpace,
)
from tz_ps_conductor.dependencies import get_object_store, get_warehouse
from tz_ps_conductor.errors import (
    SeriesFileComponentNotFoundError,
    SeriesFileNotANumberError,
    SeriesFileRepeatedComponentError,
    SeriesFileTimestepsMismatchError,
    UnreadableSeriesFileError,
)
from tz_ps_conductor.series_csv_file import SeriesCsvFile

_PROJECT = "acme"

_NETWORK = "baseline"


_TIMESTEPS = ("t0", "t1", "t2")

_GENERATORS = ("gas", "wind", "Gas", "load", "load [MW]", "load[", "=peak")

_SMALL_STAGING_LIMIT_BYTES = 128 * 1024 * 1024

_COLUMNS_PAST_A_BATCH = 100
"""More than one batch of columns under ``_SMALL_STAGING_LIMIT_BYTES``, which takes 63."""


def _build_network(
    name: str = _NETWORK,
    timesteps: tuple[str, ...] = _TIMESTEPS,
    generators: Collection[str] = _GENERATORS,
) -> NetworkModel:
    network = NetworkModel(
        project_name=_PROJECT,
        name=name,
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=timesteps,
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name="zone_1"))
    for generator in generators:
        # Splatted: ComponentModel carries its attributes as extras.
        attributes: dict[str, Any] = {
            "component_type": "Generator",
            "name": generator,
            "bus": "zone_1",
        }
        network.add_or_replace(ComponentModel(**attributes))
    return network


def _read_current_version_id(network: str = _NETWORK) -> VersionId:
    key = NetworkKey(project=_PROJECT, name=network)
    return get_warehouse().networks.get_record(key).version.version_id


def _find_held(name: str, network: str = _NETWORK) -> list[float] | None:
    held = get_warehouse().networks.get_version(NetworkKey(project=_PROJECT, name=network))
    component = held.network.find_component(ComponentKey(name=name, component_type="Generator"))
    assert component is not None
    parameter = component.find_parameter("p_max_pu")
    return None if parameter is None else list(parameter.values)


def _write_file(tmp_path: Path, text: str, name: str = "p_max_pu.csv") -> Path:
    path = tmp_path / name
    path.write_bytes(text.encode("utf-8"))
    return path


def _build_source(path: Path, component_names: Collection[str] = _GENERATORS) -> SeriesCsvFile:
    return SeriesCsvFile(path, "generators", "p_max_pu", _TIMESTEPS, frozenset(component_names))


@pytest.fixture
def project() -> Project:
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_PROJECT))
    warehouse.networks.add(_build_network(), "create network")
    return Project.get(_PROJECT)


def test_each_column_is_written_as_its_components_series_in_one_version(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_file(tmp_path, "timestep,gas,wind\r\nt0,0.1,1\r\nt1,0.2,2\r\nt2,0.3,3")

    # Act
    summary = project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert summary.version.parent_version_id == before
    assert _find_held("gas") == [0.1, 0.2, 0.3]
    assert _find_held("wind") == [1.0, 2.0, 3.0]


def test_rows_in_any_order_write_each_value_at_its_timestep(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    path = _write_file(tmp_path, "timestep,gas\nt2,0.2\nt0,0.3\nt1,0.1\n")

    # Act
    project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert _find_held("gas") == [0.3, 0.1, 0.2]


@pytest.mark.parametrize(
    ("text", "reason"),
    [
        ("timestep,gas\nt0,1\nt1,2\nt9,3\n", "'t9' is not a timestep of this network"),
        ("timestep,gas\nt0,1\nt1,2\nt1,3\nt2,4\n", "'t1' is on 2 rows"),
        ("timestep,gas\nt0,1\nt2,3\n", "no row holds the timestep 't1'"),
        ("timestep,gas\nt0,1\nt1,2\nt2,3\n,4\n", "a row holds values but no timestep"),
        ("timestep,gas\nT0,1\nt1,2\nt2,3\n", "'T0' is not a timestep of this network"),
    ],
    ids=["unknown", "repeated", "missing", "blank", "case"],
)
def test_a_label_that_does_not_fit_the_axis_is_refused_and_nothing_is_written(
    project: Project, tmp_path: Path, text: str, reason: str
) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_file(tmp_path, text)

    # Act
    with pytest.raises(SeriesFileTimestepsMismatchError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert reason in str(refused.value)
    assert "p_max_pu.csv" in str(refused.value)
    assert _read_current_version_id() == before


@pytest.mark.parametrize(
    "cell",
    ["abc", "true", "1e400", "0x10", '"1,5"', "", "1.2.3", "Infinityy", "1_000"],
    ids=[
        "text",
        "bool",
        "overflow",
        "hex",
        "decimal-comma",
        "blank",
        "two-points",
        "suffix",
        "underscore",
    ],
)
def test_a_cell_that_is_not_a_number_is_refused_naming_its_timestep_and_column(
    project: Project, tmp_path: Path, cell: str
) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_file(tmp_path, f"timestep,gas,wind\nt0,1,1\nt1,2,{cell}\nt2,3,3\n")

    # Act
    with pytest.raises(SeriesFileNotANumberError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "timestep 't1'" in str(refused.value)
    assert "column 3 ('wind')" in str(refused.value)
    assert _read_current_version_id() == before
    assert _find_held("gas") is None


def test_numbers_and_their_sentinels_are_read_as_the_ui_reads_them(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    path = _write_file(
        tmp_path,
        "timestep,gas,wind,Gas\nt0,Infinity,-Infinity,NaN\nt1, 1.5 ,inf,-INF\nt2,1e3,.5,+2.\n",
    )

    # Act
    project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert _find_held("gas") == [math.inf, 1.5, 1000.0]
    assert _find_held("wind") == [-math.inf, math.inf, 0.5]
    upper = _find_held("Gas")
    assert upper is not None
    assert math.isnan(upper[0])
    assert upper[1:] == [-math.inf, 2.0]


def test_a_header_that_names_no_component_is_refused(project: Project, tmp_path: Path) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_file(tmp_path, "timestep,gas,coal\nt0,1,1\nt1,2,2\nt2,3,3\n")

    # Act
    with pytest.raises(SeriesFileComponentNotFoundError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "column 3 ('coal')" in str(refused.value)
    assert _read_current_version_id() == before


@pytest.mark.parametrize(
    ("headers", "component_name"),
    [("gas,gas", "gas"), ("gas,gas [MW]", "gas"), ("=peak,'=peak", "=peak")],
    ids=["same", "unit", "guard"],
)
def test_two_headers_naming_one_component_are_refused(
    project: Project, tmp_path: Path, headers: str, component_name: str
) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_file(tmp_path, f"timestep,{headers}\nt0,1,1\nt1,2,2\nt2,3,3\n")

    # Act
    with pytest.raises(SeriesFileRepeatedComponentError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert f"columns 2 and 3 both name {component_name!r}" in str(refused.value)
    assert _read_current_version_id() == before


def test_a_series_named_in_the_file_and_in_the_inline_patch_is_refused(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_file(tmp_path, "timestep,gas,wind\nt0,1,1\nt1,2,2\nt2,3,3\n")
    inline = InlineSeriesPatch({"generators": {"p_max_pu": {"gas": [0.1, 0.2, 0.3]}}})

    # Act
    with pytest.raises(SeriesChangeRefusedError) as refused:
        project.write_series(_NETWORK, [inline, _build_source(path)], title="both")

    # Assert
    [refusal] = refused.value.refused
    assert refusal.identity == SeriesIdentity("Generator", "gas", "p_max_pu")
    assert _read_current_version_id() == before


def test_a_file_and_an_inline_patch_are_written_as_one_version(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_file(tmp_path, "timestep,gas\nt0,1\nt1,2\nt2,3\n")
    inline = InlineSeriesPatch({"generators": {"p_max_pu": {"wind": [0.1, 0.2, 0.3]}}})

    # Act
    summary = project.write_series(_NETWORK, [inline, _build_source(path)], title="both")

    # Assert
    assert summary.version.parent_version_id == before
    assert _find_held("gas") == [1.0, 2.0, 3.0]
    assert _find_held("wind") == [0.1, 0.2, 0.3]


def test_two_files_are_written_as_one_version(project: Project, tmp_path: Path) -> None:
    # Arrange
    before = _read_current_version_id()
    first = _write_file(tmp_path, "timestep,gas\nt0,1\nt1,2\nt2,3\n", "first.csv")
    second = _write_file(tmp_path, "timestep,wind\nt0,4\nt1,5\nt2,6\n", "second.csv")

    # Act
    summary = project.write_series(
        _NETWORK, [_build_source(first), _build_source(second)], title="both"
    )

    # Assert
    assert summary.version.parent_version_id == before
    assert _find_held("gas") == [1.0, 2.0, 3.0]
    assert _find_held("wind") == [4.0, 5.0, 6.0]


def test_names_that_differ_only_by_case_are_kept_apart(project: Project, tmp_path: Path) -> None:
    # Arrange
    path = _write_file(tmp_path, "timestep,Gas,gas\nt0,1,4\nt1,2,5\nt2,3,6\n")

    # Act
    project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert _find_held("Gas") == [1.0, 2.0, 3.0]
    assert _find_held("gas") == [4.0, 5.0, 6.0]


def test_a_unit_is_dropped_only_from_a_header_that_names_no_component(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    path = _write_file(tmp_path, "timestep,wind [MW],load [MW]\nt0,1,4\nt1,2,5\nt2,3,6\n")

    # Act
    project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert _find_held("wind") == [1.0, 2.0, 3.0]
    assert _find_held("load [MW]") == [4.0, 5.0, 6.0]


def test_the_formula_guard_is_taken_off_a_header_and_a_label(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    timesteps = ("-1", "t1", "t2")
    get_warehouse().networks.add(_build_network("guarded", timesteps), "create network")
    path = _write_file(tmp_path, "timestep,'=peak\n'-1,1\nt1,2\nt2,3\n")
    source = SeriesCsvFile(path, "generators", "p_max_pu", timesteps, frozenset(_GENERATORS))

    # Act
    project.write_series("guarded", [source], title="from a file")

    # Assert
    held = get_warehouse().networks.get_version(NetworkKey(project=_PROJECT, name="guarded"))
    component = held.network.find_component(ComponentKey(name="=peak", component_type="Generator"))
    assert component is not None
    parameter = component.find_parameter("p_max_pu")
    assert parameter is not None
    assert list(parameter.values) == [1.0, 2.0, 3.0]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("timestep;gas;wind\nt0;1,5;2\nt1;2,25;3\nt2;-,5;1e1\n", [1.5, 2.25, -0.5]),
        ("timestep\tgas\twind\nt0\t1.5\t2\nt1\t2.25\t3\nt2\t-.5\t1e1\n", [1.5, 2.25, -0.5]),
        ("timestep|gas|wind\nt0|1.5|2\nt1|2.25|3\nt2|-.5|1e1\n", [1.5, 2.25, -0.5]),
    ],
    ids=["semicolon", "tab", "pipe"],
)
def test_the_delimiter_is_sniffed_and_a_semicolon_file_reads_a_decimal_comma(
    project: Project, tmp_path: Path, text: str, expected: list[float]
) -> None:
    # Arrange
    path = _write_file(tmp_path, text)

    # Act
    project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert _find_held("gas") == expected
    assert _find_held("wind") == [2.0, 3.0, 10.0]


def test_a_semicolon_file_that_also_splits_evenly_on_commas_is_read_on_semicolons(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    path = _write_file(tmp_path, "Time, UTC;gas\nt0;1,5\nt1;2,25\nt2;-0,5\n")

    # Act
    project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert _find_held("gas") == [1.5, 2.25, -0.5]


def test_a_column_empty_top_to_bottom_writes_nothing(project: Project, tmp_path: Path) -> None:
    # Arrange
    project.write_series(
        _NETWORK, {"generators": {"p_max_pu": {"wind": [0.7, 0.8, 0.9]}}}, title="set wind"
    )
    path = _write_file(tmp_path, "timestep,gas,wind,\r\nt0,1,,\r\nt1,2,,\r\nt2,3, ,\r\n,,,\r\n")

    # Act
    summary = project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert [item.component_name for item in summary.changed] == ["gas"]
    assert _find_held("wind") == [0.7, 0.8, 0.9]


def test_a_file_whose_columns_are_all_empty_names_no_series(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    path = _write_file(tmp_path, "timestep,gas,wind\nt0,,\nt1,,\nt2,,\n")

    # Act
    with pytest.raises(MalformedSeriesChangeError) as malformed:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert str(malformed.value).endswith("it names no series to write or remove")


@pytest.mark.parametrize(
    ("text", "reason"),
    [
        (
            "timestep,gas,wind\nt0,1,1\nt1,2\nt2,3,3\n",
            "Line: 3: Expected Number of Columns: 3 Found: 2",
        ),
        ('timestep,gas\nt0,1\nt1,"2\nt2,3\n', "Line: 3: Value with unterminated quote found."),
        ("", "it holds no header row"),
    ],
    ids=["short-row", "open-quote", "empty"],
)
def test_a_file_that_cannot_be_read_as_csv_is_refused(
    project: Project, tmp_path: Path, text: str, reason: str
) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_file(tmp_path, text)

    # Act
    with pytest.raises(UnreadableSeriesFileError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert str(refused.value).endswith(reason)
    assert "p_max_pu.csv" in str(refused.value)
    assert _read_current_version_id() == before


def test_a_file_that_is_not_utf_8_is_refused(project: Project, tmp_path: Path) -> None:
    # Arrange
    path = tmp_path / "p_max_pu.csv"
    path.write_bytes("timestep,gas\nt0,1\nt1,2\nt2,3\n".encode("utf-16"))

    # Act
    with pytest.raises(UnreadableSeriesFileError):
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")


def test_a_file_the_ui_exports_reads_back_as_unchanged(project: Project, tmp_path: Path) -> None:
    # Arrange
    held: dict[str, list[ExtendedFloat]] = {
        "gas": [0.1, 1 / 3, 1e-7],
        "=peak": ["NaN", "Infinity", "-Infinity"],
        "load [MW]": [1e21, -0.0, 5.0],
    }
    project.write_series(_NETWORK, {"generators": {"p_max_pu": held}}, title="set")
    before = _read_current_version_id()
    exported = project.read_series_csv(
        _NETWORK,
        url_token="generators",
        attribute="p_max_pu",
        component_names=_GENERATORS,
        version_id=before,
    )
    path = tmp_path / "p_max_pu.csv"
    path.write_bytes(b"".join(exported.iterate_csv()))
    assert "[" in path.read_text(encoding="utf-8").splitlines()[0]

    # Act
    summary = project.write_series(_NETWORK, [_build_source(path)], title="read back")

    # Assert
    assert not summary.created
    assert summary.changed == ()
    assert {item.component_name for item in summary.unchanged} == {"gas", "=peak", "load [MW]"}
    assert _read_current_version_id() == before


def test_a_file_name_that_reads_as_a_glob_is_read_as_itself(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    _write_file(tmp_path, "timestep,gas\nt0,9\nt1,9\nt2,9\n", "d.csv")
    path = _write_file(tmp_path, "timestep,gas\nt0,1\nt1,2\nt2,3\n", "[data].csv")

    # Act
    project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert _find_held("gas") == [1.0, 2.0, 3.0]


def test_a_unit_is_dropped_only_from_the_end_of_a_header(project: Project, tmp_path: Path) -> None:
    # Arrange
    held: dict[str, list[ExtendedFloat]] = {"load[": [1.0, 2.0, 3.0], "load": [4.0, 5.0, 6.0]}
    project.write_series(_NETWORK, {"generators": {"p_max_pu": held}}, title="set")
    before = _read_current_version_id()
    exported = project.read_series_csv(
        _NETWORK,
        url_token="generators",
        attribute="p_max_pu",
        component_names=("load[", "load"),
        version_id=before,
    )
    path = tmp_path / "p_max_pu.csv"
    path.write_bytes(b"".join(exported.iterate_csv()))
    assert path.read_text(encoding="utf-8").startswith("timestep,load[ [")

    # Act
    summary = project.write_series(_NETWORK, [_build_source(path)], title="read back")

    # Assert
    assert not summary.created
    assert {item.component_name for item in summary.unchanged} == {"load[", "load"}


def _add_long_network(name: str, timesteps: int) -> tuple[str, ...]:
    labels = tuple(f"t{index}" for index in range(timesteps))
    get_warehouse().networks.add(_build_network(name, labels), "create network")
    return labels


@pytest.mark.parametrize(
    ("column", "reason"),
    [(0, "not utf-8 encoded"), (1, "not utf-8 encoded")],
    ids=["label", "value"],
)
def test_a_byte_that_is_not_utf_8_past_the_sniffed_text_is_refused_without_the_folder(
    project: Project, tmp_path: Path, column: int, reason: str
) -> None:
    # Arrange
    labels = _add_long_network("long", 3_000)
    rows = [b"timestep,gas,wind"] + [f"{label},1,2".encode() for label in labels]
    cells = rows[2_500].split(b",")
    cells[column] += b"\xff"
    rows[2_500] = b",".join(cells)
    folder = tmp_path / "import-folder"
    folder.mkdir()
    path = folder / "p_max_pu.csv"
    path.write_bytes(b"\n".join(rows) + b"\n")
    source = SeriesCsvFile(path, "generators", "p_max_pu", labels, frozenset(_GENERATORS))
    before = _read_current_version_id("long")

    # Act
    with pytest.raises(UnreadableSeriesFileError) as refused:
        project.write_series("long", [source], title="from a file")

    # Assert
    message = str(refused.value)
    assert reason in message
    assert "import-folder" not in message
    assert "=" not in message.split(": ", 1)[1]
    assert _read_current_version_id("long") == before


def _write_wide_file(path: Path, delimiter: str, names: Collection[str], value: str) -> Path:
    cells = delimiter + delimiter.join([value] * len(names))
    path.write_text(
        delimiter.join(("timestep", *names)) + "".join(f"\n{label}{cells}" for label in _TIMESTEPS),
        encoding="utf-8",
    )
    return path


@pytest.mark.parametrize(
    ("delimiter", "names"),
    [
        ("|", tuple(f"gen_{index}" for index in range(400))),
        (",", tuple(f"generator_{index:04d}_" + "x" * 60 for index in range(2_000))),
    ],
    ids=["record-past-the-sample", "header-past-the-field-limit"],
)
def test_the_delimiter_of_a_wide_file_is_found(
    project: Project, tmp_path: Path, delimiter: str, names: tuple[str, ...]
) -> None:
    # Arrange
    get_warehouse().networks.add(_build_network("wide", _TIMESTEPS, names), "create network")
    path = _write_wide_file(tmp_path / "wide.csv", delimiter, names, "0.25")
    source = SeriesCsvFile(path, "generators", "p_max_pu", _TIMESTEPS, frozenset(names))

    # Act
    summary = project.write_series("wide", [source], title="from a file")

    # Assert
    assert len(summary.changed) == len(names)
    assert _find_held(names[-1], "wide") == [0.25, 0.25, 0.25]


def test_an_empty_label_reads_as_the_empty_timestep_and_a_blank_row_as_padding(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    timesteps = ("", "t1")
    get_warehouse().networks.add(_build_network("unnamed", timesteps), "create network")
    path = _write_file(tmp_path, "timestep,gas\n,1\nt1,2\n,\n")
    source = SeriesCsvFile(path, "generators", "p_max_pu", timesteps, frozenset(_GENERATORS))

    # Act
    project.write_series("unnamed", [source], title="from a file")

    # Assert
    assert _find_held("gas", "unnamed") == [1.0, 2.0]


@pytest.mark.parametrize(
    ("text", "refusal", "reason"),
    [
        ("timestep,gas\nt1,2\n", SeriesFileTimestepsMismatchError, "no row holds the timestep ''"),
        (
            "timestep,gas,wind\n,1,\n,,2\nt1,2,3\n",
            SeriesFileTimestepsMismatchError,
            "'' is on 2 rows",
        ),
        (
            "timestep,gas,wind\n,1,\nt1,2,3\n",
            SeriesFileNotANumberError,
            "the cell at timestep '' in column 3 ('wind')",
        ),
    ],
    ids=["missing", "repeated", "blank-cell"],
)
def test_an_empty_label_that_does_not_fit_the_axis_is_refused(
    project: Project, tmp_path: Path, text: str, refusal: type[Exception], reason: str
) -> None:
    # Arrange
    timesteps = ("", "t1")
    get_warehouse().networks.add(_build_network("unnamed", timesteps), "create network")
    path = _write_file(tmp_path, text)
    source = SeriesCsvFile(path, "generators", "p_max_pu", timesteps, frozenset(_GENERATORS))
    before = _read_current_version_id("unnamed")

    # Act
    with pytest.raises(refusal) as refused:
        project.write_series("unnamed", [source], title="from a file")

    # Assert
    assert reason in str(refused.value)
    assert _read_current_version_id("unnamed") == before


def test_a_column_with_values_but_no_header_is_refused(project: Project, tmp_path: Path) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_file(tmp_path, "timestep,gas,\nt0,1,5\nt1,2,\nt2,3,\n")

    # Act
    with pytest.raises(SeriesFileComponentNotFoundError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "column 3 holds values but no header" in str(refused.value)
    assert _read_current_version_id() == before


def test_an_empty_label_whose_row_is_blank_across_a_whole_batch_is_refused(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    timesteps = ("", "t1")
    names = tuple(f"gen_{index}" for index in range(_COLUMNS_PAST_A_BATCH))
    get_warehouse().networks.add(_build_network("unnamed", timesteps, names), "create network")
    blank = "," * (len(names) - 1)
    path = _write_file(
        tmp_path,
        ",".join(("timestep", *names)) + f"\n{blank},1\nt1," + ",".join(["2"] * len(names)),
    )
    source = SeriesCsvFile(path, "generators", "p_max_pu", timesteps, frozenset(names))
    staging_space = SeriesStagingSpace(
        get_object_store(), DuckdbLimits(_SMALL_STAGING_LIMIT_BYTES, tmp_path / "duckdb-temp")
    )
    bounded = Project.build_factory(get_warehouse(), staging_space).get(_PROJECT)
    before = _read_current_version_id("unnamed")

    # Act
    with pytest.raises(SeriesFileNotANumberError) as refused:
        bounded.write_series("unnamed", [source], title="from a file")

    # Assert
    assert "the cell at timestep '' in column 2 ('gen_0') holds no number" in str(refused.value)
    assert _read_current_version_id("unnamed") == before


def test_a_semicolon_file_whose_header_alone_fills_the_sample_is_read_on_semicolons(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    names = tuple(f"plant_{index:04d}" for index in range(400))
    get_warehouse().networks.add(_build_network("wide", _TIMESTEPS, names), "create network")
    cells = ";" + ";".join(["1,5"] * len(names))
    path = _write_file(
        tmp_path,
        ";".join(("Time, UTC", *names)) + "".join(f"\n{label}{cells}" for label in _TIMESTEPS),
    )
    assert len(path.read_text(encoding="utf-8").splitlines()[0]) > 4_096
    source = SeriesCsvFile(path, "generators", "p_max_pu", _TIMESTEPS, frozenset(names))

    # Act
    project.write_series("wide", [source], title="from a file")

    # Assert
    assert _find_held(names[-1], "wide") == [1.5, 1.5, 1.5]


def test_a_row_longer_than_duckdbs_default_line_size_is_read(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    long_cell = "0." + "3" * 1_100_000
    path = _write_file(tmp_path, f"timestep,gas,wind\nt0,{long_cell},{long_cell}\nt1,1,2\nt2,3,4\n")
    assert len(path.read_bytes().splitlines()[1]) > 2_000_000

    # Act
    project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert _find_held("gas") == [1 / 3, 1.0, 3.0]
    assert _find_held("wind") == [1 / 3, 2.0, 4.0]


def test_the_ui_template_of_an_axis_with_the_empty_timestep_names_no_series(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    timesteps = ("", "t1")
    get_warehouse().networks.add(_build_network("unnamed", timesteps), "create network")
    path = _write_file(tmp_path, "timestep,gas\n,\nt1,\n")
    source = SeriesCsvFile(path, "generators", "p_max_pu", timesteps, frozenset(_GENERATORS))

    # Act
    with pytest.raises(MalformedSeriesChangeError) as malformed:
        project.write_series("unnamed", [source], title="from a file")

    # Assert
    assert str(malformed.value).endswith("it names no series to write or remove")


@pytest.mark.parametrize(
    ("timesteps", "text", "reason"),
    [
        (("", "t1"), "timestep,gas\n,\nt1,2\n", "the cell at timestep '' in column 2 ('gas')"),
        (
            ("", "t1", "t2"),
            "timestep,gas\n,\nt1,\nt2,3\n",
            "the cell at timestep 't1' in column 2 ('gas')",
        ),
    ],
    ids=["empty-label-blank", "after-a-blank-empty-label"],
)
def test_a_blank_cell_is_named_by_its_own_timestep(
    project: Project, tmp_path: Path, timesteps: tuple[str, ...], text: str, reason: str
) -> None:
    # Arrange
    get_warehouse().networks.add(_build_network("unnamed", timesteps), "create network")
    path = _write_file(tmp_path, text)
    source = SeriesCsvFile(path, "generators", "p_max_pu", timesteps, frozenset(_GENERATORS))

    # Act
    with pytest.raises(SeriesFileNotANumberError) as refused:
        project.write_series("unnamed", [source], title="from a file")

    # Assert
    assert reason in str(refused.value)


def test_a_header_with_a_quote_that_is_never_closed_is_refused(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    path = _write_file(tmp_path, 'timestep,"gas\nt0,1\nt1,2\nt2,3\n')

    # Act
    with pytest.raises(UnreadableSeriesFileError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "p_max_pu.csv" in str(refused.value)


def _build_bounded_project(tmp_path: Path) -> Project:
    staging_space = SeriesStagingSpace(
        get_object_store(), DuckdbLimits(_SMALL_STAGING_LIMIT_BYTES, tmp_path / "duckdb-temp")
    )
    return Project.build_factory(get_warehouse(), staging_space).get(_PROJECT)


def test_a_quote_inside_a_header_is_part_of_the_name(project: Project, tmp_path: Path) -> None:
    # Arrange
    names = ('Pipe 5"', "gas")
    get_warehouse().networks.add(_build_network("pipes", _TIMESTEPS, names), "create network")
    long_cell = "0." + "3" * 1_700_000
    path = _write_file(
        tmp_path,
        'timestep,Pipe 5",gas'
        + "".join(f"\n{label},{long_cell},{long_cell}" for label in _TIMESTEPS),
    )
    assert path.stat().st_size > 10_000_000
    source = SeriesCsvFile(path, "generators", "p_max_pu", _TIMESTEPS, frozenset(names))

    # Act
    _build_bounded_project(tmp_path).write_series("pipes", [source], title="from a file")

    # Assert
    assert _find_held('Pipe 5"', "pipes") == [1 / 3] * 3


def test_a_row_the_memory_limit_cannot_read_is_refused_without_the_folder(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    folder = tmp_path / "import-folder"
    folder.mkdir()
    long_cell = "0." + "3" * 10_000_000
    path = _write_file(folder, f"timestep,gas\nt0,{long_cell}\nt1,1\nt2,2\n")
    before = _read_current_version_id()

    # Act
    with pytest.raises(UnreadableSeriesFileError) as refused:
        _build_bounded_project(tmp_path).write_series(
            _NETWORK, [_build_source(path)], title="from a file"
        )

    # Assert
    assert "memory" in str(refused.value)
    assert "import-folder" not in str(refused.value)
    assert _read_current_version_id() == before


def test_a_name_holding_a_carriage_return_reads_back_as_unchanged(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    names = ("north\rsouth", "gas")
    get_warehouse().networks.add(_build_network("split", _TIMESTEPS, names), "create network")
    held: dict[str, list[ExtendedFloat]] = {"north\rsouth": [1.0, 2.0, 3.0], "gas": [4.0, 5.0, 6.0]}
    project.write_series("split", {"generators": {"p_max_pu": held}}, title="set")
    before = _read_current_version_id("split")
    exported = project.read_series_csv(
        "split",
        url_token="generators",
        attribute="p_max_pu",
        component_names=names,
        version_id=before,
    )
    path = tmp_path / "p_max_pu.csv"
    path.write_bytes(b"".join(exported.iterate_csv()))
    assert b'"north\rsouth' in path.read_bytes()
    source = SeriesCsvFile(path, "generators", "p_max_pu", _TIMESTEPS, frozenset(names))

    # Act
    summary = project.write_series("split", [source], title="read back")

    # Assert
    assert not summary.created
    assert {item.component_name for item in summary.unchanged} == set(names)


def test_a_quoted_decimal_comma_makes_a_semicolon_file(project: Project, tmp_path: Path) -> None:
    # Arrange
    timesteps = ("Jan 1 2026", "Jan 2 2026")
    get_warehouse().networks.add(_build_network("dated", timesteps), "create network")
    path = _write_file(tmp_path, 'Time, UTC;gas\nJan 1 2026;"1,5"\nJan 2 2026;"2,5"\n')
    source = SeriesCsvFile(path, "generators", "p_max_pu", timesteps, frozenset(_GENERATORS))

    # Act
    project.write_series("dated", [source], title="from a file")

    # Assert
    assert _find_held("gas", "dated") == [1.5, 2.5]


def test_a_cell_is_trimmed_of_the_whitespace_the_ui_trims(project: Project, tmp_path: Path) -> None:
    # Arrange
    path = _write_file(
        tmp_path,
        "timestep,gas,wind\nt0,1 , \nt1, 2　, \nt2,3﻿, \n",
    )

    # Act
    summary = project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert [item.component_name for item in summary.changed] == ["gas"]
    assert _find_held("gas") == [1.0, 2.0, 3.0]
    assert _find_held("wind") is None


def test_the_first_blank_cell_of_a_column_is_named_in_axis_order(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    path = _write_file(tmp_path, "timestep,gas,wind\nt2,1,\nt0,1,\nt1,1,3\n")

    # Act
    with pytest.raises(SeriesFileNotANumberError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "the cell at timestep 't0' in column 3 ('wind')" in str(refused.value)


def test_a_quote_inside_a_header_of_a_semicolon_file_is_part_of_the_name(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    names = ('Pipe 5"', "gas")
    get_warehouse().networks.add(_build_network("pipes", _TIMESTEPS, names), "create network")
    path = _write_file(
        tmp_path,
        'timestep;Pipe 5";gas' + "".join(f"\n{label};1,5;2,5" for label in _TIMESTEPS),
    )
    source = SeriesCsvFile(path, "generators", "p_max_pu", _TIMESTEPS, frozenset(names))

    # Act
    project.write_series("pipes", [source], title="from a file")

    # Assert
    assert _find_held('Pipe 5"', "pipes") == [1.5, 1.5, 1.5]


def test_a_name_that_is_one_quote_is_read_from_a_cell_of_four_in_a_semicolon_file(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    names = ('"', "gas")
    get_warehouse().networks.add(_build_network("quotes", _TIMESTEPS, names), "create network")
    path = _write_file(
        tmp_path,
        'timestep;"""";gas' + "".join(f"\n{label};1,5;2,5" for label in _TIMESTEPS),
    )
    source = SeriesCsvFile(path, "generators", "p_max_pu", _TIMESTEPS, frozenset(names))

    # Act
    project.write_series("quotes", [source], title="from a file")

    # Assert
    assert _find_held('"', "quotes") == [1.5, 1.5, 1.5]


_COPY_CHUNK_BYTES = 1024 * 1024

_QUOTES_PAST_A_CHUNK = 1024 * 1024

_FAST_SECONDS = 5.0
"""Well above what each read below takes, and well below the minutes a scan that grows a
buffer for each quote of the run, or backtracks over each digit, takes."""


def test_a_run_of_doubled_quotes_across_the_copys_chunk_is_read_whole_and_quickly(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    pairs = (_COPY_CHUNK_BYTES + _QUOTES_PAST_A_CHUNK) // 2
    quoted_label = "xy" + '"' * pairs + "\r\nz"
    timesteps = ("t0", quoted_label, "t2")
    get_warehouse().networks.add(_build_network("quoted", timesteps), "create network")
    path = _write_file(tmp_path, f'timestep,gas\nt0,1\n"xy{'""' * pairs}\r\nz",2\nt2,3\n')
    source = SeriesCsvFile(path, "generators", "p_max_pu", timesteps, frozenset(_GENERATORS))

    # Act
    started = time.monotonic()
    project.write_series("quoted", [source], title="from a file")
    elapsed = time.monotonic() - started

    # Assert
    assert _find_held("gas", "quoted") == [1.0, 2.0, 3.0]
    assert elapsed < _FAST_SECONDS, f"the write took {elapsed:.1f} s"


def test_a_long_run_of_digits_in_the_sniffed_sample_is_read_quickly(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    path = _write_file(tmp_path, "Time, UTC;gas\n" + "1" * 24_000 + "x,a;1\n")

    # Act
    started = time.monotonic()
    with pytest.raises(SeriesFileTimestepsMismatchError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")
    elapsed = time.monotonic() - started

    # Assert
    assert "is not a timestep of this network" in str(refused.value)
    assert elapsed < _FAST_SECONDS, f"the refusal took {elapsed:.1f} s"
