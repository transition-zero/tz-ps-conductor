from __future__ import annotations

import math
import re
from typing import Any

from lark import Lark, Token, Transformer, Tree
from lark.exceptions import UnexpectedCharacters, UnexpectedToken
from lark.parsers.lalr_interactive_parser import InteractiveParser

from tz_ps_expressions._tree import Constant, Filter, ParsedConstraint, Quantity, Sense, Term
from tz_ps_expressions.errors import ConstraintSyntaxError

# `>`, `<` and `=` are senses here only so that the lexer reads them and `_feed` can refuse
# each with its own message; a tree never holds one.
_GRAMMAR = r"""
start: expression sense expression
expression: term (PLUS term | MINUS term)*
term: MINUS? (NUMBER | NUMBER STAR quantity | quantity)
quantity: SUM LPAR name filters? RPAR
filters: LSQB filter (COMMA filter)* RSQB
filter: name ASSIGN value
      | name IN LPAR value (COMMA value)* RPAR
?name: WORD | SUM | IN
?value: STRING | WORD | NUMBER | SUM | IN
sense: EQ | LE | GE | GT | LT | ASSIGN

SUM: "sum"
IN: "in"
EQ: "=="
LE: "<="
GE: ">="
GT: ">"
LT: "<"
ASSIGN: "="
PLUS: "+"
MINUS: "-"
STAR: "*"
LPAR: "("
RPAR: ")"
LSQB: "["
RSQB: "]"
COMMA: ","
NUMBER: /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/
WORD: /[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*/
STRING: /"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/
%ignore /\s+/
"""

_LARK = Lark(_GRAMMAR, parser="lalr", lexer="basic")

_STRICT_MESSAGE = (
    "Use `{sense}`. An optimiser can't hold a strict inequality, "
    "so the value at the boundary is allowed."
)
_PRODUCT_MESSAGE = (
    "Two quantities can't be multiplied: a constraint must be linear, "
    "so a quantity can only be multiplied by a number."
)
_SENSE_REFUSALS = {
    "GT": _STRICT_MESSAGE.format(sense=">="),
    "LT": _STRICT_MESSAGE.format(sense="<="),
    "ASSIGN": "Use `==` to make the two sides equal.",
}
_EXPECTED = {
    frozenset({"NUMBER", "SUM", "MINUS"}): "a number or `sum(`",
    frozenset({"NUMBER", "SUM"}): "a number or `sum(` after `-`",
    frozenset({"SUM"}): "`sum(` after `*`",
    frozenset({"LSQB", "RPAR"}): "`[` or `)`",
    frozenset({"ASSIGN", "IN"}): "`=` or `in` after the filter key",
    frozenset({"STRING", "WORD", "NUMBER", "SUM", "IN"}): "a value",
    frozenset({"COMMA", "RSQB"}): "`,` or `]`",
    frozenset({"COMMA", "RPAR"}): "`,` or `)`",
    frozenset({"RPAR"}): "`)`",
}
_AFTER_PREVIOUS = {
    "SUM": "`(` after `sum`",
    "IN": "`(` after `in`",
    "LPAR": "the name of a quantity",
    "LSQB": "a filter key",
    "COMMA": "a filter key",
}
_ESCAPE = re.compile(r"""\\(["'\\])""")


def parse_constraint(text: str) -> ParsedConstraint:
    tree = _feed(_lex(text), Token("$END", "", start_pos=len(text)))
    return _TreeBuilder().transform(tree)


def _lex(text: str) -> list[Token]:
    try:
        return list(_LARK.lex(text))
    except UnexpectedCharacters as error:
        raise ConstraintSyntaxError(
            _build_unreadable_message(error.char), error.pos_in_stream or 0
        ) from None


def _build_unreadable_message(character: str) -> str:
    if character in "\"'":
        return f"This value has no closing {character}."
    return f"`{character}` can't appear in a constraint."


def _feed(tokens: list[Token], end: Token) -> Tree[Token]:
    parser = _LARK.parse_interactive()
    stream = [*tokens, end]
    for index, token in enumerate(stream):
        _validate_token(token, parser)
        try:
            result: Tree[Token] = parser.feed_token(token)
        except UnexpectedToken:
            raise _build_error(stream, index) from None
    return result


