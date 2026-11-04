from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

from tz_ps_expressions._messages import build_check_message, list_functions
from tz_ps_expressions._tree import (
    Call,
    Expression,
    Filter,
    FilterOperator,
    Negation,
    Number,
    Operation,
    Operator,
    ParsedConstraint,
    Quantity,
    Selection,
)
from tz_ps_expressions.errors import ConstraintCheckError
from tz_ps_expressions.kinds import AttributeKind

COMPONENTS = "components"
TIME = "time"
_NAME_KEY = "name"
_RESULT_SUFFIX = "_opt"


@dataclass(frozen=True)
class AttributeFacts:
    kind: AttributeKind
    is_over_time: bool
    references: str | None = None
    """The one component type the attribute's value names, which a step follows."""


class ConstraintLookup(Protocol):
    """What a framework tells the checker about its attributes and a network."""

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None: ...

    def has_network(self) -> bool:
        """False where no network is at hand, which skips the alignment check."""
        ...

    def list_matches(self, quantity: Quantity) -> list[str]:
        """The sorted names of the components ``quantity``'s selection admits."""
        ...


@dataclass(frozen=True)
class Shape:
    has_components: bool
    has_time: bool


@dataclass(frozen=True)
class _Checked:
    shape: Shape
    variable: str | None
    """The first variable the expression holds, by name."""
    names: frozenset[str] | None
    """The components it is aligned over, where it has some and they are known."""


_SCALAR = _Checked(Shape(has_components=False, has_time=False), None, None)


def build_constraint_shape(parsed: ParsedConstraint, lookup: ConstraintLookup) -> Shape:
    """The shape of the constraint's rows, by decision 20: ``sum`` and ``mean`` collapse
    what ``over=`` names, or both; sides align by component name and broadcast a
    dimension only one holds; one name written alone drops the component dimension.
    Raises ``ConstraintCheckError`` at the first construct a constraint refuses."""
    left = _build_checked(parsed.left, lookup)
    right = _build_checked(parsed.right, lookup)
    return _build_combined(left, right, parsed.sense_position).shape


def _build_checked(node: Expression, lookup: ConstraintLookup) -> _Checked:
    match node:
        case Number():
            return _SCALAR
        case Negation(operand=operand):
            return _build_checked(operand, lookup)
        case Operation():
            return _build_checked_operation(node, lookup)
        case Call():
            return _build_checked_call(node, lookup)
        case Quantity():
            return _build_checked_quantity(node, lookup)
        case Selection(component_type=component_type, position=position):
            raise _build_error("selection", position, type=component_type)


def _build_checked_operation(node: Operation, lookup: ConstraintLookup) -> _Checked:
    left = _build_checked(node.left, lookup)
    right = _build_checked(node.right, lookup)
    if node.operator is Operator.MULTIPLY and left.variable and right.variable:
        raise _build_error("product", node.position)
    if node.operator is Operator.DIVIDE and right.variable:
        raise _build_error("divisor", node.position, name=right.variable)
    return _build_combined(left, right, node.position)


def _build_combined(left: _Checked, right: _Checked, position: int) -> _Checked:
    names = left.names if right.names is None else right.names
    if left.names is not None and right.names is not None:
        names = left.names & right.names
        if not names:
            raise _build_error("intersection", position)
    shape = Shape(
        left.shape.has_components or right.shape.has_components,
        left.shape.has_time or right.shape.has_time,
    )
    return _Checked(shape, left.variable or right.variable, names)


def _build_checked_call(node: Call, lookup: ConstraintLookup) -> _Checked:
    function = node.function
    collapsing = list_functions("collapsing")
    inputs_only = list_functions("inputs_only")
    if function in list_functions("results"):
        raise _build_error("measure", node.position, function=function)
    if function not in collapsing | inputs_only:
        raise _build_error("unknown_function", node.position, function=function)
    if len(node.arguments) != 1:
        raise _build_error("arguments", node.position, function=function)
    if node.over is not None and node.over_position is not None:
        if function not in collapsing:
            raise _build_error("over_function", node.over_position, function=function)
        if node.over not in (COMPONENTS, TIME):
            raise _build_error("over", node.over_position)
    argument = _build_checked(node.arguments[0], lookup)
    if function in inputs_only and argument.variable:
        raise _build_error("inputs_only", node.position, function=function, name=argument.variable)
    if function in list_functions("elementwise"):
        return argument
    shape = argument.shape
    if node.over == COMPONENTS:
        return _Checked(Shape(False, shape.has_time), argument.variable, None)
    if node.over == TIME:
        return _Checked(Shape(shape.has_components, False), argument.variable, argument.names)
    return _Checked(Shape(False, False), argument.variable, None)


def _build_checked_quantity(node: Quantity, lookup: ConstraintLookup) -> _Checked:
    for found in node.filters:
        if found.step is not None:
            target = _get_step_target(lookup, node.component_type, found.key, found.position)
            facts = _get_facts(lookup, target, found.step, found.position)
            if facts.kind is not AttributeKind.INPUT:
                raise _build_error(
                    "filter_input",
                    found.position,
                    name=f"{target}.{found.step}",
                    kind=facts.kind.value,
                )
    owner = node.component_type
    if node.step is not None and node.step_position is not None:
        owner = _get_step_target(lookup, owner, node.step, node.step_position)
    facts = _get_facts(lookup, owner, node.attribute, node.attribute_position)
    name = f"{owner}.{node.attribute}"
    if facts.kind is AttributeKind.RESULT:
        raise _build_result_error(lookup, owner, node.attribute, node.attribute_position)
    has_components = not _is_one_name(node.filters)
    names = (
        frozenset(lookup.list_matches(node)) if has_components and lookup.has_network() else None
    )
    return _Checked(
        Shape(has_components, facts.is_over_time),
        name if facts.kind is AttributeKind.VARIABLE else None,
        names,
    )


def _is_one_name(filters: tuple[Filter, ...]) -> bool:
    """Only ``Type["name"]`` or ``Type[name="x"]`` names one component; any other selection
    keeps its component dimension, so a shape never depends on the data."""
    match filters:
        case (Filter(key=key, values=(_,), operator=FilterOperator.EQUAL, step=None),):
            return key == _NAME_KEY
    return False


def _get_step_target(
    lookup: ConstraintLookup, component_type: str, attribute: str, position: int
) -> str:
    facts = _get_facts(lookup, component_type, attribute, position)
    if facts.references is None:
        raise _build_error("step", position, name=f"{component_type}.{attribute}")
    return facts.references


def _get_facts(
    lookup: ConstraintLookup, component_type: str, attribute: str, position: int
) -> AttributeFacts:
    facts = lookup.find_attribute(component_type, attribute)
    if facts is None:
        raise _build_error("unknown_attribute", position, name=f"{component_type}.{attribute}")
    return facts


def _build_result_error(
    lookup: ConstraintLookup, component_type: str, attribute: str, position: int
) -> ConstraintCheckError:
    name = f"{component_type}.{attribute}"
    if attribute.endswith(_RESULT_SUFFIX):
        stem = attribute.removesuffix(_RESULT_SUFFIX)
        variable = lookup.find_attribute(component_type, stem)
        if variable is not None and variable.kind is AttributeKind.VARIABLE:
            return _build_error(
                "result_of", position, name=name, variable=f"{component_type}.{stem}"
            )
    return _build_error("result", position, name=name)


def _build_error(key: str, position: int, **values: str) -> ConstraintCheckError:
    return ConstraintCheckError(build_check_message(key, **values), position)
