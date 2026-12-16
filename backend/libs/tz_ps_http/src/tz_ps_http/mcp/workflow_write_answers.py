"""What every workflow write of the MCP server shares: its version argument, its refusals
and its answer."""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from typing import Annotated, Any, NotRequired, TypedDict

from mcp.types import CallToolResult
from pydantic import Field
from tz_ps_models import VersionId, WorkflowVersionInfo
from tz_ps_workflow import ProjectWorkflows, StoredWorkflow
from tz_ps_workflow.errors import WorkflowError

from tz_ps_http.errors import InvalidWorkflowError, UnreadableWorkflowError
from tz_ps_http.mcp.errors import WorkflowRefusedError, WriteAnswerTooLargeError
from tz_ps_http.mcp.tool_support import ResponseCap, build_result, calculate_response_bytes
from tz_ps_http.segments import STORED_VERSION_PATTERN
from tz_ps_http.workflow_reads import build_stored_form_or_reason

_ELLIPSIS = "…"
_UNENCODABLE_FORM = "the form holds a character that cannot be written as UTF-8"
# Longer than the id any adapter mints, so a refusal before a write holds after it.
_LONGEST_VERSION_ID = "0" * 64

StoredVersionId = Annotated[str, Field(pattern=STORED_VERSION_PATTERN)]


class WorkflowWrite(TypedDict):
    """``form`` is left out with ``form_omitted`` after a restore, when the answer would be
    over the response cap, and when the version does not convert to a form, which
    ``form_reason`` explains. ``title`` is left out (``title_omitted``) when the answer
    would be over the cap without a form, and then ``form_reason`` is cut short, or left
    out. Under a cap that holds no more than the receipt, only ``name`` and ``version_id``
    remain, with ``facts_omitted``."""

    project: NotRequired[str]
    name: str
    version_id: str
    version_number: NotRequired[int]
    version_count: NotRequired[int]
    title: NotRequired[str]
    title_omitted: NotRequired[bool]
    created_at: NotRequired[str]
    facts_omitted: NotRequired[bool]
    form: NotRequired[dict[str, Any]]
    form_omitted: NotRequired[bool]
    form_reason: NotRequired[str]


@contextmanager
def raise_check_refusals_as_unsaved() -> Iterator[None]:
    try:
        yield
    except InvalidWorkflowError as refusal:
        raise WorkflowRefusedError(
            refusal.location, str(refusal), refusal.step_id, refusal.parameter
        ) from refusal


def open_with_a_form(
    workflows: ProjectWorkflows, name: str, version_id: VersionId
) -> StoredWorkflow:
    try:
        stored = workflows.open(name, version_id=version_id)
    except WorkflowError as unreadable:
        raise UnreadableWorkflowError(name, str(unreadable)) from unreadable
    form, reason = build_stored_form_or_reason(stored)
    if form is None:
        raise UnreadableWorkflowError(name, reason or "")
    return stored


def build_write_answer(
    cap: ResponseCap,
    project: str,
    stored: StoredWorkflow,
    edit_facts: Mapping[str, Any] | None = None,
) -> CallToolResult:
    form, reason = build_stored_form_or_reason(stored)
    dumped = None if form is None else form.model_dump(mode="json")
    if dumped is not None and not _is_encodable(dumped):
        dumped, reason = None, _UNENCODABLE_FORM
    elif reason is not None and not _is_encodable(reason):
        reason = _UNENCODABLE_FORM
    facts = build_write_facts(project, stored.key.name, stored.version, stored.version_count)
    return build_capped_write_answer(cap, {**facts, **(edit_facts or {})}, dumped, reason)


def build_capped_write_answer(
    cap: ResponseCap, facts: Mapping[str, Any], form: dict[str, Any] | None, reason: str | None
) -> CallToolResult:
    """The version is stored by now, so nothing here may turn it into an error. The form,
    then the title, then ``form_reason`` give way to the cap, then the rest of the facts;
    ``name`` and ``version_id`` never do."""
    answer: dict[str, Any] = dict(facts)
    for answer in _iterate_write_answers(facts, form, reason, cap.max_bytes):
        size = _calculate_size_if_encodable(answer)
        if size is not None and size <= cap.max_bytes:
            break
    return build_result(answer)


def _iterate_write_answers(
    facts: Mapping[str, Any], form: dict[str, Any] | None, reason: str | None, max_bytes: int
) -> Iterator[dict[str, Any]]:
    """Each answer slimmer than the one before; the last is the receipt."""
    if form is not None:
        yield {**facts, "form": form}
    omitted: dict[str, Any] = {**facts, "form_omitted": True}
    if reason is not None:
        omitted["form_reason"] = reason
    yield omitted
    untitled = {key: value for key, value in omitted.items() if key != "title"}
    untitled["title_omitted"] = True
    yield untitled
    if reason is not None:
        shorter = _build_answer_with_a_shorter_reason(untitled, max_bytes)
        if shorter is not None:
            yield shorter
        yield {key: value for key, value in untitled.items() if key != "form_reason"}
    yield _build_receipt(facts["name"], facts["version_id"])


def _build_receipt(name: str, version_id: str) -> dict[str, Any]:
    return {"name": name, "version_id": version_id, "facts_omitted": True, "form_omitted": True}


def validate_the_receipt_fits(cap: ResponseCap, name: str) -> None:
    """Checked before a write, which cannot be taken back when its answer is too large."""
    size = _calculate_size_if_encodable(_build_receipt(name, _LONGEST_VERSION_ID))
    if size is not None and size > cap.max_bytes:
        raise WriteAnswerTooLargeError(name, size, cap.max_bytes)


def _calculate_size_if_encodable(answer: Mapping[str, Any]) -> int | None:
    try:
        return calculate_response_bytes(answer)
    except UnicodeEncodeError:
        return None


def _is_encodable(value: Any) -> bool:
    return _calculate_size_if_encodable({"value": value}) is not None


def _build_answer_with_a_shorter_reason(
    answer: dict[str, Any], max_bytes: int
) -> dict[str, Any] | None:
    """Cutting a byte of the reason cuts at least a byte of the JSON, so the answer fits."""
    reason = answer["form_reason"].encode()
    kept = len(reason) - (calculate_response_bytes(answer) - max_bytes) - len(_ELLIPSIS.encode())
    if kept <= 0:
        return None
    return {**answer, "form_reason": reason[:kept].decode(errors="ignore") + _ELLIPSIS}


def build_write_facts(
    project: str, name: str, version: WorkflowVersionInfo, version_count: int
) -> WorkflowWrite:
    return {
        "project": project,
        "name": name,
        "version_id": str(version.version_id),
        "version_number": version.version_number,
        "version_count": version_count,
        "title": version.title,
        "created_at": version.created_at.isoformat(),
    }
