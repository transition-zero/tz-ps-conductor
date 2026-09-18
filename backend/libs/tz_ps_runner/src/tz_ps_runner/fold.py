from __future__ import annotations

from typing import cast

from tz_ps_models import (
    ComponentModel,
    NetworkModel,
    NetworkStatus,
    Outcome,
    Parameter,
    RunResult,
)
from tz_ps_models.job import FailureReason
from tz_ps_models.run_result import RunAttribute
from tz_ps_models.types import ExtendedFloat


def results_of(network: NetworkModel) -> RunResult:
    """What a version a run authored reports as that run's results."""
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
            if (outputs := _outputs_of(network, component))
        },
    )


def _is_a_number(value: object) -> bool:
    """A bool is not, and a string is only when it spells a value no float can hold —
    those sentinels are what an unbounded objective is reported as."""
    if isinstance(value, bool):
        return False
    if isinstance(value, str):
        return value in ("Infinity", "-Infinity", "NaN")
    return isinstance(value, (int, float))


def _outputs_of(network: NetworkModel, component: ComponentModel) -> tuple[Parameter, ...]:
    declared = network.find_component_type(component.component_type)
    if declared is None:
        return ()
    return tuple(
        parameter
        for parameter in component.parameters
        if declared.is_output_attribute(parameter.attribute)
    )


def status_of(outcome: Outcome) -> NetworkStatus:
    if outcome.is_success:
        return NetworkStatus.SUCCEEDED
    if outcome.failure_reason is FailureReason.INFEASIBLE:
        return NetworkStatus.INFEASIBLE
    return NetworkStatus.FAILED
