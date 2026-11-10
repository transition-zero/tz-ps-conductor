"""The check of a constraint written beyond the linear form: names and filters against the
registry, kinds and shapes through ``tz_ps_expressions``, then what the network holds."""

from __future__ import annotations

import math
from collections.abc import Iterator
from dataclasses import dataclass
from fnmatch import fnmatchcase

from tz_ps_expressions import (
    AttributeFacts,
    AttributeKind,
    ConstraintCheckError,
    Expression,
    Filter,
    FilterOperator,
    ParsedConstraint,
    Quantity,
    Selection,
    build_constraint_shape,
    build_derived_shape,
    iterate_references,
)
from tz_ps_models import ComponentModel, ComponentType, NetworkModel, ProblemSeverity
from tz_ps_models.parameter import ParameterType, ReferenceKind, SeriesSupport, ValueType

from tz_ps_pypsa._constants import FRAMEWORK_NAME
from tz_ps_pypsa.constraints import (
    ACTIVE_ATTRIBUTE,
    NAME_KEY,
    build_filter_attributes,
    build_name_list,
    build_unknown_quantity_message,
    build_unset_input_message,
    has_no_value_by_default,
)
from tz_ps_pypsa.models import component_types

Finding = tuple[str, int, int, ProblemSeverity]
"""A message, the position and end it marks, and its severity."""

_NUMBERS = frozenset({ValueType.FLOAT, ValueType.INT})
_COMPARISONS = frozenset(
    {
        FilterOperator.LESS,
        FilterOperator.LESS_EQUAL,
        FilterOperator.GREATER,
        FilterOperator.GREATER_EQUAL,
    }
)
_NEGATIONS = frozenset({FilterOperator.NOT_EQUAL, FilterOperator.NOT_IN})


@dataclass(frozen=True)
class _Matches:
    names: frozenset[str]
    held: int
    """How many active components of the type the network holds."""


def _find_type(name: str) -> ComponentType | None:
    return next((declared for declared in component_types if declared.name == name), None)


def _find_target(parameter_type: ParameterType | None) -> str | None:
    references = None if parameter_type is None else parameter_type.references
    if (
        references is None
        or references.kind is not ReferenceKind.COMPONENT
        or references.type_from_field is not None
        or len(references.component_types) != 1
    ):
        return None
    return references.component_types[0]


class NetworkLookup:
    """What the checker and a derived value's calculation read of PyPSA's registry and of
    one network."""

    def __init__(self, network: NetworkModel) -> None:
        self._network = network
        self._by_type: dict[str, dict[str, ComponentModel]] = {}

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        declared = _find_type(component_type)
        if declared is not None:
            attribute = build_filter_attributes(declared).get(attribute, attribute)
        found = None if declared is None else declared.find_parameter_type(attribute)
        if found is None:
            return None
        return AttributeFacts(
            found.kind, found.series_support is not SeriesSupport.NONE, _find_target(found)
        )

    def has_network(self) -> bool:
        return True

    def list_matches(self, quantity: Quantity | Selection) -> list[str]:
        return sorted(self.build_selection(quantity.component_type, quantity.filters).names)

    def build_selection(self, component_type: str, filters: tuple[Filter, ...]) -> _Matches:
        held = list(self.iterate_active(component_type))
        names = frozenset(
            component.name
            for component in held
            if all(self._is_admitted(component, wanted) for wanted in filters)
        )
        return _Matches(names, len(held))

    def iterate_active(self, component_type: str) -> Iterator[ComponentModel]:
        for component in self._list_components(component_type).values():
            if self.read(component, ACTIVE_ATTRIBUTE) is not False:
                yield component

    def find_component(self, component_type: str, name: str) -> ComponentModel | None:
        return self._list_components(component_type).get(name)

    def read(self, component: ComponentModel, attribute: str) -> object:
        """The value the component holds, or the registry's default where it holds none."""
        held = getattr(component, attribute, None)
        if held is not None:
            return held
        declared = _find_type(component.component_type)
        found = None if declared is None else declared.find_parameter_type(attribute)
        return None if found is None else found.default

    def read_value(self, component_type: str, name: str, attribute: str) -> object:
        component = self.find_component(component_type, name)
        if component is None:
            return None
        declared = _find_type(component_type)
        if declared is not None:
            attribute = build_filter_attributes(declared).get(attribute, attribute)
        held = component.find_value(attribute)
        if isinstance(held, float):
            return held
        return self.read(component, attribute)

    def _list_components(self, component_type: str) -> dict[str, ComponentModel]:
        if component_type not in self._by_type:
            self._by_type[component_type] = {
                component.name: component
                for component in self._network.list_components(component_type)
            }
        return self._by_type[component_type]

    def _is_admitted(self, component: ComponentModel, wanted: Filter) -> bool:
        held = self._read_key(component, wanted)
        operator = wanted.operator
        if operator is FilterOperator.LIKE:
            return held is not None and fnmatchcase(str(held).lower(), wanted.values[0].lower())
        if operator in _COMPARISONS:
            return _is_within(held, operator, float(wanted.values[0]))
        found = held is not None and any(_is_equal(held, value) for value in wanted.values)
        return not found if operator in _NEGATIONS else found

    def _read_key(self, component: ComponentModel, wanted: Filter) -> object:
        if wanted.key == NAME_KEY:
            return component.name
        declared = _find_type(component.component_type)
        attribute = wanted.key
        if declared is not None:
            attribute = build_filter_attributes(declared).get(wanted.key, wanted.key)
        held = self.read(component, attribute)
        if wanted.step is None:
            return held
        target_type = _find_target(
            None if declared is None else declared.find_parameter_type(attribute)
        )
        target = (
            None
            if target_type is None or held is None
            else self.find_component(target_type, str(held))
        )
        return None if target is None else self.read(target, wanted.step)


