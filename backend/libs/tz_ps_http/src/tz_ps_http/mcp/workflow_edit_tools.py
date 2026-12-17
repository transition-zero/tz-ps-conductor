from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Sequence
from typing import Annotated, Any, NotRequired, cast

from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.types import CallToolResult
from pydantic import Field, JsonValue
from tz_ps_models import StorableText
from tz_ps_workflow import ProjectWorkflows
from tz_ps_workflow.edits import (
    EditedWorkflow,
    FinishCheckId,
    NodeSlot,
    PlainValue,
    SlotField,
    Source,
)
from tz_ps_workflow.errors import (
    DuplicateStepNameError,
    StepPackageBrokenError,
    UnannouncedStepModuleError,
    UnknownStepError,
    WorkflowEditError,
    WorkflowError,
)

from tz_ps_http.errors import InvalidWorkflowError
from tz_ps_http.mcp.errors import WorkflowEditRefusedError
from tz_ps_http.mcp.tool_support import (
    REMOVES,
    ResponseCap,
    build_version_note,
    raise_refusals_as_tool_errors,
    validate_current_workflow_version,
)
from tz_ps_http.mcp.workflow_edit_entries import (
    AddedFinishedWhen,
    AddFunctionEntry,
    AddNodeEntry,
    MoveTestEntry,
    OperationEntry,
    RemoveFunctionEntry,
    RemoveTestEntry,
    SetInputsEntry,
    UpdateFunctionEntry,
    UpdateTestEntry,
)
from tz_ps_http.mcp.workflow_edit_operations import build_operations
from tz_ps_http.mcp.workflow_write_answers import (
    StoredVersionId,
    WorkflowWrite,
    build_write_answer,
    open_with_a_form,
    raise_check_refusals_as_unsaved,
    validate_the_receipt_fits,
)
from tz_ps_http.workflow_forms import build_form_read
from tz_ps_http.workflow_reads import run_and_locate_document_refusals

_OPERATION_TITLES = {
    "add_node": "add",
    "update_node": "update",
    "move_node": "move",
    "duplicate_node": "duplicate",
    "remove_node": "remove",
    "set_inputs": "set the inputs",
    "add_function": "add",
    "update_function": "update",
    "remove_function": "remove",
}

# Each says that this server lacks a step, and not that the edit is wrong.
_STEP_NOT_AVAILABLE = (
    DuplicateStepNameError,
    StepPackageBrokenError,
    UnannouncedStepModuleError,
    UnknownStepError,
)


class WorkflowEditWrite(WorkflowWrite):
    """``ids`` holds, in the order of the operations, the id of each node an add_node or a
    duplicate_node put in, and ``{loop, index}`` of each finished-when test, as ``form`` holds
    them. ``rewired`` holds each read that changed, as ``{node, read, was, now}``, with
    ``function`` in place of ``node`` for a function's result. Null is an end that no node and
    no input supplies. An end holds ``loop`` or ``function`` beside the read where both ends
    read the same otherwise, and where two entries name one read of a test: a moved test is
    compared with the test it replaced and with itself. ``pinned`` holds each input the edit
    wrote out, as ``{node, read, to}``. ``dropped`` holds each plain value that a call gave a
    parameter that the edit removed, as ``{node, parameter, value}``, and is left out when
    there is none."""

    ids: NotRequired[list[str | dict[str, Any]]]
    rewired: NotRequired[list[dict[str, Any]]]
    pinned: NotRequired[list[dict[str, Any]]]
    dropped: NotRequired[list[dict[str, Any]]]


def add_workflow_edit_tools(server: MCPServer, cap: ResponseCap) -> None:
    @server.tool(annotations=REMOVES)
    def edit_workflow(
        ctx: Context,
        project: str,
        workflow: str,
        expected_version_id: StoredVersionId,
        operations: Annotated[list[OperationEntry], Field(min_length=1)],
        title: StorableText | None = None,
    ) -> Annotated[CallToolResult, WorkflowEditWrite]:
        """Change part of a workflow without sending its whole form: add, update, move,
        duplicate or remove steps, calls, Ifs, loops and finished-when tests, set the inputs,
        and add, update or remove functions. The operations apply in order to
        ``expected_version_id``, the version_id you last read, are checked once, and save one
        version; a refusal of any of them saves nothing.

        A node added between two joins the chain: the node below, when it names no input,
        reads the new one. Send ``readers`` "keep" to pin that node to what it read before. A
        removed node leaves its readers what it read. A rename is written in every read.
        Check ``rewired``, which names every read of a node or an input that changed, not a
        changed plain value, and ``dropped``, which names each plain value that went with a
        parameter you removed.
        """
        with raise_refusals_as_tool_errors(), raise_check_refusals_as_unsaved():
            validate_the_receipt_fits(cap, workflow)
            workflows = ProjectWorkflows.get(project)
            current = validate_current_workflow_version(workflows, workflow, expected_version_id)
            open_with_a_form(workflows, workflow, current)
            edited = run_and_locate_document_refusals(
                lambda: _run_and_locate_edit_refusals(
                    lambda: workflows.edit(
                        workflow,
                        build_operations(operations),
                        expected_version_id=current,
                        title=_build_title(operations) if title is None else title,
                        description=build_version_note(ctx),
                    )
                )
            )
        return build_write_answer(cap, project, edited.stored, _build_edit_facts(edited))


