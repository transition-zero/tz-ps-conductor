import time
from pathlib import Path

import pytest
from tz_ps_http.mcp.errors import PathOutsideImportFolderError, TimeAxisError
from tz_ps_http.mcp.time_axis import (
    MAX_TIMESTEPS,
    TimeCsv,
    TimeSpan,
    build_span_labels,
    read_csv_labels,
    read_timesteps,
)


def _span(**fields: object) -> TimeSpan:
    return TimeSpan.model_validate(
        {
            "start": "2030-01-01T00:00",
            "connector": "for",
            "step": "hourly",
            "length": 1,
            "length_unit": "days",
            **fields,
        }
    )


def test_an_hourly_day_stops_before_the_next_midnight() -> None:
    # Act
    labels = build_span_labels(_span())

    # Assert
    assert labels[0] == "2030-01-01 00:00"
    assert labels[-1] == "2030-01-01 23:00"
    assert len(labels) == 24


def test_an_hourly_year_covers_every_hour_and_not_the_next_new_year() -> None:
    # Act
    labels = build_span_labels(_span(length=1, length_unit="years"))
    leap = build_span_labels(_span(start="2024-01-01T00:00", length=1, length_unit="years"))

    # Assert
    assert len(labels) == 365 * 24
    assert labels[-1] == "2030-12-31 23:00"
    assert len(leap) == 366 * 24
    assert leap[-1] == "2024-12-31 23:00"


def test_a_monthly_step_keeps_the_start_day_after_a_short_month() -> None:
    # Act
    labels = build_span_labels(
        _span(start="2030-01-31T00:00", length=3, length_unit="months", step="monthly")
    )

    # Assert
    assert labels == ["2030-01-31 00:00", "2030-02-28 00:00", "2030-03-31 00:00"]


def test_until_a_date_keeps_that_day_and_until_a_time_keeps_that_step() -> None:
    # Act
    days = build_span_labels(
        _span(connector="until", until="2030-01-03", step="daily", length=None, length_unit=None)
    )
    hours = build_span_labels(
        _span(connector="until", until="2030-01-01T05:00", length=None, length_unit=None)
    )

    # Assert
    assert days == ["2030-01-01 00:00", "2030-01-02 00:00", "2030-01-03 00:00"]
    assert hours[-1] == "2030-01-01 05:00"
    assert len(hours) == 6


def test_a_custom_step_uses_every_and_its_unit() -> None:
    # Act
    labels = build_span_labels(
        _span(
            step="custom",
            every=15,
            every_unit="minutes",
            length=2,
            length_unit="hours",
        )
    )

    # Assert
    assert labels[0] == "2030-01-01 00:00"
    assert labels[1] == "2030-01-01 00:15"
    assert labels[-1] == "2030-01-01 01:45"
    assert len(labels) == 8


def test_a_weekly_step_is_seven_days() -> None:
    # Act
    labels = build_span_labels(_span(step="weekly", length=3, length_unit="weeks"))

    # Assert
    assert labels == ["2030-01-01 00:00", "2030-01-08 00:00", "2030-01-15 00:00"]


@pytest.mark.parametrize(
    ("fields", "message"),
    [
        ({"start": "January"}, "YYYY-MM-DDTHH:MM"),
        (
            {"connector": "until", "until": "2029-12-31", "step": "daily"},
            "before the start",
        ),
        ({"step": "custom", "every": 7, "every_unit": "minutes"}, "1, 5, 10, 15, 20 or 30"),
        ({"step": "hourly", "every": 2, "every_unit": "hours"}, "leave every"),
        ({"length": 1, "length_unit": "minutes"}, "length is in"),
        ({"length": 100_001, "length_unit": "hours"}, "100,000"),
    ],
)
def test_a_span_that_cannot_be_built_is_refused(fields: dict[str, object], message: str) -> None:
    # Act
    with pytest.raises(TimeAxisError, match=message):
        build_span_labels(_span(**fields))


def test_one_call_passes_a_single_way_to_name_the_axis() -> None:
    # Act
    with pytest.raises(TimeAxisError, match="one time axis"):
        read_timesteps(["2030-01-01 00:00"], _span(), None, allowed_folder=Path("."))


