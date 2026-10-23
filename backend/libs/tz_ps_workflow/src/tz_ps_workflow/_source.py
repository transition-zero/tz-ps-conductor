from __future__ import annotations

import ast
import io
import tokenize
from dataclasses import dataclass
from typing import Final, TypeAlias

from tz_ps_workflow.errors import NotGeneratedCodeError

Positioned: TypeAlias = ast.stmt | ast.expr | ast.alias | ast.keyword | ast.arg

POSITIONED_NODES: Final = (ast.stmt, ast.expr, ast.alias, ast.keyword, ast.arg)
_LONGEST_QUOTE: Final = 60


@dataclass(frozen=True)
class Comment:
    line: int
    text: str


class Source:
    """The text of one module, which places each refusal at a line and a column."""

    def __init__(self, text: str) -> None:
        self.text = text
        self._lines = text.split("\n")

    def parse_tree(self) -> ast.Module:
        try:
            return ast.parse(self.text)
        except SyntaxError as error:
            reason = f"the module is not Python: {error.msg}"
            raise NotGeneratedCodeError(error.lineno or 1, error.offset or 1, reason) from error

    def build_refusal(self, node: Positioned, reason: str) -> NotGeneratedCodeError:
        return NotGeneratedCodeError(node.lineno, self._build_column(node), reason)

    def list_comments(self) -> list[Comment]:
        tokens = tokenize.generate_tokens(io.StringIO(self.text).readline)
        return [
            Comment(token.start[0], token.string)
            for token in tokens
            if token.type == tokenize.COMMENT
        ]

    def _build_column(self, node: Positioned) -> int:
        """``ast`` counts a column in bytes of UTF-8, and an editor counts characters."""
        line = self._lines[node.lineno - 1].encode("utf-8")
        return len(line[: node.col_offset].decode("utf-8", errors="replace")) + 1


def quote_code(node: ast.AST) -> str:
    code = ast.unparse(node).split("\n")[0]
    return repr(code if len(code) <= _LONGEST_QUOTE else f"{code[:_LONGEST_QUOTE]}...")
