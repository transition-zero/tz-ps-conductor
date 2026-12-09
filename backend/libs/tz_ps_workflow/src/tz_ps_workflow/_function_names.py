from __future__ import annotations

import ast
from collections.abc import Mapping
from dataclasses import dataclass, field

from tz_ps_workflow._import_parser import ImportedName
from tz_ps_workflow._names import (
    BRANCH_START_NAME,
    CURRENT_PASS_NAME,
    LOOP_INPUT_NAME,
    LOOP_ITEM_NAME,
    find_output_step_id,
)
from tz_ps_workflow._references import (
    BranchStart,
    BranchValue,
    LoopInput,
    LoopItem,
    Output,
    Previous,
    Reference,
    Var,
)
from tz_ps_workflow._source import Positioned, Source
from tz_ps_workflow.errors import NotGeneratedCodeError


@dataclass(frozen=True)
class FunctionNames:
    """What a bare name means in one generated function. A parameter, a step output, the loop
    input, the loop item, the pass and a read of the pass before hide an import, as they do in
    Python.
    ``read_names`` holds each name that the function reads, and ``previous_reads`` each read of
    the pass before by its name. ``branch_values`` holds the name of each branch value that a
    branches step's body function takes."""

    source: Source
    imports: Mapping[str, ImportedName]
    variables: frozenset[str]
    read_names: frozenset[str]
    is_pass: bool = False
    has_current_pass: bool = False
    has_loop_item: bool = False
    is_branch: bool = False
    branch_values: frozenset[str] = frozenset()
    previous_reads: Mapping[str, Previous] = field(default_factory=dict)

    def find_reference(self, name: str) -> Reference | None:
        if self.is_pass and name == LOOP_INPUT_NAME:
            return LoopInput()
        if self.has_loop_item and name == LOOP_ITEM_NAME:
            return LoopItem()
        if self.is_branch and name == BRANCH_START_NAME:
            return BranchStart()
        if name in self.branch_values:
            return BranchValue(name)
        if name in self.variables:
            return Var(name)
        step_id = find_output_step_id(name)
        return None if step_id is None else Output(step_id)

    def find_import(self, node: ast.expr) -> ImportedName | None:
        if not isinstance(node, ast.Name) or self.holds_local_name(node.id):
            return None
        return self.imports.get(node.id)

    def holds_local_name(self, name: str) -> bool:
        is_current_pass = self.has_current_pass and name == CURRENT_PASS_NAME
        is_read = name in self.previous_reads
        return is_current_pass or is_read or self.find_reference(name) is not None

    def build_refusal(self, node: Positioned, message: str) -> NotGeneratedCodeError:
        return self.source.build_refusal(node, message)

    def build_code_quote(self, node: Positioned) -> str:
        return self.source.build_code_quote(node)
