from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_SHARE = (
    r"(?P<supply>\w+) supplies (?P<share>[\d.]+) of the (?P<demand>\w+), counted "
    r"(?:by the |with )(?P<weighting>.+)"
)


@given(parsers.re(r'the constraint "(?P<name>[^"]+)" holds (?P<expression>.+)'))
def _has_constraint(dsl: Dsl, name: str, expression: str) -> None:
    dsl.network.has_constraint(name, expression)


@when(
    parsers.re(
        r"the modeller sets the network's timestep weights to alternate (?P<first>\S+) and "
        r"(?P<second>\S+)"
    ),
    converters={"first": float, "second": float},
)
def _set_alternating_timestep_weights(dsl: Dsl, first: float, second: float) -> None:
    dsl.network.set_alternating_timestep_weights(first, second)


@then(
    parsers.re(
        r'the objective is PyPSA\'s objective for the "(?P<template>[^"]+)" network with the '
        r'"(?P<constraint>[^"]+)" constraint'
    )
)
def _confirm_constrained_objective_matches_reference(
    dsl: Dsl, template: str, constraint: str
) -> None:
    dsl.run.confirm_objective_matches_reference(template, (constraint,))


@then(parsers.re(r'the constraint "(?P<name>[^"]+)" is binding'))
def _confirm_constraint_binding(dsl: Dsl, name: str) -> None:
    dsl.run.confirm_constraint_binding(name)


@then(parsers.re(_SHARE), converters={"share": float})
def _confirm_share(dsl: Dsl, supply: str, share: float, demand: str, weighting: str) -> None:
    dsl.run.confirm_share(supply, demand, share, weighting)


@then(parsers.re(_SHARE.replace(" supplies ", " does not supply ")), converters={"share": float})
def _confirm_not_share(dsl: Dsl, supply: str, share: float, demand: str, weighting: str) -> None:
    dsl.run.confirm_not_share(supply, demand, share, weighting)
