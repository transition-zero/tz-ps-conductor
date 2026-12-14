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
from tz_ps_models import ConstraintSyntaxError
from tz_ps_models.expressions import (
    Filter,
    FilterOperator,
    Period,
    Quantity,
    Reference,
    Selection,
)

from tz_ps_expressions._functions import normalise_function_name
from tz_ps_expressions._generated.ExpressionLexer import ExpressionLexer
from tz_ps_expressions._generated.ExpressionParser import ExpressionParser
from tz_ps_expressions._messages import END_TOKEN, build_refusal_message, build_syntax_message
from tz_ps_expressions._tree import (
    Call,
    Comparator,
    Comparison,
    Expression,
    LogicalNot,
    LogicalOperation,
    LogicalOperator,
    Negation,
    Number,
    Operation,
    Operator,
    ParsedConstraint,
    RollingWindow,
    Sense,
    Window,
)

_SENSE_REFUSALS = {
    ExpressionParser.GT: "strict_greater",
    ExpressionParser.LT: "strict_less",
    ExpressionParser.ASSIGN: "single_equals",
}
_ESCAPE = re.compile(r"""\\(["'\\])""")
NAME_KEY = "name"
_ROLLING = "rolling"
_MOST_SIZE_DIGITS = 9
"""The digits a rolling window's size may hold, leading zeros apart. ``int`` raises a bare
``ValueError`` on a text of more than 4,300 digits, so a size is refused before it is read."""
_AFTER_A_VALUE = frozenset({END_TOKEN, "PLUS", "MINUS", "STAR", "SLASH"})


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
        tokens, parser, listener = _start_parse(text)
        try:
            tree = parser.constraint()
        except _StopParseError:
            assert listener.error is not None
            raise _build_first_refusal(tokens, listener.error, "constraint") from None
    _raise_first_refusal(list(_iterate_refusals(tree)))
    return _build_constraint(tree)


def parse_derived_value(text: str) -> Expression:
    """A derived value is one expression, so a comparison after it is refused where it
    starts, as text after its end."""
    with _ANTLR_LOCK:
        tokens, parser, listener = _start_parse(text)
        try:
            tree = parser.expression()
        except _StopParseError:
            assert listener.error is not None
            raise _build_first_refusal(tokens, listener.error, "derived") from None
    _raise_first_refusal(list(_iterate_refusals(tree)))
    following = tokens.LT(1)
    if following.type != Token.EOF:
        raise _build_syntax_refusal(
            tokens, _SyntaxError(following, _AFTER_A_VALUE, tree), "derived"
        )
    return _build_expression(tree)


def _start_parse(text: str) -> tuple[CommonTokenStream, Any, _FirstErrorListener]:
    tokens = CommonTokenStream(ExpressionLexer(InputStream(text)))
    tokens.fill()
    _validate_tokens(tokens.tokens)
    parser = ExpressionParser(tokens)
    parser.removeErrorListeners()
    listener = _FirstErrorListener()
    parser.addErrorListener(listener)
    return tokens, parser, listener


def _validate_tokens(tokens: list[Any]) -> None:
    """A character no token takes is refused before any syntax error, wherever it is."""
    for token in tokens:
        if token.type == ExpressionLexer.UNREADABLE:
            raise ConstraintSyntaxError(
                build_refusal_message("unreadable", text=token.text), token.start, token.stop + 1
            )
        if token.type == ExpressionLexer.OPEN_STRING:
            raise ConstraintSyntaxError(
                build_refusal_message("open_string", quote=token.text[0]),
                token.start,
                token.stop + 1,
            )


def _build_first_refusal(
    tokens: CommonTokenStream, error: _SyntaxError, mode: str
) -> ConstraintSyntaxError:
    """The refusal that comes first in the text: the syntax error, or a sense or a
    coefficient before it that the grammar takes but a constraint refuses."""
    refusals = [*_iterate_refusals(error.tree), _build_syntax_refusal(tokens, error, mode)]
    return min(refusals, key=lambda refusal: refusal.position)


def _raise_first_refusal(refusals: list[ConstraintSyntaxError]) -> None:
    if refusals:
        raise min(refusals, key=lambda refusal: refusal.position)


