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
    list_capacity_holders,
)
from tz_ps_calliope.component_types import GLOBAL, NODE, TECH
from tz_ps_calliope.maths import build_math_export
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

_PER_UNIT_FAMILIES: Final = {"flow_cap": "flow_cap_per_unit", "storage_cap": "storage_cap_per_unit"}
"""Calliope's milp maths refuses a capacity's minimum or maximum beside its capacity per
unit, whatever the tech's ``cap_method``."""

_MILP: Final = "milp"

_FLOW_CAP: Final = "flow_cap"

_AREA_USE: Final = "area_use"

_RELATIVE_TOLERANCE: Final = 1e-6
_ABSOLUTE_TOLERANCE: Final = 1e-6
"""Optima this close are one capacity: an interior-point solve without crossover leaves
equal optima, such as a line's two ends, apart by rounding, and an unused capacity slightly
off zero."""

_Labels = tuple[tuple[str, str], ...]
_Optima = dict[str, list[tuple[_Labels, float]]]
"""By capacity family, each labelled value the results hold."""


class UnfixableCapacitiesError(Exception):
    pass


@dataclass(frozen=True)
class _Cell:
    holder: CapacityHolder
    holder_index: int
    labels: _Labels
    value: float
    """The optimum, or the bound the holder already holds within rounding of it."""
    optimum: float

    @property
    def node(self) -> str:
        return dict(self.labels).get(_NODES) or str(self.holder.node)


@dataclass(frozen=True)
class _Spot:
    """Where one bound is written, and the value it takes there before the fix, its default
    included."""

    component_type: str
    component_name: str
    labels: _Labels
    existing: float | None


