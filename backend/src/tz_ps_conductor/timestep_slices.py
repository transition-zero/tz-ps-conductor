from __future__ import annotations

from collections.abc import Sequence
from itertools import pairwise

from tz_ps_models.snapshot_weightings import TimestepGaps as TimestepGaps

from tz_ps_conductor.errors import RefusedTimestep, TimestepsSliceRefusedError


class TimestepGapsWarning(UserWarning): ...


def find_gaps(kept: Sequence[int]) -> TimestepGaps | None:
    """A cut at the start or the end of the axis leaves no gap."""
    count = sum(1 for before, after in pairwise(kept) if after != before + 1)
    return TimestepGaps(count) if count else None


def build_kept_indices(timesteps: Sequence[str], keep: Sequence[str]) -> tuple[int, ...]:
    """The index on ``timesteps`` of each label in ``keep``.

    Raises TimestepsSliceRefusedError naming every label that is not on the axis, repeats
    an earlier one, or comes before one it follows on the axis, or the empty list.
    """
    if not keep:
        raise TimestepsSliceRefusedError(
            (RefusedTimestep(None, "", "a slice keeps at least one timestep"),)
        )
    index_by_label = {label: index for index, label in enumerate(timesteps)}
    kept: list[int] = []
    refused: list[RefusedTimestep] = []
    for position, label in enumerate(keep):
        index = index_by_label.get(label)
        reason = _find_reason(label, index, kept[-1] if kept else None)
        if reason is not None:
            refused.append(RefusedTimestep(position, label, reason))
        elif index is not None:
            kept.append(index)
    if refused:
        raise TimestepsSliceRefusedError(tuple(refused))
    return tuple(kept)


def _find_reason(label: str, index: int | None, previous: int | None) -> str | None:
    if index is None:
        return f"{label!r} is not a timestep of this network"
    if previous is None or index > previous:
        return None
    if index == previous:
        return f"{label!r} is kept twice"
    return f"{label!r} comes before the label kept ahead of it on the network's axis"
