"""Find a node of a graph, and replace the items of the block that holds it."""

from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Final, TypeAlias, cast

from tz_ps_workflow._edit_operations import (
    After,
    Before,
    Block,
    End,
    FrameBlock,
    FunctionBlock,
    Position,
    Start,
    WorkflowBlock,
)
from tz_ps_workflow._graph import (
    CallStep,
    ConditionStep,
    FinishCheck,
    ForEachStep,
    FunctionDefinition,
    LoopStep,
    Step,
    StepCall,
    WorkflowGraph,
)
from tz_ps_workflow._open_graph import find_function_input
from tz_ps_workflow._references import LoopInput, Output, Reference
from tz_ps_workflow.errors import BlockNotFoundError, NodeNotFoundError

BODY: Final = "body"
THEN: Final = "then"
OTHERWISE: Final = "otherwise"

Items: TypeAlias = tuple[Step | FinishCheck, ...]


@dataclass(frozen=True)
class Place:
    block: Block
    index: int


def read_blocks(graph: WorkflowGraph) -> dict[Block, Items]:
    """The items of every block, at every level."""
    blocks: dict[Block, Items] = {}
    for function in graph.functions:
        _add_blocks(blocks, FunctionBlock(function.name), function.steps)
    _add_blocks(blocks, WorkflowBlock(), graph.steps)
    return blocks


def _add_blocks(blocks: dict[Block, Items], block: Block, items: Items) -> None:
    blocks[block] = items
    for item in items:
        if not isinstance(item, FinishCheck):
            for branch, held in _list_branches(item):
                _add_blocks(blocks, FrameBlock(item.step_id, branch), held)


def _list_branches(step: Step) -> list[tuple[str, Items]]:
    match step:
        case ConditionStep():
            return [(THEN, step.then), (OTHERWISE, step.otherwise)]
        case LoopStep():
            return [(BODY, step.body)]
        case ForEachStep():
            return [(BODY, step.steps)]
        case StepCall() | CallStep():
            return []


def build_graph_with_block(graph: WorkflowGraph, block: Block, items: Items) -> WorkflowGraph:
    return _BlockWrite(block, items).build_graph(graph)


@dataclass(frozen=True)
class _BlockWrite:
    block: Block
    items: Items

    def build_graph(self, graph: WorkflowGraph) -> WorkflowGraph:
        functions = tuple(
            replace(function, steps=self._build_steps(FunctionBlock(function.name), function.steps))
            for function in graph.functions
        )
        steps = self._build_steps(WorkflowBlock(), graph.steps)
        return replace(graph, functions=functions, steps=steps)

    def _build_steps(self, block: Block, items: Items) -> tuple[Step, ...]:
        # Only a loop until's body may hold a finished-when test.
        return cast("tuple[Step, ...]", self._build_items(block, items))

    def _build_items(self, block: Block, items: Items) -> Items:
        if block == self.block:
            return self.items
        return tuple(
            item if isinstance(item, FinishCheck) else self._build_frame(item) for item in items
        )

    def _build_frame(self, step: Step) -> Step:
        match step:
            case ConditionStep():
                then = self._build_steps(FrameBlock(step.step_id, THEN), step.then)
                otherwise = self._build_steps(FrameBlock(step.step_id, OTHERWISE), step.otherwise)
                return replace(step, then=then, otherwise=otherwise)
            case LoopStep():
                body = self._build_items(FrameBlock(step.step_id, BODY), step.body)
                return replace(step, body=body)
            case ForEachStep():
                steps = self._build_steps(FrameBlock(step.step_id, BODY), step.steps)
                return replace(step, steps=steps)
            case StepCall() | CallStep():
                return step


def get_place(graph: WorkflowGraph, step_id: str) -> Place:
    for block, items in read_blocks(graph).items():
        for index, item in enumerate(items):
            if not isinstance(item, FinishCheck) and item.step_id == step_id:
                return Place(block, index)
    raise NodeNotFoundError(f"the workflow {graph.name!r} holds no node {step_id!r}")


def get_step(graph: WorkflowGraph, step_id: str) -> Step:
    place = get_place(graph, step_id)
    return cast(Step, read_blocks(graph)[place.block][place.index])


def build_graph_with_step(graph: WorkflowGraph, step_id: str, step: Step) -> WorkflowGraph:
    """``step`` in the place of the node ``step_id``."""
    place = get_place(graph, step_id)
    items = read_blocks(graph)[place.block]
    new_items = (*items[: place.index], step, *items[place.index + 1 :])
    return build_graph_with_block(graph, place.block, new_items)


def get_position_place(graph: WorkflowGraph, position: Position) -> Place:
    match position:
        case After():
            place = get_place(graph, position.step_id)
            return replace(place, index=place.index + 1)
        case Before():
            return get_place(graph, position.step_id)
        case Start():
            _get_items(graph, position.block)
            return Place(position.block, 0)
        case End():
            return Place(position.block, len(_get_items(graph, position.block)))


def get_block_function(graph: WorkflowGraph, block: Block) -> FunctionDefinition | None:
    """The function whose steps the block is among; None for a block of the workflow."""
    while isinstance(block, FrameBlock):
        block = get_place(graph, block.frame_id).block
    if isinstance(block, WorkflowBlock):
        return None
    return get_function_named(graph, block.name)


def get_function_named(graph: WorkflowGraph, name: str) -> FunctionDefinition:
    function = graph.find_function(name)
    if function is None:
        raise BlockNotFoundError(f"the workflow {graph.name!r} has no function {name!r}")
    return function


def find_block_loop(graph: WorkflowGraph, block: Block) -> str | None:
    """The innermost loop whose pass runs the block."""
    while isinstance(block, FrameBlock):
        if block.branch == BODY:
            return block.frame_id
        block = get_place(graph, block.frame_id).block
    return None


def find_input_above(graph: WorkflowGraph, place: Place) -> Reference | None:
    """What a node at the place reads when it names no input."""
    above = find_step_before(_get_items(graph, place.block), place.index)
    if above is not None:
        return Output(above.step_id)
    if isinstance(place.block, FrameBlock):
        if place.block.branch == BODY:
            return LoopInput()
        return find_input_above(graph, get_place(graph, place.block.frame_id))
    function = get_block_function(graph, place.block)
    return None if function is None else find_function_input(function)


def find_step_before(items: Items, index: int) -> Step | None:
    return next(
        (item for item in reversed(items[:index]) if not isinstance(item, FinishCheck)), None
    )


def find_step_index_from(items: Items, index: int) -> int | None:
    """The first step at or after ``index``, past any finished-when test."""
    return next(
        (at for at in range(index, len(items)) if not isinstance(items[at], FinishCheck)), None
    )


def _get_items(graph: WorkflowGraph, block: Block) -> Items:
    blocks = read_blocks(graph)
    if block in blocks:
        return blocks[block]
    match block:
        case FunctionBlock():
            raise BlockNotFoundError(f"the workflow {graph.name!r} has no function {block.name!r}")
        case FrameBlock():
            get_place(graph, block.frame_id)
            raise BlockNotFoundError(
                f"the node {block.frame_id!r} has no block {block.branch!r}: a loop holds "
                f"{BODY!r}, an If {THEN!r} and {OTHERWISE!r}, and a step or a call none"
            )
        case WorkflowBlock():
            return graph.steps
