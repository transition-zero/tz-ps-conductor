from __future__ import annotations

import inspect
import sys
from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum, StrEnum
from typing import Final

from tz_ps_workflow._modules import is_importable, is_module_attribute
from tz_ps_workflow.errors import (
    MissingAnnotationError,
    NotAStepError,
    ReservedNameError,
    UnimportableStepError,
)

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


def step[F: Callable[..., object]](
    *,
    name: str,
    version: int,
    recovery: Recovery = Recovery.RECORD,
    label: str | None = None,
    group: str | None = None,
) -> Callable[[F], F]:
    definition = StepDefinition(name, version, recovery, label, group)

    def set_step_definition(function: F) -> F:
        _validate_function(function)
        _validate_signature(function)
        setattr(function, _DEFINITION_ATTRIBUTE, definition)
        return function

    return set_step_definition


def get_step_definition(function: Callable[..., object]) -> StepDefinition:
    if not _is_step(function):
        raise NotAStepError(f"{_build_callable_text(function)} has no @step")
    definition: StepDefinition = getattr(function, _DEFINITION_ATTRIBUTE)
    return definition


def validate_importable_step(function: Callable[..., object]) -> None:
    if function.__module__ == "__main__":
        raise UnimportableStepError(
            f"the step {function.__name__!r} is defined in __main__, for example in a notebook "
            "cell; a step must live in an installed package"
        )
    if not is_module_attribute(function, function.__module__):
        raise UnimportableStepError(
            f"the step {function.__name__!r} is not a top-level function of the module "
            f"{function.__module__!r}, so the generated module cannot import it"
        )


def is_step_enum(value_type: object) -> bool:
    """An Enum that a step module defines. Until the step registry exists, a step module is
    any module that holds a top-level step."""
    if not (isinstance(value_type, type) and issubclass(value_type, Enum)):
        return False
    return is_importable(value_type) and _is_step_module(value_type.__module__)


def _is_step_module(name: str) -> bool:
    attributes = vars(sys.modules[name]).values()
    return any(_is_step_defined_in(value, name) for value in attributes)


def _is_step_defined_in(value: object, module: str) -> bool:
    return inspect.isfunction(value) and value.__module__ == module and _is_step(value)


def _is_step(function: Callable[..., object]) -> bool:
    return isinstance(getattr(function, _DEFINITION_ATTRIBUTE, None), StepDefinition)


def _build_callable_text(function: object) -> str:
    name = getattr(function, "__name__", None)
    return f"the function {name!r}" if isinstance(name, str) else repr(function)


def _validate_function(function: object) -> None:
    if not inspect.isfunction(function):
        raise NotAStepError(f"@step marks a function, and {function!r} is not one")


def _validate_signature(function: Callable[..., object]) -> None:
    signature = inspect.signature(function)
    for parameter in signature.parameters.values():
        _validate_parameter(function, parameter)
    if signature.return_annotation is inspect.Signature.empty:
        raise MissingAnnotationError(f"the step {function.__name__!r} has no return annotation")


def _validate_parameter(function: Callable[..., object], parameter: inspect.Parameter) -> None:
    if parameter.annotation is inspect.Parameter.empty:
        raise MissingAnnotationError(
            f"the step {function.__name__!r} has no annotation on its parameter {parameter.name!r}"
        )
    if parameter.name == "id":
        raise ReservedNameError(
            f"the step {function.__name__!r} has a parameter called 'id', which its call passes"
        )
