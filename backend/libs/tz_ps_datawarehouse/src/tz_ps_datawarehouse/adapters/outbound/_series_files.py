"""Which file of a partition holds a series, so a save writes one file and carries the rest.

A partition's series are split into groups, one file for each group. A series goes in the
group its component name hashes to, so it stays in its file when another component is
added or renamed. The design is
``docs/specs/2026-12-02-series-save-writes-one-file-design.md``.
"""

from __future__ import annotations

import re
from collections.abc import Collection, Mapping
from collections.abc import Set as AbstractSet
from hashlib import md5
from math import ceil
from pathlib import PurePosixPath
from typing import Any

from tz_ps_models import SeriesIdentity

TARGET_FILE_BYTES = 32 * 1024 * 1024
"""The size a group's file is aimed at, the middle of the 16 MB to 64 MB the owner asked
for in #2969."""

BYTES_PER_VALUE = 8
"""What one stored value costs in a partition file, measured over the partitions this
package writes. Only the group count reads it, so an inexact figure moves that count and
breaks nothing."""

SERIES_GROUP_COLUMN = "series_group"
"""The third ``PARTITION_BY`` column a write adds, which never reaches a stored file."""

_FILE_NAME = re.compile(r"group_(\d+)_(\d+)\.parquet")


def calculate_group_count(series_count: int, value_count: int) -> int:
    """How many files a partition of this size is written as."""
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


def build_group_file_name(group: int, part: int) -> str:
    return f"group_{group}_{part}.parquet"


def find_group_of_file(file: str) -> int | None:
    """The group a file holds, given its name or its path below the series directory.
    None for a file this layout did not write, such as the ``data_0.parquet`` of a
    partition stored before this layout."""
    matched = _FILE_NAME.fullmatch(PurePosixPath(file).name)
    return int(matched.group(1)) if matched else None


def is_laid_out_in_groups(file_names: Collection[str], groups: AbstractSet[int]) -> bool:
    """Whether these are the files of a partition whose series lie in exactly ``groups``,
    so a save can carry the ones that hold no changed series.

    ``groups`` is what the plan assigns, not every group the count reaches: a hash leaves
    a small partition's last group empty, and no file is written for it.
    """
    found = [find_group_of_file(name) for name in file_names]
    return None not in found and set(found) == set(groups)


def build_group_plan(
    series_lengths: Mapping[SeriesIdentity, int],
) -> dict[SeriesIdentity, int]:
    """The group each series goes in, over every partition these series lie in."""
    plan: dict[SeriesIdentity, int] = {}
    for identities in _build_series_by_partition(series_lengths).values():
        count = calculate_group_count(
            len(identities), sum(series_lengths[identity] for identity in identities)
        )
        for identity in identities:
            plan[identity] = calculate_group(identity.component_name, count)
    return plan


def build_document_group_plan(document: Mapping[str, Any]) -> dict[SeriesIdentity, int]:
    """The group each parquet series of a stored document goes in."""
    return build_group_plan(read_parquet_series_lengths(document))


def read_parquet_series_lengths(document: Mapping[str, Any]) -> dict[SeriesIdentity, int]:
    """Each series this document sent to parquet, and the number of values it holds."""
    lengths: dict[SeriesIdentity, int] = {}
    for parameter in document.get("parameters") or []:
        if parameter.get("form") != "parquet":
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
) -> dict[tuple[str, str], list[SeriesIdentity]]:
    grouped: dict[tuple[str, str], list[SeriesIdentity]] = {}
    for identity in series_lengths:
        grouped.setdefault((identity.component_type, identity.attribute), []).append(identity)
    return grouped
