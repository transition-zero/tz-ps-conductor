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


def apply_results(network: NetworkModel, result: RunResult, outcome: Outcome) -> NetworkModel:
    """A copy of the solved network carrying what the solve produced.

    A copy, because the caller still holds the input: editing it under them would also
    clear the results, since every edit the network owns does.
    """
    solved: NetworkModel = network.model_copy(deep=True)
    # A previous solve's outputs stay in the copy, and the store appends every solved
    # series rather than replacing one, so the document would carry the same parameter
    # twice.
    solved.clear_results()
    for key, parameters in result.result_parameters.items():
        component = solved.find_component(key)
        declared = solved.find_component_type(key.component_type)
        if component is None or declared is None:
            continue
        for parameter in parameters:
            if not declared.is_output_attribute(parameter.attribute):
                # A solver reads its results off frames carrying the inputs too. Written
                # here an input would become the network's own, and clear_results only
                # drops outputs, so no later edit would ever take it back out.
                continue
            # The capability check covers inputs; an output is not declared series-capable
            # and is not a caller's to attach by hand.
            component.set_parameter(parameter, check_capability=False)
    solved.metadata = {attribute.name: attribute.value for attribute in result.attributes}
    if not solved.timesteps:
        # The solver chose the axis, because the network declared none. The version has
        # to carry it, or the series it now holds index nothing.
        solved.timesteps = result.timesteps
    solved.status = status_of(outcome)
    return solved


def results_of(network: NetworkModel) -> RunResult:
    """What a version a run authored reports as that run's results.

    The inverse of ``apply_results``.
    """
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
