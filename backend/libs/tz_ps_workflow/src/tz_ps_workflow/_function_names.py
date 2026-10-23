from __future__ import annotations

import ast
from collections.abc import Mapping
from dataclasses import dataclass

from tz_ps_workflow._import_parser import ImportedName
from tz_ps_workflow._names import LOOP_INPUT_NAME, find_output_step_id
from tz_ps_workflow._references import LoopInput, Output, Reference, Var
from tz_ps_workflow._source import Positioned, Source
from tz_ps_workflow.errors import NotGeneratedCodeError


@dataclass(frozen=True)
class FunctionNames:
    """What a bare name means in one generated function. A parameter, a step output and the
    loop input hide an import, as they do in Python. ``read_names`` holds each name that the
    function reads."""

    source: Source
    imports: Mapping[str, ImportedName]
    variables: frozenset[str]
    read_names: frozenset[str]
    is_pass: bool = False

    def find_reference(self, name: str) -> Reference | None:
        if self.is_pass and name == LOOP_INPUT_NAME:
            return LoopInput()
        if name in self.variables:
            return Var(name)
        step_id = find_output_step_id(name)
        return None if step_id is None else Output(step_id)

    def find_import(self, node: ast.expr) -> ImportedName | None:
        if not isinstance(node, ast.Name) or self.find_reference(node.id) is not None:
            return None
        return self.imports.get(node.id)

    def build_refusal(self, node: Positioned, message: str) -> NotGeneratedCodeError:
        return self.source.build_refusal(node, message)

    def build_code_quote(self, node: Positioned) -> str:
        return self.source.build_code_quote(node)
