"""Which partition files a series save carries, decided before it compares any series."""

from __future__ import annotations

from typing import Any

import pytest
from tz_ps_datawarehouse.adapters.outbound._series_files import (
    build_group_file_name,
    read_parquet_series_lengths,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._series_carry import build_carry_plan
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    ParentSeriesLayout,
)
from tz_ps_models import SeriesIdentity

GAS = SeriesIdentity("Generator", "gas", "p_max_pu")
WIND = SeriesIdentity("Generator", "wind", "p_max_pu")
LOAD = SeriesIdentity("Load", "town", "p_set")
SOLAR = SeriesIdentity("Generator", "solar", "p_max_pu")

_LENGTH = 600
"""Longer than the inline limit the plans below are given, so each series is in parquet."""

_MAX_INLINE = 512


def _parameter(identity: SeriesIdentity, form: str = "parquet") -> dict[str, Any]:
    return {
        "component_type": identity.component_type,
        "component_name": identity.component_name,
        "attribute": identity.attribute,
        "form": form,
        "length": _LENGTH,
    }


def _document(*identities: SeriesIdentity) -> dict[str, Any]:
    return {"parameters": [_parameter(identity) for identity in identities]}


def _file(identity: SeriesIdentity, group: int = 0, count: int = 1) -> str:
    return (
        f"component_type={identity.component_type}/attribute={identity.attribute}/"
        f"{build_group_file_name(group, count, 0)}"
    )


def _blobs(*files: str) -> dict[str, str]:
    return {file: f"sha-{number}" for number, file in enumerate(files)}


def _build_plan(
    parent: dict[str, Any],
    document: dict[str, Any],
    blobs: dict[str, str],
    named: dict[SeriesIdentity, int] | None = None,
    removed: frozenset[SeriesIdentity] = frozenset(),
) -> Any:
    return build_carry_plan(parent, document, blobs, named or {GAS: _LENGTH}, removed, _MAX_INLINE)


class TestAPartitionTheChangeLeavesAlone:
    @pytest.fixture()
    def plan(self) -> Any:
        return _build_plan(
            _document(GAS, WIND, LOAD),
            _document(GAS, WIND, LOAD),
            _blobs(_file(GAS), _file(LOAD)),
        )

    def test_its_file_is_carried_when_nothing_in_it_changed(self, plan: Any) -> None:
        assert _file(LOAD) in plan.build_carried_files({GAS})

    def test_its_file_is_not_read(self, plan: Any) -> None:
        assert _file(LOAD) not in plan.build_files_to_extract({GAS})

    def test_its_series_are_not_written_again(self, plan: Any) -> None:
        assert LOAD not in plan.build_series_to_write({GAS})

    def test_the_partition_holding_the_change_is_written_again(self, plan: Any) -> None:
        assert _file(GAS) not in plan.build_carried_files({GAS})


class TestAPartitionSplitIntoFiles:
    @pytest.fixture()
    def plan(self, monkeypatch: pytest.MonkeyPatch) -> Any:
        monkeypatch.setattr(
            "tz_ps_datawarehouse.adapters.outbound._series_files.TARGET_FILE_BYTES", 1
        )
        return _build_plan(
            _document(GAS, WIND),
            _document(GAS, WIND),
            _blobs(_file(GAS, 0, 2), _file(GAS, 1, 2)),
        )

    def test_the_file_holding_no_changed_series_is_carried(self, plan: Any) -> None:
        carried = plan.build_carried_files({GAS})

        assert len(carried) == 1
        assert _file(GAS, plan.groups[GAS], 2) not in carried

    def test_the_series_sharing_a_file_with_the_change_are_written_again(self, plan: Any) -> None:
        """A rewritten file must hold every series of its group, not only the changed
        one."""
        written = plan.build_series_to_write({GAS})

        assert GAS in written
        assert (WIND in written) == (plan.groups[WIND] == plan.groups[GAS])

    def test_only_the_file_holding_the_named_series_is_read(self, plan: Any) -> None:
        assert plan.build_files_to_extract({GAS}) == frozenset({_file(GAS, plan.groups[GAS], 2)})


class TestAPartitionThisLayoutDidNotWrite:
    """Its files hold no group, so the save carries them together or writes the whole
    partition, which splits it into groups."""

    _LEGACY = "component_type=Load/attribute=p_set/data_0.parquet"

    @pytest.fixture()
    def plan(self) -> Any:
        return _build_plan(
            _document(GAS, LOAD),
            _document(GAS, LOAD),
            _blobs(_file(GAS), self._LEGACY),
        )

    def test_it_keeps_its_blob_while_nothing_in_it_changes(self, plan: Any) -> None:
        assert self._LEGACY in plan.build_carried_files({GAS})

    def test_it_is_not_read_while_nothing_in_it_changes(self, plan: Any) -> None:
        assert self._LEGACY not in plan.build_files_to_extract({GAS})

    def test_its_series_are_not_written_again(self, plan: Any) -> None:
        assert LOAD not in plan.build_series_to_write({GAS})

    def test_a_change_to_it_writes_the_whole_partition(self, plan: Any) -> None:
        assert self._LEGACY not in plan.build_carried_files({LOAD})

    def test_a_change_to_it_reads_every_file_of_it(self, plan: Any) -> None:
        assert self._LEGACY in plan.build_files_to_extract({LOAD})