def test_a_csv_column_is_read_by_its_header_or_its_number(tmp_path: Path) -> None:
    # Arrange
    file = tmp_path / "axis.csv"
    file.write_text(
        "name,timestep\nzone,2030-01-01 00:00\nzone,2030-01-01 01:00\n",
        encoding="utf-8",
    )

    # Act
    by_name = read_csv_labels(file, "timestep")
    by_number = read_csv_labels(file, 2)

    # Assert
    assert by_name == ["2030-01-01 00:00", "2030-01-01 01:00"]
    assert by_number == by_name


def test_a_csv_header_that_is_not_a_date_is_skipped_and_a_repeat_is_refused(
    tmp_path: Path,
) -> None:
    # Arrange
    skipped = tmp_path / "skipped.csv"
    skipped.write_text("snapshot\n2030-01-01\n2030-01-02\n", encoding="utf-8")
    repeated = tmp_path / "repeated.csv"
    repeated.write_text("timestep\n2030-01-01\n2030-01-01\n", encoding="utf-8")

    # Act
    labels = read_csv_labels(skipped, 1)

    # Assert
    assert labels == ["2030-01-01", "2030-01-02"]
    with pytest.raises(TimeAxisError, match="repeats"):
        read_csv_labels(repeated, "timestep")


@pytest.mark.parametrize("column", ["solar", 2])
def test_a_csv_column_of_decimal_numbers_is_refused_as_values(
    tmp_path: Path, column: str | int
) -> None:
    # Arrange
    file = tmp_path / "series.csv"
    file.write_text("timestep,solar\nt1,0.5\nt2,0.75\nt3,1\n", encoding="utf-8")

    # Act
    with pytest.raises(TimeAxisError) as refused:
        read_csv_labels(file, column)

    # Assert
    assert "Row 2 holds 0.5" in str(refused.value)
    assert "values, not timestep labels" in str(refused.value)


@pytest.mark.parametrize("column", ["solar", 2])
def test_a_semicolon_csv_column_of_decimal_comma_numbers_is_refused_as_values(
    tmp_path: Path, column: str | int
) -> None:
    # Arrange
    file = tmp_path / "series.csv"
    file.write_text("timestep;solar\nt1;0,5\nt2;0,75\nt3;1\n", encoding="utf-8")

    # Act
    with pytest.raises(TimeAxisError) as refused:
        read_csv_labels(file, column)

    # Assert
    assert "Row 2 holds 0,5" in str(refused.value)


def test_extreme_exponents_keep_their_exact_integrality(tmp_path: Path) -> None:
    file = tmp_path / "axis.csv"
    file.write_text("hour\n1e9999\n")
    assert read_csv_labels(file, 1) == ["1e9999"]
    file.write_text("hour\n1e99999999999999999999\n")
    with pytest.raises(TimeAxisError, match="Row 2 holds 1e99999999999999999999"):
        read_csv_labels(file, 1)
    file.write_text("hour\n1e-324\n")
    with pytest.raises(TimeAxisError, match="Row 2 holds 1e-324"):
        read_csv_labels(file, 1)


def test_a_text_cell_above_a_csv_column_of_whole_numbers_is_a_header(tmp_path: Path) -> None:
    # Arrange
    file = tmp_path / "axis.csv"
    file.write_text("hour\n1\n2\n3\n", encoding="utf-8")

    # Act
    labels = read_csv_labels(file, 1)

    # Assert
    assert labels == ["1", "2", "3"]


def test_a_csv_column_of_whole_numbers_with_no_header_is_read_as_labels(tmp_path: Path) -> None:
    # Arrange
    file = tmp_path / "axis.csv"
    file.write_text("1\n2\n3.0\n", encoding="utf-8")

    # Act
    labels = read_csv_labels(file, 1)

    # Assert
    assert labels == ["1", "2", "3.0"]


def test_a_list_of_timesteps_that_repeats_a_label_is_refused(tmp_path: Path) -> None:
    with pytest.raises(TimeAxisError, match="'b' is named more than once"):
        read_timesteps(["a", "b", "c", "b"], None, None, allowed_folder=tmp_path)