def _iterate_refusals(node: Any) -> Iterator[ConstraintSyntaxError]:
    if isinstance(node, ExpressionParser.SenseContext):
        key = _SENSE_REFUSALS.get(node.start.type)
        if key is not None:
            yield _build_token_refusal(build_refusal_message(key), node.start)
    elif isinstance(node, ExpressionParser.ComparatorContext):
        if node.start.type == ExpressionParser.ASSIGN:
            yield _build_token_refusal(build_refusal_message("single_equals"), node.start)
    elif isinstance(node, ExpressionParser.FactorContext):
        number = node.NUMBER()
        if number is not None and not math.isfinite(float(number.getText())):
            yield _build_token_refusal(build_refusal_message("number_too_large"), number.symbol)
    elif isinstance(node, ExpressionParser.WindowContext):
        size = node.NUMBER()
        if size is not None and node.name().getText() != _ROLLING:
            yield ConstraintSyntaxError(
                build_refusal_message("window_size"), node.LPAR().symbol.start, _calculate_end(node)
            )
        elif size is not None and not size.getText().isdecimal():
            yield _build_token_refusal(build_refusal_message("window_size_whole"), size.symbol)
        elif size is not None and len(size.getText().lstrip("0")) > _MOST_SIZE_DIGITS:
            yield _build_token_refusal(build_refusal_message("number_too_large"), size.symbol)
        elif size is not None and not size.getText().strip("0"):
            yield _build_token_refusal(build_refusal_message("window_size_zero"), size.symbol)
    elif isinstance(node, ExpressionParser.ArgumentsContext):
        overs = [argument for argument in node.argument() if argument.OVER() is not None]
        if len(overs) > 1:
            yield ConstraintSyntaxError(
                build_refusal_message("repeated_over"),
                overs[1].start.start,
                _calculate_end(overs[1]),
            )
    if not isinstance(node, TerminalNode):
        for child in node.getChildren():
            yield from _iterate_refusals(child)


def _build_syntax_refusal(
    tokens: CommonTokenStream, error: _SyntaxError, mode: str
) -> ConstraintSyntaxError:
    found = error.token
    position = found.start
    previous = tokens.get(found.tokenIndex - 1).type if found.tokenIndex > 0 else None
    previous_name = None if previous is None else ExpressionParser.symbolicNames[previous]
    text = None if found.type == Token.EOF else found.text
    message = build_syntax_message(error.expected, previous_name, text, mode)
    return ConstraintSyntaxError(message, position, found.stop + 1)


def _build_token_refusal(message: str, token: Any) -> ConstraintSyntaxError:
    return ConstraintSyntaxError(message, token.start, token.stop + 1)


def _calculate_end(node: Any) -> int:
    """Where the text of a parse node ends, past its last token."""
    return int(node.stop.stop) + 1


def _get_token_name(token: int) -> str:
    return END_TOKEN if token == Token.EOF else str(ExpressionParser.symbolicNames[token])


def _build_constraint(tree: Any) -> ParsedConstraint:
    left, right = tree.expression()
    return ParsedConstraint(
        left=_build_expression(left),
        sense=Sense(tree.sense().getText()),
        right=_build_expression(right),
        sense_position=tree.sense().start.start,
    )


def _build_expression(node: Any) -> Expression:
    """An ``expression`` or a ``term``: operands joined by operators, left to right."""
    children = list(node.getChildren())
    built = _build_operand(children[0])
    for operator, operand in zip(children[1::2], children[2::2], strict=True):
        built = Operation(
            Operator(operator.getText()),
            built,
            _build_operand(operand),
            operator.symbol.start,
            end=_calculate_end(operand),
        )
    return built


def _build_operand(node: Any) -> Expression:
    if isinstance(node, ExpressionParser.TermContext):
        return _build_expression(node)
    return _build_factor(node)


def _build_factor(node: Any) -> Expression:
    first = node.start
    end = _calculate_end(node)
    if node.factor() is not None:
        return Negation(_build_factor(node.factor()), first.start, end=end)
    if node.NUMBER() is not None:
        return Number(float(first.text), first.start, end=end)
    if node.condition() is not None:
        return _build_condition(node.condition())
    name = node.head()
    if node.arguments() is not None:
        return _build_call(name, node.arguments(), end)
    return _build_reference(name, node.reference(), end)


