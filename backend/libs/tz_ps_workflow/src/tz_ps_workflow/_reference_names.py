"""Write a graph under the new names of its nodes, variables, functions and parameters."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from typing import cast

from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._comparisons import Absolute, Comparison, Condition, Division, Subtraction
from tz_ps_workflow._conditions import All, Any, Not
from tz_ps_workflow._graph import (
    CallStep,
    ConditionStep,
    FinishCheck,
    ForEachStep,
    FunctionDefinition,
    LoopStep,
    Step,
    StepCall,
    Variable,
    WorkflowGraph,
)
from tz_ps_workflow._references import Output, Previous, Reference, Var


@dataclass(frozen=True)
class Names:
    """Each maps the name a thing had to the one it has now, and holds None for a variable, a
    parameter or a function that is gone. ``parameters`` is by the name its function had."""

    steps: Mapping[str, str] = field(default_factory=dict)
    variables: Mapping[str, str | None] = field(default_factory=dict)
    functions: Mapping[str, str | None] = field(default_factory=dict)
    parameters: Mapping[str, Mapping[str, str | None]] = field(default_factory=dict)

    def build_function_scope(self, function_name: str | None) -> Names:
        """For what stands in the function, where a ``Var`` reads a parameter. None is the
        workflow itself."""
        if function_name is None:
            return self
        return replace(self, variables=self.parameters.get(function_name, {}))


def build_renamed_graph(graph: WorkflowGraph, names: Names) -> WorkflowGraph:
    """A variable or a parameter that is gone leaves its definition and each call that gives
    it a value. A read of one keeps the old name."""
    return replace(
        graph,
        variables=_build_renamed_variables(graph.variables, names.variables),
        functions=tuple(
            _build_renamed_function(function, names.build_function_scope(function.name))
            for function in graph.functions
        ),
        steps=_build_renamed_steps(graph.steps, names),
    )


def _build_renamed_function(function: FunctionDefinition, names: Names) -> FunctionDefinition:
    return replace(
        function,
        name=names.functions.get(function.name) or function.name,
        parameters=_build_renamed_variables(function.parameters, names.variables),
        steps=_build_renamed_steps(function.steps, names),
        result=build_renamed_value(function.result, names),
    )


def _build_renamed_variables(
    variables: tuple[Variable, ...], names: Mapping[str, str | None]
) -> tuple[Variable, ...]:
    return tuple(
        replace(variable, name=name)
        for variable in variables
        if (name := names.get(variable.name, variable.name)) is not None
    )


def build_renamed_step(step: Step, names: Names) -> Step:
    """The step, each step inside it, and what they read."""
    step_id = names.steps.get(step.step_id, step.step_id)
    match step:
        case StepCall():
            return replace(
                step,
                step_id=step_id,
                arguments=tuple(build_renamed_value(value, names) for value in step.arguments),
                keywords=_build_renamed_entries(step.keywords, names),
            )
        case CallStep():
            return replace(
                step,
                step_id=step_id,
                function_name=names.functions.get(step.function_name) or step.function_name,
                input=build_renamed_value(step.input, names),
                arguments=_build_renamed_arguments(step, names),
            )
        case ConditionStep():
            return replace(
                step,
                step_id=step_id,
                condition=build_renamed_value(step.condition, names),
                branch_input=build_renamed_value(step.branch_input, names),
                then=_build_renamed_steps(step.then, names),
                otherwise=_build_renamed_steps(step.otherwise, names),
            )
        case LoopStep():
            return replace(
                step,
                step_id=step_id,
                start=build_renamed_value(step.start, names),
                max_passes=build_renamed_value(step.max_passes, names),
                body=tuple(_build_renamed_item(item, names) for item in step.body),
            )
        case ForEachStep():
            return replace(
                step,
                step_id=step_id,
                start=build_renamed_value(step.start, names),
                items=build_renamed_value(step.items, names),
                steps=_build_renamed_steps(step.steps, names),
            )


def build_renamed_value[T](value: T, names: Names) -> T:
    """The value itself where it reads nothing that ``names`` holds."""
    return cast(T, _build_renamed(value, names))


def _build_renamed(value: object, names: Names) -> object:
    match value:
        case Output():
            return Output(names.steps.get(value.step_id, value.step_id), value.attributes)
        case Var():
            return Var(names.variables.get(value.name) or value.name)
        case Previous():
            return Previous(build_renamed_value(value.reference, names))
        case AttributeChange():
            return replace(value, value=_build_renamed(value.value, names))
        case Subtraction() | Division():
            return type(value)(
                _build_renamed(value.left, names), _build_renamed(value.right, names)
            )
        case Absolute():
            return Absolute(_build_renamed(value.value, names))
        case Comparison():
            left, right = _build_renamed(value.left, names), _build_renamed(value.right, names)
            return Comparison(left, value.operator, right)
        case All() | Any():
            return type(value)(
                *(_build_renamed_condition(held, names) for held in value.conditions)
            )
        case Not():
            return Not(_build_renamed_condition(value.condition, names))
        case _:
            return value


def _build_renamed_condition(
    condition: Condition | Reference, names: Names
) -> Condition | Reference:
    return build_renamed_value(condition, names)


def _build_renamed_entries(
    entries: tuple[tuple[str, object], ...], names: Names
) -> tuple[tuple[str, object], ...]:
    return tuple((key, _build_renamed(value, names)) for key, value in entries)


def _build_renamed_arguments(call: CallStep, names: Names) -> tuple[tuple[str, object], ...]:
    parameters = names.parameters.get(call.function_name, {})
    return tuple(
        (name, _build_renamed(value, names))
        for old_name, value in call.arguments
        if (name := parameters.get(old_name, old_name)) is not None
    )


def _build_renamed_steps(steps: tuple[Step, ...], names: Names) -> tuple[Step, ...]:
    return tuple(build_renamed_step(step, names) for step in steps)


def _build_renamed_item(item: Step | FinishCheck, names: Names) -> Step | FinishCheck:
    if not isinstance(item, FinishCheck):
        return build_renamed_step(item, names)
    return FinishCheck(
        build_renamed_value(item.condition, names), build_renamed_value(item.value, names)
    )
