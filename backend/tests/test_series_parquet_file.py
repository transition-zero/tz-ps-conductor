from __future__ import annotations

import decimal
import math
from collections.abc import Collection
from pathlib import Path
from typing import Any, cast

import duckdb
import pyarrow
import pyarrow.parquet
import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    NetworkKey,
    NetworkModel,
    ProjectModel,
    VersionId,
)

from tz_ps_conductor import Project, series_parquet_file
from tz_ps_conductor.dependencies import get_warehouse
from tz_ps_conductor.errors import (
    SeriesFileComponentNotFoundError,
    SeriesFileNotANumberError,
    SeriesFileRepeatedComponentError,
    SeriesFileTimestepsMismatchError,
    UnreadableSeriesFileError,
)
from tz_ps_conductor.series_csv_file import SeriesCsvFile
from tz_ps_conductor.series_parquet_file import SeriesParquetFile
from tz_ps_conductor.series_patch import open_limited_connection

_PROJECT = "acme"

_NETWORK = "baseline"

_KEY = NetworkKey(project=_PROJECT, name=_NETWORK)

_TIMESTEPS = ("t0", "t1", "t2")

_GENERATORS = ("gas", "wind", "Gas", "load", "load [MW]", "solar", "hydro")

_LABELS = "(VALUES ('t0', 0), ('t1', 1), ('t2', 2)) AS rows(timestep, position)"


def _build_network(timesteps: tuple[str, ...] = _TIMESTEPS, name: str = _NETWORK) -> NetworkModel:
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


def _read_current_version_id(network: str = _NETWORK) -> VersionId:
    key = NetworkKey(project=_PROJECT, name=network)
    return get_warehouse().networks.get_record(key).version.version_id


def _find_held(name: str, network: str = _NETWORK) -> list[float] | None:
    held = get_warehouse().networks.get_version(NetworkKey(project=_PROJECT, name=network))
    component = held.network.find_component(ComponentKey(name=name, component_type="Generator"))
    assert component is not None
    parameter = component.find_parameter("p_max_pu")
    return None if parameter is None else list(parameter.values)


