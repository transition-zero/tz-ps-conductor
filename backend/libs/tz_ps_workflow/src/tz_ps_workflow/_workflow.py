from __future__ import annotations

import os
import warnings
from collections.abc import Mapping
from dataclasses import replace
from pathlib import Path
from typing import Self

from pydantic import JsonValue

from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow._launch import RunArguments, RunFromArguments, run_workflow, run_workflow_from
from tz_ps_workflow._module_names import validate_module_names
from tz_ps_workflow._module_parser import build_comment_warning, parse_module_text
from tz_ps_workflow._names import validate_workflow_name
from tz_ps_workflow._run import WorkflowRun
from tz_ps_workflow._step_types import FunctionSignature, build_function_signature
from tz_ps_workflow._validation import build_loop_types
from tz_ps_workflow._workflow_builder import WorkflowBuilder


class Workflow(WorkflowBuilder):
    @classmethod
    def load_module(cls, path: str | os.PathLike[str]) -> Self:
        """Takes any layout of the code that ``write`` generates, and refuses any other module
        with ``NotGeneratedCodeError``. Warns about each comment but the header, because the
        next ``write`` removes them."""
        parsed = parse_module_text(Path(path).read_text(encoding="utf-8"))
        if parsed.comments:
            warnings.warn(build_comment_warning(parsed.comments), UserWarning, stacklevel=2)
        return cls._build_around(parsed.graph)

    def list_function_signatures(self) -> list[FunctionSignature]:
        """In the order of the graph, with the type of each result as the checks work it
        out."""
        results = build_loop_types(self._graph).results
        return [
            build_function_signature(function, results[function.name])
            for function in self._graph.functions
        ]

    def write(self, path: str | os.PathLike[str]) -> Workflow:
        target = Path(path)
        module = build_module_text(self._graph, target.name)
        target.write_text(module, encoding="utf-8", newline="\n")
        return self

    def run(
        self,
        /,
        *,
        project: str,
        solve_params: Mapping[str, Mapping[str, JsonValue]] | None = None,
        up_to: str | None = None,
        **values: object,
    ) -> WorkflowRun:
        """Answers once the store holds the run, which can still be queued. ``project`` must
        name a project that exists, and not the unassigned project. A variable with no value
        takes its default. ``solve_params`` holds, under a framework's name, the params each
        ``solve`` of a network on that framework takes for an option that the step leaves
        unchosen.

        ``up_to`` is the key of a step, a pass or a loop, as ``years/7`` or ``years/7/solve``.
        The run ends ``stopped`` after it, and so does each pass and each loop around it. A cancel
        before then, or an end of that row that ends the run, ends it as with no ``up_to``. A run
        that never reaches it runs to its end. A key that names no step, loop or pass of the
        workflow raises ``StepKeyNotFoundError`` before anything runs, and a pass number beyond
        its loop's passes fails the loop when it starts."""
        arguments = RunArguments(project, values, solve_params or {}, up_to=up_to)
        return run_workflow(self._graph, arguments)

    def run_from(
        self,
        earlier: WorkflowRun,
        step_key: str,
        /,
        *,
        up_to: str | None = None,
        solve_params: Mapping[str, Mapping[str, JsonValue]] | None = None,
        **values: object,
    ) -> WorkflowRun:
        """Runs this workflow in the project of ``earlier``, from the step, the pass or the loop
        that ``step_key`` names, as ``years/8``. Each RECORD step, pass and loop before it reuses
        the output that ``earlier`` recorded for it, and writes no copy, and each RECOMPUTE step
        before it runs again. A variable with no value takes the value that ``earlier`` gave it,
        or its default when ``earlier`` has no such variable. ``solve_params`` are those of
        ``earlier`` unless given. ``up_to`` is as for ``run``, and a key at or inside a reused
        pass or loop ends the run after that reused row.

        Before anything runs, it raises ``EarlierRunNotEndedError`` for an ``earlier`` that has
        not ended, ``StepKeyNotFoundError`` for a key that names no step, loop or pass,
        ``EarlierOutputNotFoundError`` for an output that the start needs and ``earlier`` does
        not hold, and ``EarlierRunOfAnotherWorkflowError`` for a run of a workflow of another
        name. A builder stores no version, so its name is all there is to compare, and a run
        under another name recorded its outputs from other code. A loop fails when it starts
        for a pass number beyond its passes, and with
        ``LoopItemChangedError`` when a reused pass, or the pass that holds the start, now has
        another item."""
        arguments = RunFromArguments(step_key, values, solve_params, up_to)
        return run_workflow_from(self._graph, earlier, arguments)

    def copy(self, *, name: str | None = None) -> Workflow:
        # Safe to share: the graph is frozen, and every builder call copies the values it takes.
        if name is None:
            return Workflow._build_around(self._graph)
        graph = replace(self._graph, name=validate_workflow_name(name))
        validate_module_names(graph)
        return Workflow._build_around(graph)
