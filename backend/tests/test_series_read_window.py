"""How a series read turns ``offset`` and ``limit`` into a pair of timestep indexes.

The pair reaches the warehouse, which narrows its copy to it. Both bounds are resolved
against the axis the record holds, as a slice of ``timesteps`` resolves them, and a read
that narrows names that version too, so its values and its timesteps come from one axis.
A read that narrows nothing names no version and takes the whole axis of whatever it reads.
"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
import tz_ps_pypsa
from tz_ps_models import NetworkKey, NetworkRecord, VersionId, VersionInfo

from tz_ps_conductor.project import _build_timestep_window, _build_version_to_copy

_WHEN = datetime(2026, 12, 2, tzinfo=UTC)


def _build_record(timesteps: int) -> NetworkRecord:
    return NetworkRecord(
        key=NetworkKey(project="acme", name="baseline"),
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        created_at=_WHEN,
        metadata={},
        version=VersionInfo(
            version_id=VersionId("1"), version_number=1, title="v1", created_at=_WHEN
        ),
        timesteps=tuple(f"t{index}" for index in range(timesteps)),
    )


def test_no_limit_leaves_the_stop_open() -> None:
    assert _build_timestep_window(_build_record(3), 0, None) == (0, None)


def test_a_limit_counts_from_the_start_it_resolved() -> None:
    assert _build_timestep_window(_build_record(8_760), 24, 168) == (24, 192)


def test_a_limit_past_the_axis_is_cut_back_to_it() -> None:
    """A row the version holds past its own last timestep is no answer: the body names a
    timestep for each value it carries."""
    assert _build_timestep_window(_build_record(3), 0, 10) == (0, 3)


def test_a_start_past_the_axis_answers_nothing() -> None:
    assert _build_timestep_window(_build_record(3), 10, None) == (3, 3)


def test_a_negative_offset_counts_back_from_the_end_of_the_axis() -> None:
    """A pair counting back is resolved against the axis, so its stop is the axis' end."""
    assert _build_timestep_window(_build_record(8_760), -24, None) == (8_736, 8_760)


def test_a_negative_offset_below_the_whole_axis_starts_at_the_first_timestep() -> None:
    assert _build_timestep_window(_build_record(3), -10, None) == (0, 3)


@pytest.mark.parametrize("offset", [0, 5, 10, -2, -10])
@pytest.mark.parametrize("limit", [None, 1, 2, -1])
def test_every_window_it_builds_is_one_a_selection_keeps(offset: int, limit: int | None) -> None:
    """``SeriesSelection`` refuses an unresolved pair, so this must never build one."""
    _build_timestep_window(_build_record(3), offset, limit).validate_bounds()


@pytest.mark.parametrize(
    ("offset", "limit", "expected"),
    [(-3, 5, (7, 7)), (-3, 3, (7, 7)), (-3, 2, (7, 9)), (0, -1, (0, 9)), (-2, None, (8, 10))],
    ids=["limit past the end", "limit to the end", "limit inside", "negative limit", "no limit"],
)
def test_a_window_counting_back_answers_what_a_slice_does(
    offset: int, limit: int | None, expected: tuple[int, int]
) -> None:
    """``timesteps[offset : offset + limit]`` over ten timesteps, index for index."""
    assert _build_timestep_window(_build_record(10), offset, limit) == expected


_ANOTHER = VersionId("7")


def test_a_read_of_the_whole_axis_copies_the_version_the_caller_named() -> None:
    assert _build_version_to_copy(_build_record(3), _ANOTHER, 0, None) == _ANOTHER


def test_a_read_of_the_whole_axis_of_the_current_version_names_no_version() -> None:
    """The copy takes whatever is current, so a save in between answers the newer version."""
    assert _build_version_to_copy(_build_record(3), None, 0, None) is None


@pytest.mark.parametrize(
    ("offset", "limit"),
    [(0, 2), (1, None), (-1, None), (0, -1)],
    ids=["limit", "start", "back", "negative limit"],
)
def test_a_narrowed_read_copies_the_version_whose_axis_resolved_it(
    offset: int, limit: int | None
) -> None:
    """The bounds are indexes into that version's axis, so another version's rows would sit
    at other timesteps."""
    record = _build_record(3)

    assert _build_version_to_copy(record, None, offset, limit) == record.version.version_id