def _is_equal(held: object, value: str) -> bool:
    if isinstance(held, bool) or not isinstance(held, (int, float)):
        return str(held) == value
    try:
        return math.isclose(float(held), float(value))
    except ValueError:
        return False


def _is_within(held: object, operator: FilterOperator, value: float) -> bool:
    if isinstance(held, bool) or not isinstance(held, (int, float)):
        return False
    match operator:
        case FilterOperator.LESS:
            return held < value
        case FilterOperator.LESS_EQUAL:
            return held <= value
        case FilterOperator.GREATER:
            return held > value
    return held >= value


def list_form_problems(
    network: NetworkModel, parsed: ParsedConstraint, *, with_unset_inputs: bool = True
) -> list[Finding]:
    """Errors in names and filters first; then the first kind or shape refusal; then the
    references the network leaves empty, and the selections that match nothing.

    ``with_unset_inputs=False`` leaves out the inputs a matched component leaves unset,
    for a model that holds no series and so reads every series-held input as unset."""
    errors = [error for found in iterate_references(parsed) for error in _list_name_errors(found)]
    if errors:
        return errors
    lookup = NetworkLookup(network)
    try:
        build_constraint_shape(parsed, lookup)
    except ConstraintCheckError as refusal:
        return [(refusal.message, refusal.position, refusal.end, ProblemSeverity.ERROR)]
    return [
        finding
        for found in iterate_references(parsed)
        if isinstance(found, Quantity)
        for finding in _list_data_findings(lookup, found, with_unset_inputs)
    ]


def list_derived_form_problems(network: NetworkModel, expression: Expression) -> list[Finding]:
    """As ``list_form_problems``, by the rules of a derived value: a selection a measure
    takes is checked and matched as a quantity's is."""
    references = list(iterate_references(expression))
    errors = [error for found in references for error in _list_name_errors(found)]
    if errors:
        return errors
    lookup = NetworkLookup(network)
    try:
        build_derived_shape(expression, lookup, FRAMEWORK_NAME)
    except ConstraintCheckError as refusal:
        return [(refusal.message, refusal.position, refusal.end, ProblemSeverity.ERROR)]
    return [finding for found in references for finding in _list_data_findings(lookup, found)]


def _list_name_errors(found: Quantity | Selection) -> list[Finding]:
    declared = _find_type(found.component_type)
    if declared is None:
        message = f"PyPSA has no component type `{found.component_type}`."
        return [(message, found.position, found.component_type_end, ProblemSeverity.ERROR)]
    errors = [error for wanted in found.filters for error in _list_filter_errors(declared, wanted)]
    if isinstance(found, Quantity):
        named = found.step if found.step is not None else found.attribute
        position, end = (
            (found.step_position, found.step_end)
            if found.step_position is not None and found.step_end is not None
            else (found.attribute_position, found.attribute_end)
        )
        if declared.find_parameter_type(named) is None:
            message = build_unknown_quantity_message(declared.name, f"{declared.name}.{named}")
            errors.insert(0, (message, position, end, ProblemSeverity.ERROR))
    return errors


def _list_filter_errors(declared: ComponentType, wanted: Filter) -> list[Finding]:
    keys = build_filter_attributes(declared)
    attribute = keys.get(wanted.key, wanted.key)
    found = declared.find_parameter_type(attribute)
    if wanted.key not in keys and (found is None or found.is_output_field):
        taken = build_name_list([f"`{key}`" for key in keys], "or")
        message = (
            f"{declared.name} cannot be filtered by `{wanted.key}`. "
            f"Use {taken}, or one of its inputs."
        )
        return [(message, wanted.position, wanted.end, ProblemSeverity.ERROR)]
    if wanted.step is not None:
        target = _find_type(_find_target(found) or "")
        found = None if target is None else target.find_parameter_type(wanted.step)
    value_type = ValueType.STRING if wanted.key == NAME_KEY and wanted.step is None else None
    if found is not None:
        value_type = found.value_type
    key = wanted.key if wanted.step is None else f"{wanted.key}.{wanted.step}"
    if (
        found is not None
        and found.kind is AttributeKind.INPUT
        and found.series_support is not SeriesSupport.NONE
    ):
        message = (
            f"`{key}` can hold a value per timestep, so it can't select components. "
            "A filter keeps or drops a whole component."
        )
        return [(message, wanted.position, wanted.end, ProblemSeverity.ERROR)]
    if wanted.operator in _COMPARISONS and value_type is ValueType.STRING:
        message = f"`{key}` is text, so it can't be compared with `{wanted.operator}`."
        return [(message, wanted.position, wanted.end, ProblemSeverity.ERROR)]
    if wanted.operator is FilterOperator.LIKE and value_type in _NUMBERS:
        message = f"`{key}` is a number, so `like` can't match it."
        return [(message, wanted.position, wanted.end, ProblemSeverity.ERROR)]
    return []


