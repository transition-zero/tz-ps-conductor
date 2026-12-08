"""Calliope's fix of optimal capacities: each capacity a plan found becomes its own minimum
and maximum, written by a fix method of its own, or beside the results of the plan that
ticked it."""

from __future__ import annotations

import itertools
import math
from collections import defaultdict
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Final

from tz_ps_calliope.attribute_names import (
    AttributeNameError,
    build_attribute_name,
    parse_attribute_name,
)
from tz_ps_calliope.capacities import (
    CAPACITY_FAMILIES,
    CapacityHolder,
    HeldInput,
    SharedInputs,
    find_held_value,
    list_capacity_holders,
)
from tz_ps_calliope.component_types import GLOBAL, NODE
from tz_ps_calliope.rules import GLOBAL_NAME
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

_NODES: Final = "nodes"
"""A Tech input may not name it, so a bound on a transmission Tech holds its optima apart
by its other dimensions alone."""

_PER_UNIT_FAMILIES: Final = ("flow_cap_per_unit", "storage_cap_per_unit")
"""Calliope's integer units scale a capacity's bounds by the units bought, and refuse a
bound beside a capacity per unit."""

_TOLERANCE: Final = 1e-6
"""Relative. An interior point solve without crossover leaves the two ends of one line, and
other optima that are equal, apart by rounding."""

_Labels = tuple[tuple[str, str], ...]
_Optima = dict[str, list[tuple[_Labels, float]]]
"""By capacity family, each labelled value the results hold."""


class UnfixableCapacitiesError(Exception):
    """The optimal capacities cannot be held as minimum and maximum bounds the network
    accepts."""


