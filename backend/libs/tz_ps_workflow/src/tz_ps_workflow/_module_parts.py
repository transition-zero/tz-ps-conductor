from __future__ import annotations

import ast
from dataclasses import dataclass

from tz_ps_workflow._source import Source, quote_code
from tz_ps_workflow.errors import NotGeneratedCodeError


@dataclass(frozen=True)
class ModuleParts:
    """``functions`` holds the entry function first, then the pass functions."""

    imports: tuple[ast.ImportFrom, ...]
    functions: tuple[ast.FunctionDef, ...]


def parse_module_parts(source: Source) -> ModuleParts:
    """A generated module holds ``from ... import ...`` lines, then functions, and nothing
    else."""
    body = source.parse_tree().body
    imports = _list_leading_imports(body)
    functions = [_validate_function(source, statement) for statement in body[len(imports) :]]
    if not functions:
        raise _build_no_function_refusal(source, body)
    return ModuleParts(tuple(imports), tuple(functions))


def _list_leading_imports(body: list[ast.stmt]) -> list[ast.ImportFrom]:
    imports: list[ast.ImportFrom] = []
    for statement in body:
        if not isinstance(statement, ast.ImportFrom):
            break
        imports.append(statement)
    return imports


def _validate_function(source: Source, statement: ast.stmt) -> ast.FunctionDef:
    if not isinstance(statement, ast.FunctionDef):
        raise source.build_refusal(
            statement,
            f"{quote_code(statement)} is not part of a generated module, which holds "
            "from-imports and then functions alone",
        )
    return statement


def _build_no_function_refusal(source: Source, body: list[ast.stmt]) -> NotGeneratedCodeError:
    reason = "the module defines no workflow function"
    return source.build_refusal(body[-1], reason) if body else NotGeneratedCodeError(1, 1, reason)
