from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from itertools import chain
from typing import Any

import pandas as pd
import pypsa
from tz_ps_models import (
    DUALS_NOT_REPORTED,
    OBJECTIVE,
    OBJECTIVE_CONSTANT,
    SOLVE_TIME,
    ComponentModel,
    ComponentType,
    Framework,
    NetworkModel,
    Parameter,
)
from tz_ps_models.parameter import ValueKind
from tz_ps_pypsa.stochastic_scenarios import (
    SCENARIO,
    build_scenario_member_name,
    find_stochastic_scenarios,
)
from tz_ps_solver_support import (
    SolvedFrame,
    SolvedNetwork,
    SolvedParameter,
    build_output_document,
)


@dataclass(frozen=True)
class SolveMeasurements:
    objective: float
    seconds: float
    constraints: Mapping[str, float | bool | str] = field(default_factory=dict)
    """Each single-row constraint's value, slack, dual and whether it binds, and why each
    GlobalConstraint PyPSA built no row for is not applied, under the network metadata keys
    ``tz_ps_models`` names."""
    objective_constant: float = 0.0
    has_duals: bool = True
    """False for a problem with integer variables."""


_NO_DUALS = "The problem holds integer variables, and such a problem has no duals."
_GLOBAL_CONSTRAINT_DUAL = "mu"


@dataclass(frozen=True)
class FixedInputs:
    """The inputs the fixes after a solve changed, and the record of each fix that changed
    one, under ``build_fix_applied_key``."""

    parameters: tuple[SolvedParameter, ...] = ()
    frames: tuple[SolvedFrame, ...] = ()
    records: Mapping[str, str] = field(default_factory=dict)


def build_solved_network(
    model: NetworkModel,
    solved: pypsa.Network,
    outcome: SolveMeasurements,
    fixed: FixedInputs | None = None,
) -> SolvedNetwork:
    """Read back only what the solve produced, driven by the framework's output fields, and
    the inputs ``fixed`` changed."""
    declared_types = build_component_types_by_name(model)
    fixed = fixed or FixedInputs()
    scenarios = _build_scenario_keys(model)
    return SolvedNetwork(
        document=_build_output_document(model, solved, declared_types, outcome, fixed, scenarios),
        frames=(
            *_build_solved_frames(declared_types, solved, outcome.has_duals, scenarios),
            *fixed.frames,
        ),
    )


def _build_scenario_keys(model: NetworkModel) -> Mapping[str, str]:
    """Each label's key by the name pypsa knows its scenario under, and nothing for a
    network that holds no stochastic scenarios."""
    scenarios = find_stochastic_scenarios(model)
    return {} if scenarios is None else {label.name: label.key for label in scenarios.labels}


def _build_output_document(
    model: NetworkModel,
    solved: pypsa.Network,
    declared_types: Mapping[str, ComponentType],
    outcome: SolveMeasurements,
    fixed: FixedInputs,
    scenarios: Mapping[str, str],
) -> dict[str, Any]:
    return build_output_document(
        framework_name=model.framework_name,
        metadata={
            **outcome.constraints,
            **fixed.records,
            OBJECTIVE: outcome.objective,
            OBJECTIVE_CONSTANT: outcome.objective_constant,
            SOLVE_TIME: outcome.seconds,
            **({} if outcome.has_duals else {DUALS_NOT_REPORTED: _NO_DUALS}),
        },
        timesteps=[str(snapshot) for snapshot in solved.snapshots],
        parameters=chain(
            (
                SolvedParameter(component.component_type, component.name, parameter)
                for component in model.components
                for parameter in _build_whole_horizon_outputs(
                    declared_types, solved, component, outcome.has_duals, scenarios
                )
            ),
            fixed.parameters,
        ),
    )


def build_component_types_by_name(model: NetworkModel) -> Mapping[str, ComponentType]:
    framework = Framework.get(model.framework_name)
    return {
        name: framework.get_component_type(name)
        for name in {component.component_type for component in model.components}
    }


