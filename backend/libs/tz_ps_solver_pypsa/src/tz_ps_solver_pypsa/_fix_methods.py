"""PyPSA's fixes of a solve's optimum: the inputs they change, written into the output
handover by a fix method of their own, or beside the results of the optimise that ticked
them."""

from __future__ import annotations

import math
from collections.abc import Callable, Collection, Iterator, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, Final

import numpy as np
from pandas import DataFrame, Series
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    LogLine,
    LogSource,
    NetworkModel,
    Parameter,
    build_fix_applied_key,
)
from tz_ps_models.parameter import ValueKind
from tz_ps_ports import SolveLimits, SolveRequest
from tz_ps_pypsa.solve_options import (
    FIX_OPTIMAL_CAPACITIES,
    FIX_OPTIMAL_DISPATCH,
    PYPSA_SOLVE_OPTIONS,
)
from tz_ps_solver_support import (
    SolvedFrame,
    SolvedNetwork,
    SolvedParameter,
    build_output_document,
    write_output_handover,
)

from tz_ps_solver_pypsa._input_handover import read_input_handover
from tz_ps_solver_pypsa._stochastic_scenarios import validate_no_stochastic_scenarios
from tz_ps_solver_pypsa.statics import FixedInputs, build_component_types_by_name

if TYPE_CHECKING:
    import pypsa


def _set_capacities_to_optimum(network: pypsa.Network) -> None:
    network.optimize.fix_optimal_capacities()


def _set_dispatch_to_optimum(network: pypsa.Network) -> None:
    network.optimize.fix_optimal_dispatch()
    # PyPSA sets a Process's p_set to p0, its flow at bus0, but a power flow reads p_set as
    # the activity and multiplies it by each port's rate.
    processes = network.components["Process"]
    processes.dynamic.p_set = processes.dynamic.p


@dataclass(frozen=True)
class _Fix:
    apply: Callable[[pypsa.Network], None]
    noun: str
    """What the fix's record names."""
    changes_constants: bool


_FIXES: Final[Mapping[str, _Fix]] = {
    FIX_OPTIMAL_CAPACITIES: _Fix(_set_capacities_to_optimum, "capacities", changes_constants=True),
    FIX_OPTIMAL_DISPATCH: _Fix(_set_dispatch_to_optimum, "dispatch", changes_constants=False),
}
"""In the order they apply."""


def is_fix_method(method: str) -> bool:
    return method in _FIXES


def list_ticked_fixes(params: Mapping[str, object]) -> list[str]:
    """A fix left unchosen takes its option's default, as the server's ``RunMethod`` reads
    it, so the solver applies each fix whose record the server reads."""
    return [
        name
        for name in _FIXES
        if (
            PYPSA_SOLVE_OPTIONS.get_option(name).default
            if params.get(name) is None
            else params[name]
        )
        is True
    ]


def solve_fix(request: SolveRequest, limits: SolveLimits | None) -> None:
    """The handover holds only the inputs the fix changed, because the warehouse lays them
    over the parent version."""
    write_fix_log(request, (request.method,))
    read = read_input_handover(request.input_handover, limits)
    validate_no_stochastic_scenarios(read.network)
    fixed = update_with_fixes(read.model, read.network, (request.method,), is_solved_here=False)
    solved = SolvedNetwork(
        document=build_output_document(
            framework_name=read.model.framework_name,
            metadata={},
            timesteps=[str(snapshot) for snapshot in read.network.snapshots],
            parameters=fixed.parameters,
        ),
        frames=fixed.frames,
    )
    write_output_handover(request.output_handover, solved, limits)


def write_fix_log(request: SolveRequest, fixes: Collection[str]) -> None:
    request.log.write(
        [
            LogLine(at=datetime.now(UTC), source=LogSource.CONDUCTOR, text=f"Running {name}()")
            for name in fixes
        ]
    )


def update_with_fixes(
    model: NetworkModel,
    network: pypsa.Network,
    fixes: Collection[str],
    *,
    is_solved_here: bool,
) -> FixedInputs:
    """Each fix of ``fixes`` changes ``network`` in place, in PyPSA's order, and answers
    only the inputs whose value it changed, of the assets the solve gave a result: a fix
    that changed none has no record. PyPSA's fixes also write an inactive asset's flag and
    set point, so the network in memory may differ from what is answered there.

    ``is_solved_here`` says the optimise that gave ``network`` its optima has just run.
    Otherwise a capacity is fixed only where the version holds its optimum, which a power
    flow's version does not, and PyPSA reads an optimum it lacks as 0. A dispatch fix reads
    the dispatch alone, which a power flow's version holds."""
    declared_types = build_component_types_by_name(model)
    inactive = {name: _build_inactive_names(network.components[name]) for name in declared_types}
    unsolved = {} if is_solved_here else _build_names_without_optimum(model)
    parameters: list[SolvedParameter] = []
    frames: list[SolvedFrame] = []
    records: dict[str, str] = {}
    for option, fix in _FIXES.items():
        if option not in fixes:
            continue
        held = _HeldInputs(
            statics={name: network.components[name].static.copy() for name in declared_types},
            # PyPSA's fixes assign a new frame rather than writing into the one held, so the
            # frames held before stay as they were.
            dynamics={name: dict(network.components[name].dynamic) for name in declared_types},
            skipped={
                name: inactive[name]
                | (
                    unsolved.get(name, frozenset())
                    if option == FIX_OPTIMAL_CAPACITIES
                    else frozenset()
                )
                for name in declared_types
            },
        )
        fix.apply(network)
        changed = (
            tuple(_iterate_changed_constants(model, declared_types, held, network))
            if fix.changes_constants
            else ()
        )
        written = tuple(_iterate_changed_frames(declared_types, held, network))
        if changed or written:
            records[build_fix_applied_key(option)] = fix.noun
        parameters.extend(changed)
        frames.extend(written)
    return FixedInputs(tuple(parameters), tuple(frames), records)


