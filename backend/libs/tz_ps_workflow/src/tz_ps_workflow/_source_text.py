"""The words a refusal of an edit uses for a read and for what supplies it."""

from __future__ import annotations

from collections.abc import Sequence

from tz_ps_workflow._edit_operations import NodeSlot, SlotField
from tz_ps_workflow._graph import (
    CallStep,
    ConditionStep,
    ForEachStep,
    LoopStep,
    Step,
    StepCall,
)
from tz_ps_workflow._read_sources import OwnedSlot, PlainValue, Source
from tz_ps_workflow._references import LoopInput, LoopItem, Output, PassNumber, Previous, Var

_KINDS: dict[type, str] = {
    StepCall: "step",
    CallStep: "call",
    ConditionStep: "If",
    LoopStep: "loop until",
    ForEachStep: "for each",
}


def build_kind_text(step: Step) -> str:
    return _KINDS[type(step)]


def build_sources_text(sources: Sequence[Source]) -> str:
    return " and ".join(build_source_text(source) for source in sources) or "nothing"


def build_taken_text(taken: Source | PlainValue | None) -> str:
    if isinstance(taken, PlainValue):
        return f"the value {taken.value!r}"
    return "nothing" if taken is None else build_source_text(taken)


def build_source_text(source: Source) -> str:
    match source.reference:
        case Output() as output:
            return repr(".".join((output.step_id, *output.attributes)))
        case Previous() as previous:
            output = previous.reference
            return f"{'.'.join((output.step_id, *output.attributes))!r} of the pass before"
        case Var() as variable:
            named = repr(variable.name)
            function = source.function_name
            return named if function is None else f"{named} of the function {function!r}"
        case LoopInput():
            return f"the input of a pass of {source.loop_id!r}"
        case LoopItem():
            return f"the item of a pass of {source.loop_id!r}"
        case PassNumber():
            return f"the pass number of {source.loop_id!r}"


def build_slot_text(slot: NodeSlot) -> str:
    match slot.field:
        case SlotField.KEYWORD | SlotField.ARGUMENT:
            return f"its {slot.field} {slot.key!r}"
        case SlotField.BRANCH:
            return f"what its branch {slot.key!r} gives"
        case SlotField.CARRY:
            return "what each pass passes on"
        case SlotField.RESULT:
            return "its result"
        case SlotField.TEST:
            return f"the {slot.key} of its test {slot.index}"
        case _:
            return f"its {slot.field}"


def build_owner_text(slot: OwnedSlot) -> str:
    kind = "function" if slot.slot.field is SlotField.RESULT else "node"
    return f"the {kind} {slot.owner!r}"


def build_definition_text(name: str, function_name: str | None) -> str:
    """The variable of the workflow, or the parameter of the function that is named."""
    if function_name is None:
        return f"the variable {name!r}"
    return f"the parameter {name!r} of the function {function_name!r}"
