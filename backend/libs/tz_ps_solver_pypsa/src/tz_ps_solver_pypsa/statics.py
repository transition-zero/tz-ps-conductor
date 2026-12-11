from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from itertools import chain
from typing import Any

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

    def calculate_total_objective(self) -> float:
        return self.objective + self.objective_constant


_NO_DUALS = "The problem holds integer variables, and such a problem has no duals."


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
    return SolvedNetwork(
        document=_build_output_document(model, solved, declared_types, outcome, fixed),
        frames=(*_build_solved_frames(declared_types, solved, outcome.has_duals), *fixed.frames),
    )


def _build_output_document(
    model: NetworkModel,
    solved: pypsa.Network,
    declared_types: Mapping[str, ComponentType],
    outcome: SolveMeasurements,
    fixed: FixedInputs,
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
                    declared_types, solved, component, outcome.has_duals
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
) -> tuple[Parameter, ...]:
    """About 7,500 of them for a large network, so they stay values."""
    static = solved.components[component.component_type].static
    if component.name not in static.index:
        return ()
    declared = declared_types[component.component_type]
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
    declared_types: Mapping[str, ComponentType], solved: pypsa.Network, has_duals: bool
) -> Iterator[SolvedFrame]:
    for name in sorted(declared_types):
        dynamic = solved.components[name].dynamic
        for attribute in list_output_attributes(declared_types[name], dynamic):
            frame = dynamic[attribute]
            if not frame.empty and (has_duals or not _is_dual(attribute)):
                yield SolvedFrame(name, attribute, frame)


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
