from __future__ import annotations

import re
from dataclasses import dataclass
from enum import Enum

from tz_ps_constraints.errors import ConstraintSyntaxError


class Kind(Enum):
    NUMBER = "number"
    WORD = "word"
    STRING = "string"
    SYMBOL = "symbol"
    END = "end"


@dataclass(frozen=True)
class Token:
    kind: Kind
    text: str
    position: int

    def is_symbol(self, *symbols: str) -> bool:
        return self.kind is Kind.SYMBOL and self.text in symbols

    def is_word(self, word: str) -> bool:
        return self.kind is Kind.WORD and self.text == word

    @property
    def description(self) -> str:
        return "the end" if self.kind is Kind.END else f"`{self.text}`"


_PATTERN = re.compile(
    r"""
    (?P<space>\s+)
    | (?P<number>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)
    | (?P<word>[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)
    | (?P<string>"[^"]*"|'[^']*')
    | (?P<symbol>==|<=|>=|[<>=+\-*()\[\],])
    """,
    re.VERBOSE,
)

_KINDS = {
    "number": Kind.NUMBER,
    "word": Kind.WORD,
    "string": Kind.STRING,
    "symbol": Kind.SYMBOL,
}


def build_tokens(text: str) -> list[Token]:
    tokens: list[Token] = []
    position = 0
    while position < len(text):
        match = _PATTERN.match(text, position)
        if match is None:
            raise ConstraintSyntaxError(_build_unreadable_message(text[position]), position)
        if match.lastgroup != "space":
            tokens.append(Token(_KINDS[str(match.lastgroup)], match.group(), position))
        position = match.end()
    tokens.append(Token(Kind.END, "", len(text)))
    return tokens


def _build_unreadable_message(character: str) -> str:
    if character in "\"'":
        return f"This value has no closing {character}."
    return f"`{character}` can't appear in a constraint."
