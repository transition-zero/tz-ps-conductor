"""Which partition files a series save writes again, and which it carries by blob sha.

The design is ``docs/specs/2026-12-02-series-save-writes-one-file-design.md``.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping
from dataclasses import dataclass, field
from typing import Any

from tz_ps_models import SeriesIdentity

from tz_ps_datawarehouse.adapters.outbound._series_codec import parse_partition_pair
from tz_ps_datawarehouse.adapters.outbound._series_files import (
    build_group_plan,
    find_group_file,
    holds_no_group_file,
    is_laid_out_in_groups,
    read_inline_series_lengths,
    read_parquet_series_lengths,
)

_Pair = tuple[str, str]

WHOLE_PARTITION = -1
"""The carry group of a partition stored before this layout. Its files hold no group, so
the save carries them together or writes the partition whole, which splits it."""


@dataclass(frozen=True)
class SeriesCarryPlan:
    """What a save may carry, decided before it compares any series.

    ``files_by_group`` holds only the partitions a save may carry part of: one whose
    series are the same as the parent's, and whose parent files are laid out in groups.
    Every other partition the version names is written whole.
    """

    groups: Mapping[SeriesIdentity, int]
    files_by_group: Mapping[_Pair, Mapping[int, tuple[str, ...]]]
    blobs_by_file: Mapping[str, str]
    whole_partitions: frozenset[_Pair] = frozenset()
    """The carryable partitions stored before this layout. Every series of one is in its
    one carry group, so a change to any of them writes the partition whole."""
    parent_lengths: Mapping[SeriesIdentity, int] = field(default_factory=dict)
    """Each parquet series of the parent commit, by the number of values it holds. The
    mirror must hold the same ones before it carries a file by name: a record written
    under another inline limit holds one of them in its document instead, and its file of
    that name then has no row for it."""

    @property
    def has_no_carried_file(self) -> bool:
        return not self.files_by_group

    def build_files_to_extract(self, named: Collection[SeriesIdentity]) -> frozenset[str]:
        """The parent files the save must read: every file of a partition it writes
        whole, and the file holding each series the change names."""
        wanted = {
            file
            for file in self.blobs_by_file
            if parse_partition_pair(file) not in self.files_by_group
        }
        for identity in named:
            groups = self.files_by_group.get((identity.component_type, identity.attribute))
            group = self._find_carry_group(identity)
            if groups is not None and group is not None:
                wanted.update(groups.get(group, ()))
        return frozenset(wanted)

    def build_series_to_write(
        self, changed: Collection[SeriesIdentity]
    ) -> frozenset[SeriesIdentity]:
        """Of the series the version keeps from its parent, those the save writes again:
        every series of a partition it writes whole, and every series sharing a file with
        a changed series."""
        rewritten = self._build_rewritten_groups(changed)
        return frozenset(
            identity for identity in self.groups if self._is_written(identity, rewritten)
        )

    def build_carried_files(self, changed: Collection[SeriesIdentity]) -> dict[str, str]:
        """The parent files the save keeps, each by its blob sha."""
        rewritten = self._build_rewritten_groups(changed)
        return {
            file: self.blobs_by_file[file]
            for pair, groups in self.files_by_group.items()
            for group, files in groups.items()
            if (pair, group) not in rewritten
            for file in files
        }

    def _is_written(
        self, identity: SeriesIdentity, rewritten: Collection[tuple[_Pair, int]]
    ) -> bool:
        pair = (identity.component_type, identity.attribute)
        if pair not in self.files_by_group:
            return True
        group = self._find_carry_group(identity)
        return group is None or (pair, group) in rewritten

    def _build_rewritten_groups(
        self, changed: Collection[SeriesIdentity]
    ) -> set[tuple[_Pair, int]]:
        rewritten = set()
        for identity in changed:
            pair = (identity.component_type, identity.attribute)
            group = self._find_carry_group(identity)
            if pair in self.files_by_group and group is not None:
                rewritten.add((pair, group))
        return rewritten

    def _find_carry_group(self, identity: SeriesIdentity) -> int | None:
        if (identity.component_type, identity.attribute) in self.whole_partitions:
            return WHOLE_PARTITION
        return self.groups.get(identity)


def build_carry_plan(
    parent_document: Mapping[str, Any],
    document: Mapping[str, Any],
    parent_blobs: Mapping[str, str],
    named_lengths: Mapping[SeriesIdentity, int],
    removed_series: Collection[SeriesIdentity],
    max_inline_length: int,
) -> SeriesCarryPlan:
    """What a save of these series may carry from the parent commit.

    ``document`` is the version the save builds, before its incoming series are tagged,
    and ``parent_blobs`` names each file below the parent's series directory by its blob
    sha. ``named_lengths`` is every series the change writes, by the length it writes.

    A partition is carryable only when the change leaves its series exactly as the parent
    holds them, in the same lengths. A series the change adds to a partition, one it
    removes, one that becomes short enough to go back in the document, and one whose
    length moves each make the save write that partition whole: the group count comes from
    the partition's series count and value count, so any of them can move every series of
    the partition to another file.
    """
    held = read_parquet_series_lengths(document)
    parent_lengths = read_parquet_series_lengths(parent_document)
    parent_held = _build_lengths_by_partition(parent_lengths)
    inline_held = _build_lengths_by_partition(read_inline_series_lengths(document))
    files = _build_files_by_partition(parent_blobs)
    plan = build_group_plan(held)
    carryable: dict[_Pair, dict[int, tuple[str, ...]]] = {}
    whole: set[_Pair] = set()
    for pair, kept in _build_lengths_by_partition(held).items():
        if kept != parent_held.get(pair):
            continue
        if _has_a_change_to_the_series_set(
            pair, kept, named_lengths, removed_series, max_inline_length
        ):
            continue
        if _has_a_held_series_moving_into_a_file(inline_held.get(pair, {}), max_inline_length):
            continue
        names = files.get(pair, ())
        if not names:
            continue
        if is_laid_out_in_groups(
            names, {plan.groups[identity] for identity in kept}, plan.find_count(pair)
        ):
            carryable[pair] = _build_files_by_group(names)
        elif holds_no_group_file(names):
            carryable[pair] = {WHOLE_PARTITION: tuple(sorted(names))}
            whole.add(pair)
    return SeriesCarryPlan(
        plan.groups, carryable, dict(parent_blobs), frozenset(whole), parent_lengths
    )


def _has_a_change_to_the_series_set(
    pair: _Pair,
    kept: Mapping[SeriesIdentity, int],
    named_lengths: Mapping[SeriesIdentity, int],
    removed_series: Collection[SeriesIdentity],
    max_inline_length: int,
) -> bool:
    for identity, length in named_lengths.items():
        if (identity.component_type, identity.attribute) != pair:
            continue
        if identity not in kept or length <= max_inline_length or length != kept[identity]:
            return True
    return any(
        identity in kept
        for identity in removed_series
        if (identity.component_type, identity.attribute) == pair
    )


def _has_a_held_series_moving_into_a_file(
    inline: Mapping[SeriesIdentity, int], max_inline_length: int
) -> bool:
    """Whether the save moves a series the document holds into a file of this partition.
    The plan reads the document before the save sorts its series, and a series longer than
    the limit goes to a file, which the parent's files have no row for."""
    return any(length > max_inline_length for length in inline.values())


def _build_files_by_partition(parent_blobs: Mapping[str, str]) -> dict[_Pair, tuple[str, ...]]:
    found: dict[_Pair, list[str]] = {}
    for file in parent_blobs:
        found.setdefault(parse_partition_pair(file), []).append(file)
    return {pair: tuple(sorted(names)) for pair, names in found.items()}


def _build_files_by_group(names: Collection[str]) -> dict[int, tuple[str, ...]]:
    found: dict[int, list[str]] = {}
    for name in names:
        file = find_group_file(name)
        if file is None:
            return {}
        found.setdefault(file.group, []).append(name)
    return {group: tuple(sorted(files)) for group, files in found.items()}


def _build_lengths_by_partition(
    lengths: Mapping[SeriesIdentity, int],
) -> dict[_Pair, dict[SeriesIdentity, int]]:
    found: dict[_Pair, dict[SeriesIdentity, int]] = {}
    for identity, length in lengths.items():
        found.setdefault((identity.component_type, identity.attribute), {})[identity] = length
    return found
