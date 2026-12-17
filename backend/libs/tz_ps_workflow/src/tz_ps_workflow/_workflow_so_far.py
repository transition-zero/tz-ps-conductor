from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import TypeAlias

from tz_ps_workflow._edit_operations import EditOperation, Position
from tz_ps_workflow._graph import FunctionDefinition, Step, WorkflowGraph
from tz_ps_workflow._graph_blocks import (
    find_block_loop,
    find_input_above,
    get_block_function,
    get_place,
    get_position_place,
    get_step,
)
from tz_ps_workflow._node_ids import build_free_step_id
from tz_ps_workflow._references import Reference


@dataclass(frozen=True)
class WorkflowSoFar:
    """The workflow as the operations before one left it. A node of ``graph`` that names no
    input holds no reference to what it reads yet."""

    graph: WorkflowGraph
    removed_ids: frozenset[str] = frozenset()

    def get_step(self, step_id: str) -> Step:
        return get_step(self.graph, step_id)

    def find_function_around(self, step_id: str) -> FunctionDefinition | None:
        """The function whose steps hold the node; None for a node of the workflow."""
        return get_block_function(self.graph, get_place(self.graph, step_id).block)

    def find_function_at(self, position: Position) -> FunctionDefinition | None:
        return get_block_function(self.graph, get_position_place(self.graph, position).block)

    def find_loop_around(self, step_id: str) -> str | None:
        """The innermost loop whose pass runs the node."""
        return find_block_loop(self.graph, get_place(self.graph, step_id).block)

    def find_input_at(self, position: Position) -> Reference | None:
        """What a node put at the position reads when it names no input."""
        return find_input_above(self.graph, get_position_place(self.graph, position))

    def find_loop_at(self, position: Position) -> str | None:
        """The innermost loop whose pass would run a node put at the position."""
        return find_block_loop(self.graph, get_position_place(self.graph, position).block)

    def build_free_id(self, name: str, also_taken: Iterable[str] = ()) -> str:
        """An id for a new node called after ``name``, as the workflow editor builds one."""
        return build_free_step_id(self.graph, name, (*also_taken, *self.removed_ids))


BuildOperation: TypeAlias = Callable[[WorkflowSoFar], EditOperation]
"""For a caller whose operation depends on what the operations before it left."""
