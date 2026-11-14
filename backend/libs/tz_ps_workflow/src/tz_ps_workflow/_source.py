from __future__ import annotations

import ast
import io
import tokenize
from dataclasses import dataclass
from typing import Final, TypeAlias

from tz_ps_workflow.errors import NotGeneratedCodeError, UnannouncedStepModuleError

Positioned: TypeAlias = ast.stmt | ast.expr | ast.alias | ast.keyword | ast.arg | ast.type_param

POSITIONED_NODES: Final = (ast.stmt, ast.expr, ast.alias, ast.keyword, ast.arg, ast.type_param)
_LONGEST_QUOTE: Final = 60
NESTED_TOO_DEEP: Final = "the module nests deeper than tz_ps_workflow can read"
MAX_EXPRESSION_DEPTH: Final = 100


@dataclass(frozen=True)
class Comment:
    line: int
    text: str


class Source:
    """The text of one module, which places each refusal at a line and a column."""

    def __init__(self, text: str) -> None:
        self.text = text
        self._lines = text.split("\n")

    def validate_line_breaks(self) -> None:
        """``ast`` also breaks a line at a carriage return, and the generator never writes one."""
        index = self.text.find("\r")
        if index >= 0:
            line_start = self.text.rfind("\n", 0, index) + 1
            raise NotGeneratedCodeError(
                self.text.count("\n", 0, index) + 1,
                index - line_start + 1,
                "a generated module breaks its lines with a line feed alone",
            )

    def parse_tree(self) -> ast.Module:
        try:
            return ast.parse(self.text)
        except SyntaxError as error:
            message = f"the module is not Python: {error.msg}"
            raise NotGeneratedCodeError(error.lineno or 1, error.offset or 1, message) from error
        except (MemoryError, RecursionError) as error:
            raise NotGeneratedCodeError(1, 1, NESTED_TOO_DEEP) from error

    def build_refusal(self, node: Positioned, message: str) -> NotGeneratedCodeError:
        return NotGeneratedCodeError(node.lineno, self._build_column(node), message)

    def build_unannounced_module_refusal(
        self, node: Positioned, message: str, module: str
    ) -> UnannouncedStepModuleError:
        return UnannouncedStepModuleError(node.lineno, self._build_column(node), message, module)

    def build_code_quote(self, node: Positioned) -> str:
        """The node's text on its first line, which needs no walk of a node nested deep."""
        line = self._lines[node.lineno - 1]
        end = node.end_col_offset if node.end_lineno == node.lineno else None
        code = _build_text_between_bytes(line, node.col_offset, end)
        return repr(code if len(code) <= _LONGEST_QUOTE else f"{code[:_LONGEST_QUOTE]}...")

    def list_comments(self) -> list[Comment]:
        tokens = tokenize.generate_tokens(io.StringIO(self.text).readline)
        return [
            Comment(token.start[0], token.string)
            for token in tokens
            if token.type == tokenize.COMMENT
        ]

    def _build_column(self, node: Positioned) -> int:
        """``ast`` counts a column in bytes of UTF-8, and an editor counts characters."""
        return len(_build_text_between_bytes(self._lines[node.lineno - 1], 0, node.col_offset)) + 1


def is_nested_too_deep(statement: ast.stmt) -> bool:
    """Whether an expression of the statement, not counting its nested statements, nests deeper
    than ``MAX_EXPRESSION_DEPTH``. Walks in a loop, so the answer does not depend on Python's
    recursion limit."""
    pending = [
        (child, 1) for child in ast.iter_child_nodes(statement) if not isinstance(child, ast.stmt)
    ]
    while pending:
        node, depth = pending.pop()
        if depth > MAX_EXPRESSION_DEPTH:
            return True
        pending.extend(
            (child, depth + 1)
            for child in ast.iter_child_nodes(node)
            if not isinstance(child, ast.stmt)
        )
    return False


def _build_text_between_bytes(line: str, start: int, end: int | None) -> str:
    return line.encode("utf-8")[start:end].decode("utf-8", errors="replace")