def _run_and_locate_edit_refusals(edit: Callable[[], EditedWorkflow]) -> EditedWorkflow:
    try:
        return edit()
    except WorkflowEditError as refusal:
        raise WorkflowEditRefusedError(str(refusal)) from refusal
    except _STEP_NOT_AVAILABLE:
        raise
    except WorkflowError as refusal:
        raise InvalidWorkflowError(
            "operations", str(refusal), refusal.step_id, refusal.parameter
        ) from refusal


def _build_title(operations: Sequence[OperationEntry]) -> str:
    counts = Counter(
        (_OPERATION_TITLES[operation.op], _find_noun(operation)) for operation in operations
    )
    return ", ".join(
        verb if noun is None else f"{verb} {count} {noun}{'' if count == 1 else 's'}"
        for (verb, noun), count in counts.items()
    )


def _find_noun(operation: OperationEntry) -> str | None:
    """None for an operation on the whole list of inputs, which is not counted."""
    match operation:
        case SetInputsEntry():
            return None
        case AddFunctionEntry() | UpdateFunctionEntry() | RemoveFunctionEntry():
            return "function"
        case _:
            return "test" if _is_of_a_test(operation) else "node"


def _is_of_a_test(operation: OperationEntry) -> bool:
    if isinstance(operation, AddNodeEntry):
        return isinstance(operation.node, AddedFinishedWhen)
    return isinstance(operation, UpdateTestEntry | MoveTestEntry | RemoveTestEntry)


def _build_edit_facts(edited: EditedWorkflow) -> dict[str, Any]:
    reported = Counter((read.owner, read.slot) for read in edited.rewired)
    dropped = [
        {
            "node": value.step_id,
            "parameter": value.parameter,
            "value": build_form_read(value.value, is_in_function=False),
        }
        for value in edited.dropped
    ]
    return {
        "ids": [
            {"loop": given.loop_id, "index": given.index}
            if isinstance(given, FinishCheckId)
            else given
            for given in edited.given_ids
        ],
        "rewired": [
            {
                "function" if read.slot.field is SlotField.RESULT else "node": read.owner,
                "read": _build_slot(read.slot),
                **_build_ends(read.was, read.now, is_alone=reported[read.owner, read.slot] == 1),
            }
            for read in edited.rewired
        ],
        "pinned": [
            {
                "node": pin.step_id,
                "read": _build_slot(pin.slot),
                "to": _build_read(pin.to),
            }
            for pin in edited.pinned
        ],
        **({"dropped": dropped} if dropped else {}),
    }


def _build_ends(was: Source | None, now: Source | None, *, is_alone: bool) -> dict[str, JsonValue]:
    """``$loop_input`` and ``$param`` name no loop and no function, so two ends that the form
    writes alike say which they mean, and so do the ends of two changes of one read."""
    ends = {"was": _build_read(was), "now": _build_read(now)}
    if is_alone and (was is None or now is None or ends["was"] != ends["now"]):
        return ends
    return {"was": _build_scoped_read(was), "now": _build_scoped_read(now)}


def _build_read(source: Source | PlainValue | None) -> JsonValue:
    match source:
        case None:
            return None
        case PlainValue():
            return build_form_read(source.value, is_in_function=source.function_name is not None)
        case Source():
            return build_form_read(
                source.reference, is_in_function=source.function_name is not None
            )


def _build_scoped_read(source: Source | None) -> JsonValue:
    if source is None:
        return None
    held = cast("dict[str, JsonValue]", _build_read(source))
    scope = {"loop": source.loop_id, "function": source.function_name}
    return held | {name: value for name, value in scope.items() if value is not None}


def _build_slot(slot: NodeSlot) -> JsonValue:
    match slot.field:
        case SlotField.KEYWORD | SlotField.ARGUMENT | SlotField.BRANCH:
            return {str(slot.field): slot.key}
        case SlotField.TEST:
            return {"test": slot.index, "field": slot.key}
        case _:
            return str(slot.field)
