"""Which file of a partition holds a series, so a save writes one file and carries the
rest, and a read opens only the files of the groups it wants.

A partition's series are split into groups, one file for each group. A series goes in the
group its component name hashes to, so it stays in its file when another component is
added or renamed. The design is
``docs/specs/2026-12-02-series-save-writes-one-file-design.md``.
"""

from __future__ import annotations

import re
from collections.abc import Collection, Mapping, Sequence
from collections.abc import Set as AbstractSet
from dataclasses import dataclass
from hashlib import md5
from math import ceil
from pathlib import PurePosixPath
from typing import Any

from tz_ps_models import SeriesIdentity

TARGET_FILE_BYTES = 6 * 1024 * 1024
"""The size a group is aimed at, which decides how many groups a save rewrites and how many
a read opens.

A whole-version read holds more memory for each value as this falls, and
``tests/test_warehouse_memory.py`` bounds that cost, which 4 MB breaks. A write that copies
nothing, such as an import, writes one file for each ``_series_view.PART_VALUE_COUNT``
values of a group, so a target above ``PART_VALUE_COUNT * BYTES_PER_VALUE`` leaves an
imported group in two files; a save copies rows instead, where DuckDB's flushes decide the
count. Change this only with a run of ``backend/ci_scripts/measure_series_save.py`` and of
that test. ``docs/specs/2026-12-06-smaller-series-files-design.md`` holds the
measurements."""

BYTES_PER_VALUE = 8
"""What one stored value costs in a partition file, measured over the partitions this
package writes. Only the group count reads it, so an inexact figure gives files of
another size and loses nothing. A file carries the count it was written under, so a save
never reads a stored file as a group of a count that it did not come from."""

_Pair = tuple[str, str]

SERIES_GROUP_COLUMN = "series_group"
"""The third ``PARTITION_BY`` column a write adds, which never reaches a stored file."""

_FILE_NAME = re.compile(r"group_(\d+)_of_(\d+)_(\d+)\.parquet")


@dataclass(frozen=True)
class GroupFile:
    """What a file's name says about the series in it: the group, and the count the
    partition was split into when it was written."""

    group: int
    count: int


@dataclass(frozen=True)
class GroupPlan:
    """Which file of its partition each series goes in, and how many files each partition
    takes."""

    groups: Mapping[SeriesIdentity, int]
    counts: Mapping[_Pair, int]

    def find_group(self, identity: SeriesIdentity) -> int | None:
        return self.groups.get(identity)

    def find_count(self, pair: _Pair) -> int:
        return self.counts.get(pair, 1)

    def __bool__(self) -> bool:
        return bool(self.groups)


def calculate_group_count(series_count: int, value_count: int) -> int:
    if series_count <= 1:
        return 1
    wanted = ceil(value_count * BYTES_PER_VALUE / TARGET_FILE_BYTES)
    return max(1, min(series_count, wanted))


def calculate_group(component_name: str, group_count: int) -> int:
    """md5 rather than ``hash``, which Python salts per process, so the same component
    goes in the same group in every process and every version."""
    if group_count <= 1:
        return 0
    digest = md5(component_name.encode("utf-8"), usedforsecurity=False).digest()
    return int.from_bytes(digest[:8], "big") % group_count


def build_group_file_name(group: int, count: int, part: int) -> str:
    return f"group_{group}_of_{count}_{part}.parquet"


def find_group_file(file: str) -> GroupFile | None:
    """What a file's name says about the series in it, given the name or the path below
    the series directory. None for a file this layout did not write, such as the
    ``data_0.parquet`` of a partition stored before this layout."""
    matched = _FILE_NAME.fullmatch(PurePosixPath(file).name)
    return GroupFile(int(matched.group(1)), int(matched.group(2))) if matched else None


def holds_no_group_file(file_names: Collection[str]) -> bool:
    """Whether every file of a partition was written before this layout, so the save can
    carry them together or write the partition whole."""
    return all(find_group_file(name) is None for name in file_names)


def is_laid_out_in_groups(
    file_names: Collection[str], groups: AbstractSet[int], count: int
) -> bool:
    """Whether these are the files of a partition split into ``count`` files whose series
    lie in exactly ``groups``, so a save can carry the ones that hold no changed series.

    ``groups`` is what the plan assigns, not every group the count reaches: a hash leaves
    a small partition's last group empty, and no file is written for it. The count is
    compared because the same groups can come from two counts: under a count of 2 the
    names ``gas`` and ``wind`` can fall in groups 0 and 1, and under a count of 3 in
    groups 1 and 0.
    """
    found = [find_group_file(name) for name in file_names]
    written = [file for file in found if file is not None]
    if len(written) != len(found):
        return False
    return {file.count for file in written} == {count} and {file.group for file in written} == set(
        groups
    )


def list_group_files_holding(
    file_names: Sequence[str], component_names: Collection[str]
) -> list[str]:
    """The files of one partition whose group, under the count their names give, holds a
    series of ``component_names``.

    Every file where one file names no group, or two files name different counts. A name
    says where a series should lie, not that it does, so a caller must still check that
    the files hold each wanted series in full.
    """
    found = [find_group_file(name) for name in file_names]
    written = [file for file in found if file is not None]
    counts = {file.count for file in written}
    if len(written) != len(found) or len(counts) != 1:
        return list(file_names)
    count = counts.pop()
    groups = {calculate_group(name, count) for name in component_names}
    return [name for name, file in zip(file_names, written, strict=True) if file.group in groups]


def build_group_plan(series_lengths: Mapping[SeriesIdentity, int]) -> GroupPlan:
    """The group each series goes in, over every partition these series lie in."""
    groups: dict[SeriesIdentity, int] = {}
    counts: dict[_Pair, int] = {}
    for pair, identities in _build_series_by_partition(series_lengths).items():
        count = calculate_group_count(
            len(identities), sum(series_lengths[identity] for identity in identities)
        )
        counts[pair] = count
        for identity in identities:
            groups[identity] = calculate_group(identity.component_name, count)
    return GroupPlan(groups, counts)


def build_document_group_plan(document: Mapping[str, Any]) -> GroupPlan:
    return build_group_plan(read_parquet_series_lengths(document))


def read_parquet_series_lengths(document: Mapping[str, Any]) -> dict[SeriesIdentity, int]:
    """Only the series the document sent to parquet; an inline one holds its values in the
    document and lies in no file."""
    return _read_series_lengths(document, "parquet")


def read_inline_series_lengths(document: Mapping[str, Any]) -> dict[SeriesIdentity, int]:
    return _read_series_lengths(document, "inline")


def _read_series_lengths(document: Mapping[str, Any], form: str) -> dict[SeriesIdentity, int]:
    lengths: dict[SeriesIdentity, int] = {}
    for parameter in document.get("parameters") or []:
        if parameter.get("form") != form:
            continue
        identity = SeriesIdentity(
            str(parameter.get("component_type", "")),
            str(parameter.get("component_name", "")),
            str(parameter.get("attribute", "")),
        )
        lengths[identity] = int(parameter.get("length", 0))
    return lengths


def _build_series_by_partition(
    series_lengths: Mapping[SeriesIdentity, int],
) -> dict[_Pair, list[SeriesIdentity]]:
    grouped: dict[_Pair, list[SeriesIdentity]] = {}
    for identity in series_lengths:
        grouped.setdefault((identity.component_type, identity.attribute), []).append(identity)
    return grouped
