"""The codec for a job's located problems, which an import and an export both keep as
JSON text in one column."""

from __future__ import annotations

from collections.abc import Sequence

from pydantic import TypeAdapter
from tz_ps_models import LocatedMessage

_PROBLEMS = TypeAdapter(tuple[LocatedMessage, ...])


def serialize_problems(problems: Sequence[LocatedMessage]) -> str:
    return _PROBLEMS.dump_json(tuple(problems)).decode()


def parse_problems(stored: str | None) -> tuple[LocatedMessage, ...]:
    """A job recorded before the column existed holds none."""
    return _PROBLEMS.validate_json(stored) if stored else ()
