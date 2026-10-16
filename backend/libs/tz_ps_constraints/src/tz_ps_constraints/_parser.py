from __future__ import annotations

import math

from tz_ps_constraints._tokens import Kind, Token, build_tokens
from tz_ps_constraints._tree import Constant, Filter, ParsedConstraint, Quantity, Sense, Term
from tz_ps_constraints.errors import ConstraintSyntaxError

_STRICT_MESSAGE = (
    "Use `{sense}`. An optimiser can't hold a strict inequality, "
    "so the value at the boundary is allowed."
)
_PRODUCT_MESSAGE = (
    "Two quantities can't be multiplied: a constraint must be linear, "
    "so a quantity can only be multiplied by a number."
)
_SENSES = {sense.value: sense for sense in Sense}
_SENSE_REFUSALS = {
    ">": _STRICT_MESSAGE.format(sense=">="),
    "<": _STRICT_MESSAGE.format(sense="<="),
    "=": "Use `==` to make the two sides equal.",
}


def parse_constraint(text: str) -> ParsedConstraint:
    return _Parser(build_tokens(text)).parse()


class _Parser:
    def __init__(self, tokens: list[Token]) -> None:
        self._tokens = tokens
        self._index = 0

    def parse(self) -> ParsedConstraint:
        left = self._parse_expression()
        sense = self._parse_sense()
        right = self._parse_expression()
        if self._current.kind is not Kind.END:
            raise self._build_error("`+`, `-` or the end of the constraint")
        return ParsedConstraint(left=left, sense=sense, right=right)

    @property
    def _current(self) -> Token:
        return self._tokens[self._index]

    def _read_token(self) -> Token:
        token = self._tokens[self._index]
        self._index += 1
        return token

    def _build_error(self, expected: str) -> ConstraintSyntaxError:
        found = self._current
        return ConstraintSyntaxError(
            f"Expected {expected}, but found {found.description}.", found.position
        )

    def _read_symbol(self, symbol: str, expected: str) -> Token:
        if not self._current.is_symbol(symbol):
            raise self._build_error(expected)
        return self._read_token()

    def _read_kind(self, expected: str, *kinds: Kind) -> Token:
        if self._current.kind not in kinds:
            raise self._build_error(expected)
        return self._read_token()

    def _parse_expression(self) -> tuple[Term | Constant, ...]:
        parts = [self._parse_term(1.0)]
        while self._current.is_symbol("+", "-"):
            sign = -1.0 if self._read_token().text == "-" else 1.0
            parts.append(self._parse_term(sign))
        return tuple(parts)

    def _parse_term(self, sign: float) -> Term | Constant:
        if self._current.is_word("sum"):
            return Term(sign, self._parse_quantity())
        if self._current.is_symbol("-"):
            self._read_token()
            sign = -sign
            if self._current.is_word("sum"):
                raise ConstraintSyntaxError(
                    "Write `-1 * sum(…)` to subtract a quantity here.", self._current.position
                )
            number = self._read_kind("a number after `-`", Kind.NUMBER)
        else:
            number = self._read_kind("a number or `sum(`", Kind.NUMBER)
        return self._parse_number_term(sign * _parse_number(number))

    def _parse_number_term(self, value: float) -> Term | Constant:
        if not self._current.is_symbol("*"):
            return Constant(value)
        self._read_token()
        if not self._current.is_word("sum"):
            raise self._build_error("`sum(` after `*`")
        return Term(value, self._parse_quantity())

    def _parse_quantity(self) -> Quantity:
        start = self._read_token()
        self._read_symbol("(", "`(` after `sum`")
        name = self._read_kind("the name of a quantity", Kind.WORD)
        filters = self._parse_filters() if self._current.is_symbol("[") else ()
        self._read_symbol(")", "`[` or `)`" if not filters else "`)`")
        self._validate_no_product()
        return Quantity(
            name=name.text,
            filters=filters,
            position=start.position,
            name_position=name.position,
        )

    def _validate_no_product(self) -> None:
        if not self._current.is_symbol("*"):
            return
        star = self._read_token()
        if self._current.is_word("sum"):
            raise ConstraintSyntaxError(_PRODUCT_MESSAGE, star.position)
        raise ConstraintSyntaxError(
            "Write the number before the quantity, as in `2 * sum(…)`.", star.position
        )

    def _parse_filters(self) -> tuple[Filter, ...]:
        self._read_token()
        filters = [self._parse_filter()]
        while self._current.is_symbol(","):
            self._read_token()
            filters.append(self._parse_filter())
        self._read_symbol("]", "`,` or `]`")
        return tuple(filters)

    def _parse_filter(self) -> Filter:
        key = self._read_kind("a filter key", Kind.WORD)
        if self._current.is_symbol("="):
            self._read_token()
            return Filter(key.text, (self._parse_value(),), key.position)
        if not self._current.is_word("in"):
            raise self._build_error("`=` or `in` after the filter key")
        self._read_token()
        self._read_symbol("(", "`(` after `in`")
        values = [self._parse_value()]
        while self._current.is_symbol(","):
            self._read_token()
            values.append(self._parse_value())
        self._read_symbol(")", "`,` or `)`")
        return Filter(key.text, tuple(values), key.position)

    def _parse_value(self) -> str:
        value = self._read_kind("a value", Kind.STRING, Kind.WORD, Kind.NUMBER)
        return value.text[1:-1] if value.kind is Kind.STRING else value.text

    def _parse_sense(self) -> Sense:
        token = self._current
        if token.kind is Kind.SYMBOL and token.text in _SENSE_REFUSALS:
            raise ConstraintSyntaxError(_SENSE_REFUSALS[token.text], token.position)
        if token.kind is not Kind.SYMBOL or token.text not in _SENSES:
            raise self._build_error("`==`, `<=` or `>=`")
        self._read_token()
        return _SENSES[token.text]


def _parse_number(token: Token) -> float:
    value = float(token.text)
    if not math.isfinite(value):
        raise ConstraintSyntaxError("This number is too large.", token.position)
    return value
