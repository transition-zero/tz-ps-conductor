from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, replace

from tz_ps_models import (
    COMPONENTS_PLACEHOLDER,
    ConstraintCheckError,
    ConstraintSyntaxError,
    Framework,
    Measure,
)
from tz_ps_models.expressions import (
    AttributeFacts,
    AttributeKind,
    ExpressionLookup,
    Filter,
    FilterOperator,
    Period,
    Quantity,
    Reference,
    ReferenceRules,
    Selection,
)

from tz_ps_expressions._built_ins import (
    Formula,
    build_expansions,
    find_formula,
    list_formulas,
    locate_in_call,
)
from tz_ps_expressions._dimensions import COMPONENTS, TIME
from tz_ps_expressions._functions import OBJECTIVE, find_function, list_functions
from tz_ps_expressions._messages import build_check_message
from tz_ps_expressions._tree import (
    Call,
    Comparison,
    Condition,
    Expression,
    LogicalNot,
    LogicalOperation,
    Negation,
    Number,
    Operation,
    Operator,
    ParsedConstraint,
    Window,
    build_window_text,
    find_start,
    iterate_calls,
    iterate_references,
)

_NAME_KEY = "name"
_WHERE = "where"
_WEIGHTED = frozenset({"sum", "mean", "count"})
"""The functions that count the hours each timestep stands for when they collapse time."""


@dataclass(frozen=True)
class Shape:
    has_components: bool
    has_time: bool
    window: Window | None = None
    """What one row over time covers, where that is not one timestep."""


@dataclass(frozen=True)
class _Checked:
    shape: Shape
    variable: str | None
    """The first variable the expression holds, by name."""
    names: frozenset[str] | None
    """The components it is aligned over, where it has some and they are known."""
    hours: int | None = None
    """How many times it counts the hours each timestep stands for, where it has a time
    dimension: ``Cells.hours``."""
    is_condition: bool = False


_SCALAR = _Checked(Shape(has_components=False, has_time=False), None, None)


@dataclass(frozen=True)
class _Rules:
    lookup: ExpressionLookup
    framework: Framework
    is_derived: bool = False
    expanding: Formula | None = None
    """The built-in whose formula is being checked, where one is."""
    expanded: frozenset[str] = frozenset()
    """Each built-in whose formula encloses the one being checked."""
    allows_empty_alignment: bool = False


def build_constraint_shape(
    parsed: ParsedConstraint, lookup: ExpressionLookup, framework: Framework
) -> Shape:
    """The shape of the constraint's rows, by decision 20: ``sum`` and ``mean`` collapse
    what ``over=`` names, or both; sides align by component name and broadcast a
    dimension only one holds; one name written alone drops the component dimension.
    Raises ``ConstraintCheckError`` at the first construct a constraint refuses, such as
    a measure ``framework`` declares."""
    rules = _Rules(lookup, framework)
    left = _build_checked_value(parsed.left, rules)
    right = _build_checked_value(parsed.right, rules)
    return _build_combined(left, right, parsed.sense_position, parsed.sense_end).shape


def build_derived_shape(
    expression: Expression,
    lookup: ExpressionLookup,
    framework: Framework,
    *,
    allows_empty_alignment: bool = False,
) -> Shape:
    """The shape of a derived value on ``framework``, by the rules of a constraint's shape.
    It reads results and the measures and built-ins ``framework`` declares, and multiplies
    or divides anything, since it is evaluated after the solve. Raises
    ``ConstraintCheckError`` at the first construct it refuses. ``allows_empty_alignment``
    answers no row, rather than refusing, where two sides share no component."""
    checked = _build_checked_value(
        expression,
        _Rules(lookup, framework, is_derived=True, allows_empty_alignment=allows_empty_alignment),
    )
    if checked.hours not in (None, 0, 1):
        raise _build_error("hours_result", find_start(expression), expression.end)
    return checked.shape


def find_derived_hours(
    expression: Expression, lookup: ExpressionLookup, framework: Framework
) -> int | None:
    """How many times a derived value counts the hours each timestep stands for: 0 for a
    power, 1 for an energy; None where it has no time dimension."""
    return _build_checked_value(expression, _Rules(lookup, framework, is_derived=True)).hours