def _validate_token(token: Token, parser: InteractiveParser) -> None:
    if token.type in _SENSE_REFUSALS and "EQ" in _read_accepted(parser):
        raise ConstraintSyntaxError(_SENSE_REFUSALS[token.type], _position(token))
    choices = parser.choices()  # type: ignore[no-untyped-call]
    # A filter value is text, so `1e400` there is allowed; only a coefficient must be finite.
    is_coefficient = "NUMBER" in choices and "STRING" not in choices
    if token.type == "NUMBER" and is_coefficient and not math.isfinite(float(token)):
        raise ConstraintSyntaxError("This number is too large.", _position(token))


def _build_error(stream: list[Token], index: int) -> ConstraintSyntaxError:
    found = stream[index]
    expected = _read_accepted(_replay(stream[:index]))
    if found.type == "STAR" and {"PLUS", "MINUS"} <= expected:
        if stream[index + 1].type == "SUM":
            return ConstraintSyntaxError(_PRODUCT_MESSAGE, _position(found))
        return ConstraintSyntaxError(
            "Write the number before the quantity, as in `2 * sum(…)`.", _position(found)
        )
    previous = stream[index - 1] if index else None
    description = "the end" if found.type == "$END" else f"`{found}`"
    return ConstraintSyntaxError(
        f"Expected {_describe_expected(expected, previous)}, but found {description}.",
        _position(found),
    )


def _replay(tokens: list[Token]) -> InteractiveParser:
    """The parser as it stood before the token it refused, which can leave it part-reduced.
    Read what comes next with `accepts`, not `choices`: LALR merges the states after a
    quantity on either side of the sense, so the raw table mixes their lookaheads."""
    parser = _LARK.parse_interactive()
    for token in tokens:
        parser.feed_token(token)
    return parser


def _read_accepted(parser: InteractiveParser) -> frozenset[str]:
    return frozenset(parser.accepts())  # type: ignore[no-untyped-call]


def _describe_expected(expected: frozenset[str], previous: Token | None) -> str:
    if "EQ" in expected:
        return "`==`, `<=` or `>=`"
    if "$END" in expected:
        return "`+`, `-` or the end of the constraint"
    if expected in _EXPECTED:
        return _EXPECTED[expected]
    assert previous is not None
    return _AFTER_PREVIOUS[previous.type]


def _position(token: Token) -> int:
    return token.start_pos or 0


class _TreeBuilder(Transformer[Token, ParsedConstraint]):
    def start(self, children: list[Any]) -> ParsedConstraint:
        left, sense, right = children
        return ParsedConstraint(left=left, sense=sense, right=right)

    def sense(self, children: list[Token]) -> Sense:
        return Sense(str(children[0]))

    def expression(self, children: list[Any]) -> tuple[Term | Constant, ...]:
        parts = [children[0]]
        for sign, part in zip(children[1::2], children[2::2], strict=True):
            parts.append(_negate(part) if sign.type == "MINUS" else part)
        return tuple(parts)

    def term(self, children: list[Any]) -> Term | Constant:
        sign = -1.0 if isinstance(children[0], Token) and children[0].type == "MINUS" else 1.0
        rest = children[1:] if sign < 0 else children
        if isinstance(rest[0], Quantity):
            return Term(sign, rest[0])
        value = sign * float(rest[0])
        return Term(value, rest[2]) if len(rest) == 3 else Constant(value)

    def quantity(self, children: list[Any]) -> Quantity:
        start, _, name, *rest = children
        filters: tuple[Filter, ...] = rest[0] if len(rest) == 2 else ()
        return Quantity(
            name=str(name),
            filters=filters,
            position=_position(start),
            name_position=_position(name),
        )

    def filters(self, children: list[Any]) -> tuple[Filter, ...]:
        return tuple(children[1:-1:2])

    def filter(self, children: list[Token]) -> Filter:
        key, operator, *rest = children
        values = rest if operator.type == "ASSIGN" else rest[1:-1:2]
        return Filter(str(key), tuple(_read_value(value) for value in values), _position(key))


def _negate(part: Term | Constant) -> Term | Constant:
    if isinstance(part, Term):
        return Term(-part.coefficient, part.quantity)
    return Constant(-part.value)


def _read_value(token: Token) -> str:
    if token.type == "STRING":
        return _ESCAPE.sub(r"\1", token[1:-1])
    return str(token)
