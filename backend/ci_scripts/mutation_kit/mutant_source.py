from __future__ import annotations

import ast
import difflib
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from functools import cache
from pathlib import Path

# mutmut 3 names a function's copies x_<function> and xǁ<Class>ǁ<method>, each with a
# __mutmut_orig or __mutmut_<n> suffix.
_PREFIX = "x"
_CLASS_SEPARATOR = "ǁ"
_SUFFIX = "__mutmut_"
_ORIGINAL_SUFFIX = "orig"


@dataclass(frozen=True)
class MutantSource:
    function: str
    lines: tuple[int, ...]
    statement_lines: tuple[int, ...]
    diff: str


def describe_mutant(
    mutant: str, original: Path, mutated: Path, spans: Mapping[str, Sequence[int]]
) -> MutantSource:
    """``mutant`` is mutmut's key, ``<module>.<mangled name>__mutmut_<n>``; ``spans`` maps a
    copy's name to its first and last line in ``mutated``."""
    copy = mutant.rpartition(".")[2]
    mangled = copy.rpartition(_SUFFIX)[0]
    function = _parse_function_name(mangled)
    name = function.rpartition(".")[2]
    before = _read_copy(mutated, spans[f"{mangled}{_SUFFIX}{_ORIGINAL_SUFFIX}"], name)
    after = _read_copy(mutated, spans[copy], name)
    first_line = _find_definition(original, function).lineno
    lines = tuple(first_line + index for index in _list_changed_indexes(before, after))
    return MutantSource(
        function=function,
        lines=lines,
        statement_lines=_list_statement_lines(original, function, lines),
        diff=_build_diff(before, after, f"{original.name}:{first_line}"),
    )


def _parse_function_name(mangled: str) -> str:
    if mangled.startswith(_PREFIX + _CLASS_SEPARATOR):
        return ".".join(mangled[len(_PREFIX) :].strip(_CLASS_SEPARATOR).split(_CLASS_SEPARATOR))
    return mangled[len(_PREFIX) + 1 :]


def _read_copy(mutated: Path, span: Sequence[int], name: str) -> list[str]:
    """The copy with its own name swapped back to the function's, so only the mutation
    differs between two copies."""
    lines = _read_lines(mutated)[span[0] - 1 : span[1]]
    lines = lines[next(index for index, line in enumerate(lines) if line.strip()) :]
    copy_name = lines[0].partition("(")[0].split()[-1]
    return [lines[0].replace(copy_name, name, 1), *lines[1:]]


def _list_changed_indexes(before: Sequence[str], after: Sequence[str]) -> list[int]:
    changed: set[int] = set()
    matcher = difflib.SequenceMatcher(a=before, b=after, autojunk=False)
    for tag, start, end, _, _ in matcher.get_opcodes():
        if tag != "equal":
            changed.update(range(start, max(end, start + 1)))
    return sorted(index for index in changed if index < len(before))


def _build_diff(before: Sequence[str], after: Sequence[str], label: str) -> str:
    return "\n".join(difflib.unified_diff(before, after, label, label, n=2, lineterm=""))


def _list_statement_lines(original: Path, function: str, lines: Sequence[int]) -> tuple[int, ...]:
    """The first line of each statement a changed line sits in, as coverage.py records it.

    A change to the ``def`` line itself, as to a default, takes effect only when the body
    runs, so it maps to the body's statements."""
    definition = _find_definition(original, function)
    starts = {_find_statement_start(definition, line) for line in lines}
    if definition.lineno in starts:
        starts.discard(definition.lineno)
        starts.update(node.lineno for node in definition.body)
    return tuple(sorted(starts))


def _find_statement_start(definition: ast.AST, line: int) -> int:
    containing = [
        node
        for node in ast.walk(definition)
        if isinstance(node, ast.stmt) and node.lineno <= line <= (node.end_lineno or node.lineno)
    ]
    innermost = min(containing, key=lambda node: (node.end_lineno or node.lineno) - node.lineno)
    return innermost.lineno


def _find_definition(original: Path, function: str) -> ast.FunctionDef | ast.AsyncFunctionDef:
    scope: Sequence[ast.stmt] = _parse_module(original).body
    *classes, name = function.split(".")
    for class_name in classes:
        scope = next(
            node.body
            for node in scope
            if isinstance(node, ast.ClassDef) and node.name == class_name
        )
    return next(
        node
        for node in scope
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef) and node.name == name
    )


@cache
def _parse_module(path: Path) -> ast.Module:
    return ast.parse(path.read_text(encoding="utf-8"))


@cache
def _read_lines(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8").splitlines()
