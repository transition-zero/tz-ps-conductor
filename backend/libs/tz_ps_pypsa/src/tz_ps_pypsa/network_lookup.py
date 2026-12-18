"""What PyPSA tells the shared expression check about one reference, and about one
network: the names and filter keys its registry refuses, what the network leaves empty,
and how many components a quantity matches."""

from __future__ import annotations

import math
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from fnmatch import fnmatchcase

from tz_ps_models import ComponentModel, ComponentType, NetworkModel, ProblemSeverity
from tz_ps_models.attribute_names import find_member_name
from tz_ps_models.expressions import (
    AttributeFacts,
    AttributeKind,
    ExpressionProblem,
    Filter,
    FilterOperator,
    MatchCount,
    Quantity,
    Reference,
    TimeAxis,
)
from tz_ps_models.parameter import ParameterType, ReferenceKind, SeriesSupport, ValueType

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
_MEMBERSHIPS = frozenset({FilterOperator.IN, FilterOperator.NOT_IN})
_PRICE = ("Bus", "marginal_price")
_SOLVED_SUFFIX = "_opt"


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


def _find_solved_name(declared: ComponentType, variable: ParameterType) -> str | None:
    if variable.kind is not AttributeKind.VARIABLE:
        return None
    solved = declared.find_parameter_type(variable.name + _SOLVED_SUFFIX)
    return None if solved is None or solved.kind is not AttributeKind.RESULT else solved.name


class NetworkLookup:
    """What the check and a derived value's calculation read of PyPSA's registry and of one
    network. ``None`` as the network reads the registry alone."""

    def __init__(self, network: NetworkModel | None) -> None:
        self._network = network
        self._by_type: dict[str, dict[str, ComponentModel]] = {}
        self._has_series = True
        self._takes_labels = True

    @classmethod
    def build_without_series(cls, network: NetworkModel) -> NetworkLookup:
        """A lookup over a model built without its series, which reads every series-held
        input as unset. It reports no unset input, because the stored network may hold one."""
        lookup = cls(network)
        lookup._has_series = False
        return lookup

    @classmethod
    def build_for_constraints(cls, network: NetworkModel | None) -> NetworkLookup:
        """A lookup that refuses a filter on a dimension of the network: a custom
        constraint is written into the solve once and reads no label."""
        lookup = cls(network)
        lookup._takes_labels = False
        return lookup

    def list_reference_problems(self, reference: Reference) -> list[ExpressionProblem]:
        labels = self._build_labels()
        if not self._takes_labels:
            refused = _list_refused_labels(reference, labels)
            return refused or _list_name_errors(reference, {})
        return _list_name_errors(reference, labels)

    def _build_labels(self) -> dict[str, frozenset[str]]:
        """The keys of each dimension the network holds. A filter on one of them names a
        label and selects no component."""
        if self._network is None:
            return {}
        return {
            dimension.name: frozenset(label.key for label in dimension.labels)
            for dimension in self._network.dimensions
        }

    def list_matched_reference_problems(self, reference: Reference) -> list[ExpressionProblem]:
        return _list_data_findings(self, reference)

    def calculate_match_count(self, quantity: Quantity) -> MatchCount:
        return _calculate_match_count(self, quantity)

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        declared = _find_type(component_type)
        if declared is not None:
            attribute = build_filter_attributes(declared).get(attribute, attribute)
        found = None if declared is None else declared.find_parameter_type(attribute)
        if declared is None or found is None:
            return None
        return AttributeFacts(
            found.kind,
            found.series_support is not SeriesSupport.NONE,
            _find_target(found),
            is_money=(declared.name, found.name) == _PRICE,
            solved_name=_find_solved_name(declared, found),
            paired_input=found.paired_input,
        )

    def has_network(self) -> bool:
        return self._network is not None

    def find_time_axis(self) -> TimeAxis | None:
        return None if self._network is None else self._network.build_time_axis()

    def has_series(self) -> bool:
        """False for a model built without its series, which reads every series-held input
        as unset."""
        return self._has_series

    def list_matches(self, reference: Reference) -> list[str]:
        return sorted(self.build_selection(reference.component_type, reference.filters).names)

    def build_selection(self, component_type: str, filters: tuple[Filter, ...]) -> _Matches:
        held = list(self.iterate_active(component_type))
        admits = [self._build_admission(wanted) for wanted in filters]
        names = frozenset(
            component.name for component in held if all(admit(component) for admit in admits)
        )
        return _Matches(names, len(held))

    def _build_admission(self, wanted: Filter) -> Callable[[ComponentModel], bool]:
        if self._takes_labels and wanted.step is None and wanted.key in self._build_labels():
            return lambda component: True
        if wanted.key == NAME_KEY and wanted.step is None and wanted.operator in _MEMBERSHIPS:
            named = frozenset(wanted.values)
            keeps = wanted.operator is FilterOperator.IN
            return lambda component: (component.name in named) is keeps
        return lambda component: self._is_admitted(component, wanted)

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
        if find_member_name(attribute) is not None:
            # A member holds no default of its own: the plain value stands behind it.
            return None
        return self.read(component, attribute)

    def _list_components(self, component_type: str) -> dict[str, ComponentModel]:
        if self._network is None:
            return {}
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
        held = self._read_comparable(component, attribute)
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
        return None if target is None else self._read_comparable(target, wanted.step)

    def _read_comparable(self, component: ComponentModel, attribute: str) -> object:
        """A constant held as a parameter is its value, and a number's default written as
        text, such as ``"Infinity"``, is a number."""
        stored = component.find_value(attribute)
        if isinstance(stored, float):
            return stored
        held = self.read(component, attribute)
        declared = _find_type(component.component_type)
        found = None if declared is None else declared.find_parameter_type(attribute)
        if isinstance(held, str) and found is not None and found.value_type in _NUMBERS:
            return float(held)
        return held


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


