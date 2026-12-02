"""Which file of a partition a series goes in."""

from __future__ import annotations

import pytest
from tz_ps_datawarehouse.adapters.outbound._series_files import (
    BYTES_PER_VALUE,
    TARGET_FILE_BYTES,
    build_document_group_plan,
    build_group_file_name,
    calculate_group,
    calculate_group_count,
    find_group_of_file,
    is_laid_out_in_groups,
    list_group_files_holding,
)
from tz_ps_models import SeriesIdentity

_VALUES_FOR_ONE_FILE = TARGET_FILE_BYTES // BYTES_PER_VALUE


def _parameter(component_name: str, length: int) -> dict[str, object]:
    return {
        "component_type": "Generator",
        "component_name": component_name,
        "attribute": "p_max_pu",
        "form": "parquet",
        "length": length,
    }


class TestHowManyFilesAPartitionIsWrittenAs:
    def test_a_small_partition_is_one_file(self) -> None:
        assert calculate_group_count(series_count=500, value_count=1_000) == 1

    def test_a_partition_is_split_once_it_passes_the_target_size(self) -> None:
        assert calculate_group_count(series_count=500, value_count=_VALUES_FOR_ONE_FILE + 1) == 2

    def test_a_partition_of_one_series_stays_one_file(self) -> None:
        """A series is never split between two files, so one series is one file however
        long it is."""
        assert calculate_group_count(series_count=1, value_count=_VALUES_FOR_ONE_FILE * 40) == 1

    def test_no_partition_asks_for_more_files_than_it_holds_series(self) -> None:
        assert calculate_group_count(series_count=3, value_count=_VALUES_FOR_ONE_FILE * 40) == 3


class TestWhichFileASeriesGoesIn:
    def test_a_component_keeps_its_file_whatever_else_the_partition_holds(self) -> None:
        """The whole point of a hash over a name order: adding a component moves no
        other component's series. The number is written out, so a change to the digest or
        to the byte order fails here rather than moving every stored series quietly."""
        assert calculate_group("Generator-7", 16) == 12

    def test_the_answer_is_within_the_file_count(self) -> None:
        assert all(0 <= calculate_group(f"gas-{number}", 8) < 8 for number in range(200))

    def test_a_single_file_partition_puts_every_series_in_file_zero(self) -> None:
        assert calculate_group("anything", 1) == 0

    def test_the_files_are_all_used(self) -> None:
        found = {calculate_group(f"gas-{number}", 4) for number in range(400)}

        assert found == {0, 1, 2, 3}


class TestTheFileName:
    def test_a_name_this_layout_wrote_reads_back_as_its_file(self) -> None:
        assert find_group_of_file(build_group_file_name(12, 3)) == 12

    @pytest.mark.parametrize("name", ["data_0.parquet", "part-0.parquet", "group_a_0.parquet"])
    def test_a_name_this_layout_did_not_write_reads_as_no_file(self, name: str) -> None:
        assert find_group_of_file(name) is None


class TestWhetherAPartitionIsSplitIntoFiles:
    def test_the_files_of_a_split_partition_are_recognised(self) -> None:
        names = [build_group_file_name(group, 0) for group in range(3)]

        assert is_laid_out_in_groups(names, {0, 1, 2})

    def test_a_file_may_be_written_in_parts(self) -> None:
        names = [
            build_group_file_name(0, 0),
            build_group_file_name(0, 1),
            build_group_file_name(1, 0),
        ]

        assert is_laid_out_in_groups(names, {0, 1})

    def test_a_group_no_series_falls_in_needs_no_file(self) -> None:
        """A hash leaves a small partition's last group empty, and nothing writes a file
        for it."""
        assert is_laid_out_in_groups([build_group_file_name(0, 0)], {0})

    def test_a_partition_stored_before_this_layout_is_not_recognised(self) -> None:
        assert not is_laid_out_in_groups(["data_0.parquet"], {0})

    def test_a_partition_missing_a_file_is_not_recognised(self) -> None:
        assert not is_laid_out_in_groups([build_group_file_name(0, 0)], {0, 1})

    def test_a_partition_holding_a_file_no_series_falls_in_is_not_recognised(self) -> None:
        names = [build_group_file_name(group, 0) for group in range(3)]

        assert not is_laid_out_in_groups(names, {0, 1})


class TestTheGroupPlanOfADocument:
    def test_a_series_the_document_holds_inline_is_left_out(self) -> None:
        document = {
            "parameters": [
                {**_parameter("gas", 4), "form": "inline"},
                _parameter("wind", 4),
            ]
        }

        assert set(build_document_group_plan(document)) == {
            SeriesIdentity("Generator", "wind", "p_max_pu")
        }

    def test_every_series_of_a_small_partition_goes_in_one_file(self) -> None:
        document = {"parameters": [_parameter(name, 4) for name in ("gas", "wind", "solar")]}

        assert set(build_document_group_plan(document).values()) == {0}

    def test_a_large_partition_spreads_its_series_over_its_files(self) -> None:
        """A hash leaves some files empty at this size, so the test asks only that the
        partition no longer sits in one file."""
        length = _VALUES_FOR_ONE_FILE
        document = {"parameters": [_parameter(f"gas-{number}", length) for number in range(8)]}

        groups = set(build_document_group_plan(document).values())

        assert len(groups) > 1
        assert max(groups) < 8


def _build_split_partition(series_count: int) -> dict[SeriesIdentity, int]:
    """Each series fills one file, so the partition is split into ``series_count`` groups
    less the ones the hash leaves empty."""
    return {
        SeriesIdentity("Generator", f"g{number}", "p_max_pu"): _VALUES_FOR_ONE_FILE
        for number in range(series_count)
    }


class TestTheFilesThatHoldASeries:
    def test_a_split_partition_gives_the_files_of_the_wanted_group(self) -> None:
        # Arrange
        lengths = _build_split_partition(4)
        wanted = SeriesIdentity("Generator", "g1", "p_max_pu")
        group = calculate_group("g1", 4)
        names = [build_group_file_name(number, part) for number in range(4) for part in (0, 1)]

        # Act
        found = list_group_files_holding(names, lengths, [wanted])

        # Assert
        assert found == [build_group_file_name(group, 0), build_group_file_name(group, 1)]

    def test_a_partition_stored_before_this_layout_gives_every_file(self) -> None:
        names = ["data_0.parquet", "data_1.parquet"]

        found = list_group_files_holding(
            names, _build_split_partition(4), [SeriesIdentity("Generator", "g1", "p_max_pu")]
        )

        assert found == names

    def test_a_file_of_a_group_the_count_does_not_reach_gives_every_file(self) -> None:
        names = [build_group_file_name(number, 0) for number in range(5)]

        found = list_group_files_holding(
            names, _build_split_partition(4), [SeriesIdentity("Generator", "g1", "p_max_pu")]
        )

        assert found == names

    def test_a_series_the_partition_does_not_hold_gives_every_file(self) -> None:
        names = [build_group_file_name(number, 0) for number in range(4)]

        found = list_group_files_holding(
            names, _build_split_partition(4), [SeriesIdentity("Generator", "absent", "p_max_pu")]
        )

        assert found == names
