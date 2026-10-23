from __future__ import annotations

import ast
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TypeAlias

from tz_ps_workflow.errors import NotGeneratedCodeError


@dataclass(frozen=True)
class ParsedVariable:
    node: ast.arg
    value_type: type
    default: object


@dataclass(frozen=True)
class ParsedStep:
    node: ast.Call
    step_id: str
    function: Callable[..., object]
    arguments: tuple[object, ...]
    keywords: tuple[tuple[str, object], ...]


ParsedStatement: TypeAlias = ParsedStep


@dataclass
class ParsedWorkflow:
    """Each list grows in source order, so a refusal of the parse leaves what came before it."""

    node: ast.FunctionDef
    variables: list[ParsedVariable] = field(default_factory=list)
    statements: list[ParsedStatement] = field(default_factory=list)


@dataclass
class ParsedBody:
    """``refusal`` is the first part outside the grammar, where the parse stopped."""

    workflow: ParsedWorkflow | None = None
    refusal: NotGeneratedCodeError | None = None

    def get_refusal(self) -> NotGeneratedCodeError:
        if self.refusal is None:
            raise LookupError("the parse read the whole module")
        return self.refusal
