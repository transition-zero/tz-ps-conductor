from __future__ import annotations

from collections.abc import Sequence
from pathlib import PurePosixPath

from .records import RunRecord
from .settings import Level

UNCLASSIFIED = "unclassified"


def classify_test(record: RunRecord, levels: Sequence[Level]) -> str:
    """``levels`` runs lowest first, so the last match is the highest level."""
    matching = [level.name for level in levels if _is_match(level, record)]
    return matching[-1] if matching else UNCLASSIFIED


def _is_match(level: Level, record: RunRecord) -> bool:
    path = PurePosixPath(record.file)
    return any(path.full_match(pattern) for pattern in level.patterns) or any(
        marker in record.markers for marker in level.markers
    )
