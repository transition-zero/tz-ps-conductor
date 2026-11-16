"""The path and header parsers that more than one routes module reads."""

from __future__ import annotations

from typing import Annotated

from fastapi import Header, Path
from tz_ps_models import UNASSIGNED_PROJECT_TOKEN, VersionId

# One strong entity-tag. A weak tag, a list and `*` are refused rather than read, and so
# is a tag starting with `@`, which VersionId reserves and no stored version holds.
ENTITY_TAG_PATTERN = r'^"[!#-?A-~][!#-~]*"$'


def parse_if_match(
    if_match: Annotated[str | None, Header(pattern=ENTITY_TAG_PATTERN)] = None,
) -> VersionId | None:
    return None if if_match is None else VersionId(if_match[1:-1])


def parse_project_segment(project: Annotated[str, Path(min_length=1)]) -> str:
    return "" if project == UNASSIGNED_PROJECT_TOKEN else project