@dataclass(frozen=True)
class _HeldInputs:
    statics: Mapping[str, DataFrame]
    dynamics: Mapping[str, Mapping[str, DataFrame]]
    skipped: Mapping[str, frozenset[str]]
    """The components whose inputs no fix may change, by type."""


def _build_inactive_names(components: Any) -> frozenset[str]:
    """PyPSA raises for the inactive assets of a type that declares no ``active``."""
    if "active" not in components.static.columns:
        return frozenset()
    return frozenset(str(name) for name in components.inactive_assets)


def _build_names_without_optimum(model: NetworkModel) -> dict[str, frozenset[str]]:
    from pypsa.descriptors import nominal_attrs

    without: dict[str, set[str]] = {}
    for component in model.components:
        nominal = nominal_attrs.get(component.component_type)
        if nominal is not None and not _holds(component, f"{nominal}_opt"):
            without.setdefault(component.component_type, set()).add(component.name)
    return {component_type: frozenset(names) for component_type, names in without.items()}


def _holds(component: ComponentModel, attribute: str) -> bool:
    return attribute in component.metadata or component.find_parameter(attribute) is not None


def _is_input(component_type: ComponentType, attribute: str) -> bool:
    found = component_type.find_parameter_type(attribute)
    return found is not None and not found.is_output_field


def _iterate_changed_constants(
    model: NetworkModel,
    declared_types: Mapping[str, ComponentType],
    before: _HeldInputs,
    fixed: pypsa.Network,
) -> Iterator[SolvedParameter]:
    for component in model.components:
        held = before.statics[component.component_type]
        after = fixed.components[component.component_type].static
        if (
            component.name not in after.index
            or component.name in before.skipped[component.component_type]
        ):
            continue
        declared = declared_types[component.component_type]
        for attribute in after.columns:
            name = str(attribute)
            if not _is_input(declared, name):
                continue
            value = _as_number(after.at[component.name, attribute])
            if value is None or _is_same(value, _find_held(held, component.name, attribute)):
                continue
            yield SolvedParameter(
                component.component_type,
                component.name,
                Parameter(attribute=name, value_kind=ValueKind.CONSTANT, values=(value,)),
            )


def _find_held(held: DataFrame, name: str, attribute: Any) -> float | None:
    if attribute not in held.columns:
        return None
    return _as_number(held.at[name, attribute])


def _is_same(value: float, held: float | None) -> bool:
    if held is None:
        return False
    return value == held or (math.isnan(value) and math.isnan(held))


def _as_number(value: Any) -> float | None:
    """A flag is a number in a stored parameter, as an import stores it."""
    scalar = value.item() if hasattr(value, "item") else value
    if not isinstance(scalar, (bool, int, float)):
        return None
    return float(scalar)


def _iterate_changed_frames(
    declared_types: Mapping[str, ComponentType],
    before: _HeldInputs,
    fixed: pypsa.Network,
) -> Iterator[SolvedFrame]:
    """Each changed frame holds only the columns whose values changed."""
    for name in sorted(declared_types):
        dynamic = fixed.components[name].dynamic
        for attribute in dynamic:
            frame = dynamic[attribute]
            held = before.dynamics[name].get(attribute)
            if frame is held or frame.empty or not _is_input(declared_types[name], str(attribute)):
                continue
            changed = [
                column
                for column in frame.columns
                if str(column) not in before.skipped[name]
                and not _is_same_series(
                    frame[column], held, before.statics[name], column, attribute
                )
            ]
            if changed:
                kept = frame if len(changed) == len(frame.columns) else frame[changed]
                yield SolvedFrame(name, str(attribute), kept)


def _is_same_series(
    values: Series, held: DataFrame | None, static: DataFrame, name: Any, attribute: Any
) -> bool:
    """A component with no column in the held frame held its constant at every timestep,
    as PyPSA reads it."""
    after = values.to_numpy(dtype=np.float64)
    if held is not None and name in held.columns:
        before = held[name].to_numpy(dtype=np.float64)
        return bool(np.array_equal(after, before, equal_nan=True))
    constant = _find_held(static, name, attribute)
    if constant is None:
        return False
    if math.isnan(constant):
        return bool(np.isnan(after).all())
    return bool((after == constant).all())