def test_a_semicolon_file_with_a_decimal_comma_is_split_on_the_semicolon(
    tmp_path: Path,
) -> None:
    # Arrange
    file = tmp_path / "axis.csv"
    file.write_text(
        "timestep;value\n2030-01-01 00:00;1,5\n2030-01-02 00:00;2,5\n", encoding="utf-8"
    )

    # Act
    labels = read_csv_labels(file, "timestep")

    # Assert
    assert labels == ["2030-01-01 00:00", "2030-01-02 00:00"]


def test_a_missing_csv_is_refused() -> None:
    with pytest.raises(TimeAxisError, match="no CSV file"):
        read_csv_labels(Path("/no/such/axis.csv"), 1)


def test_a_csv_outside_the_import_folder_is_refused_before_it_is_read(tmp_path: Path) -> None:
    # Arrange
    folder = tmp_path / "imports"
    folder.mkdir()
    outside = tmp_path / "axis.csv"
    outside.write_text("timestep\n2030-01-01 00:00\n", encoding="utf-8")
    outside.chmod(0)
    escaping = TimeCsv(path=str(folder / ".." / "axis.csv"), column=1)

    # Act / Assert
    with pytest.raises(PathOutsideImportFolderError):
        read_timesteps(None, None, escaping, allowed_folder=folder)


def test_a_column_chosen_by_its_header_never_reads_the_header_as_a_label(
    tmp_path: Path,
) -> None:
    # Arrange
    file = tmp_path / "axis.csv"
    file.write_text("axis,value\nt1,10\nt2,20\n", encoding="utf-8")

    # Act
    labels = read_csv_labels(file, "axis")

    # Assert
    assert labels == ["t1", "t2"]


def test_a_label_holding_a_nul_is_refused_by_its_row(tmp_path: Path) -> None:
    # Arrange
    file = tmp_path / "axis.csv"
    file.write_text("timestep\n2030-01-01\n2030-01-02\x00\n", encoding="utf-8")

    # Act
    with pytest.raises(TimeAxisError) as refused:
        read_csv_labels(file, "timestep")

    # Assert
    assert "Row 3" in str(refused.value)


def test_blank_lines_after_the_last_label_do_not_count_against_the_row_limit(
    tmp_path: Path,
) -> None:
    # Arrange
    file = tmp_path / "series.csv"
    file.write_text("timestep\nt1\nt2\nt3\n" + "\n" * MAX_TIMESTEPS, encoding="utf-8")

    # Act
    labels = read_csv_labels(file, "timestep")

    # Assert
    assert labels == ["t1", "t2", "t3"]


def test_a_csv_with_more_rows_than_an_axis_takes_is_refused_before_it_is_parsed(
    tmp_path: Path,
) -> None:
    # Arrange
    file = tmp_path / "series.csv"
    file.write_text("x\n" * (MAX_TIMESTEPS + 3), encoding="utf-8")

    # Act
    with pytest.raises(TimeAxisError) as refused:
        read_csv_labels(file, 1)

    # Assert
    assert "more rows" in str(refused.value)


def test_more_timesteps_than_an_axis_takes_are_refused(tmp_path: Path) -> None:
    # Arrange
    labels = [str(index) for index in range(MAX_TIMESTEPS + 1)]

    # Act
    with pytest.raises(TimeAxisError) as refused:
        read_timesteps(labels, None, None, allowed_folder=tmp_path)

    # Assert
    assert f"this axis has {MAX_TIMESTEPS + 1:,}" in str(refused.value)


def test_a_csv_named_relative_to_the_import_folder_is_read_from_it(tmp_path: Path) -> None:
    # Arrange
    folder = tmp_path / "mcp-imports"
    folder.mkdir()
    (folder / "axis.csv").write_text("timestep\n2030-01-01 00:00\n", encoding="utf-8")

    # Act
    labels = read_timesteps(None, None, TimeCsv(path="axis.csv", column=1), allowed_folder=folder)

    # Assert
    assert labels == ["2030-01-01 00:00"]


def test_a_long_cell_that_is_no_number_is_read_at_once(tmp_path: Path) -> None:
    # Arrange
    file = tmp_path / "axis.csv"
    file.write_text(f"hour;solar\n1;0,5\n{'1' * 20_000}x;1\n", encoding="utf-8")
    started = time.monotonic()

    # Act
    labels = read_csv_labels(file, 1)

    # Assert
    assert len(labels) == 3
    assert time.monotonic() - started < 1.0