@dataclass(frozen=True)
class _Bound:
    component_type: str
    component_name: str
    name: str
    labels: _Labels
    value: float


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
    model: NetworkModel, optima: Iterable[SolvedParameter]
) -> list[SolvedParameter]:
    """The bounds that fix each capacity of ``model`` at the constant output ``optima``
    holds for it, its minimum and maximum one value, each written at the level the network
    holds that bound. All are worked out before any is answered, so a refusal answers none,
    and a bound that already takes its value is left out. Raises UnfixableCapacitiesError."""
    by_component: defaultdict[tuple[str, str], list[Parameter]] = defaultdict(list)
    for solved in optima:
        by_component[(solved.component_type, solved.component_name)].append(solved.parameter)
    holders = list_capacity_holders(model)
    is_milp = bool(holders) and _is_milp_active(holders[0].shared)
    held: list[tuple[CapacityHolder, _Optima]] = []
    for holder in holders:
        key = (holder.component.component_type, holder.component.name)
        found = _read_optima(model, holder, by_component[key])
        if found:
            _validate_fixable(holder, found, is_milp=is_milp)
            held.append((holder, found))
    bounds = [
        bound
        for family in CAPACITY_FAMILIES
        for bound in _iterate_family_bounds(family, _list_cells(family, held), holders)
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


def _validate_fixable(holder: CapacityHolder, optima: _Optima, *, is_milp: bool) -> None:
    """Calliope's integer units scale a capacity's bounds by the units bought, so a minimum
    equal to a maximum does not fix an integer tech's capacity; and under the milp maths a
    finite capacity per unit refuses a bound on its own capacity."""
    tech = holder.tech.name
    if optima.get("purchased_units") or any(
        holder.read_value("cap_method", labels) == "integer" for labels in holder.list_contexts()
    ):
        raise UnfixableCapacitiesError(
            f"tech {tech!r} buys its capacity in integer units, which a minimum and a maximum "
            "cannot fix"
        )
    if not is_milp:
        return
    shared = holder.shared
    at_nodes = (shared.at_nodes.get(node, ()) for node in holder.nodes)
    levels = (*holder.levels, *at_nodes, shared.at_global)
    held = {
        held.family
        for level in levels
        for held in level
        if (number := _as_number(held.value)) is not None and math.isfinite(number)
    }
    per_unit = sorted(
        per_unit
        for family, per_unit in _PER_UNIT_FAMILIES.items()
        if optima.get(family) and per_unit in held
    )
    if per_unit:
        raise UnfixableCapacitiesError(
            f"tech {tech!r} holds {per_unit[0]}, which the milp maths refuses beside a minimum "
            "or a maximum"
        )


def _is_milp_active(shared: SharedInputs) -> bool:
    held_math = next((held.value for held in shared.at_global if held.family == "math"), None)
    if held_math is None:
        return False
    try:
        exported = build_math_export(held_math, "base")
    except ValueError:
        return False
    return _MILP in exported.extra_math


def _list_cells(family: str, held: Sequence[tuple[CapacityHolder, _Optima]]) -> list[_Cell]:
    """Each optimum, raised to any bound the holder holds within rounding above it, so a
    bound at or above the optimum is kept, and no capacity falls below what was solved."""
    cells: list[_Cell] = []
    for index, (holder, optima) in enumerate(held):
        for labels, value in optima.get(family, ()):
            existing = [
                _as_number(holder.read_value(f"{family}_{bound}", dict(labels)))
                for bound in ("max", "min")
            ]
            near = [bound for bound in existing if bound is not None and _is_same(bound, value)]
            cells.append(_Cell(holder, index, labels, max([value, *near]), value))
    return cells


def _iterate_family_bounds(
    family: str, cells: Sequence[_Cell], holders: Sequence[CapacityHolder]
) -> Iterator[_Bound]:
    if not cells:
        return
    shared = cells[0].holder.shared
    minimum, maximum = (f"{family}_{bound}" for bound in _BOUNDS)
    placed = [
        (minimum, _list_bound_spots(minimum, maximum, shared, cells)),
        (maximum, _list_bound_spots(maximum, minimum, shared, cells)),
    ]
    settled = _build_settled_values(
        family,
        cells,
        [
            *(members for _, groups in placed for _, members in groups),
            *(_list_line_ends(cells) if family == _FLOW_CAP else ()),
        ],
    )
    uncovered = _list_uncovered_techs(cells, holders) if family == _AREA_USE else {}
    for name, groups in placed:
        for spot, members in groups:
            value = settled[members[0]]
            if spot.existing == value:
                continue
            if family == _AREA_USE:
                _validate_area_beneath(name, spot, uncovered)
            yield _Bound(spot.component_type, spot.component_name, name, spot.labels, value)


def _list_uncovered_techs(
    cells: Sequence[_Cell], holders: Sequence[CapacityHolder]
) -> dict[str, list[str]]:
    """By Node, each tech standing there that ``cells`` holds no optimum for."""
    covered = {
        (cell.holder.component.component_type, cell.holder.component.name, cell.node)
        for cell in cells
    }
    uncovered: defaultdict[str, list[str]] = defaultdict(list)
    for holder in holders:
        for node in holder.nodes:
            if (holder.component.component_type, holder.component.name, node) not in covered:
                uncovered[node].append(holder.tech.name)
    return uncovered


def _validate_area_beneath(name: str, spot: _Spot, uncovered: Mapping[str, list[str]]) -> None:
    """Calliope gives every tech beneath a finite area bound on a Node or the Global an area,
    and both ends of a line one bound on its Tech, so one written over a tech or an end with
    no area optimum leaves that area free."""
    if spot.component_type == TECH:
        if any(spot.component_name in techs for techs in uncovered.values()):
            raise UnfixableCapacitiesError(
                f"{name} would be written on tech {spot.component_name!r}, which gives both "
                "its ends an area, and one end has none; hold it on each end's Node first"
            )
        return
    if spot.component_type == GLOBAL:
        where, techs = (
            "the Global",
            [tech for node in sorted(uncovered) for tech in uncovered[node]],
        )
    elif spot.component_type == NODE:
        where, techs = f"the Node {spot.component_name!r}", uncovered.get(spot.component_name, [])
    else:
        return
    if techs:
        raise UnfixableCapacitiesError(
            f"{name} would be written on {where}, which gives every tech beneath it an area, "
            f"and tech {techs[0]!r} has none; hold it on each Tech first"
        )


def _build_settled_values(
    family: str, cells: Sequence[_Cell], groups: Iterable[Sequence[int]]
) -> list[float]:
    """One value for each set of cells that one bound or another joins: the largest, so the
    bound holds every one of them."""
    parent = list(range(len(cells)))

    def find_root(index: int) -> int:
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    for members in groups:
        for member in members[1:]:
            parent[find_root(member)] = find_root(members[0])
    joined: defaultdict[int, list[int]] = defaultdict(list)
    for index in range(len(cells)):
        joined[find_root(index)].append(index)
    settled = [cell.value for cell in cells]
    for members in joined.values():
        values = [cells[index].value for index in members]
        if not _is_same(min(values), max(values)):
            techs = sorted({cells[index].holder.tech.name for index in members})
            raise UnfixableCapacitiesError(
                f"the optimal {family} capacities of {', '.join(map(repr, techs))}, which one "
                "bound must hold, differ by more than rounding"
            )
        largest = max(values)
        for index in members:
            settled[index] = largest
    return settled


def _list_line_ends(cells: Sequence[_Cell]) -> list[list[int]]:
    """The two ends of each line whose optima are equal within rounding, which Calliope's
    symmetric transmission holds to one flow capacity, and no other, even where each end's
    Node bounds its own."""
    ends: defaultdict[tuple[int, _Labels], list[int]] = defaultdict(list)
    for index, cell in enumerate(cells):
        if cell.holder.node is None:
            labels = tuple(item for item in cell.labels if item[0] != _NODES)
            ends[(cell.holder_index, labels)].append(index)
    values = {key: [cells[index].optimum for index in members] for key, members in ends.items()}
    return [
        members for key, members in ends.items() if _is_same(min(values[key]), max(values[key]))
    ]


def _list_bound_spots(
    name: str, other: str, shared: SharedInputs, cells: Sequence[_Cell]
) -> list[tuple[_Spot, list[int]]]:
    """Where ``name`` is written, and the cells each spot holds; ``other`` is its partner,
    whose spelling a tech that names only ``other`` takes."""
    level = shared.find_level(name)
    if level == GLOBAL:
        return _list_global_spots(name, shared, cells)
    if level == NODE:
        return _list_node_spots(name, shared, cells)
    by_tech: defaultdict[str, list[int]] = defaultdict(list)
    for index, cell in enumerate(cells):
        by_tech[cell.holder.tech.name].append(index)
    placed: list[tuple[_Spot, list[int]]] = []
    for tech, members in sorted(by_tech.items()):
        holders = [cells[index].holder for index in members]
        named = _find_held_dimensions(holders, name)
        if named is None:
            named = _find_held_dimensions(holders, other)
        dimensions = _get_bound_dimensions(tech, name, named, cells, members)
        for (_, labels), grouped in sorted(
            _build_groups(cells, members, dimensions, by_holder=True).items()
        ):
            holder = cells[grouped[0]].holder
            existing = _as_number(holder.read_value(name, dict(labels)))
            spot = _Spot(holder.component.component_type, holder.component.name, labels, existing)
            placed.append((spot, grouped))
    return placed


def _list_global_spots(
    name: str, shared: SharedInputs, cells: Sequence[_Cell]
) -> list[tuple[_Spot, list[int]]]:
    dimensions = _find_spelt_dimensions(shared.at_global, name, "the Global") or frozenset()
    groups = _build_groups(cells, range(len(cells)), dimensions, by_holder=False)
    if not _is_within_rounding(cells, groups):
        raise UnfixableCapacitiesError(
            f"{name} is held on the Global, where one value cannot hold the optimal capacity "
            "of every tech; hold it on each Tech first"
        )
    return [
        (
            _Spot(
                GLOBAL, GLOBAL_NAME, labels, _as_number(shared.read_value(None, name, dict(labels)))
            ),
            members,
        )
        for (_, labels), members in sorted(groups.items())
    ]


def _list_node_spots(
    name: str, shared: SharedInputs, cells: Sequence[_Cell]
) -> list[tuple[_Spot, list[int]]]:
    by_node: defaultdict[str, list[int]] = defaultdict(list)
    for index, cell in enumerate(cells):
        by_node[cell.node].append(index)
    placed: list[tuple[_Spot, list[int]]] = []
    for node, members in sorted(by_node.items()):
        spelt = _find_spelt_dimensions(shared.at_nodes.get(node, ()), name, f"the Node {node!r}")
        candidates = [spelt] if spelt is not None else _list_candidates(cells, members)
        groups = next(
            (
                found
                for candidate in candidates
                if _is_within_rounding(
                    cells, found := _build_groups(cells, members, candidate, by_holder=False)
                )
            ),
            None,
        )
        if groups is None:
            where = (
                f"is held on the Node {node!r}, where one value"
                if spelt is not None
                else f"is held on Nodes, so every Node with a tech holds one value, and at "
                f"{node!r} one value"
            )
            raise UnfixableCapacitiesError(
                f"{name} {where} cannot hold the optimal capacity of every tech there; hold it "
                "on each Tech first"
            )
        for (_, labels), grouped in sorted(groups.items()):
            existing = _as_number(shared.read_value(node, name, dict(labels)))
            placed.append((_Spot(NODE, node, labels, existing), grouped))
    return placed


_GroupKey = tuple[int, _Labels]


def _build_groups(
    cells: Sequence[_Cell],
    members: Iterable[int],
    dimensions: frozenset[str] | None,
    *,
    by_holder: bool,
) -> dict[_GroupKey, list[int]]:
    """The members by the labels of ``dimensions`` they fall on, and with ``by_holder`` by
    holder too. Empty when a member names none of ``dimensions``."""
    if dimensions is None:
        return {}
    groups: defaultdict[_GroupKey, list[int]] = defaultdict(list)
    for index in members:
        held = dict(cells[index].labels)
        if not dimensions <= held.keys():
            return {}
        labels = tuple((dimension, held[dimension]) for dimension in sorted(dimensions))
        groups[(cells[index].holder_index if by_holder else 0, labels)].append(index)
    return groups


def _is_within_rounding(cells: Sequence[_Cell], groups: Mapping[_GroupKey, Sequence[int]]) -> bool:
    if not groups:
        return False
    for members in groups.values():
        values = [cells[index].value for index in members]
        if not _is_same(min(values), max(values)):
            return False
    return True


def _find_spelt_dimensions(
    inputs: Iterable[HeldInput], name: str, where: str
) -> frozenset[str] | None:
    """Calliope applies one of several spellings by the order it reads them, so a bound
    written under one could leave another in force."""
    spelt = {
        frozenset(dimension for dimension, _ in held.dimensions)
        for held in inputs
        if held.family == name
    }
    if len(spelt) > 1:
        raise UnfixableCapacitiesError(
            f"{name} is held on {where} under more than one spelling, so which one Calliope "
            "applies depends on the order it reads them; hold it under one spelling first"
        )
    return next(iter(spelt), None)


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
    cells: Sequence[_Cell],
    members: Sequence[int],
) -> frozenset[str]:
    """The dimensions the tech already names the bound by, else the fewest it may name that
    hold each holder's optima apart."""
    candidates = [named] if named is not None else _list_candidates(cells, members)
    chosen = next(
        (
            candidate
            for candidate in candidates
            if _is_within_rounding(cells, _build_groups(cells, members, candidate, by_holder=True))
        ),
        None,
    )
    if chosen is not None:
        return chosen
    if not any(
        _is_within_rounding(cells, _build_groups(cells, members, candidate, by_holder=True))
        for candidate in _list_candidates(cells, members)
    ):
        raise UnfixableCapacitiesError(
            f"tech {tech!r} has optimal capacities that differ between its two ends, which no "
            f"spelling of {name} it may hold can tell apart"
        )
    raise UnfixableCapacitiesError(
        f"tech {tech!r} names {name} by {_build_dimension_phrase(named or frozenset())}, which "
        "cannot hold its optimal capacities apart; name it by the dimensions they differ in "
        "first"
    )


def _list_candidates(cells: Sequence[_Cell], members: Iterable[int]) -> list[frozenset[str]]:
    labelled = sorted(
        {
            dimension
            for index in members
            for dimension, _ in cells[index].labels
            if dimension != _NODES
        }
    )
    return [
        frozenset(chosen)
        for size in range(len(labelled) + 1)
        for chosen in itertools.combinations(labelled, size)
    ]


def _as_number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value)


def _is_same(first: float, second: float) -> bool:
    return math.isclose(first, second, rel_tol=_RELATIVE_TOLERANCE, abs_tol=_ABSOLUTE_TOLERANCE)


def _build_dimension_phrase(dimensions: frozenset[str]) -> str:
    if not dimensions:
        return "no dimension"
    return "the dimensions " + ", ".join(sorted(dimensions))