def _build_whole_horizon_outputs(
    declared_types: Mapping[str, ComponentType],
    solved: pypsa.Network,
    component: ComponentModel,
    has_duals: bool,
    scenarios: Mapping[str, str],
) -> tuple[Parameter, ...]:
    """About 7,500 of them for a large network, so they stay values. A network with
    stochastic scenarios gets a member for each scenario and no plain value."""
    static = solved.components[component.component_type].static
    declared = declared_types[component.component_type]
    if scenarios:
        return tuple(
            Parameter(
                attribute=build_scenario_member_name(attribute, key),
                value_kind=ValueKind.CONSTANT,
                values=(value,),
            )
            for attribute in list_output_attributes(declared, static.columns)
            # pypsa assigns no dual of a GlobalConstraint to a network with scenarios, so
            # its ``mu`` holds the default and not a result.
            if attribute != _GLOBAL_CONSTRAINT_DUAL and (has_duals or not _is_dual(attribute))
            for scenario, key in scenarios.items()
            if (scenario, component.name) in static.index
            and (value := _as_number(static.at[(scenario, component.name), attribute])) is not None
        )
    if component.name not in static.index:
        return ()
    return tuple(
        Parameter(attribute=attribute, value_kind=ValueKind.CONSTANT, values=(value,))
        for attribute in list_output_attributes(declared, static.columns)
        if (has_duals or not _is_dual(attribute))
        and (value := _as_number(static.at[component.name, attribute])) is not None
    )


def list_output_attributes(component_type: ComponentType, attributes: Iterable[Any]) -> list[str]:
    """The framework decides what an output is; a solver reporting an extra column is
    not enough to make one."""
    return [
        str(attribute)
        for attribute in attributes
        if component_type.is_output_attribute(str(attribute))
    ]


def _build_solved_frames(
    declared_types: Mapping[str, ComponentType],
    solved: pypsa.Network,
    has_duals: bool,
    scenarios: Mapping[str, str],
) -> Iterator[SolvedFrame]:
    for name in sorted(declared_types):
        dynamic = solved.components[name].dynamic
        for attribute in list_output_attributes(declared_types[name], dynamic):
            frame = dynamic[attribute]
            if frame.empty or not (has_duals or not _is_dual(attribute)):
                continue
            if not scenarios:
                yield SolvedFrame(name, attribute, frame)
                continue
            for scenario, key in scenarios.items():
                yield SolvedFrame(
                    name,
                    build_scenario_member_name(attribute, key),
                    _calculate_bus_injections(solved, scenario)
                    if (name, attribute) == _BUS_INJECTION
                    else frame.xs(scenario, axis=1, level=SCENARIO),
                )


_BUS_INJECTION = ("Bus", "p")
_INJECTING_AT_ONE_BUS = ("Generator", "Store", "Load", "StorageUnit")
_SIGN = "sign"


def _calculate_bus_injections(solved: pypsa.Network, scenario: str) -> pd.DataFrame:
    """What the components at each bus inject in ``scenario``, as pypsa's ``post_processing``
    works it out for a network with no scenarios. For a network with scenarios pypsa 1.4.0
    sums by scenario and not by bus, and its ``Bus.p`` is zero for every bus."""
    injecting = [(name, "p", "bus") for name in _INJECTING_AT_ONE_BUS]
    for name in sorted(solved.controllable_branch_components):
        injecting.extend((name, f"p{port}", f"bus{port}") for port in solved.components[name].ports)
    buses = solved.components["Bus"].static.xs(scenario, level=SCENARIO).index
    held: list[pd.DataFrame] = []
    for name, attribute, bus in injecting:
        dispatch = solved.components[name].dynamic[attribute]
        if dispatch.empty:
            continue
        static = solved.components[name].static.xs(scenario, level=SCENARIO)
        # A branch has no sign, and what it reports at a port is what it takes from the bus.
        sign = static.get(_SIGN, -1)
        held.append(
            dispatch.xs(scenario, axis=1, level=SCENARIO).mul(sign).rename(columns=static[bus])
        )
    if not held:
        return pd.DataFrame(0.0, index=solved.snapshots, columns=buses)
    summed = pd.concat(held, axis=1).T.groupby(level=0).sum().T
    return summed.reindex(columns=buses, fill_value=0.0)


def _is_dual(attribute: str) -> bool:
    """PyPSA's ``assign_duals`` puts the dual of a nodal balance under ``marginal_price``,
    a GlobalConstraint's under ``mu``, and every other under ``mu_`` and the row's name."""
    return attribute in ("marginal_price", "mu") or attribute.startswith("mu_")


def _as_number(value: Any) -> float | None:
    """None where the solved value is not a number at all: pypsa's static frame marks
    ``control`` an output and holds the word ``Slack`` in it, and a result parameter
    carries numbers."""
    scalar = value.item() if hasattr(value, "item") else value
    if isinstance(scalar, bool) or not isinstance(scalar, (int, float)):
        return None
    return float(scalar)
