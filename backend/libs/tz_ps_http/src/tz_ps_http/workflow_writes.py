from __future__ import annotations

from tz_ps_models import VersionId
from tz_ps_workflow import ProjectWorkflows, StoredWorkflow
from tz_ps_workflow.errors import WorkflowError

from tz_ps_http import schemas
from tz_ps_http.errors import (
    InvalidWorkflowError,
    PreconditionRequiredError,
    UnreadableWorkflowError,
)
from tz_ps_http.workflow_reads import run_and_locate_name_refusals
from tz_ps_http.workflow_replay import NESTED_TOO_DEEP


def copy_under_a_named_destination(
    workflows: ProjectWorkflows,
    name: str,
    body: schemas.StoredWorkflowCopy,
    expected: VersionId | None,
) -> StoredWorkflow:
    """The destination name is a field of the body, so a name the fluent API refuses
    answers 422 at that field. A source whose stored code does not read back answers 409,
    because the copy has to write that code under its own name."""
    try:
        return run_and_locate_name_refusals(
            lambda: workflows.copy(
                name,
                to_name=body.name,
                version_id=_build_version_id(body.version_id),
                title=body.title,
                expected_version_id=expected,
            ),
            "body.name",
        )
    except WorkflowError as unreadable:
        raise UnreadableWorkflowError(name, str(unreadable)) from unreadable
    except SyntaxError as unreadable:
        raise UnreadableWorkflowError(name, unreadable.msg) from unreadable
    except RecursionError as unreadable:
        raise UnreadableWorkflowError(name, NESTED_TOO_DEEP) from unreadable


def read_the_copy_precondition(
    name: str, body: schemas.StoredWorkflowCopy, if_match: VersionId | None
) -> VersionId | None:
    """A copy that names no version takes the current one, so it carries ``If-Match`` as a
    save does: without it the copy could take a version written after the editor read the
    workflow (decision 5 of #1438). A copy that names a version needs no header, and a
    header naming another version is the request disagreeing with itself, which is not the
    workflow having changed.
    """
    if body.version_id is None:
        return get_if_match(name, if_match)
    if if_match is not None and if_match != body.version_id:
        raise InvalidWorkflowError(
            "body.version_id",
            f"If-Match names version {str(if_match)!r} and the copy takes version "
            f"{body.version_id!r}. Name {body.version_id!r} in If-Match, or leave "
            "version_id out of the body to copy the current version",
        )
    return if_match


def get_if_match(name: str, if_match: VersionId | None) -> VersionId:
    if if_match is None:
        raise PreconditionRequiredError(name)
    return if_match


def _build_version_id(given: str | None) -> VersionId:
    return VersionId.LATEST if given is None else VersionId(given)