def _list_data_findings(
    lookup: NetworkLookup, quantity: Quantity | Selection, with_unset_inputs: bool = True
) -> list[Finding]:
    steps = [
        (wanted.key, wanted.position, wanted.end) for wanted in quantity.filters if wanted.step
    ]
    if (
        isinstance(quantity, Quantity)
        and quantity.step is not None
        and quantity.step_position is not None
        and quantity.step_end is not None
    ):
        steps.append((quantity.step, quantity.step_position, quantity.step_end))
    errors = [
        error
        for attribute, position, end in steps
        for error in _list_empty_references(
            lookup, quantity.component_type, attribute, position, end
        )
    ]
    if errors:
        return errors
    matches = lookup.build_selection(quantity.component_type, quantity.filters)
    if matches.names:
        if not with_unset_inputs or not isinstance(quantity, Quantity):
            return []
        return _list_unset_inputs(lookup, quantity, matches.names)
    if not matches.held:
        message = f"The network holds no {quantity.component_type}."
    else:
        message = f"No {quantity.component_type} matches all of these filters."
    return [(message, quantity.position, quantity.end, ProblemSeverity.WARNING)]


def _list_unset_inputs(
    lookup: NetworkLookup, quantity: Quantity, names: frozenset[str]
) -> list[Finding]:
    declared = _find_type(quantity.component_type)
    step = None
    owner = declared
    if declared is not None and quantity.step is not None:
        step = build_filter_attributes(declared).get(quantity.step, quantity.step)
        owner = _find_type(_find_target(declared.find_parameter_type(step)) or "")
    found = None if owner is None else owner.find_parameter_type(quantity.attribute)
    if found is None or found.kind is not AttributeKind.INPUT or not has_no_value_by_default(found):
        return []
    for component in lookup.iterate_active(quantity.component_type):
        if component.name not in names:
            continue
        held: ComponentModel | None = component
        if step is not None and owner is not None:
            held = lookup.find_component(owner.name, str(lookup.read(component, step)))
        if held is not None and getattr(held, quantity.attribute, None) is None:
            message = build_unset_input_message(held.component_type, held.name, quantity.attribute)
            return [(message, quantity.position, quantity.end, ProblemSeverity.ERROR)]
    return []


def _list_empty_references(
    lookup: NetworkLookup, component_type: str, attribute: str, position: int, end: int
) -> list[Finding]:
    """The first component whose reference names nothing the network holds."""
    declared = _find_type(component_type)
    if declared is not None:
        attribute = build_filter_attributes(declared).get(attribute, attribute)
    target = None if declared is None else _find_target(declared.find_parameter_type(attribute))
    if target is None:
        return []
    for component in lookup.iterate_active(component_type):
        held = lookup.read(component, attribute)
        if held is None or held == "":
            message = f"{component_type} `{component.name}` names no {attribute}."
        elif lookup.find_component(target, str(held)) is None:
            message = (
                f"{component_type} `{component.name}` names {attribute} `{held}`, "
                "which the network does not hold."
            )
        else:
            continue
        return [(message, position, end, ProblemSeverity.ERROR)]
    return []


def calculate_match_counts(lookup: NetworkLookup, quantity: Quantity) -> tuple[int, int]:
    """How many of the components a quantity matches are decision variables of the solve,
    and how many are constants."""
    declared = _find_type(quantity.component_type)
    owner = declared
    if declared is not None and quantity.step is not None:
        owner = _find_type(_find_target(declared.find_parameter_type(quantity.step)) or "")
    found = None if owner is None else owner.find_parameter_type(quantity.attribute)
    names = lookup.build_selection(quantity.component_type, quantity.filters).names
    if found is None or found.kind is not AttributeKind.VARIABLE or quantity.step is not None:
        return 0, len(names)
    if found.is_output_field:
        return len(names), 0
    switch = f"{quantity.attribute}_extendable"
    variables = sum(
        1
        for name in names
        if (component := lookup.find_component(quantity.component_type, name)) is not None
        and lookup.read(component, switch) is True
    )
    return variables, len(names) - variables
