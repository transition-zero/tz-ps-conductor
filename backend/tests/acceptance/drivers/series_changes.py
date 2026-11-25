from __future__ import annotations

import re
from collections.abc import Collection, Sequence
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from tests.acceptance.drivers.interfaces import SeriesChangeRefusal, SeriesKey

_REASONS = {
    "not a component": r"'{name}' is not a component of this network",
    "cannot vary": r"takes no series for '{attribute}'",
    "wrong length": (
        r"the series holds {length} value\(s\) and this network has {snapshots} timestep\(s\)"
    ),
}


def build_identifier(key: SeriesKey) -> str:
    component_type, name, attribute = key
    return f"{component_type}.{name}.{attribute}"


def confirm_refused_for(
    found: Sequence[tuple[str, str]], key: SeriesKey, refusal: SeriesChangeRefusal
) -> None:
    """``found`` holds each refused series' identifier and the reason given for it."""
    _, name, attribute = key
    reason = _REASONS[refusal.kind].format(
        name=re.escape(name),
        attribute=re.escape(attribute),
        length=refusal.length,
        snapshots=refusal.snapshots,
    )
    identifier = build_identifier(key)
    if len(found) != 1 or found[0][0] != identifier or re.search(reason, found[0][1]) is None:
        raise AssertionError(
            f"expected only {identifier} refused because {refusal.kind}, found {list(found)}"
        )


def confirm_changed(
    found_changed: Collection[SeriesKey],
    found_unchanged: Collection[SeriesKey],
    changed: Collection[SeriesKey],
    unchanged: Collection[SeriesKey],
) -> None:
    found = (sorted(found_changed), sorted(found_unchanged))
    expected = (sorted(changed), sorted(unchanged))
    if found != expected:
        raise AssertionError(f"expected changed and unchanged series {expected}, found {found}")