def _build_checked(node: Expression, rules: _Rules) -> _Checked:
    match node:
        case Number():
            return _SCALAR
        case Negation(operand=operand):
            return _build_checked_value(operand, rules)
        case Operation():
            return _build_checked_operation(node, rules)
        case Comparison() | LogicalOperation() | LogicalNot():
            return _build_checked_condition(node, rules)
        case Call():
            return _build_checked_call(node, rules)
        case Quantity():
            return _build_checked_quantity(node, rules)
        case Selection(component_type=component_type, position=position, end=end):
            raise _build_error("selection", position, end, type=component_type)


def _build_checked_value(node: Expression, rules: _Rules) -> _Checked:
    checked = _build_checked(node, rules)
    if checked.is_condition:
        raise _build_error("condition_here", find_start(node), node.end)
    return checked


def _build_checked_condition(node: Condition, rules: _Rules) -> _Checked:
    """A condition is a derived value's alone, by decision 5. Each side of a comparison is a
    value, and each operand of ``and``, ``or`` and ``not`` a condition."""
    if not rules.is_derived:
        raise _build_error("condition_in_constraint", find_start(node), node.end)
    match node:
        case Comparison(left=left, right=right, position=position):
            left_checked = _build_checked_value(left, rules)
            right_checked = _build_checked_value(right, rules)
            _validate_same_hours(
                left_checked,
                right_checked,
                "energy_and_power_comparison",
                position,
                node.operator_end,
            )
            checked = _build_combined(
                left_checked, right_checked, position, node.operator_end, rules
            )
        case LogicalOperation(operator=operator, left=left, right=right, position=position):
            checked = _build_combined(
                _build_checked_test(left, rules, operator),
                _build_checked_test(right, rules, operator),
                position,
                node.operator_end,
                rules,
            )
        case LogicalNot(operand=operand):
            checked = _build_checked_test(operand, rules, "not")
    return replace(checked, is_condition=True, hours=0 if checked.shape.has_time else None)


def _build_checked_test(node: Expression, rules: _Rules, word: str) -> _Checked:
    checked = _build_checked(node, rules)
    if not checked.is_condition:
        raise _build_error("condition_wanted", find_start(node), node.end, word=word)
    return checked


def _build_checked_operation(node: Operation, rules: _Rules) -> _Checked:
    left = _build_checked_value(node.left, rules)
    right = _build_checked_value(node.right, rules)
    if not rules.is_derived:
        if node.operator is Operator.MULTIPLY and left.variable and right.variable:
            raise _build_error("product", node.position, node.operator_end)
        if node.operator is Operator.DIVIDE and right.variable:
            raise _build_error("divisor", node.position, node.operator_end, name=right.variable)
    if node.operator in (Operator.ADD, Operator.SUBTRACT):
        _validate_same_hours(left, right, "energy_and_power", node.position, node.operator_end)
    combined = _build_combined(left, right, node.position, node.operator_end, rules)
    return replace(combined, hours=calculate_hours(node.operator, left.hours, right.hours))


def _validate_same_hours(
    left: _Checked, right: _Checked, key: str, position: int, end: int
) -> None:
    """A side with no time dimension agrees with any other."""
    if None not in (left.hours, right.hours) and left.hours != right.hours:
        raise _build_error(key, position, end)


def calculate_hours(operator: Operator, left: int | None, right: int | None) -> int | None:
    """A side with no time dimension counts no hours, so a sum or a difference takes the
    other side's."""
    if left is None and right is None:
        return None
    match operator:
        case Operator.MULTIPLY:
            return (left or 0) + (right or 0)
        case Operator.DIVIDE:
            return (left or 0) - (right or 0)
    return right if left is None else left


def _build_combined(
    left: _Checked, right: _Checked, position: int, end: int, rules: _Rules | None = None
) -> _Checked:
    """``position`` and ``end`` mark what joins the two: an operator, a sense, or a call.
    Inside a built-in's formula a side with no component is no row rather than a refusal,
    since the network may hold none of a type the built-in reads."""
    names = left.names if right.names is None else right.names
    if left.names is not None and right.names is not None:
        names = left.names & right.names
        is_empty_side = not left.names or not right.names
        is_expanding = rules is not None and rules.expanding is not None
        allows_empty = rules is not None and rules.allows_empty_alignment
        if not names and not allows_empty and not (is_expanding and is_empty_side):
            raise _build_error("intersection", position, end)
    shape = Shape(
        left.shape.has_components or right.shape.has_components,
        left.shape.has_time or right.shape.has_time,
        _find_shared_window(left.shape, right.shape, position, end),
    )
    return _Checked(shape, left.variable or right.variable, names)


