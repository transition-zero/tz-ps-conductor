"""What the operations of an edit, taken one by one, leave each read of a workflow to read."""

from __future__ import annotations

from typing import cast

from tz_ps_workflow._edit_operations import SlotField
from tz_ps_workflow._read_sources import OwnedSlot, PlainValue, Source, Sources
from tz_ps_workflow._reference_names import Names
from tz_ps_workflow._references import Output

Taken = Source | PlainValue | None
"""What a node took as its input; None where nothing stood above it."""


class ExpectedReads:
    """A node that leaves its place leaves its readers what it took, and one that arrives is
    read by the node below it. Any other change of a read is one that the guard refuses. Each
    step is followed as it happens, because a node can leave several places, each with another
    input, and only the one that a read stood below excuses that read."""

    def __init__(self, sources: Sources) -> None:
        self._expected: dict[OwnedSlot, tuple[Taken, ...]] = dict(sources)

    def record_departure(self, step_id: str, taken: Taken, now: Sources) -> None:
        """``now`` holds the sources with the node gone, where a read by name still holds it."""
        gone = Source(Output(step_id))
        for slot, expected in self._expected.items():
            if gone in expected and gone not in now.get(slot, ()):
                self._expected[slot] = tuple(taken if held == gone else held for held in expected)

    def record_arrival(self, step_id: str, now: Sources) -> None:
        arrived = Source(Output(step_id))
        for slot, sources in now.items():
            if arrived in sources:
                self._expected[slot] = sources

    def is_left_with_nothing(self, slot: OwnedSlot) -> bool:
        """Whether a node that left its place took nothing, and the slot read it."""
        return self._expected.get(slot) == (None,)

    def record_rename(self, names: Names) -> None:
        self._expected = {
            _build_renamed_slot(slot, names): tuple(
                build_renamed_source(held, names) for held in expected
            )
            for slot, expected in self._expected.items()
        }

    def is_met(
        self, slot: OwnedSlot, now: tuple[Source, ...], written: Source | PlainValue | None
    ) -> bool:
        """``written`` is what the edit wrote into the slot, if anything. No source shows a
        plain value, so one is met only where the edit wrote it."""
        expected = tuple(held for held in self._expected.get(slot, ()) if held is not None)
        if any(isinstance(held, PlainValue) for held in expected):
            return (written,) == expected
        return now == expected


def build_renamed_source[T: Taken](source: T, names: Names) -> T:
    return cast(T, source.build_renamed(names)) if isinstance(source, Source) else source


def _build_renamed_slot(slot: OwnedSlot, names: Names) -> OwnedSlot:
    if slot.slot.field is SlotField.RESULT:
        return slot
    return OwnedSlot(names.get(slot.owner, slot.owner), slot.slot)