@dataclass(frozen=True)
class _Bound:
    component_type: str
    component_name: str
    name: str
    labels: _Labels
    value: float
    held: object

    @property
    def is_held(self) -> bool:
        return isinstance(self.held, int | float) and _is_same(float(self.held), self.value)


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
    except UnfixableCapacitiesError as refused:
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
    holds for it, each written at the level the network holds that bound, all worked out
    before any is answered, so a refusal answers none. With ``is_changed_only``, a bound
    ``model`` already holds at that value is left out. Raises UnfixableCapacitiesError."""
    by_component: defaultdict[tuple[str, str], list[Parameter]] = defaultdict(list)
    for solved in optima:
        by_component[(solved.component_type, solved.component_name)].append(solved.parameter)
    held: list[tuple[CapacityHolder, _Optima]] = []
    for holder in list_capacity_holders(model):
        key = (holder.component.component_type, holder.component.name)
        found = _read_optima(model, holder, by_component[key])
        if found:
            _validate_continuous(holder, found)
            held.append((holder, found))
    bounds = [
        bound
        for family in CAPACITY_FAMILIES
        for bound in _iterate_family_bounds(
            family, [(holder, found[family]) for holder, found in held if found.get(family)]
        )
    ]
    return [
        SolvedParameter(
            bound.component_type,
            bound.component_name,
            Parameter(
                attribute=build_attribute_name(bound.name, dict(bound.labels)),
                value_kind=ValueKind.CONSTANT,
                values=(bound.value,),
            ),
        )
        for bound in bounds
        if not is_changed_only or not bound.is_held
    ]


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


def _validate_continuous(holder: CapacityHolder, optima: _Optima) -> None:
    shared = holder.shared
    at_nodes = (shared.at_nodes.get(node, ()) for node in holder.nodes)
    levels = (*holder.levels, *at_nodes, shared.at_global)
    if optima.get("purchased_units") or any(
        held.family in _PER_UNIT_FAMILIES for level in levels for held in level
    ):
        raise UnfixableCapacitiesError(
            f"tech {holder.tech.name!r} buys its capacity in integer units, which a minimum "
            "and a maximum cannot fix"
        )


def _iterate_family_bounds(
    family: str, optima: Sequence[tuple[CapacityHolder, list[tuple[_Labels, float]]]]
) -> Iterator[_Bound]:
    if not optima:
        return
    shared = optima[0][0].shared
    by_tech: defaultdict[str, list[tuple[CapacityHolder, list[tuple[_Labels, float]]]]] = (
        defaultdict(list)
    )
    for holder, values in optima:
        by_tech[holder.tech.name].append((holder, values))
    for bound in _BOUNDS:
        name = f"{family}_{bound}"
        level = shared.find_level(name)
        if level == GLOBAL:
            yield from _iterate_global_bounds(name, shared, optima)
        elif level == NODE:
            yield from _iterate_node_bounds(name, shared, optima)
        else:
            for tech, held in sorted(by_tech.items()):
                yield from _iterate_tech_bounds(tech, family, bound, held)


def _iterate_global_bounds(
    name: str,
    shared: SharedInputs,
    optima: Sequence[tuple[CapacityHolder, list[tuple[_Labels, float]]]],
) -> Iterator[_Bound]:
    dimensions = _find_spelt_dimensions(shared.at_global, name) or frozenset()
    every = [value for _, values in optima for value in values]
    try:
        projected = _build_projection(every, dimensions)
    except ValueError:
        raise UnfixableCapacitiesError(
            f"{name} is held on the Global, where one value cannot hold the optimal capacity "
            "of every tech; hold it on each Tech first"
        ) from None
    for labels, value in projected.items():
        held = find_held_value((shared.at_global,), name, dict(labels))
        yield _Bound(GLOBAL, GLOBAL_NAME, name, labels, value, held)


def _iterate_node_bounds(
    name: str,
    shared: SharedInputs,
    optima: Sequence[tuple[CapacityHolder, list[tuple[_Labels, float]]]],
) -> Iterator[_Bound]:
    by_node: defaultdict[str, list[tuple[_Labels, float]]] = defaultdict(list)
    for holder, values in optima:
        for labels, value in values:
            held = dict(labels)
            node = held.pop(_NODES, holder.node)
            by_node[str(node)].append((tuple(sorted(held.items())), value))
    for node, values in sorted(by_node.items()):
        spelt = _find_spelt_dimensions(shared.at_nodes.get(node, ()), name)
        candidates = [spelt] if spelt is not None else _list_candidates([values])
        dimensions = next(
            (candidate for candidate in candidates if _is_enough(candidate, [values])), None
        )
        if dimensions is None:
            raise UnfixableCapacitiesError(
                f"{name} is held on the Node {node!r}, where one value cannot hold the optimal "
                "capacity of every tech there; hold it on each Tech first"
            )
        for labels, value in _build_projection(values, dimensions).items():
            held = find_held_value((shared.at_nodes.get(node, ()),), name, dict(labels))
            yield _Bound(NODE, node, name, labels, value, held)


def _find_spelt_dimensions(inputs: Iterable[HeldInput], name: str) -> frozenset[str] | None:
    return next(
        (
            frozenset(dimension for dimension, _ in held.dimensions)
            for held in inputs
            if held.family == name
        ),
        None,
    )


def _iterate_tech_bounds(
    tech: str,
    family: str,
    bound: str,
    optima: Sequence[tuple[CapacityHolder, list[tuple[_Labels, float]]]],
) -> Iterator[_Bound]:
    holders = [holder for holder, _ in optima]
    name = f"{family}_{bound}"
    other = f"{family}_{'max' if bound == 'min' else 'min'}"
    named = _find_held_dimensions(holders, name)
    if named is None:
        named = _find_held_dimensions(holders, other)
    dimensions = _get_bound_dimensions(tech, name, named, [values for _, values in optima])
    for holder, values in optima:
        for labels, value in _build_projection(values, dimensions).items():
            yield _Bound(
                holder.component.component_type,
                holder.component.name,
                name,
                labels,
                value,
                holder.find_value(name, dict(labels)),
            )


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
    """The dimensions the tech already names the bound by, else the fewest it may name that
    hold each holder's optima apart."""
    candidates = [named] if named is not None else _list_candidates(optima)
    chosen = next((candidate for candidate in candidates if _is_enough(candidate, optima)), None)
    if chosen is not None:
        return chosen
    if not any(_is_enough(candidate, optima) for candidate in _list_candidates(optima)):
        raise UnfixableCapacitiesError(
            f"tech {tech!r} has optimal capacities that differ between its two ends, which no "
            f"spelling of {name} it may hold can tell apart"
        )
    raise UnfixableCapacitiesError(
        f"tech {tech!r} names {name} by {_build_dimension_phrase(named or frozenset())}, which "
        "cannot hold its optimal capacities apart; name it by the dimensions they differ in "
        "first"
    )


def _list_candidates(optima: Sequence[Sequence[tuple[_Labels, float]]]) -> list[frozenset[str]]:
    labelled = sorted(
        {
            dimension
            for values in optima
            for labels, _ in values
            for dimension, _ in labels
            if dimension != _NODES
        }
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
    """The largest of the values that fall on each label of ``dimensions``, so the bound
    holds every one. Raises ValueError when two of them differ by more than rounding, or a
    value names none of ``dimensions``."""
    projected: dict[_Labels, float] = {}
    for labels, value in values:
        held = dict(labels)
        if not dimensions <= held.keys():
            raise ValueError(f"{labels} names none of {sorted(dimensions)}")
        key = tuple((dimension, held[dimension]) for dimension in sorted(dimensions))
        first = projected.setdefault(key, value)
        if not _is_same(first, value):
            raise ValueError(f"{key} holds {first} and {value}")
        projected[key] = max(first, value)
    return projected


def _is_same(first: float, second: float) -> bool:
    return math.isclose(first, second, rel_tol=_TOLERANCE)


def _build_dimension_phrase(dimensions: frozenset[str]) -> str:
    if not dimensions:
        return "no dimension"
    return "the dimensions " + ", ".join(sorted(dimensions))