def _write_query(path: Path, query: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = duckdb.connect()
    try:
        connection.execute(f"COPY ({query}) TO '{path.as_posix()}' (FORMAT parquet)")
    finally:
        connection.close()
    return path


def _write_parquet(tmp_path: Path, columns: str, name: str = "p_max_pu.parquet") -> Path:
    """``columns`` is a select list over the three timesteps, ``timestep`` being the label."""
    return _write_query(tmp_path / name, f"SELECT {columns} FROM {_LABELS} ORDER BY position")


def _build_source(path: Path, component_names: Collection[str] = _GENERATORS) -> SeriesParquetFile:
    return SeriesParquetFile(path, "generators", "p_max_pu", _TIMESTEPS, frozenset(component_names))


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
    path = _write_parquet(
        tmp_path,
        "timestep, [0.1, 0.2, 0.3][position + 1]::DOUBLE AS gas, "
        "[1, 2, 3][position + 1]::DOUBLE AS wind",
    )

    # Act
    summary = project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert summary.version.parent_version_id == before
    assert _find_held("gas") == [0.1, 0.2, 0.3]
    assert _find_held("wind") == [1.0, 2.0, 3.0]


def test_a_parquet_file_writes_the_version_the_matching_csv_wrote(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    csv = tmp_path / "p_max_pu.csv"
    csv.write_text(
        "timestep,gas,wind [MW],load,solar,hydro\n"
        "t0,0.1,1,NaN,0.1,1.0131\nt1,0.2,2,Infinity,0.1,1.0131\nt2,0.3,3,-Infinity,0.1,1.0131\n",
        encoding="utf-8",
    )
    csv_source = SeriesCsvFile(csv, "generators", "p_max_pu", _TIMESTEPS, frozenset(_GENERATORS))
    project.write_series(_NETWORK, [csv_source], title="from a csv")
    before = _read_current_version_id()
    path = _write_parquet(
        tmp_path,
        "timestep, [0.1, 0.2, 0.3][position + 1]::DOUBLE AS gas, "
        '[1, 2, 3][position + 1]::DOUBLE AS "wind [MW]", '
        "['nan'::DOUBLE, 'inf'::DOUBLE, '-inf'::DOUBLE][position + 1] AS load, "
        "0.1::FLOAT AS solar, 1.0131::DECIMAL(38, 18) AS hydro",
    )

    # Act
    summary = project.write_series(_NETWORK, [_build_source(path)], title="from a parquet")

    # Assert
    assert not summary.created
    assert summary.changed == ()
    assert {item.component_name for item in summary.unchanged} == {
        "gas",
        "wind",
        "load",
        "solar",
        "hydro",
    }
    assert _read_current_version_id() == before
    held = _find_held("load")
    assert held is not None
    assert math.isnan(held[0])
    assert held[1:] == [math.inf, -math.inf]


def test_rows_in_any_order_write_each_value_at_its_timestep(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    path = _write_query(
        tmp_path / "p_max_pu.parquet",
        "SELECT * FROM (VALUES ('t2', 0.2), ('t0', 0.3), ('t1', 0.1)) AS rows(timestep, gas)",
    )

    # Act
    project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert _find_held("gas") == [0.3, 0.1, 0.2]


@pytest.mark.parametrize(
    "type_name",
    ["TINYINT", "SMALLINT", "INTEGER", "BIGINT", "UBIGINT", "HUGEINT", "FLOAT", "DOUBLE"]
    + ["DECIMAL(9, 0)"],
)
def test_a_column_of_any_numeric_type_is_written_as_numbers(
    project: Project, tmp_path: Path, type_name: str
) -> None:
    # Arrange
    path = _write_parquet(tmp_path, f"timestep, (position + 1)::{type_name} AS gas")

    # Act
    project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert _find_held("gas") == [1.0, 2.0, 3.0]


@pytest.mark.parametrize(
    "column",
    ["'a' AS wind", "(position = 1) AS wind", "[position] AS wind", "DATE '2020-01-01' AS wind"],
    ids=["text", "bool", "list", "date"],
)
def test_a_column_that_is_not_numeric_is_refused_and_nothing_is_written(
    project: Project, tmp_path: Path, column: str
) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_parquet(tmp_path, f"timestep, (position + 1)::DOUBLE AS gas, {column}")

    # Act
    with pytest.raises(SeriesFileNotANumberError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "column 3 ('wind')" in str(refused.value)
    assert "p_max_pu.parquet" in str(refused.value)
    assert _read_current_version_id() == before
    assert _find_held("gas") is None


def test_a_null_cell_among_values_is_refused_naming_its_timestep_and_column(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_parquet(
        tmp_path,
        "timestep, (position + 1)::DOUBLE AS gas, "
        "CASE WHEN position = 1 THEN NULL ELSE 1.0 END AS wind",
    )

    # Act
    with pytest.raises(SeriesFileNotANumberError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "timestep 't1'" in str(refused.value)
    assert "column 3 ('wind')" in str(refused.value)
    assert _read_current_version_id() == before
    assert _find_held("gas") is None


def test_the_first_null_cell_by_timestep_names_the_refusal(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    path = _write_query(
        tmp_path / "p_max_pu.parquet",
        "SELECT * FROM (VALUES ('t2', NULL), ('t0', NULL), ('t1', 5.0)) AS rows(timestep, gas)",
    )

    # Act
    with pytest.raises(SeriesFileNotANumberError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "timestep 't0'" in str(refused.value)


def test_a_column_of_nulls_writes_nothing(project: Project, tmp_path: Path) -> None:
    # Arrange
    project.write_series(
        _NETWORK, {"generators": {"p_max_pu": {"wind": [0.7, 0.8, 0.9]}}}, title="set wind"
    )
    path = _write_parquet(tmp_path, "timestep, (position + 1)::DOUBLE AS gas, NULL::DOUBLE AS wind")

    # Act
    summary = project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert [item.component_name for item in summary.changed] == ["gas"]
    assert _find_held("wind") == [0.7, 0.8, 0.9]


@pytest.mark.parametrize(
    ("labels", "reason"),
    [
        ("['t0', 't1', 't9'][position + 1]", "'t9' is not a timestep of this network"),
        ("['t0', 't1', 't1'][position + 1]", "'t1' is on 2 rows"),
        ("['T0', 't1', 't2'][position + 1]", "'T0' is not a timestep of this network"),
        ("CASE WHEN position = 2 THEN NULL ELSE timestep END", "no row holds the timestep 't2'"),
        ("position::VARCHAR", "'0' is not a timestep of this network"),
    ],
    ids=["unknown", "repeated", "case", "null", "other-labels"],
)
def test_a_label_that_does_not_fit_the_axis_is_refused_and_nothing_is_written(
    project: Project, tmp_path: Path, labels: str, reason: str
) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_parquet(tmp_path, f"{labels} AS timestep, 1.0 AS gas")

    # Act
    with pytest.raises(SeriesFileTimestepsMismatchError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert reason in str(refused.value)
    assert _read_current_version_id() == before


def test_a_row_with_no_label_that_holds_values_is_refused(project: Project, tmp_path: Path) -> None:
    # Arrange
    path = _write_query(
        tmp_path / "p_max_pu.parquet",
        "SELECT * FROM (VALUES ('t0', 1.0), ('t1', 2.0), ('t2', 3.0), (NULL, 4.0)) "
        "AS rows(timestep, gas)",
    )

    # Act
    with pytest.raises(SeriesFileTimestepsMismatchError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "a row holds values but no timestep" in str(refused.value)


def test_a_label_column_that_is_not_text_is_refused(project: Project, tmp_path: Path) -> None:
    # Arrange
    path = _write_parquet(tmp_path, "position AS timestep, 1.0 AS gas")

    # Act
    with pytest.raises(SeriesFileTimestepsMismatchError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "column 1" in str(refused.value)
    assert "INTEGER" in str(refused.value)


def test_a_header_that_names_no_component_is_refused(project: Project, tmp_path: Path) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_parquet(tmp_path, "timestep, 1.0 AS gas, 1.0 AS coal")

    # Act
    with pytest.raises(SeriesFileComponentNotFoundError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "column 3 ('coal')" in str(refused.value)
    assert _read_current_version_id() == before


def test_two_headers_naming_one_component_are_refused(project: Project, tmp_path: Path) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_parquet(tmp_path, 'timestep, 1.0 AS wind, 2.0 AS "wind [MW]"')

    # Act
    with pytest.raises(SeriesFileRepeatedComponentError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "columns 2 and 3 both name 'wind'" in str(refused.value)
    assert _read_current_version_id() == before


def test_names_that_differ_only_by_case_are_kept_apart(project: Project, tmp_path: Path) -> None:
    # Arrange
    # DuckDB renames the second such name as it writes, so the file is written with "gaz" and
    # its footer patched.
    path = _write_parquet(tmp_path, 'timestep, 1.0 AS "Gas", 2.0 AS gaz')
    path.write_bytes(path.read_bytes().replace(b"gaz", b"gas"))

    # Act
    project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert _find_held("Gas") == [1.0, 1.0, 1.0]
    assert _find_held("gas") == [2.0, 2.0, 2.0]


def test_a_unit_is_dropped_only_from_a_header_that_names_no_component(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    path = _write_parquet(tmp_path, 'timestep, 1.0 AS "wind [MW]", 4.0 AS "load [MW]"')

    # Act
    project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert _find_held("wind") == [1.0, 1.0, 1.0]
    assert _find_held("load [MW]") == [4.0, 4.0, 4.0]


def test_a_file_name_that_holds_glob_characters_reads_that_file_alone(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    _write_parquet(tmp_path, "timestep, 9.0 AS gas", "d.parquet")
    path = _write_parquet(tmp_path, "timestep, 1.0 AS gas", "[data].parquet")

    # Act
    project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert _find_held("gas") == [1.0, 1.0, 1.0]


def test_a_file_and_a_csv_are_written_as_one_version(project: Project, tmp_path: Path) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_parquet(tmp_path, "timestep, (position + 1)::DOUBLE AS gas")
    csv = tmp_path / "p_max_pu.csv"
    csv.write_text("timestep,wind\nt0,4\nt1,5\nt2,6\n", encoding="utf-8")
    csv_source = SeriesCsvFile(csv, "generators", "p_max_pu", _TIMESTEPS, frozenset(_GENERATORS))

    # Act
    summary = project.write_series(_NETWORK, [_build_source(path), csv_source], title="both")

    # Assert
    assert summary.version.parent_version_id == before
    assert _find_held("gas") == [1.0, 2.0, 3.0]
    assert _find_held("wind") == [4.0, 5.0, 6.0]


def test_a_file_that_is_not_parquet_is_refused(project: Project, tmp_path: Path) -> None:
    # Arrange
    before = _read_current_version_id()
    path = tmp_path / "p_max_pu.parquet"
    path.write_text("timestep,gas\nt0,1\nt1,2\nt2,3\n", encoding="utf-8")

    # Act
    with pytest.raises(UnreadableSeriesFileError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "p_max_pu.parquet" in str(refused.value)
    assert "/" not in str(refused.value)
    assert _read_current_version_id() == before


def test_a_file_that_does_not_exist_is_refused(project: Project, tmp_path: Path) -> None:
    # Act
    with pytest.raises(UnreadableSeriesFileError):
        project.write_series(
            _NETWORK, [_build_source(tmp_path / "missing.parquet")], title="from a file"
        )


@pytest.mark.parametrize(
    ("header", "held_name"),
    [("load [MW] [kW]", "load [MW]"), ("wind [MW]", "wind")],
    ids=["only-the-final-unit", "a-unit"],
)
def test_only_a_final_unit_is_dropped_from_a_header(
    project: Project, tmp_path: Path, header: str, held_name: str
) -> None:
    # Arrange
    path = _write_parquet(tmp_path, f'timestep, 1.0 AS "{header}"')

    # Act
    project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert _find_held(held_name) == [1.0, 1.0, 1.0]


def test_a_unit_with_no_space_before_it_is_not_dropped(project: Project, tmp_path: Path) -> None:
    # Arrange
    path = _write_parquet(tmp_path, 'timestep, 1.0 AS "wind[MW]"')

    # Act
    with pytest.raises(SeriesFileComponentNotFoundError):
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")


def test_an_empty_label_is_the_empty_timestep_and_a_null_label_is_padding(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    timesteps = ("", "t1")
    get_warehouse().networks.add(_build_network(timesteps, "unnamed"), "create network")
    path = _write_query(
        tmp_path / "p_max_pu.parquet",
        "SELECT * FROM (VALUES ('', 1.0), ('t1', 2.0), (NULL, NULL)) AS rows(timestep, gas)",
    )
    source = SeriesParquetFile(path, "generators", "p_max_pu", timesteps, frozenset(_GENERATORS))

    # Act
    project.write_series("unnamed", [source], title="from a file")

    # Assert
    assert _find_held("gas", "unnamed") == [1.0, 2.0]


@pytest.mark.parametrize(
    "rows",
    ["('t1', 2.0)", "('t1', 2.0), (NULL, NULL)"],
    ids=["no-row", "null-padding-only"],
)
def test_an_empty_timestep_that_no_row_holds_is_refused(
    project: Project, tmp_path: Path, rows: str
) -> None:
    # Arrange
    timesteps = ("", "t1")
    get_warehouse().networks.add(_build_network(timesteps, "unnamed"), "create network")
    path = _write_query(
        tmp_path / "p_max_pu.parquet",
        f"SELECT * FROM (VALUES {rows}) AS rows(timestep, gas)",
    )
    source = SeriesParquetFile(path, "generators", "p_max_pu", timesteps, frozenset(_GENERATORS))
    before = _read_current_version_id("unnamed")

    # Act
    with pytest.raises(SeriesFileTimestepsMismatchError) as refused:
        project.write_series("unnamed", [source], title="from a file")

    # Assert
    assert "no row holds the timestep ''" in str(refused.value)
    assert _read_current_version_id("unnamed") == before


@pytest.mark.parametrize(
    ("timesteps", "rows", "reason"),
    [
        (("t1",), "('t1', 2.0), ('', NULL)", "'' is not a timestep of this network"),
        (("", "t1"), "('', 1.0), ('', 2.0), ('t1', 3.0)", "'' is on 2 rows"),
    ],
    ids=["not-on-the-axis", "repeated"],
)
def test_an_explicit_empty_label_is_a_label_like_any_other(
    project: Project, tmp_path: Path, timesteps: tuple[str, ...], rows: str, reason: str
) -> None:
    # Arrange
    get_warehouse().networks.add(_build_network(timesteps, "unnamed"), "create network")
    path = _write_query(
        tmp_path / "p_max_pu.parquet",
        f"SELECT * FROM (VALUES {rows}) AS rows(timestep, gas)",
    )
    source = SeriesParquetFile(path, "generators", "p_max_pu", timesteps, frozenset(_GENERATORS))
    before = _read_current_version_id("unnamed")

    # Act
    with pytest.raises(SeriesFileTimestepsMismatchError) as refused:
        project.write_series("unnamed", [source], title="from a file")

    # Assert
    assert reason in str(refused.value)
    assert _read_current_version_id("unnamed") == before


def test_a_decimal_past_the_precision_duckdb_reads_is_refused(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    before = _read_current_version_id()
    path = tmp_path / "p_max_pu.parquet"
    pyarrow.parquet.write_table(
        pyarrow.table(
            {
                "timestep": list(_TIMESTEPS),
                "gas": pyarrow.array(
                    [decimal.Decimal("1.2"), decimal.Decimal("-1.2"), decimal.Decimal("2.5")],
                    type=pyarrow.decimal256(50, 1),
                ),
            }
        ),
        path,
    )

    # Act
    with pytest.raises(SeriesFileNotANumberError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "column 2 ('gas')" in str(refused.value)
    assert "50" in str(refused.value)
    assert _read_current_version_id() == before


def test_a_file_corrupt_past_its_footer_is_refused(project: Project, tmp_path: Path) -> None:
    # Arrange
    before = _read_current_version_id()
    path = _write_parquet(tmp_path, "timestep, 1.0 AS gas")
    corrupt = bytearray(path.read_bytes())
    corrupt[4] = 0xFF
    path.write_bytes(corrupt)

    # Act
    with pytest.raises(UnreadableSeriesFileError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "p_max_pu.parquet" in str(refused.value)
    assert "/" not in str(refused.value)
    assert _read_current_version_id() == before


def test_a_nested_column_is_named_as_not_numeric_beside_names_that_differ_by_case(
    project: Project, tmp_path: Path
) -> None:
    # Arrange
    path = tmp_path / "p_max_pu.parquet"
    pyarrow.parquet.write_table(
        pyarrow.table(
            {
                "timestep": list(_TIMESTEPS),
                "Gas": [1.0, 2.0, 3.0],
                "gas": [4.0, 5.0, 6.0],
                "wind": [[1.0], [2.0], [3.0]],
            }
        ),
        path,
    )

    # Act
    with pytest.raises(SeriesFileNotANumberError) as refused:
        project.write_series(_NETWORK, [_build_source(path)], title="from a file")

    # Assert
    assert "column 4 ('wind')" in str(refused.value)


def test_the_fields_of_a_wide_file_are_read_in_the_files_order(tmp_path: Path) -> None:
    # Arrange
    count = 5_000
    kinds = ("DOUBLE", "FLOAT", "DECIMAL(3,2)", "INTEGER")
    path = _write_query(
        tmp_path / "wide.parquet",
        "SELECT 't' || position AS timestep, "
        + ", ".join(f"1::{kinds[index % 4]} AS gen_{index}" for index in range(count))
        + " FROM range(3) AS rows(position)",
    )
    file = series_parquet_file._ParquetFile(path, path)
    limits = DuckdbLimits(256 * 1024 * 1024, tmp_path / "duckdb-temp")

    # Act
    with open_limited_connection(limits) as connection:
        reads = [series_parquet_file._read_fields(connection, file) for _ in range(30)]

    # Assert
    expected = [("timestep", "VARCHAR")] + [
        (f"gen_{index}", kinds[index % 4]) for index in range(count)
    ]
    assert all([(field.name, field.type) for field in read] == expected for read in reads)


class _SettingSpy:
    """Notes the connection's ``preserve_insertion_order`` as each schema read starts."""

    def __init__(self, connection: duckdb.DuckDBPyConnection) -> None:
        self.connection = connection
        self.preserved: list[bool] = []

    def execute(self, query: str) -> duckdb.DuckDBPyConnection:
        if "parquet_schema" in query:
            self.preserved.append(self.read_setting())
        return self.connection.execute(query)

    def read_setting(self) -> bool:
        found = self.connection.execute("SELECT current_setting('preserve_insertion_order')")
        return bool(found.fetchone()[0])  # type: ignore[index]


def test_the_schema_is_read_with_insertion_order_kept_and_the_setting_is_restored(
    tmp_path: Path,
) -> None:
    # Arrange
    path = _write_query(tmp_path / "p_max_pu.parquet", "SELECT 't0' AS timestep, 1.0 AS gas")
    file = series_parquet_file._ParquetFile(path, path)
    limits = DuckdbLimits(256 * 1024 * 1024, tmp_path / "duckdb-temp")

    # Act
    with open_limited_connection(limits) as connection:
        spy = _SettingSpy(connection)
        series_parquet_file._read_fields(cast("duckdb.DuckDBPyConnection", spy), file)
        restored = spy.read_setting()

    # Assert
    assert spy.preserved == [True]
    assert not restored
