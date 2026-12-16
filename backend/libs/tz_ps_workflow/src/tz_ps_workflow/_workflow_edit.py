from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

from tz_ps_workflow._definition_edits import DroppedValue
from tz_ps_workflow._edit_operations import EditOperation, FinishCheckId
from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._graph_editor import GraphEditor
from tz_ps_workflow._open_graph import build_bound_graph, build_open_graph
from tz_ps_workflow._read_guard import ReadChanges, build_read_changes
from tz_ps_workflow._rebuilt_workflow import build_workflow
from tz_ps_workflow._workflow import Workflow
from tz_ps_workflow._workflow_so_far import BuildOperation


@dataclass(frozen=True)
class WorkflowEdit:
    workflow: Workflow
    given_ids: tuple[str | FinishCheckId, ...]
    reads: ReadChanges
    dropped: tuple[DroppedValue, ...]


def build_edited_workflow(
    graph: WorkflowGraph, operations: Iterable[EditOperation | BuildOperation]
) -> WorkflowEdit:
    """Checks the reads before the workflow, so a read that the edit moves is refused as that
    and not as the type error it can cause."""
    editor = GraphEditor(build_open_graph(graph))
    for operation in operations:
        editor.run(operation(editor.read_so_far()) if callable(operation) else operation)
    editor.set_bridged_inputs()
    reads = build_read_changes(
        editor.graph,
        editor.notes,
        moved_checks=editor.list_moved_checks(),
        unchanged_checks=editor.list_unchanged_checks(),
    )
    workflow = build_workflow(build_bound_graph(editor.graph))
    return WorkflowEdit(
        workflow, tuple(editor.list_given_ids()), reads, tuple(editor.list_dropped_values())
    )