class TestAChangeToTheSeriesSetOfASplitPartition:
    """A split partition's group count comes from its series count and its value count, so
    a series added, removed, shortened or made inline moves every series of the partition
    to another file. The save carries no file of it.

    Each test here puts two series of one partition in two files. Without the rule, the
    file that holds no changed series is carried, and the version then names numbers that
    the new split does not hold.
    """

    @pytest.fixture(autouse=True)
    def _split_every_partition(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(
            "tz_ps_datawarehouse.adapters.outbound._series_files.TARGET_FILE_BYTES", 1
        )

    @pytest.fixture()
    def parent_files(self) -> dict[str, str]:
        return _blobs(_file(GAS, 0, 2), _file(GAS, 1, 2))

    def test_the_two_series_are_in_two_files(self, parent_files: dict[str, str]) -> None:
        plan = _build_plan(_document(GAS, WIND), _document(GAS, WIND), parent_files)

        assert plan.groups[GAS] != plan.groups[WIND]
        assert len(plan.build_carried_files({GAS})) == 1

    def test_a_series_added_to_it_carries_nothing(self, parent_files: dict[str, str]) -> None:
        plan = _build_plan(
            _document(GAS, WIND),
            _document(GAS, WIND),
            parent_files,
            named={GAS: _LENGTH, SOLAR: _LENGTH},
        )

        assert plan.build_carried_files({GAS}) == {}

    def test_a_series_removed_from_it_carries_nothing(self, parent_files: dict[str, str]) -> None:
        plan = _build_plan(
            _document(GAS, WIND),
            _document(GAS, WIND),
            parent_files,
            named={GAS: _LENGTH},
            removed=frozenset({WIND}),
        )

        assert plan.build_carried_files({GAS}) == {}

    def test_a_series_that_becomes_inline_carries_nothing(
        self, parent_files: dict[str, str]
    ) -> None:
        plan = _build_plan(
            _document(GAS, WIND), _document(GAS, WIND), parent_files, named={WIND: 8}
        )

        assert plan.build_carried_files({WIND}) == {}

    def test_a_series_that_changes_length_carries_nothing(
        self, parent_files: dict[str, str]
    ) -> None:
        plan = _build_plan(
            _document(GAS, WIND),
            _document(GAS, WIND),
            parent_files,
            named={WIND: _LENGTH + 1},
        )

        assert plan.build_carried_files({WIND}) == {}


class TestAChangeThatMovesASeriesBetweenFiles:
    def test_a_partition_gaining_a_series_is_written_again(self) -> None:
        plan = _build_plan(
            _document(GAS),
            _document(GAS),
            _blobs(_file(GAS), _file(LOAD)),
            named={GAS: _LENGTH, LOAD: _LENGTH},
        )

        assert plan.build_carried_files({GAS}) == {}

    def test_a_partition_losing_a_series_is_written_again(self) -> None:
        plan = _build_plan(
            _document(GAS, LOAD),
            _document(GAS, LOAD),
            _blobs(_file(GAS), _file(LOAD)),
            named={GAS: _LENGTH},
            removed=frozenset({LOAD}),
        )

        assert _file(LOAD) not in plan.build_carried_files({GAS, LOAD})

    def test_a_series_short_enough_to_go_back_in_the_document_rewrites_its_partition(
        self,
    ) -> None:
        plan = _build_plan(
            _document(GAS, LOAD),
            _document(GAS, LOAD),
            _blobs(_file(GAS), _file(LOAD)),
            named={LOAD: 8},
        )

        assert _file(LOAD) not in plan.build_carried_files({LOAD})

    def test_a_partition_the_parent_held_differently_is_written_again(self) -> None:
        plan = _build_plan(
            _document(GAS, WIND, LOAD),
            _document(GAS, LOAD),
            _blobs(_file(GAS), _file(LOAD)),
        )

        assert _file(GAS) not in plan.build_carried_files({GAS})


class TestAPlanThatCarriesNothing:
    def test_a_version_with_no_parent_files_carries_nothing(self) -> None:
        plan = _build_plan(_document(), _document(), {})

        assert plan.has_no_carried_file


class TestTheLayoutAMirrorRecordMustHold:
    """A save carries a file into the mirror record by name. The record must hold the
    parent commit's layout first.
    """

    _FILES = frozenset({_file(GAS), _file(LOAD)})

    def _build_layout(self) -> ParentSeriesLayout:
        return ParentSeriesLayout(self._FILES, read_parquet_series_lengths(_document(GAS, LOAD)))

    def test_the_same_files_and_the_same_series_are_held(self) -> None:
        assert self._build_layout().is_held_by(_document(GAS, LOAD), self._FILES)

    def test_a_record_holding_a_series_inline_is_not(self) -> None:
        """A record written under another inline limit holds the series in its document,
        and its file of the same name then has no row for it."""
        inline = {"parameters": [_parameter(GAS), _parameter(LOAD, form="inline")]}

        assert not self._build_layout().is_held_by(inline, self._FILES)

    def test_a_record_holding_another_file_is_not(self) -> None:
        assert not self._build_layout().is_held_by(
            _document(GAS, LOAD), self._FILES | {_file(LOAD, 1)}
        )
