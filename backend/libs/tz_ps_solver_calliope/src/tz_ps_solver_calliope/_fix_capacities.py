"""Calliope's fix of optimal capacities: each capacity a plan found becomes its own minimum
and maximum, written by a fix method of its own, or beside the results of the plan that
ticked it."""

from __future__ import annotations

import itertools
import math
from collections import defaultdict
from collections.abc import Iterable, Iterator, Mapping, Sequence
from typing import Final

from tz_ps_calliope.attribute_names import (
    AttributeNameError,
    build_attribute_name,
    parse_attribute_name,
)
from tz_ps_calliope.capacities import CAPACITY_FAMILIES, CapacityHolder, list_capacity_holders
from tz_ps_models import FailureReason, NetworkModel, Parameter, ValueKind
from tz_ps_ports import SolveError, SolveLimits, SolveRequest
from tz_ps_solver_support import (
    SolvedNetwork,
    SolvedParameter,
    build_output_document,
    read_input_document,
    write_output_handover,
)

from tz_ps_solver_calliope.parameters import validate_run_parameters

_BOUNDS: Final = ("min", "max")

_Labels = tuple[tuple[str, str], ...]
_Optima = dict[str, list[tuple[_Labels, float]]]
"""By capacity family, each labelled value the results hold."""


class UnnamedBoundError(Exception):
    """A tech names a bound by dimensions that cannot hold its optimal capacities apart."""


def solve_fix(request: SolveRequest, limits: SolveLimits | None) -> None:
    """The handover holds only the bounds the fix wrote, because the warehouse lays them
    over the parent version."""
    validate_run_parameters(request.params, request.method)
    document = read_input_document(request.input_handover)
    held = (
        SolvedParameter(component.component_type, component.name, parameter)
        for component in document.model.components
        for parameter in component.parameters
    )
    try:
        bounds = build_fixed_bounds(document.model, held)
    except UnnamedBoundError as refused:
        raise SolveError(FailureReason.INVALID, detail=str(refused)) from refused
    output = build_output_document(
        framework_name=document.model.framework_name,
        metadata={},
        timesteps=document.timesteps,
        parameters=bounds,
    )
    write_output_handover(request.output_handover, SolvedNetwork(output, ()), limits)


def build_fixed_bounds(
    model: NetworkModel, optima: Iterable[SolvedParameter], *, is_changed_only: bool = False
) -> list[SolvedParameter]:
    """The bounds that fix each capacity of ``model`` at the constant output ``optima``
    holds for it, all worked out before any is answered, so a refusal answers none. With
    ``is_changed_only``, a bound ``model`` already holds at that value is left out. Raises
    UnnamedBoundError."""
    by_component: defaultdict[tuple[str, str], list[Parameter]] = defaultdict(list)
    for solved in optima:
        by_component[(solved.component_type, solved.component_name)].append(solved.parameter)
    by_tech: defaultdict[str, list[tuple[CapacityHolder, _Optima]]] = defaultdict(list)
    for holder in list_capacity_holders(model):
        key = (holder.component.component_type, holder.component.name)
        by_tech[holder.tech.name].append((holder, _read_optima(model, holder, by_component[key])))
    bounds: list[SolvedParameter] = []
    for tech, held in sorted(by_tech.items()):
        for family in CAPACITY_FAMILIES:
            found = [(holder, values[family]) for holder, values in held if values.get(family)]
            if found:
                bounds.extend(
                    SolvedParameter(
                        holder.component.component_type,
                        holder.component.name,
                        Parameter(
                            attribute=build_attribute_name(name, dict(labels)),
                            value_kind=ValueKind.CONSTANT,
                            values=(value,),
                        ),
                    )
                    for holder, name, labels, value in _iterate_family_bounds(tech, family, found)
                    if not is_changed_only or not _is_held(holder, name, labels, value)
                )
    return bounds


