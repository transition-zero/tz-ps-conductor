from __future__ import annotations

import math
import re
import threading
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any, override

from antlr4 import CommonTokenStream, InputStream, Token
from antlr4.error.ErrorListener import ErrorListener
from antlr4.tree.Tree import TerminalNode

from tz_ps_expressions._generated.ExpressionLexer import ExpressionLexer
from tz_ps_expressions._generated.ExpressionParser import ExpressionParser
from tz_ps_expressions._messages import END_TOKEN, build_refusal_message, build_syntax_message
from tz_ps_expressions._tree import Constant, Filter, ParsedConstraint, Quantity, Sense, Term
from tz_ps_expressions.errors import ConstraintSyntaxError

_SENSE_REFUSALS = {
    ExpressionParser.GT: "strict_greater",
    ExpressionParser.LT: "strict_less",
    ExpressionParser.ASSIGN: "single_equals",
}
_ESCAPE = re.compile(r"""\\(["'\\])""")


@dataclass(frozen=True)
class _SyntaxError:
    token: Any
    expected: frozenset[str]
    tree: Any
    """The parse as far as the error, from its root."""


class _StopParseError(Exception): ...


class _FirstErrorListener(ErrorListener):  # type: ignore[misc]
    """Stops the parse at its first error. ANTLR's recovery from an error at the end of a
    loop adds to a token set the ATN caches, which moves every later parse's refusal."""

    def __init__(self) -> None:
        self.error: _SyntaxError | None = None

    @override
    def syntaxError(  # noqa: N802 - ANTLR's name
        self, recognizer: Any, offendingSymbol: Any, line: int, column: int, msg: str, e: Any
    ) -> None:
        expected = frozenset(_get_token_name(token) for token in recognizer.getExpectedTokens())
        root = recognizer._ctx
        while root.parentCtx is not None:
            root = root.parentCtx
        self.error = _SyntaxError(offendingSymbol, expected, root)
        raise _StopParseError


_ANTLR_LOCK = threading.Lock()
"""The generated lexer and parser share their DFA and prediction caches at class level, which
the ANTLR runtime does not make thread-safe, and the constraint routes parse in FastAPI's
thread pool."""


def parse_constraint(text: str) -> ParsedConstraint:
    with _ANTLR_LOCK:
        tokens = CommonTokenStream(ExpressionLexer(InputStream(text)))
        tokens.fill()
        _validate_tokens(tokens.tokens)
        parser = ExpressionParser(tokens)
        parser.removeErrorListeners()
        listener = _FirstErrorListener()
        parser.addErrorListener(listener)
        try:
            tree = parser.constraint()
        except _StopParseError:
            assert listener.error is not None
            raise _build_first_refusal(tokens, listener.error) from None
    _raise_first_refusal(list(_iterate_refusals(tree)))
    return _build_constraint(tree)


def _validate_tokens(tokens: list[Any]) -> None:
    """A character no token takes is refused before any syntax error, wherever it is."""
    for token in tokens:
        if token.type == ExpressionLexer.UNREADABLE:
            raise ConstraintSyntaxError(
                build_refusal_message("unreadable", text=token.text), token.start
            )
        if token.type == ExpressionLexer.OPEN_STRING:
            raise ConstraintSyntaxError(
                build_refusal_message("open_string", quote=token.text[0]), token.start
            )


def _build_first_refusal(tokens: CommonTokenStream, error: _SyntaxError) -> ConstraintSyntaxError:
    """The refusal that comes first in the text: the syntax error, or a sense or a
    coefficient before it that the grammar takes but a constraint refuses."""
    refusals = [*_iterate_refusals(error.tree), _build_syntax_refusal(tokens, error)]
    return min(refusals, key=lambda refusal: refusal.position)


def _raise_first_refusal(refusals: list[ConstraintSyntaxError]) -> None:
    if refusals:
        raise min(refusals, key=lambda refusal: refusal.position)