def _list_name_errors(
    found: Reference, labels: dict[str, frozenset[str]]
) -> list[ExpressionProblem]:
    declared = _find_type(found.component_type)
    if declared is None:
        message = f"PyPSA has no component type `{found.component_type}`."
        return [ExpressionProblem(message, found.position, found.component_type_end)]
    errors = [
        error
        for wanted in found.filters
        for error in (
            _list_label_errors(wanted, labels[wanted.key])
            if wanted.step is None and wanted.key in labels
            else _list_filter_errors(declared, wanted)
        )
    ]
    if isinstance(found, Quantity):
        named = found.step if found.step is not None else found.attribute
        position, end = (
            (found.step_position, found.step_end)
            if found.step_position is not None and found.step_end is not None
            else (found.attribute_position, found.attribute_end)
        )
        if declared.find_parameter_type(named) is None:
            message = build_unknown_quantity_message(declared.name, f"{declared.name}.{named}")
            errors.insert(0, ExpressionProblem(message, position, end))
    return errors


def _list_refused_labels(
    found: Reference, labels: dict[str, frozenset[str]]
) -> list[ExpressionProblem]:
    return [
        ExpressionProblem(
            "A custom constraint cannot name a label yet, as "
            f'`{found.component_type}[{wanted.key}="…"]` does. Remove `{wanted.key}` from '
            "the filter.",
            wanted.position,
            wanted.end,
        )
        for wanted in found.filters
        if wanted.step is None and wanted.key in labels
    ]


def _list_label_errors(wanted: Filter, keys: frozenset[str]) -> list[ExpressionProblem]:
    if wanted.operator is not FilterOperator.EQUAL:
        message = f'`{wanted.key}` names one label, so write `{wanted.key} = "…"`.'
        return [ExpressionProblem(message, wanted.position, wanted.end)]
    if wanted.values[0] not in keys:
        taken = build_name_list([f"`{key}`" for key in sorted(keys)], "or")
        message = f"The network holds no label `{wanted.values[0]}` of `{wanted.key}`. Use {taken}."
        return [ExpressionProblem(message, wanted.position, wanted.end)]
    return []


