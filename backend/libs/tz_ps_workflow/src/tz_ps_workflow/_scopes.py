from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field

from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._references import LoopInput, LoopItem, Output, Reference, Var
from tz_ps_workflow._types import build_type_text, find_field_type
from tz_ps_workflow.errors import (
    LoopInputOutsideLoopError,
    LoopItemOutsideLoopError,
    StepNotFoundError,
    UnknownOutputAttributeError,
    UnresolvedAnnotationError,
)


@dataclass(frozen=True)
class Scope:
    """What a step at one place in a workflow can read: the variables, and the outputs of the
    steps before it in its own branch and in each block that holds it, up to its loop body.
    A loop body reads only its own steps, ``LoopInput()`` and the variables."""

    graph: WorkflowGraph
    outputs: Mapping[str, object] = field(default_factory=dict)
    # None outside a loop body; a loop of None values has NoneType.
    loop_input_type: object = None
    # None outside the body of a loop over a list.
    loop_item_type: object = None

    def build_with_output(self, step_id: str, output_type: object) -> Scope:
        outputs = {**self.outputs, step_id: output_type}
        return Scope(self.graph, outputs, self.loop_input_type, self.loop_item_type)

    def build_body_scope(self, loop_input_type: object, loop_item_type: object = None) -> Scope:
        """A pass is its own function, so it reads none of the outputs before its loop."""
        return Scope(self.graph, {}, loop_input_type, loop_item_type)

    def get_reference_type(self, reference: Reference, place: str) -> object:
        if isinstance(reference, Var):
            return self.graph.get_variable(reference.name).value_type
        if isinstance(reference, LoopInput):
            return self._get_loop_input_type(place)
        if isinstance(reference, LoopItem):
            return self._get_loop_item_type(place)
        return self._get_output_type(reference, place)

    @property
    def _reach(self) -> str:
        if self.loop_input_type is None:
            return "no step before it has that id at its level or a level that holds it"
        if self.loop_item_type is None:
            return "a loop body reads only its own steps, LoopInput() and the variables"
        return "a loop body reads only its own steps, LoopInput(), LoopItem() and the variables"

    def _get_loop_input_type(self, place: str) -> object:
        if self.loop_input_type is None:
            raise LoopInputOutsideLoopError(
                f"{place} reads LoopInput(), which names the input of a loop body, and it is "
                "not in one"
            )
        return self.loop_input_type

    def _get_loop_item_type(self, place: str) -> object:
        if self.loop_item_type is None:
            raise LoopItemOutsideLoopError(
                f"{place} reads LoopItem(), which names the item of a pass of a loop over a "
                "list, and it is not in the body of one"
            )
        return self.loop_item_type

    def _get_output_type(self, output: Output, place: str) -> object:
        if output.step_id not in self.outputs:
            raise StepNotFoundError(
                f"{place} reads the output of {output.step_id!r}, but {self._reach}"
            )
        output_type = self.outputs[output.step_id]
        for index in range(len(output.attributes)):
            output_type = _get_field_type(output, index, output_type, place)
        return output_type


def _get_field_type(output: Output, index: int, owner: object, place: str) -> object:
    field_type = _find_field_type(output, index, owner, place)
    if field_type is None:
        raise UnknownOutputAttributeError(
            f"{place} reads {_build_read_text(output, index)}, which is {build_type_text(owner)} "
            f"and has no field {output.attributes[index]!r}"
        )
    return field_type


def _find_field_type(output: Output, index: int, owner: object, place: str) -> object | None:
    try:
        return find_field_type(owner, output.attributes[index])
    except UnresolvedAnnotationError as error:
        read = _build_read_text(output, index + 1)
        raise UnresolvedAnnotationError(f"{place} reads {read}, but {error}") from error


def _build_read_text(output: Output, attribute_count: int) -> str:
    read = "".join(f".{name}" for name in output.attributes[:attribute_count])
    return f"Output({output.step_id!r}){read}"