def _iterate_refusals(node: Any) -> Iterator[ConstraintSyntaxError]:
    if isinstance(node, ExpressionParser.SenseContext):
        key = _SENSE_REFUSALS.get(node.start.type)
        if key is not None:
            yield ConstraintSyntaxError(build_refusal_message(key), node.start.start)
    elif isinstance(node, ExpressionParser.TermContext):
        number = node.NUMBER()
        if number is not None and not math.isfinite(float(number.getText())):
            yield ConstraintSyntaxError(
                build_refusal_message("number_too_large"), number.symbol.start
            )
    elif not isinstance(node, TerminalNode):
        for child in node.getChildren():
            yield from _iterate_refusals(child)


def _build_syntax_refusal(tokens: CommonTokenStream, error: _SyntaxError) -> ConstraintSyntaxError:
    found = error.token
    position = found.start
    previous = tokens.get(found.tokenIndex - 1).type if found.tokenIndex > 0 else None
    # A `)` closes a quantity or a filter's `in (…)` list; only after the list is `]` expected.
    if (
        found.type == ExpressionParser.STAR
        and previous == ExpressionParser.RPAR
        and "RSQB" not in error.expected
    ):
        after = tokens.get(found.tokenIndex + 1)
        if after.type == ExpressionParser.MINUS:
            after = tokens.get(found.tokenIndex + 2)
        key = "product" if after.type == ExpressionParser.SUM else "number_after_quantity"
        return ConstraintSyntaxError(build_refusal_message(key), position)
    previous_name = None if previous is None else ExpressionParser.symbolicNames[previous]
    text = None if found.type == Token.EOF else found.text
    message = build_syntax_message(error.expected, previous_name, text)
    return ConstraintSyntaxError(message, position)


def _get_token_name(token: int) -> str:
    return END_TOKEN if token == Token.EOF else str(ExpressionParser.symbolicNames[token])


def _build_constraint(tree: Any) -> ParsedConstraint:
    left, right = tree.expression()
    return ParsedConstraint(
        left=_build_expression(left),
        sense=Sense(tree.sense().getText()),
        right=_build_expression(right),
    )


def _build_expression(node: Any) -> tuple[Term | Constant, ...]:
    parts: list[Term | Constant] = []
    negate = False
    for child in node.getChildren():
        if isinstance(child, TerminalNode):
            negate = child.symbol.type == ExpressionParser.MINUS
            continue
        part = _build_term(child)
        parts.append(_build_negated(part) if negate else part)
    return tuple(parts)


def _build_term(node: Any) -> Term | Constant:
    sign = -1.0 if node.MINUS() is not None else 1.0
    number = node.NUMBER()
    coefficient = sign * float(number.getText()) if number is not None else sign
    quantity = node.quantity()
    if quantity is None:
        return Constant(coefficient)
    return Term(coefficient, _build_quantity(quantity))


def _build_quantity(node: Any) -> Quantity:
    reference = node.reference()
    component_type, attribute = reference.name()
    filters = reference.filters()
    return Quantity(
        component_type=component_type.getText(),
        filters=()
        if filters is None
        else tuple(_build_filter(filter_node) for filter_node in filters.filter_()),
        attribute=attribute.getText(),
        position=node.start.start,
        component_type_position=component_type.start.start,
        attribute_position=attribute.start.start,
    )


def _build_filter(node: Any) -> Filter:
    key = node.name()
    values = tuple(_read_value(value.start) for value in node.value())
    return Filter(key.getText(), values, key.start.start)


def _build_negated(part: Term | Constant) -> Term | Constant:
    if isinstance(part, Term):
        return Term(-part.coefficient, part.quantity)
    return Constant(-part.value)


def _read_value(token: Any) -> str:
    text = str(token.text)
    if token.type == ExpressionParser.STRING:
        return _ESCAPE.sub(r"\1", text[1:-1])
    return text