def _list_filter_errors(declared: ComponentType, wanted: Filter) -> list[ExpressionProblem]:
    keys = build_filter_attributes(declared)
    attribute = keys.get(wanted.key, wanted.key)
    found = declared.find_parameter_type(attribute)
    if wanted.key not in keys and (found is None or found.is_output_field):
        taken = build_name_list([f"`{key}`" for key in keys], "or")
        message = (
            f"{declared.name} cannot be filtered by `{wanted.key}`. "
            f"Use {taken}, or one of its inputs."
        )
        return [ExpressionProblem(message, wanted.position, wanted.end)]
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
        return [ExpressionProblem(message, wanted.position, wanted.end)]
    if wanted.operator in _COMPARISONS and value_type is ValueType.STRING:
        message = f"`{key}` is text, so it can't be compared with `{wanted.operator}`."
        return [ExpressionProblem(message, wanted.position, wanted.end)]
    if wanted.operator is FilterOperator.LIKE and value_type in _NUMBERS:
        message = f"`{key}` is a number, so `like` can't match it."
        return [ExpressionProblem(message, wanted.position, wanted.end)]
    return []


def _list_data_findings(lookup: NetworkLookup, reference: Reference) -> list[ExpressionProblem]:
    errors = _list_step_errors(lookup, reference)
    if errors:
        return errors
    matches = lookup.build_selection(reference.component_type, reference.filters)
    if matches.names:
        if not lookup.has_series() or not isinstance(reference, Quantity):
            return []
        return _list_unset_inputs(lookup, reference, matches.names)
    if not matches.held:
        message = f"The network holds no {reference.component_type}."
    else:
        message = f"No {reference.component_type} matches all of these filters."
    return [ExpressionProblem(message, reference.position, reference.end, ProblemSeverity.WARNING)]


def _list_step_errors(lookup: NetworkLookup, reference: Reference) -> list[ExpressionProblem]:
    """The first component whose reference names nothing the network holds, for each
    attribute the expression steps through."""
    steps = [
        (wanted.key, wanted.position, wanted.end) for wanted in reference.filters if wanted.step
    ]
    if (
        isinstance(reference, Quantity)
        and reference.step is not None
        and reference.step_position is not None
        and reference.step_end is not None
    ):
        steps.append((reference.step, reference.step_position, reference.step_end))
    return [
        error
        for attribute, position, end in steps
        for error in _list_empty_references(
            lookup, reference.component_type, attribute, position, end
        )
    ]


def _list_unset_inputs(
    lookup: NetworkLookup, quantity: Quantity, names: frozenset[str]
) -> list[ExpressionProblem]:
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
            return [ExpressionProblem(message, quantity.position, quantity.end)]
    return []


def _list_empty_references(
    lookup: NetworkLookup, component_type: str, attribute: str, position: int, end: int
) -> list[ExpressionProblem]:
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
        return [ExpressionProblem(message, position, end)]
    return []


def _calculate_match_count(lookup: NetworkLookup, quantity: Quantity) -> MatchCount:
    """How many of the components a quantity matches are decision variables of the solve,
    and how many are constants."""
    declared = _find_type(quantity.component_type)
    owner = declared
    if declared is not None and quantity.step is not None:
        owner = _find_type(_find_target(declared.find_parameter_type(quantity.step)) or "")
    found = None if owner is None else owner.find_parameter_type(quantity.attribute)
    names = lookup.build_selection(quantity.component_type, quantity.filters).names
    if found is None or found.kind is not AttributeKind.VARIABLE or quantity.step is not None:
        return MatchCount(0, len(names))
    if found.is_output_field:
        return MatchCount(len(names), 0)
    switch = f"{quantity.attribute}_extendable"
    variables = sum(
        1
        for name in names
        if (component := lookup.find_component(quantity.component_type, name)) is not None
        and lookup.read(component, switch) is True
    )
    return MatchCount(variables, len(names) - variables)
