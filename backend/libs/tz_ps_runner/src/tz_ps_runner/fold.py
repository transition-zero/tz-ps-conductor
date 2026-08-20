"""Folding what a solve produced back onto the network it solved.

The ``Solver`` contract does not change: a solver returns the values it computed and
knows nothing about storage. This is the persistence boundary, where those values become
a network again so they can be stored as a version of it.
"""

from __future__ import annotations

from tz_ps_models import NetworkModel, NetworkStatus, Outcome, RunResult
from tz_ps_models.job import FailureReason


def apply_results(network: NetworkModel, result: RunResult) -> NetworkModel:
    """A copy of the solved network carrying what the solve produced.

    A copy, because the caller still holds the input: editing it under them would also
    clear the results, since every edit the network owns does.

    A result naming a component the network no longer holds is skipped rather than
    recreating it — the run answers for the version it read, and this is that version.
    """
    solved: NetworkModel = network.model_copy(deep=True)
    for key, parameters in result.result_parameters.items():
        component = solved.get(key)
        if component is None:
            continue
        for parameter in parameters:
            # The capability check covers inputs; an output is not declared series-capable
            # and is not a caller's to attach by hand.
            component.set_parameter(parameter, check_capability=False)
    solved.metadata = {attribute.name: attribute.value for attribute in result.attributes}
    solved.status = NetworkStatus.SUCCEEDED
    return solved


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
