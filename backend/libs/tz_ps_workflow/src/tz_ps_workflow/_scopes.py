from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field, replace

from tz_ps_workflow._frameworks import holds_network_or_network_ref
from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._references import (
    BranchStart,
    BranchValue,
    LoopInput,
    LoopItem,
    Output,
    ReadsFields,
    Reference,
    Var,
)
from tz_ps_workflow._types import build_type_text, find_field_type
from tz_ps_workflow.errors import (
    BranchStartOutsideBranchesError,
    BranchValueOutsideBranchesError,
    LoopInputOutsideLoopError,
    LoopItemOutsideForEachError,
    StepNotFoundError,
    UnknownBranchValueError,
    UnknownOutputAttributeError,
    UnresolvedAnnotationError,
)


@dataclass(frozen=True)
class TypedValue:
    """What a reference gives when the workflow is built: its type, and the framework of each
    network in it, which is None when it holds no network of a declared framework."""

    value_type: object
    framework: str | None = None


@dataclass(frozen=True)
class Scope:
    """What a step at one place in a workflow can read: the variables, and the outputs of the
    steps before it in its own branch and in each block that holds it, up to its loop body.
    A loop body reads only its own steps, ``LoopInput()``, ``LoopItem()`` in a loop over a
    list, and the variables."""

    graph: WorkflowGraph
    outputs: Mapping[str, TypedValue] = field(default_factory=dict)
    # None outside a loop body.
    loop_input: TypedValue | None = None
    # None outside the body of a loop over a list.
    loop_item: TypedValue | None = None
    # None outside the body of a branches step.
    branch_start: TypedValue | None = None
    # The type of each branch value by its name, and None outside the body of a branches step.
    branch_values: Mapping[str, TypedValue] | None = None

    def build_with_output(self, step_id: str, output: TypedValue) -> Scope:
        return replace(self, outputs={**self.outputs, step_id: output})

    def build_body_scope(self, loop_input: TypedValue, loop_item: TypedValue | None) -> Scope:
        """A pass is its own function, so it reads none of the outputs before its loop."""
        return Scope(self.graph, {}, loop_input, loop_item)

    def build_branch_scope(
        self, branch_start: TypedValue, branch_values: Mapping[str, TypedValue]
    ) -> Scope:
        """A branch is its own function, so it reads none of the outputs before its branches
        step."""
        return Scope(self.graph, {}, branch_start=branch_start, branch_values=branch_values)

    def get_reference_type(self, reference: Reference, place: str) -> object:
        return self.get_reference_value(reference, place).value_type

    def get_reference_value(self, reference: Reference, place: str) -> TypedValue:
        if isinstance(reference, Var):
            variable = self.graph.get_variable(reference.name)
            return TypedValue(variable.value_type, variable.framework)
        if isinstance(reference, LoopInput):
            return self._get_loop_input(place)
        if isinstance(reference, LoopItem):
            return self._get_loop_item(place)
        if isinstance(reference, BranchStart):
            return self._get_branch_start(reference, place)
        if isinstance(reference, BranchValue):
            return self._get_branch_value(reference, place)
        return self._get_output_value(reference, place)

    @property
    def _reach(self) -> str:
        if self.branch_start is not None:
            return (
                "a branch body reads only its own steps, BranchStart(), BranchValue(...) and the "
                "variables"
            )
        if self.loop_input is None:
            return "no step before it has that id at its level or a level that holds it"
        return "a loop body reads only its own steps, LoopInput() and the variables"

    def _get_loop_input(self, place: str) -> TypedValue:
        if self.loop_input is None:
            raise LoopInputOutsideLoopError(
                f"{place} reads LoopInput(), which names the input of a loop body, and it is "
                "not in one"
            )
        return self.loop_input

    def _get_loop_item(self, place: str) -> TypedValue:
        if self.loop_item is None:
            raise LoopItemOutsideForEachError(
                f"{place} reads LoopItem(), which names the item of a pass of a loop over a list, "
                "and it is not in the body of one"
            )
        return self.loop_item

    def _get_branch_start(self, reference: BranchStart, place: str) -> TypedValue:
        if self.branch_start is None:
            raise BranchStartOutsideBranchesError(
                f"{place} reads BranchStart(), which names the network that every branch of a "
                "branches step starts from, and it is not in the body of one"
            )
        return _read_fields(reference, self.branch_start, place)

    def _get_branch_value(self, reference: BranchValue, place: str) -> TypedValue:
        if self.branch_values is None:
            raise BranchValueOutsideBranchesError(
                f"{place} reads BranchValue({reference.name!r}), which names one value of one "
                "branch, and it is not in the body of a branches step"
            )
        if reference.name not in self.branch_values:
            named = ", ".join(repr(name) for name in self.branch_values) or "no branch value"
            raise UnknownBranchValueError(
                f"{place} reads BranchValue({reference.name!r}), and its branches step names "
                f"{named}"
            )
        return self.branch_values[reference.name]

    def _get_output_value(self, output: Output, place: str) -> TypedValue:
        if output.step_id not in self.outputs:
            raise StepNotFoundError(
                f"{place} reads the output of {output.step_id!r}, but {self._reach}"
            )
        return _read_fields(output, self.outputs[output.step_id], place)


def _read_fields(reference: ReadsFields, held: TypedValue, place: str) -> TypedValue:
    value_type = held.value_type
    for index in range(len(reference.attributes)):
        value_type = _get_field_type(reference, index, value_type, place)
    framework = held.framework if holds_network_or_network_ref(value_type) else None
    return TypedValue(value_type, framework)


def _get_field_type(reference: ReadsFields, index: int, owner: object, place: str) -> object:
    field_type = _find_field_type(reference, index, owner, place)
    if field_type is None:
        raise UnknownOutputAttributeError(
            f"{place} reads {_build_read_text(reference, index)}, which is "
            f"{build_type_text(owner)} and has no field {reference.attributes[index]!r}"
        )
    return field_type


def _find_field_type(
    reference: ReadsFields, index: int, owner: object, place: str
) -> object | None:
    try:
        return find_field_type(owner, reference.attributes[index])
    except UnresolvedAnnotationError as error:
        read = _build_read_text(reference, index + 1)
        raise UnresolvedAnnotationError(f"{place} reads {read}, but {error}") from error


def _build_read_text(reference: ReadsFields, attribute_count: int) -> str:
    read = "".join(f".{name}" for name in reference.attributes[:attribute_count])
    return f"{_build_base_text(reference)}{read}"


def _build_base_text(reference: ReadsFields) -> str:
    if isinstance(reference, Output):
        return f"Output({reference.step_id!r})"
    return "BranchStart()"
