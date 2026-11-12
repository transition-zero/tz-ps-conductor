from __future__ import annotations

import os
import warnings
from collections.abc import Mapping
from pathlib import Path
from typing import Self

from pydantic import JsonValue

from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow._launch import RunArguments, run_workflow
from tz_ps_workflow._module_parser import build_comment_warning, parse_module_text
from tz_ps_workflow._run import WorkflowRun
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

    def write(self, path: str | os.PathLike[str]) -> Workflow:
        target = Path(path)
        module = build_module_text(self._graph, target.name)
        target.write_text(module, encoding="utf-8", newline="\n")
        return self

    def run(
        self,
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
        arguments = RunArguments(project, values, solve_params or {}, up_to)
        return run_workflow(self._graph, arguments)

    def copy(self) -> Workflow:
        # Safe to share: the graph is frozen, and every builder call copies the values it takes.
        return Workflow._build_around(self._graph)