def _read_optima(
    model: NetworkModel, holder: CapacityHolder, parameters: Sequence[Parameter]
) -> _Optima:
    declared = model.find_component_type(holder.component.component_type)
    optima: _Optima = defaultdict(list)
    for parameter in parameters:
        if parameter.value_kind is not ValueKind.CONSTANT or declared is None:
            continue
        if not declared.is_output_attribute(parameter.attribute):
            continue
        try:
            parsed = parse_attribute_name(parameter.attribute)
        except AttributeNameError:
            continue
        value = float(parameter.values[0])
        if parsed.family in CAPACITY_FAMILIES and not math.isnan(value):
            optima[parsed.family].append((tuple(sorted(parsed.dimensions)), value))
    return optima


def _iterate_family_bounds(
    tech: str, family: str, optima: Sequence[tuple[CapacityHolder, list[tuple[_Labels, float]]]]
) -> Iterator[tuple[CapacityHolder, str, _Labels, float]]:
    holders = [holder for holder, _ in optima]
    held = {bound: _find_held_dimensions(holders, f"{family}_{bound}") for bound in _BOUNDS}
    for bound in _BOUNDS:
        name = f"{family}_{bound}"
        named = held[bound] if held[bound] is not None else held["max" if bound == "min" else "min"]
        dimensions = _get_bound_dimensions(tech, name, named, [values for _, values in optima])
        for holder, values in optima:
            for labels, value in _build_projection(values, dimensions).items():
                yield holder, name, labels, value


def _is_held(holder: CapacityHolder, name: str, labels: _Labels, value: float) -> bool:
    found = holder.find_value(name, dict(labels))
    try:
        return found is not None and float(found) == value
    except (TypeError, ValueError):
        return False


def _find_held_dimensions(holders: Sequence[CapacityHolder], name: str) -> frozenset[str] | None:
    """The dimensions a tech names ``name`` by across its Tech and TechNodes, which the
    network's rules hold to one set."""
    for holder in holders:
        for level in holder.levels:
            for held in level:
                if held.family == name:
                    return frozenset(dimension for dimension, _ in held.dimensions)
    return None


def _get_bound_dimensions(
    tech: str,
    name: str,
    named: frozenset[str] | None,
    optima: Sequence[Sequence[tuple[_Labels, float]]],
) -> frozenset[str]:
    """The dimensions the tech already names the bound by, else the fewest that hold each
    holder's optima apart."""
    candidates = [named] if named is not None else _list_candidates(optima)
    chosen = next((candidate for candidate in candidates if _is_enough(candidate, optima)), None)
    if chosen is None:
        phrase = _build_dimension_phrase(named or frozenset())
        raise UnnamedBoundError(
            f"tech {tech!r} names {name} by {phrase}, which cannot hold its optimal "
            "capacities apart; name it by the dimensions they differ in first"
        )
    return chosen


def _list_candidates(optima: Sequence[Sequence[tuple[_Labels, float]]]) -> list[frozenset[str]]:
    labelled = sorted(
        {dimension for values in optima for labels, _ in values for dimension, _ in labels}
    )
    return [
        frozenset(chosen)
        for size in range(len(labelled) + 1)
        for chosen in itertools.combinations(labelled, size)
    ]


def _is_enough(
    dimensions: frozenset[str], optima: Sequence[Sequence[tuple[_Labels, float]]]
) -> bool:
    try:
        for values in optima:
            _build_projection(values, dimensions)
    except ValueError:
        return False
    return True


def _build_projection(
    values: Sequence[tuple[_Labels, float]], dimensions: frozenset[str]
) -> Mapping[_Labels, float]:
    """Raises ValueError when two values fall on one label of ``dimensions`` and differ, or
    a value names none of them."""
    projected: dict[_Labels, float] = {}
    for labels, value in values:
        held = dict(labels)
        if not dimensions <= held.keys():
            raise ValueError(f"{labels} names none of {sorted(dimensions)}")
        key = tuple((dimension, held[dimension]) for dimension in sorted(dimensions))
        if projected.setdefault(key, value) != value:
            raise ValueError(f"{key} holds {projected[key]} and {value}")
    return projected


def _build_dimension_phrase(dimensions: frozenset[str]) -> str:
    if not dimensions:
        return "no dimension"
    return "the dimensions " + ", ".join(sorted(dimensions))
