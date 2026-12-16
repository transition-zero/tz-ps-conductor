"""Build a workflow again from its graph, so an edited graph meets every check of the builder."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import replace
from typing import Any, cast

from tz_ps_workflow._blocks import Branch, LoopBody, StepBlock
from tz_ps_workflow._functions import FunctionBody, iterate_function_calls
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
from tz_ps_workflow._references import Reference
from tz_ps_workflow._workflow import Workflow


def build_workflow(graph: WorkflowGraph) -> Workflow:
    """``graph`` is bound. Its variables are taken as a builder has checked them."""
    workflow = Workflow._build_around(WorkflowGraph(graph.name, graph.variables))
    for function in _list_functions_in_call_order(graph):
        workflow.add_function(function.name, _build_function_body(function))
    _add_steps(workflow, graph.steps)
    return workflow


def build_checked_variables(name: str, variables: Sequence[Variable]) -> tuple[Variable, ...]:
    """The variables as a builder of the workflow ``name`` takes them, in order."""
    workflow = Workflow(name)
    for variable in variables:
        if variable.framework is None:
            workflow.add_variable(variable.name, variable.value_type, default=variable.default)
        else:
            workflow.add_network_variable(
                variable.name, framework=variable.framework, default=variable.default
            )
    return workflow._graph.variables


def build_checked_parameters(
    function: FunctionDefinition, parameters: tuple[Variable, ...]
) -> tuple[Variable, ...]:
    """``parameters`` as the builder of a function takes them, in order."""
    body = _build_function_body(replace(function, parameters=parameters, steps=()))
    return body.build_definition(function.name).parameters


def _list_functions_in_call_order(graph: WorkflowGraph) -> list[FunctionDefinition]:
    """Each function after those it calls, and otherwise as the graph holds them. Functions
    that call each other keep their order, and the builder refuses them."""
    pending = list(graph.functions)
    listed: list[FunctionDefinition] = []
    while pending:
        waiting = {function.name for function in pending}
        ready = next(
            (
                function
                for function in pending
                if not _list_called_names(function) & (waiting - {function.name})
            ),
            pending[0],
        )
        pending.remove(ready)
        listed.append(ready)
    return listed


def _list_called_names(function: FunctionDefinition) -> set[str]:
    return {call.function_name for call in iterate_function_calls(function.steps)}


def _build_function_body(function: FunctionDefinition) -> FunctionBody:
    body = FunctionBody()
    for parameter in function.parameters:
        body.add_parameter(parameter.name, parameter.value_type, default=parameter.default)
    _add_steps(body, function.steps)
    return body.set_result(function.result)


def _add_steps(block: StepBlock, steps: tuple[Step, ...]) -> None:
    for step in steps:
        _add_step(block, step)


def _add_step(block: StepBlock, step: Step) -> None:
    match step:
        case StepCall():
            keywords = cast("dict[str, Any]", dict(step.keywords))
            block.add_step(step.step_id, step.function, *step.arguments, **keywords)
        case CallStep():
            arguments = cast("dict[str, Any]", dict(step.arguments))
            block.add_call(step.step_id, step.function_name, step.input, **arguments)
        case ConditionStep():
            block.add_condition(
                step.step_id,
                step.condition,
                then=_build_branch(step.then),
                otherwise=_build_branch(step.otherwise),
            )
        case LoopStep():
            block.add_loop_until(
                step.step_id,
                body=_build_loop_body(step.body),
                max_passes=cast("int | Reference", step.max_passes),
                on_limit=step.on_limit,
            )
        case ForEachStep():
            block.add_for_each(
                step.step_id, items=step.items, body=_build_loop_body(step.steps), start=step.start
            )


def _build_branch(steps: tuple[Step, ...]) -> Branch:
    branch = Branch()
    _add_steps(branch, steps)
    return branch


def _build_loop_body(items: tuple[Step | FinishCheck, ...]) -> LoopBody:
    body = LoopBody()
    for item in items:
        if isinstance(item, FinishCheck):
            body.set_finished_when(item.condition, value=item.value)
        else:
            _add_step(body, item)
    return body
