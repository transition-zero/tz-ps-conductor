from __future__ import annotations

import ast
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TypeAlias

from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._loops import OnLimit
from tz_ps_workflow._references import Reference
from tz_ps_workflow.errors import NotGeneratedCodeError


@dataclass(frozen=True)
class ParsedVariable:
    node: ast.arg
    value_type: type
    default: object
    framework: str | None = None


@dataclass(frozen=True)
class ParsedStep:
    node: ast.Call
    step_id: str
    function: Callable[..., object]
    arguments: tuple[object, ...]
    keywords: tuple[tuple[str, object], ...]


@dataclass(frozen=True)
class ParsedLoop:
    """``pass_name`` names the pass function that holds the loop's body."""

    node: ast.Call
    loop_id: str
    pass_name: str
    max_passes: object
    on_limit: OnLimit


@dataclass(frozen=True)
class ParsedForEach:
    """``pass_name`` names the pass function that holds the loop's body."""

    node: ast.Call
    loop_id: str
    pass_name: str
    start: object
    items: object


@dataclass(frozen=True)
class ParsedCall:
    """``function_name`` is the function's own name, and ``call_input`` is None when the call
    passes no input by position."""

    node: ast.Call
    call_id: str
    function_name: str
    call_input: object
    arguments: tuple[tuple[str, object], ...]


@dataclass(frozen=True)
class ParsedCondition:
    node: ast.If
    condition_id: str
    condition: Condition | Reference
    then: tuple[ParsedStatement, ...]
    otherwise: tuple[ParsedStatement, ...]


@dataclass(frozen=True)
class ParsedStopTest:
    node: ast.If
    condition: Condition | Reference
    value: object


ParsedStatement: TypeAlias = (
    ParsedStep | ParsedLoop | ParsedForEach | ParsedCall | ParsedCondition | ParsedStopTest
)


@dataclass(frozen=True)
class ParsedPass:
    node: ast.FunctionDef
    statements: tuple[ParsedStatement, ...]


@dataclass
class ParsedWorkflow:
    """Each list grows in source order, so a refusal of the parse leaves what came before it."""

    node: ast.FunctionDef
    variables: list[ParsedVariable] = field(default_factory=list)
    statements: list[ParsedStatement] = field(default_factory=list)


@dataclass
class ParsedFunction:
    node: ast.FunctionDef
    parameters: list[ParsedVariable] = field(default_factory=list)
    statements: list[ParsedStatement] = field(default_factory=list)
    result: object = None


@dataclass
class ParsedBody:
    """``refusal`` is the first part outside the grammar, where the parse stopped. ``passes``
    holds each pass function that the parse read whole, by name."""

    workflow: ParsedWorkflow | None = None
    passes: dict[str, ParsedPass] = field(default_factory=dict)
    functions: list[ParsedFunction] = field(default_factory=list)
    refusal: NotGeneratedCodeError | None = None

    def get_refusal(self) -> NotGeneratedCodeError:
        if self.refusal is None:
            raise LookupError("the parse read the whole module")
        return self.refusal

    def find_pass(self, name: str) -> ParsedPass | None:
        return self.passes.get(name)