def _build_condition(node: Any) -> Expression:
    """A ``condition`` or a ``conjunction``: operands joined by ``or`` or ``and``, left to
    right. One with no operator is its operand."""
    children = list(node.getChildren())
    built = _build_logical_operand(children[0])
    for operator, operand in zip(children[1::2], children[2::2], strict=True):
        built = LogicalOperation(
            LogicalOperator(operator.getText()),
            built,
            _build_logical_operand(operand),
            operator.symbol.start,
            end=_calculate_end(operand),
        )
    return built


def _build_logical_operand(node: Any) -> Expression:
    if isinstance(node, ExpressionParser.ConjunctionContext):
        return _build_condition(node)
    if node.NOT() is not None:
        return LogicalNot(
            _build_logical_operand(node.inversion()), node.start.start, end=_calculate_end(node)
        )
    comparison = node.comparison()
    sides = comparison.expression()
    left = _build_expression(sides[0])
    if comparison.comparator() is None:
        return left
    comparator = comparison.comparator()
    return Comparison(
        Comparator(comparator.getText()),
        left,
        _build_expression(sides[1]),
        comparator.start.start,
        end=_calculate_end(comparison),
    )


def _build_call(name: Any, node: Any, end: int) -> Call:
    arguments: list[Expression] = []
    over: str | None = None
    over_position: int | None = None
    over_end: int | None = None
    window: Window | None = None
    for argument in node.argument():
        if argument.OVER() is None:
            arguments.append(_build_condition(argument.condition()))
        else:
            written = argument.window()
            over_position = written.start.start
            over_end = _calculate_end(written)
            window = _find_window(written)
            over = None if window is not None else written.name().getText()
    return Call(
        normalise_function_name(name.getText()),
        tuple(arguments),
        name.start.start,
        over,
        over_position,
        window,
        end=end,
        over_end=over_end,
    )


def _find_window(node: Any) -> Window | None:
    """None for a dimension, and for a name that is neither, which the check refuses."""
    name = node.name().getText()
    size = node.NUMBER()
    if size is not None:
        # int() counts leading zeros towards its digit limit, and the guard above does not.
        return RollingWindow(int(size.getText().lstrip("0") or "0")) if name == _ROLLING else None
    return Period(name) if name in list(Period) else None


def _build_reference(type_name: Any, node: Any, end: int) -> Reference:
    selection = node.selection()
    filters = () if selection is None else _build_selection(selection)
    names = node.name()
    position = type_name.start.start
    if not names:
        return Selection(type_name.getText(), filters, position, end=end)
    attribute = names[-1]
    step = names[0] if len(names) > 1 else None
    return Quantity(
        component_type=type_name.getText(),
        filters=filters,
        attribute=attribute.getText(),
        position=position,
        component_type_position=position,
        attribute_position=attribute.start.start,
        step=None if step is None else step.getText(),
        step_position=None if step is None else step.start.start,
        end=end,
    )


def _build_selection(node: Any) -> tuple[Filter, ...]:
    names = node.names()
    if names is None:
        return tuple(_build_filter(filter_node) for filter_node in node.filter_())
    values = tuple(_read_value(token.symbol) for token in names.STRING())
    operator = FilterOperator.EQUAL if len(values) == 1 else FilterOperator.IN
    return (Filter(NAME_KEY, values, names.start.start, operator, end=_calculate_end(names)),)


def _build_filter(node: Any) -> Filter:
    key, *step = node.name()
    operator = _read_filter_operator(node)
    if node.values() is not None:
        values = tuple(_read_value(value.start) for value in node.values().value())
    elif node.number() is not None:
        values = (node.number().getText(),)
    else:
        values = (_read_value(node.value().start),)
    return Filter(
        key.getText(),
        values,
        key.start.start,
        operator,
        step[0].getText() if step else None,
        end=_calculate_end(node),
    )


def _read_filter_operator(node: Any) -> FilterOperator:
    if node.NOT() is not None:
        return FilterOperator.NOT_IN
    for child in node.getChildren():
        if isinstance(child, TerminalNode) and child.symbol.type != ExpressionParser.DOT:
            return FilterOperator(child.getText())
    raise AssertionError("a filter holds an operator")


def _read_value(token: Any) -> str:
    text = str(token.text)
    if token.type == ExpressionParser.STRING:
        return _ESCAPE.sub(r"\1", text[1:-1])
    return text
