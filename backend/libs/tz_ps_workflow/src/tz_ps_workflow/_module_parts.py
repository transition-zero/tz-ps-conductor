from __future__ import annotations

import ast
from collections.abc import Iterable
from dataclasses import dataclass


@dataclass(frozen=True)
class ModuleParts:
    """``body`` holds every statement after the leading imports."""

    imports: tuple[ast.ImportFrom, ...]
    body: tuple[ast.stmt, ...]

    @property
    def functions(self) -> tuple[ast.FunctionDef, ...]:
        return tuple(node for node in self.body if isinstance(node, ast.FunctionDef))


def build_read_names(nodes: Iterable[ast.AST]) -> frozenset[str]:
    return frozenset(
        node.id
        for root in nodes
        for node in ast.walk(root)
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load)
    )


def parse_module_parts(tree: ast.Module) -> ModuleParts:
    count = next(
        (index for index, node in enumerate(tree.body) if not isinstance(node, ast.ImportFrom)),
        len(tree.body),
    )
    imports = tuple(node for node in tree.body[:count] if isinstance(node, ast.ImportFrom))
    return ModuleParts(imports, tuple(tree.body[count:]))
