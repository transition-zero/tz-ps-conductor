from __future__ import annotations

from datetime import UTC, datetime


def serialize_time(at: datetime) -> str:
    """SQLite holds a time as text and compares text as text, so a time in another zone
    must reach a column as the same instant in UTC."""
    return at.astimezone(UTC).isoformat()
