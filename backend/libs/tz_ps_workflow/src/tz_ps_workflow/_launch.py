from __future__ import annotations

import types
from collections.abc import Callable, Mapping
from typing import cast
from uuid import uuid4

from tz_ps_ports import InProcessStepRecorder

from tz_ps_workflow._engine import EngineRun, run_in_worker_thread
from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow._graph import ConditionStep, LoopStep, StepCall, WorkflowGraph
from tz_ps_workflow._names import build_python_name
from tz_ps_workflow._registry import discover_steps
from tz_ps_workflow._run import WorkflowRun
from tz_ps_workflow._run_report import RunReport
from tz_ps_workflow._run_solve_params import SolveParamsByFramework, build_run_solve_params
from tz_ps_workflow._run_values import build_run_values
from tz_ps_workflow.errors import UnsupportedWorkflowError


def run_workflow(
    graph: WorkflowGraph, given: Mapping[str, object], solve_params: SolveParamsByFramework
) -> WorkflowRun:
    """Checks the steps and the values before anything runs, and answers once the run has
    started."""
    calls = _list_step_calls(graph)
    registry = discover_steps()
    for call in calls:
        registry.validate_usable_step(call.function)
    values = build_run_values(graph, given)
    run_params = build_run_solve_params(solve_params)
    run_id = uuid4().hex
    report = RunReport()
    entry = _load_entry_function(graph)
    run_in_worker_thread(
        EngineRun(run_id, InProcessStepRecorder(), report, entry, values, run_params)
    )
    return WorkflowRun(run_id, values, run_params, report)


def _list_step_calls(graph: WorkflowGraph) -> list[StepCall]:
    for step in graph.steps:
        if isinstance(step, ConditionStep | LoopStep):
            kind = "condition" if isinstance(step, ConditionStep) else "loop"
            raise UnsupportedWorkflowError(
                f"the workflow {graph.name!r} holds the {kind} {step.step_id!r}, and a run "
                "takes a workflow of steps alone"
            )
    return [step for step in graph.steps if isinstance(step, StepCall)]


def _load_entry_function(graph: WorkflowGraph) -> Callable[..., object]:
    """Runs the generated text of ``graph``, which nothing stored or changed, as the module
    a run executes."""
    python_name = build_python_name(graph.name)
    text = build_module_text(graph, f"{python_name}.py")
    module = types.ModuleType(python_name)
    exec(compile(text, f"<workflow {graph.name}>", "exec"), module.__dict__)
    return cast(Callable[..., object], module.__dict__[python_name])
