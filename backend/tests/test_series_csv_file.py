from __future__ import annotations

import math
from collections.abc import Collection
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import SeriesChangeRefusedError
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

from tz_ps_conductor import InlineSeriesPatch, MalformedSeriesChangeError, Project
from tz_ps_conductor.dependencies import get_warehouse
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

_KEY = NetworkKey(project=_PROJECT, name=_NETWORK)

_TIMESTEPS = ("t0", "t1", "t2")

_GENERATORS = ("gas", "wind", "Gas", "load", "load [MW]", "=peak")


def _build_network(name: str = _NETWORK, timesteps: tuple[str, ...] = _TIMESTEPS) -> NetworkModel:
    network = NetworkModel(
        project_name=_PROJECT,
        name=name,
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=timesteps,
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name="zone_1"))
    for name in _GENERATORS:
        # Splatted: ComponentModel carries its attributes as extras.
        attributes: dict[str, Any] = {"component_type": "Generator", "name": name, "bus": "zone_1"}
        network.add_or_replace(ComponentModel(**attributes))
    return network


def _read_current_version_id() -> VersionId:
    return get_warehouse().networks.get_record(_KEY).version.version_id


def _find_held(name: str) -> list[float] | None:
    held = get_warehouse().networks.get_version(_KEY)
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


def test_a_file_that_splits_evenly_on_semicolons_is_read_on_them_whatever_the_sniffer_guesses(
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
    "text",
    [
        "timestep,gas,wind\nt0,1,1\nt1,2\nt2,3,3\n",
        'timestep,gas\nt0,1\nt1,"2\nt2,3\n',
        "",
    ],
    ids=["short-row", "open-quote", "empty"],
)
def test_a_file_that_cannot_be_read_as_csv_is_refused(
    project: Project, tmp_path: Path, text: str
) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_file(tmp_path, text)

    # Act
    with pytest.raises(UnreadableSeriesFileError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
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
