from __future__ import annotations

import ast
import os
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, replace

from tz_ps_workflow._module_parts import ModuleParts, parse_module_parts
from tz_ps_workflow._source import NESTED_TOO_DEEP, POSITIONED_NODES, Positioned, Source
from tz_ps_workflow.errors import NotGeneratedCodeError


@dataclass(frozen=True)
class _Difference:
    """``given`` is the nearest node with a position, and ``expected`` what the generated module
    holds there, or None when it holds nothing."""

    given: Positioned
    expected: object

    def build_reason(self, generated: Source) -> str:
        if not isinstance(self.expected, POSITIONED_NODES):
            return "the module that tz_ps_workflow generates for this workflow has nothing here"
        return (
            "the module that tz_ps_workflow generates for this workflow has "
            f"{generated.build_code_quote(self.expected)} here"
        )


def validate_generated_form(source: Source, parts: ModuleParts, generated: str) -> None:
    """Refuses a module whose syntax differs from the generated module, so only layout, comments
    and the order of the imports may differ."""
    generated_source = Source(generated)
    expected = parse_module_parts(generated_source.parse_tree())
    _validate_imports(source, parts, expected)
    try:
        difference = _find_function_difference(parts.functions, expected.functions)
    except RecursionError as error:
        raise NotGeneratedCodeError(1, 1, NESTED_TOO_DEEP) from error
    if difference is not None:
        raise source.build_refusal(difference.given, difference.build_reason(generated_source))


def validate_generated_text(text: str, generated: str) -> None:
    if text == generated:
        return
    end = len(os.path.commonprefix([text, generated]))
    line_start = text.rfind("\n", 0, end) + 1
    raise NotGeneratedCodeError(
        text.count("\n", 0, end) + 1,
        end - line_start + 1,
        "the module differs from the text that tz_ps_workflow generates for its workflow",
    )


def _validate_imports(source: Source, given: ModuleParts, expected: ModuleParts) -> None:
    expected_names = {(module, alias.name) for module, alias in _iterate_aliases(expected)}
    for module, alias in _iterate_aliases(given):
        if (module, alias.name) not in expected_names:
            raise source.build_refusal(
                alias, f"the module imports {alias.name} and does not use it"
            )
    given_names = {(module, alias.name) for module, alias in _iterate_aliases(given)}
    missing = sorted(expected_names - given_names)
    if missing:
        module, name = missing[0]
        place = (given.imports or given.functions)[0]
        raise source.build_refusal(
            place, f"the module uses {name} and does not import it from {module}"
        )


def _iterate_aliases(parts: ModuleParts) -> Iterator[tuple[str, ast.alias]]:
    for statement in parts.imports:
        yield from ((statement.module or "", alias) for alias in statement.names)


def _find_function_difference(
    given: Sequence[ast.FunctionDef], expected: Sequence[ast.FunctionDef]
) -> _Difference | None:
    for given_function, expected_function in zip(given, expected, strict=False):
        anchor = _Difference(given_function, expected_function)
        found = _find_difference(given_function, expected_function, anchor)
        if found is not None:
            return found
    if len(given) > len(expected):
        return _Difference(given[len(expected)], None)
    return None


def _find_difference(given: object, expected: object, anchor: _Difference) -> _Difference | None:
    if isinstance(given, ast.AST):
        return _find_node_difference(given, expected, anchor)
    if isinstance(given, list) and isinstance(expected, list):
        return _find_list_difference(given, expected, anchor)
    return None if (type(given), given) == (type(expected), expected) else anchor


def _find_node_difference(
    given: ast.AST, expected: object, anchor: _Difference
) -> _Difference | None:
    if isinstance(given, POSITIONED_NODES):
        anchor = _Difference(given, expected)
    if type(given) is not type(expected):
        return anchor
    for field in given._fields:
        found = _find_difference(
            getattr(given, field, None), getattr(expected, field, None), anchor
        )
        if found is not None:
            return found
    return None


def _find_list_difference(
    given: list[object], expected: list[object], anchor: _Difference
) -> _Difference | None:
    for given_element, expected_element in zip(given, expected, strict=False):
        found = _find_difference(given_element, expected_element, anchor)
        if found is not None:
            return found
    if len(given) > len(expected):
        extra = given[len(expected)]
        return _Difference(extra, None) if isinstance(extra, POSITIONED_NODES) else anchor
    if len(given) < len(expected):
        return replace(anchor, expected=expected[len(given)])
    return None