def _find_shared_window(left: Shape, right: Shape, position: int, end: int) -> Window | None:
    """A side over a window joins a side with no time, or one over the same window."""
    if left.window == right.window:
        return left.window
    if left.window is not None and right.window is not None:
        raise _build_error(
            "window_and_window",
            position,
            end,
            left=_build_window_noun(left.window),
            right=_build_window_noun(right.window),
        )
    windowed, other = (left, right) if left.window is not None else (right, left)
    assert windowed.window is not None
    if other.has_time:
        raise _build_error(
            "window_and_timesteps",
            position,
            end,
            each=_build_window_noun(windowed.window),
            window=build_window_text(windowed.window),
        )
    return windowed.window


def _build_window_noun(window: Window) -> str:
    """What follows "for each" in a message."""
    text = build_window_text(window)
    return (
        text if isinstance(window, Period) else build_check_message("rolling_window", window=text)
    )


def _build_checked_call(node: Call, rules: _Rules) -> _Checked:
    function = node.function
    collapsing = list_functions("collapsing")
    inputs_only = list_functions("inputs_only")
    framework = rules.framework
    is_result = is_declared(framework, function)
    if not rules.is_derived and (is_result or function == OBJECTIVE):
        raise _build_error("measure", node.position, node.end, function=function)
    if function in list_functions("run_level"):
        return _build_checked_run_level(node)
    if is_result:
        formula = find_formula(framework, function)
        if formula is not None:
            return _build_checked_built_in(node, rules, formula)
        return _build_checked_measure(node, rules, framework)
    if function == _WHERE:
        return _build_checked_where(node, rules)
    if function not in collapsing | inputs_only:
        raise _build_unknown_function_error(node, framework)
    _validate_arity(node)
    if node.over_position is not None:
        if function not in collapsing:
            raise _build_over_error("over_function", node, function=function)
        _validate_over(node, rules)
    argument = _build_checked(node.arguments[0], rules)
    if argument.is_condition and function not in list_functions("conditional"):
        raise _build_error("condition_here", find_start(node.arguments[0]), node.arguments[0].end)
    if not rules.is_derived and function in inputs_only and argument.variable:
        raise _build_error(
            "inputs_only", node.position, node.end, function=function, name=argument.variable
        )
    if function in list_functions("elementwise"):
        return argument
    shape = argument.shape
    collapses_time = shape.has_time and node.over != COMPONENTS
    if collapses_time and shape.window is not None:
        raise _build_error(
            "window_reduced",
            node.position,
            node.end,
            each=_build_window_noun(shape.window),
            function=function,
        )
    if collapses_time and function in _WEIGHTED and argument.hours not in (0, 1):
        raise _build_error("hours", node.position, node.end, function=function)
    if node.window is not None:
        if not shape.has_time:
            raise _build_over_error("window_no_time", node, window=build_window_text(node.window))
        return _Checked(
            Shape(shape.has_components, True, node.window), argument.variable, argument.names
        )
    if node.over == COMPONENTS:
        return _Checked(
            Shape(False, shape.has_time, shape.window), argument.variable, None, argument.hours
        )
    if node.over == TIME:
        return _Checked(Shape(shape.has_components, False), argument.variable, argument.names)
    return _Checked(Shape(False, False), argument.variable, None)


def _validate_over(node: Call, rules: _Rules) -> None:
    if node.window is None:
        if node.over not in (COMPONENTS, TIME):
            raise _build_over_error("over_in_derived" if rules.is_derived else "over", node)
        return
    if rules.is_derived:
        raise _build_over_error("window_in_derived", node, window=build_window_text(node.window))


def _validate_arity(node: Call) -> None:
    signature = find_function(node.function)
    assert signature is not None
    if signature.min_arguments <= len(node.arguments) <= signature.max_arguments:
        return
    raise _build_error(signature.arity_message, node.position, node.end, function=node.function)


def _build_checked_run_level(node: Call) -> _Checked:
    """``total_timestep_weight()`` and ``objective()`` are one number for the whole run."""
    if node.over_position is not None:
        raise _build_over_error("over_function", node, function=node.function)
    _validate_arity(node)
    return _SCALAR


