from __future__ import annotations

from typing import cast

from tz_ps_models import (
    ComponentModel,
    ConstraintResult,
    NetworkModel,
    NetworkStatus,
    Outcome,
    Parameter,
    RunResult,
    build_constraint_binding_key,
    build_constraint_dual_key,
)
from tz_ps_models.job import FailureReason
from tz_ps_models.run_result import RunAttribute
from tz_ps_models.types import ExtendedFloat


def build_run_result(network: NetworkModel) -> RunResult:
    return RunResult(
        framework_name=network.framework_name,
        timesteps=network.timesteps,
        attributes=tuple(
            # _is_a_number is what narrows the value to an ExtendedFloat.
            RunAttribute(name=name, value=cast(ExtendedFloat, value))
            for name, value in network.metadata.items()
            if _is_a_number(value)
        ),
        result_parameters={
            component.component_key: outputs
            for component in network.components
            if (outputs := _list_output_parameters(network, component))
        },
        constraints=tuple(_list_constraint_results(network)),
    )


def _list_constraint_results(network: NetworkModel) -> list[ConstraintResult]:
    """A constraint the solve did not report, as one solved before constraints were
    applied, is left out."""
    results = []
    for constraint in network.constraints:
        binding = network.metadata.get(build_constraint_binding_key(constraint.name))
        if not isinstance(binding, bool):
            continue
        dual = network.metadata.get(build_constraint_dual_key(constraint.name))
        results.append(
            ConstraintResult(
                name=constraint.name,
                dual=_as_dual(dual),
                binding=binding,
            )
        )
    return results


def _as_dual(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _is_a_number(value: object) -> bool:
    """A bool is not, and a string is only when it spells a value no float can hold —
    those sentinels are what an unbounded objective is reported as."""
    if isinstance(value, bool):
        return False
    if isinstance(value, str):
        return value in ("Infinity", "-Infinity", "NaN")
    return isinstance(value, (int, float))


def _list_output_parameters(
    network: NetworkModel, component: ComponentModel
) -> tuple[Parameter, ...]:
    declared = network.find_component_type(component.component_type)
    if declared is None:
        return ()
    return tuple(
        parameter
        for parameter in component.parameters
        if declared.is_output_attribute(parameter.attribute)
    )


def as_network_status(outcome: Outcome) -> NetworkStatus:
    if outcome.is_success:
        return NetworkStatus.SUCCEEDED
    if outcome.failure_reason is FailureReason.INFEASIBLE:
        return NetworkStatus.INFEASIBLE
    if outcome.failure_reason is FailureReason.INVALID:
        return NetworkStatus.INVALID
    return NetworkStatus.FAILED
