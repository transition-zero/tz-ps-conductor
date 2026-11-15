from __future__ import annotations

import inspect
import sys
from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum, StrEnum
from typing import Final

from tz_ps_workflow._modules import is_importable

_DEFINITION_ATTRIBUTE: Final = "__step_definition__"


class Recovery(StrEnum):
    RECORD = "record"
    RECOMPUTE = "recompute"


@dataclass(frozen=True)
class StepDefinition:
    name: str
    version: int
    recovery: Recovery
    label: str | None
    group: str | None
    description: str | None
    is_async: bool


def set_step_definition(function: Callable[..., object], definition: StepDefinition) -> None:
    setattr(function, _DEFINITION_ATTRIBUTE, definition)


def find_step_definition(function: object) -> StepDefinition | None:
    definition = getattr(function, _DEFINITION_ATTRIBUTE, None)
    return definition if isinstance(definition, StepDefinition) else None


def is_recorded_step(function: object) -> bool:
    definition = find_step_definition(function)
    return definition is not None and definition.recovery is Recovery.RECORD


# The built-in step that writes a version. A step of another package that writes one cannot be
# told apart from any other step.
SAVE_STEP_NAME: Final = "workflow.save"


def is_save_step(function: object) -> bool:
    definition = find_step_definition(function)
    return definition is not None and definition.name == SAVE_STEP_NAME


def is_step_defined_in(value: object, module: str) -> bool:
    return (
        inspect.isfunction(value)
        and value.__module__ == module
        and find_step_definition(value) is not None
    )


def is_step_enum(value_type: object) -> bool:
    if not (isinstance(value_type, type) and issubclass(value_type, Enum)):
        return False
    return is_step_class(value_type)


def is_step_class(value_type: type) -> bool:
    """A step module is any module that holds a top-level step, announced by an entry point
    or not, so that a workflow can be built before its package is installed."""
    return is_importable(value_type) and _is_step_module(value_type.__module__)


def _is_step_module(name: str) -> bool:
    attributes = vars(sys.modules[name]).values()
    return any(is_step_defined_in(value, name) for value in attributes)
