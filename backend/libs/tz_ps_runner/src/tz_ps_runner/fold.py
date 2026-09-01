"""Folding what a solve produced back onto the network it solved."""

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
from tz_ps_models.values import MetadataValue


def apply_results(network: NetworkModel, result: RunResult) -> NetworkModel:
    """A copy of the solved network carrying what the solve produced.

    A copy, because the caller still holds the input: editing it under them would also
    clear the results, since every edit the network owns does.

    A result naming a component the network no longer holds is skipped rather than
    recreating it — the run answers for the version it read, and this is that version.
    """
    solved: NetworkModel = network.model_copy(deep=True)
    # A previous solve's outputs stay in the copy, and the store appends every solved
    # series rather than replacing one, so the document would carry the same parameter
    # twice.
    solved.clear_results()
    for key, parameters in result.result_parameters.items():
        component = solved.get(key)
        if component is None:
            continue
        for parameter in parameters:
            # The capability check covers inputs; an output is not declared series-capable
            # and is not a caller's to attach by hand.
            component.set_parameter(parameter, check_capability=False)
    solved.metadata = {attribute.name: attribute.value for attribute in result.attributes}
    if not solved.timesteps:
        # The solver chose the axis, because the network declared none. The version has
        # to carry it, or the series it now holds index nothing.
        solved.timesteps = result.timesteps
    solved.status = NetworkStatus.SUCCEEDED
    return solved


def without_results(network: NetworkModel) -> NetworkModel:
    """A copy of the network as the run read it, carrying nothing a solve produced.

    What a failed run authors: a copy, for the same reason ``apply_results`` takes one.
    """
    cleared: NetworkModel = network.model_copy(deep=True)
    cleared.clear_results()
    return cleared


def results_of(network: NetworkModel) -> RunResult:
    """What a version a run authored reports as that run's results.

    The inverse of ``apply_results``. What counts as an output is asked of the
    ``ComponentType``, the same question the fold and the clear ask.
    """
    return RunResult(
        framework_name=network.framework_name,
        timesteps=network.timesteps,
        attributes=tuple(
            RunAttribute(name=name, value=_as_extended_float(value))
            for name, value in network.metadata.items()
            if _is_a_number(value)
        ),
        result_parameters={
            component.component_key: outputs
            for component in network.components
            if (outputs := _outputs_of(network, component))
        },
    )


def _as_extended_float(value: MetadataValue) -> ExtendedFloat:
    """Only called for a value ``_is_a_number`` accepted, which is what narrows it."""
    return cast(ExtendedFloat, value)


def _is_a_number(value: object) -> bool:
    """A bool is not, and a string is only when it spells a value no float can hold —
    those sentinels are what an unbounded objective is reported as."""
    if isinstance(value, bool):
        return False
    if isinstance(value, str):
        return value in ("Infinity", "-Infinity", "NaN")
    return isinstance(value, (int, float))


def _outputs_of(network: NetworkModel, component: ComponentModel) -> tuple[Parameter, ...]:
    declared = network.component_type_named(component.component_type)
    if declared is None:
        return ()
    return tuple(
        parameter
        for parameter in component.parameters
        if declared.names_an_output(parameter.attribute)
    )


def status_of(outcome: Outcome) -> NetworkStatus:
    """What a version authored by this outcome reports.

    ``INVALID`` is unreachable from here on purpose: a model its framework refuses is
    refused by ``validate_values`` before a run exists, so no outcome ever carries it.
    """
    if outcome.is_success:
        return NetworkStatus.SUCCEEDED
    if outcome.failure_reason is FailureReason.INFEASIBLE:
        return NetworkStatus.INFEASIBLE
    return NetworkStatus.FAILED