def _build_checked_where(node: Call, rules: _Rules) -> _Checked:
    """``where(condition, value)`` leaves out each cell the condition does not hold for, and
    ``where(condition, value, otherwise)`` takes ``otherwise`` there (decision 24)."""
    if not rules.is_derived:
        raise _build_error("condition_in_constraint", node.position, node.end)
    if node.over_position is not None:
        raise _build_over_error("over_function", node, function=node.function)
    _validate_arity(node)
    condition, *values = node.arguments
    checked = _build_checked_test(condition, rules, _WHERE)
    condition_hours = checked.hours
    first: _Checked | None = None
    hours = None
    for value in values:
        checked_value = _build_checked_value(value, rules)
        if first is not None:
            _validate_same_hours(
                first, checked_value, "energy_and_power_where", node.position, node.end
            )
        first = first or checked_value
        hours = calculate_hours(Operator.ADD, hours, checked_value.hours)
        checked = _build_combined(checked, checked_value, node.position, node.end, rules)
    return replace(checked, hours=condition_hours if hours is None else hours)


def _build_checked_measure(node: Call, rules: _Rules, framework: Framework) -> _Checked:
    """A measure is stored per component, so it takes a selection of components, or none
    for every component that holds it."""
    measure = _get_measure(node, framework)
    # A generic built-in answers a gap for a type its measures do not cover.
    is_generic = rules.expanding is not None and rules.expanding.is_generic
    selection = _find_selection(node, None if is_generic else measure.component_types)
    hours = 1 if measure.is_over_time else None
    if selection is None:
        return _Checked(Shape(True, measure.is_over_time), None, None, hours)
    has_components = not is_one_name(selection.filters)
    lookup = rules.lookup
    names = (
        frozenset(lookup.list_matches(selection))
        if has_components and lookup.has_network()
        else None
    )
    return _Checked(Shape(has_components, measure.is_over_time), None, names, hours)


def _find_selection(node: Call, types: frozenset[str] | None) -> Selection | None:
    function = node.function
    if node.over_position is not None:
        raise _build_over_error("over_function", node, function=function)
    if len(node.arguments) > 1:
        raise _build_error("arguments", node.position, node.end, function=function)
    if not node.arguments:
        return None
    selection = node.arguments[0]
    if not isinstance(selection, Selection):
        raise _build_error("measure_selection", node.position, node.end, function=function)
    if types is not None and selection.component_type not in types:
        raise _build_error(
            "measure_type",
            node.position,
            node.end,
            function=function,
            types=" or ".join(f"`{name}`" for name in sorted(types)),
        )
    return selection


def _build_checked_built_in(node: Call, rules: _Rules, formula: Formula) -> _Checked:
    """Its formula's shape, with the call's selection in place, where a call with no
    selection keeps the component dimension."""
    not_yet = _build_error("not_yet", node.position, node.end, function=node.function)
    if (
        formula.name in rules.expanded
        or formula.component_types == frozenset()
        or COMPONENTS_PLACEHOLDER not in formula.formula
    ):
        raise not_yet
    selection = _find_selection(node, formula.component_types)
    expanding = replace(rules, expanding=formula, expanded=rules.expanded | {formula.name})
    try:
        expansions = build_expansions(formula, selection)
    except ConstraintSyntaxError as refusal:
        raise not_yet from refusal
    with locate_in_call(node):
        checked = [_build_checked_value(expansion, expanding) for expansion in expansions]
    keeps_components = selection is None or not is_one_name(selection.filters)
    is_lost = keeps_components and not all(held.shape.has_components for held in checked)
    first = checked[0]
    agrees = all(
        (held.shape.has_time, held.hours) == (first.shape.has_time, first.hours) for held in checked
    )
    is_power = first.hours == 0
    if is_lost or not agrees or (formula.is_energy and not is_power):
        raise not_yet
    hours = 1 if formula.is_energy else first.hours
    if selection is None:
        return _Checked(Shape(True, first.shape.has_time), None, None, hours)
    if not keeps_components:
        return _Checked(Shape(False, first.shape.has_time), None, None, hours)
    return _Checked(first.shape, None, first.names, hours)


def is_declared(framework: Framework, function: str) -> bool:
    """False for a function of the language, which a declaration of its name never hides."""
    if find_function(function) is not None:
        return False
    return (
        framework.find_measure(function) is not None
        or find_formula(framework, function) is not None
    )


def is_measure(framework: Framework, function: str) -> bool:
    return find_function(function) is None and framework.find_measure(function) is not None


def find_declared(framework: Framework, function: str) -> Measure | None:
    """A measure, or a description of a built-in; None for a function of the language,
    which a declaration of its name never hides."""
    if find_function(function) is not None:
        return None
    measure = framework.find_measure(function)
    if measure is not None:
        return measure
    formula = find_formula(framework, function)
    return None if formula is None else _build_description(framework, formula)


