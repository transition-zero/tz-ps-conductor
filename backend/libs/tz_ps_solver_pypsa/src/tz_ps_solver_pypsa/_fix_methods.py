"""PyPSA's fixes of a solve's optimum: the inputs they change, written into the output
handover by a fix method of their own, or beside the results of the optimise that ticked
them."""

from __future__ import annotations

import math
from collections.abc import Callable, Collection, Iterator, Mapping
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, Final

from pandas import DataFrame
from tz_ps_models import (
    ComponentType,
    LogLine,
    LogSource,
    NetworkModel,
    Parameter,
    build_fix_applied_key,
)
from tz_ps_models.parameter import ValueKind
from tz_ps_ports import SolveLimits, SolveRequest
from tz_ps_pypsa.solve_options import FIX_OPTIMAL_CAPACITIES, FIX_OPTIMAL_DISPATCH
from tz_ps_solver_support import (
    SolvedFrame,
    SolvedNetwork,
    SolvedParameter,
    build_output_document,
    write_output_handover,
)

from tz_ps_solver_pypsa._input_handover import read_input_handover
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


_FIXES: Final[Mapping[str, tuple[Callable[[pypsa.Network], None], str]]] = {
    FIX_OPTIMAL_CAPACITIES: (_set_capacities_to_optimum, "capacities"),
    FIX_OPTIMAL_DISPATCH: (_set_dispatch_to_optimum, "dispatch"),
}
"""Each fix, in the order they apply, and the noun its record names."""


def is_fix_method(method: str) -> bool:
    return method in _FIXES


def list_ticked_fixes(params: Mapping[str, object]) -> tuple[str, ...]:
    return tuple(name for name in _FIXES if params.get(name) is True)


def solve_fix(request: SolveRequest, limits: SolveLimits | None) -> None:
    """The handover holds only the inputs the fix changed, because the warehouse lays them
    over the parent version."""
    write_fix_log(request, (request.method,))
    read = read_input_handover(request.input_handover, limits)
    fixed = update_with_fixes(read.model, read.network, (request.method,))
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
    model: NetworkModel, network: pypsa.Network, fixes: Collection[str]
) -> FixedInputs:
    """Each fix of ``fixes`` changes ``network`` in place, in PyPSA's order, and answers
    only the inputs it changed: a fix that changed none has no record."""
    declared_types = build_component_types_by_name(model)
    parameters: list[SolvedParameter] = []
    frames: list[SolvedFrame] = []
    records: dict[str, str] = {}
    for option, (fix, noun) in _FIXES.items():
        if option not in fixes:
            continue
        statics = {name: network.components[name].static.copy() for name in declared_types}
        # PyPSA's fixes assign a new frame rather than writing into the one held, so a frame
        # that is not the one held before is a frame the fix wrote.
        dynamics = {name: dict(network.components[name].dynamic) for name in declared_types}
        fix(network)
        changed = tuple(_iterate_changed_constants(model, declared_types, statics, network))
        written = tuple(_iterate_changed_frames(declared_types, dynamics, network))
        if changed or written:
            records[build_fix_applied_key(option)] = noun
        parameters.extend(changed)
        frames.extend(written)
    return FixedInputs(tuple(parameters), tuple(frames), records)


def _is_input(component_type: ComponentType, attribute: str) -> bool:
    found = component_type.find_parameter_type(attribute)
    return found is not None and not found.is_output_field


def _iterate_changed_constants(
    model: NetworkModel,
    declared_types: Mapping[str, ComponentType],
    before: Mapping[str, DataFrame],
    fixed: pypsa.Network,
) -> Iterator[SolvedParameter]:
    for component in model.components:
        held = before[component.component_type]
        after = fixed.components[component.component_type].static
        if component.name not in after.index:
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
    before: Mapping[str, Mapping[str, DataFrame]],
    fixed: pypsa.Network,
) -> Iterator[SolvedFrame]:
    for name in sorted(declared_types):
        dynamic = fixed.components[name].dynamic
        for attribute in dynamic:
            frame = dynamic[attribute]
            if (
                frame is before[name].get(attribute)
                or frame.empty
                or not _is_input(declared_types[name], str(attribute))
            ):
                continue
            yield SolvedFrame(name, str(attribute), frame)
