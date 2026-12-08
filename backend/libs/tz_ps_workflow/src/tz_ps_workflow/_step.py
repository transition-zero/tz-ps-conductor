from __future__ import annotations

import functools
import inspect
from collections.abc import Callable
from typing import cast

from tz_ps_workflow._engine import StepInvocation, run_step_of_active_run
from tz_ps_workflow._modules import is_module_attribute
from tz_ps_workflow._outputs import is_step_output_type
from tz_ps_workflow._step_definition import (
    Recovery,
    StepDefinition,
    find_step_definition,
    set_step_definition,
)
from tz_ps_workflow._types import build_type_text, get_return_type
from tz_ps_workflow.errors import (
    MissingAnnotationError,
    NotAStepError,
    ReservedNameError,
    UnimportableStepError,
    UnresolvedAnnotationError,
    UnsupportedReturnTypeError,
)


def step[F: Callable[..., object]](
    *,
    name: str,
    version: int,
    recovery: Recovery = Recovery.RECORD,
    label: str | None = None,
    group: str | None = None,
    description: str | None = None,
) -> Callable[[F], F]:
    """The step that a generated module calls takes ``id=`` beside the function's own
    arguments, and runs in the workflow run. A call with no ``id`` is a plain call.

    An async step runs its own blocking work through ``run_in_a_thread``, and starts no
    thread of its own. A stop of this process cannot end a thread, so it waits for the
    threads that ``run_in_a_thread`` counts and keeps the run's beat while one of them runs.
    A thread the step starts by any other means is not counted: the stop reports the run as
    stopped, and the next process replays the step while that thread still runs here."""

    def build_step(function: F) -> F:
        _validate_function(function)
        _validate_signature(function)
        _validate_resolvable_return_type(function)
        is_async = inspect.iscoroutinefunction(function)
        definition = StepDefinition(name, version, recovery, label, group, description, is_async)
        return cast(F, _build_step_function(function, definition))

    return build_step


def get_step_definition(function: Callable[..., object]) -> StepDefinition:
    definition = find_step_definition(function)
    if definition is None:
        raise NotAStepError(f"{_build_callable_text(function)} has no @step")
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


def validate_step_return_type(function: Callable[..., object]) -> None:
    annotation = get_return_type(function)
    if not is_step_output_type(annotation, function.__module__):
        raise UnsupportedReturnTypeError(
            f"the step {function.__name__!r} returns {build_type_text(annotation)}; a step "
            "returns a Network, a plain value, or a frozen pydantic model whose fields are of "
            "these"
        )


def _build_step_function(
    function: Callable[..., object], definition: StepDefinition
) -> Callable[..., object]:
    # The generated module imports a step by its __module__ and __name__, which wraps keeps.
    @functools.wraps(function)
    def run_step(*args: object, id: str | None = None, **kwargs: object) -> object:
        if id is None:
            return function(*args, **kwargs)
        return run_step_of_active_run(StepInvocation(function, definition, id, args, kwargs))

    set_step_definition(run_step, definition)
    return run_step


def _validate_resolvable_return_type(function: Callable[..., object]) -> None:
    try:
        validate_step_return_type(function)
    except UnresolvedAnnotationError:
        # A name defined later in the module resolves by add_step, which checks again.
        return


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