def list_built_ins(framework: Framework) -> list[Measure]:
    described = (_build_description(framework, formula) for formula in list_formulas(framework))
    return [held for held in described if held is not None]


def list_built_in_expansions(framework: Framework, call: Call) -> list[Expression]:
    """What ``call`` of a built-in reads, as one expression or one per type; empty for a
    call of anything else."""
    formula = find_formula(framework, call.function)
    if formula is None:
        return []
    selection = next(iter(call.arguments), None)
    return build_expansions(formula, selection if isinstance(selection, Selection) else None)


def iterate_built_in_expansions(
    expression: Expression, framework: Framework
) -> Iterator[tuple[Call, Expression]]:
    """Each expansion of each built-in ``expression`` calls, and of each built-in such a
    formula calls in turn, with the call written in ``expression`` that led to it. A formula
    that does not parse, or that calls itself, yields no more."""
    for call in iterate_calls(expression):
        yield from _iterate_expansions(call, call, framework, frozenset())


def _iterate_expansions(
    written: Call, call: Call, framework: Framework, seen: frozenset[str]
) -> Iterator[tuple[Call, Expression]]:
    if call.function in seen:
        return
    try:
        expansions = list_built_in_expansions(framework, call)
    except ConstraintSyntaxError:
        return
    for expansion in expansions:
        yield written, expansion
        for inner in iterate_calls(expansion):
            yield from _iterate_expansions(written, inner, framework, seen | {call.function})


def iterate_formula_references(
    expression: Expression, framework: Framework
) -> Iterator[tuple[Call, Reference]]:
    """Each reference in the formula of a framework's own built-in ``expression`` calls,
    and of each such built-in that formula calls in turn, once for each type it is
    declared for, with the call written in ``expression`` that led to it. The call's
    selection is a reference of ``expression`` itself, so it is not repeated here."""
    for call in iterate_calls(expression):
        yield from _iterate_formula_references(call, call.function, framework, frozenset())


def _iterate_formula_references(
    written: Call, function: str, framework: Framework, seen: frozenset[str]
) -> Iterator[tuple[Call, Reference]]:
    formula = find_formula(framework, function)
    if formula is None or function in seen:
        return
    try:
        expansions = build_expansions(formula, None)
    except ConstraintSyntaxError:
        return
    for expansion in expansions:
        for reference in iterate_references(expansion):
            yield written, reference
        for inner in iterate_calls(expansion):
            yield from _iterate_formula_references(
                written, inner.function, framework, seen | {function}
            )


def list_built_in_refusals(
    expression: Expression, framework: Framework, rules: ReferenceRules
) -> list[ConstraintCheckError]:
    """A "not yet" for each call written in ``expression`` of a built-in whose formula, or
    one it calls, holds a reference ``rules`` refuses, checked for each declared type with
    no selection."""
    refused: list[Call] = []
    for call, reference in iterate_formula_references(expression, framework):
        if call not in refused and rules.list_reference_problems(reference):
            refused.append(call)
    return [
        _build_error("not_yet", call.position, call.end, function=call.function) for call in refused
    ]


def _build_description(framework: Framework, formula: Formula) -> Measure | None:
    """None for a built-in its formula cannot be checked for on ``framework``, such as one
    reading an attribute of a framework with no value lookup, which no derived value can
    then call."""
    value_lookup = framework.find_value_lookup(None)
    call = Call(formula.name, (), 0, end=0)
    if value_lookup is not None and list_built_in_refusals(call, framework, value_lookup):
        return None
    try:
        checked = _build_checked_built_in(
            call, _Rules(value_lookup or _NO_NETWORK, framework, is_derived=True), formula
        )
    except ConstraintCheckError:
        return None
    return Measure(
        name=formula.name,
        description=formula.description,
        unit=formula.unit,
        is_over_time=checked.shape.has_time,
        component_types=formula.component_types,
    )


class _NoNetworkLookup:
    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        return None

    def has_network(self) -> bool:
        return False

    def list_matches(self, reference: Quantity | Selection) -> list[str]:
        return []


_NO_NETWORK = _NoNetworkLookup()


def _get_measure(node: Call, framework: Framework) -> Measure:
    measure = find_declared(framework, node.function)
    if measure is None:
        raise _build_error("not_yet", node.position, node.end, function=node.function)
    return measure


