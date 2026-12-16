"""The path, query and header parsers that more than one routes module reads."""

from __future__ import annotations

import re
from typing import Annotated

from fastapi import Header, Path, Query
from fastapi.exceptions import RequestValidationError
from tz_ps_models import UNASSIGNED_PROJECT_TOKEN, StorableText, VersionId

# One strong entity-tag. A weak tag, a list and `*` are refused rather than read, and so
# is a tag starting with `@`, which VersionId reserves and no stored version holds.
ENTITY_TAG_PATTERN = r'^"[!#-?A-~][!#-~]*"$'

# A stored version id never starts with `@`: VersionId keeps that for its own sentinels,
# which a file-backed adapter would resolve and PostgreSQL would look up as a literal.
STORED_VERSION_PATTERN = r"^[^@]"
_STORED_VERSION_OR_NONE_PATTERN = r"^$|^[^@]"


def parse_if_match(if_match: Annotated[list[str] | None, Header()] = None) -> VersionId | None:
    """One header field holding one strong entity-tag.

    The field is read as a list, because a scalar dependency takes the first of repeated
    fields: a request whose first ``If-Match`` names the current version would go through
    however many others it sent. The pattern is applied here rather than by the dependency
    for the same reason.
    """
    if not if_match:
        return None
    if len(if_match) > 1 or re.match(ENTITY_TAG_PATTERN, if_match[0]) is None:
        raise RequestValidationError(
            [
                {
                    "type": "value_error",
                    "loc": ("header", "if-match"),
                    "msg": "Value error, one If-Match field holding one strong entity-tag",
                    "input": if_match,
                }
            ]
        )
    return VersionId(if_match[0][1:-1])


def parse_project_segment(project: Annotated[str, Path(min_length=1)]) -> str:
    return "" if project == UNASSIGNED_PROJECT_TOKEN else project


def parse_project_query(
    project: Annotated[StorableText | None, Query(min_length=1)] = None,
) -> str | None:
    """The reserved project is named by its token here as it is in a path."""
    return None if project is None else parse_project_segment(project)


# The name the generated module names its entry function after, so a name outside it names
# no workflow a run or a save could have made.
WORKFLOW_NAME_PATTERN = r"^[a-z][a-z0-9]*(-[a-z0-9]+)*$"

WorkflowNameSegment = Annotated[
    str, Path(alias="name", min_length=1, pattern=WORKFLOW_NAME_PATTERN)
]
"""The name of a workflow in a path, which both routes modules take."""


def parse_version_segment(
    version_id: Annotated[str, Path(min_length=1, pattern=STORED_VERSION_PATTERN)],
) -> VersionId:
    return VersionId(version_id)


def parse_version_query(version: Annotated[str | None, Query()] = None) -> VersionId | None:
    """An empty value reads as the current version."""
    return VersionId(version) if version else None


def parse_stored_version_query(
    version: Annotated[str | None, Query(pattern=_STORED_VERSION_OR_NONE_PATTERN)] = None,
) -> VersionId | None:
    """As ``parse_version_query``, with a reserved token refused.

    A stored workflow's version is read on every backend, and PostgreSQL looks ``@latest``
    up as a literal where a file-backed adapter resolves it to the head. The pattern is on
    this parser alone, because a network read's ``version`` is a published field of several
    operations.
    """
    return parse_version_query(version)
