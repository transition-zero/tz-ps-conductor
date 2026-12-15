"""Set and clear the values that one node of an open graph holds."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import replace
from typing import Final, cast

from tz_ps_workflow._arguments import find_input_name
from tz_ps_workflow._call_arguments import build_call_with_arguments, read_call_arguments
from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._edit_operations import NodeSlot, SlotField
from tz_ps_workflow._functions import find_call_input_parameter
from tz_ps_workflow._graph import (
    CallStep,
    ConditionStep,
    ForEachStep,
    LoopStep,
    Step,
    StepCall,
    WorkflowGraph,
)
from tz_ps_workflow._loops import OnLimit
from tz_ps_workflow._open_graph import BY_POSITION
from tz_ps_workflow._references import Reference
from tz_ps_workflow._source_text import build_kind_text, build_slot_text
from tz_ps_workflow.errors import SlotNotHeldError, locate_refusal

_HELD_FIELDS: Final[dict[type, tuple[SlotField, ...]]] = {
    StepCall: (SlotField.INPUT, SlotField.KEYWORD),
    CallStep: (SlotField.FUNCTION, SlotField.INPUT, SlotField.ARGUMENT),
    ConditionStep: (SlotField.CONDITION,),
    LoopStep: (SlotField.MAX_PASSES, SlotField.ON_LIMIT),
    ForEachStep: (SlotField.START, SlotField.ITEMS),
}

# A read by position, or a parameter's default, takes the place of these alone.
_OPTIONAL_FIELDS: Final = frozenset(
    {SlotField.INPUT, SlotField.KEYWORD, SlotField.ARGUMENT, SlotField.START}
)


def build_step_with_values(
    graph: WorkflowGraph,
    step: Step,
    values: Mapping[NodeSlot, object],
    cleared: Iterable[NodeSlot],
) -> Step:
    with locate_refusal(step.step_id):
        for slot in (*values, *cleared):
            _validate_held(step, slot)
        for slot in cleared:
            if slot in values:
                raise SlotNotHeldError(
                    f"the edit both sets and clears {build_slot_text(slot)} of {step.step_id!r}; "
                    "name it in one of the two"
                )
            if slot.field not in _OPTIONAL_FIELDS:
                raise SlotNotHeldError(
                    f"{build_slot_text(slot)} of the {build_kind_text(step)} {step.step_id!r} "
                    "is required, so it cannot be cleared; set another value"
                )
        match step:
            case StepCall():
                return _build_step_call(step, values, cleared)
            case CallStep():
                return _build_function_call(graph, step, values, cleared)
            case _:
                return _build_frame(step, values, cleared)


def _validate_held(step: Step, slot: NodeSlot) -> None:
    held = _HELD_FIELDS[type(step)]
    if slot.field in held:
        return
    named = ", ".join(_PLURALS.get(field, field.value) for field in held)
    raise SlotNotHeldError(
        f"the {build_kind_text(step)} {step.step_id!r} holds no {slot.field}; it holds {named}"
    )


_PLURALS: Final = {SlotField.KEYWORD: "keywords", SlotField.ARGUMENT: "arguments"}


def _build_step_call(
    call: StepCall, values: Mapping[NodeSlot, object], cleared: Iterable[NodeSlot]
) -> StepCall:
    input_name = find_input_name(call.function)
    named = read_call_arguments(call)
    for slot in cleared:
        name = _get_argument_name(call, slot, input_name)
        if name not in named:
            raise _build_not_given(call, slot)
        if name == input_name:
            named[name] = BY_POSITION
        else:
            del named[name]
    for slot, value in values.items():
        named[_get_argument_name(call, slot, input_name)] = value
    return build_call_with_arguments(call, named)


def _get_argument_name(call: StepCall, slot: NodeSlot, input_name: str | None) -> str:
    name = input_name if slot.field is SlotField.INPUT else slot.key
    if name is None:
        raise SlotNotHeldError(
            f"the step {call.step_id!r} takes no input: its step has no parameter for one"
        )
    return name


def _build_function_call(
    graph: WorkflowGraph,
    call: CallStep,
    values: Mapping[NodeSlot, object],
    cleared: Iterable[NodeSlot],
) -> CallStep:
    name = values.get(NodeSlot(SlotField.FUNCTION), call.function_name)
    call = replace(call, function_name=cast(str, name))
    function = graph.find_function(call.function_name)
    taken = None if function is None else find_call_input_parameter(function)
    input_name = None if taken is None else taken.name
    arguments = dict(call.arguments)
    # An input given by name moves to the one field that holds an input.
    given = arguments.pop(input_name, call.input) if input_name is not None else call.input
    for slot in cleared:
        if slot.field is SlotField.INPUT or slot.key == input_name:
            given = BY_POSITION
        elif slot.key in arguments:
            del arguments[slot.key]
        else:
            raise _build_not_given(call, slot)
    for slot, value in values.items():
        if slot.field is SlotField.INPUT or (
            slot.field is SlotField.ARGUMENT and slot.key == input_name
        ):
            given = _get_input_reference(call, value)
        elif slot.field is SlotField.ARGUMENT:
            arguments[cast(str, slot.key)] = value
    return replace(call, input=cast("Reference | None", given), arguments=tuple(arguments.items()))


def _get_input_reference(call: CallStep, value: object) -> Reference:
    if not isinstance(value, Reference):
        raise SlotNotHeldError(
            f"the input of the call {call.step_id!r} reads a network, and {value!r} reads none; "
            "clear its input to let it read what stands above it"
        )
    return value


def _build_frame(
    step: ConditionStep | LoopStep | ForEachStep,
    values: Mapping[NodeSlot, object],
    cleared: Iterable[NodeSlot],
) -> Step:
    fields = {slot.field: value for slot, value in values.items()}
    match step:
        case ConditionStep():
            condition = fields.get(SlotField.CONDITION, step.condition)
            return replace(step, condition=cast("Condition | Reference", condition))
        case LoopStep():
            return replace(
                step,
                max_passes=fields.get(SlotField.MAX_PASSES, step.max_passes),
                on_limit=cast(OnLimit, fields.get(SlotField.ON_LIMIT, step.on_limit)),
            )
        case ForEachStep():
            start = fields.get(SlotField.START, step.start)
            is_cleared = any(slot.field is SlotField.START for slot in cleared)
            return replace(
                step,
                start=cast(Reference, BY_POSITION if is_cleared or start is None else start),
                items=cast(Reference, fields.get(SlotField.ITEMS, step.items)),
            )


def _build_not_given(call: StepCall | CallStep, slot: NodeSlot) -> SlotNotHeldError:
    return SlotNotHeldError(
        f"the {build_kind_text(call)} {call.step_id!r} gives no value to {build_slot_text(slot)}, "
        "so there is none to clear"
    )