def _build_unknown_function_error(node: Call, framework: Framework) -> ConstraintCheckError:
    return _build_error(
        "unknown_function",
        node.position,
        node.end,
        function=node.function,
        framework=framework.name,
    )


def validate_derived_measures(expression: Expression, framework: Framework) -> None:
    """Raises ``ConstraintCheckError`` at the first call of a result that ``framework``
    does not declare, or of a function neither it nor the language names, for a framework
    that cannot check a derived value's names."""
    match expression:
        case Negation(operand=operand) | LogicalNot(operand=operand):
            validate_derived_measures(operand, framework)
        case (
            Operation(left=left, right=right)
            | Comparison(left=left, right=right)
            | LogicalOperation(left=left, right=right)
        ):
            validate_derived_measures(left, framework)
            validate_derived_measures(right, framework)
        case Call(function=function, arguments=arguments):
            is_result = is_declared(framework, function)
            if is_result:
                _get_measure(expression, framework)
            if not is_result and find_function(function) is None:
                raise _build_unknown_function_error(expression, framework)
            for argument in arguments:
                validate_derived_measures(argument, framework)


def _build_checked_quantity(node: Quantity, rules: _Rules) -> _Checked:
    lookup = rules.lookup
    for found in node.filters:
        if found.step is not None:
            where = (found.position, found.end)
            target = _get_step_target(lookup, node.component_type, found.key, where)
            facts = _get_facts(lookup, target, found.step, where)
            if facts.kind is not AttributeKind.INPUT:
                raise _build_error(
                    "filter_input",
                    *where,
                    name=f"{target}.{found.step}",
                    kind=facts.kind.value,
                )
    owner = node.component_type
    if node.step is not None and node.step_position is not None and node.step_end is not None:
        owner = _get_step_target(lookup, owner, node.step, (node.step_position, node.step_end))
    where = (node.attribute_position, node.attribute_end)
    facts = _get_facts(lookup, owner, node.attribute, where)
    name = f"{owner}.{node.attribute}"
    if facts.kind is AttributeKind.RESULT and not rules.is_derived:
        raise _build_result_error(lookup, owner, node.attribute, where)
    has_components = not is_one_name(node.filters)
    names = (
        frozenset(lookup.list_matches(node)) if has_components and lookup.has_network() else None
    )
    return _Checked(
        Shape(has_components, facts.is_over_time),
        name if facts.kind is AttributeKind.VARIABLE else None,
        names,
        0 if facts.is_over_time else None,
    )


def is_one_name(filters: tuple[Filter, ...]) -> bool:
    """Only ``Type["name"]`` or ``Type[name="x"]`` names one component; any other selection
    keeps its component dimension, so a shape never depends on the data."""
    match filters:
        case (Filter(key=key, values=(_,), operator=FilterOperator.EQUAL, step=None),):
            return key == _NAME_KEY
    return False


def _get_step_target(
    lookup: ExpressionLookup, component_type: str, attribute: str, where: tuple[int, int]
) -> str:
    """``where`` is the position and end a refusal marks."""
    facts = _get_facts(lookup, component_type, attribute, where)
    if facts.references is None:
        raise _build_error("step", *where, name=f"{component_type}.{attribute}")
    return facts.references


def _get_facts(
    lookup: ExpressionLookup, component_type: str, attribute: str, where: tuple[int, int]
) -> AttributeFacts:
    facts = lookup.find_attribute(component_type, attribute)
    if facts is None:
        raise _build_error("unknown_attribute", *where, name=f"{component_type}.{attribute}")
    return facts


def _build_result_error(
    lookup: ExpressionLookup, component_type: str, attribute: str, where: tuple[int, int]
) -> ConstraintCheckError:
    name = f"{component_type}.{attribute}"
    result = lookup.find_attribute(component_type, attribute)
    paired = None if result is None else result.paired_input
    if paired is not None:
        variable = lookup.find_attribute(component_type, paired)
        if variable is not None and variable.kind is AttributeKind.VARIABLE:
            return _build_error(
                "result_of", *where, name=name, variable=f"{component_type}.{paired}"
            )
    return _build_error("result", *where, name=name)


def _build_over_error(key: str, node: Call, **values: str) -> ConstraintCheckError:
    assert node.over_position is not None and node.over_end is not None
    return _build_error(key, node.over_position, node.over_end, **values)


def _build_error(key: str, position: int, end: int, **values: str) -> ConstraintCheckError:
    return ConstraintCheckError(build_check_message(key, **values), position, end)
