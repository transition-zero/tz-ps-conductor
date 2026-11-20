from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl


@when("the modeller solves the network")
def _solve(dsl: Dsl) -> None:
    dsl.run.solve()


@then("the run succeeds")
def _confirm_succeeded(dsl: Dsl) -> None:
    dsl.run.confirm_succeeded()


@then(
    parsers.re(
        r'the objective is (?:PyPSA|Calliope)\'s objective for the "(?P<template>[^"]+)" network'
    )
)
def _confirm_objective_matches_reference(dsl: Dsl, template: str) -> None:
    dsl.run.confirm_objective_matches_reference(template)


@then(
    parsers.re(
        r'the price at each bus in each snapshot is PyPSA\'s for the "(?P<template>[^"]+)" '
        r"network"
    )
)
def _confirm_prices_match_reference(dsl: Dsl, template: str) -> None:
    dsl.run.confirm_prices_match_reference(template)


@then(
    parsers.re(
        r'generator "(?P<generator>[^"]+)" generates nothing in exactly (?P<count>\d+) snapshots'
    ),
    converters={"count": int},
)
def _confirm_idle_snapshots(dsl: Dsl, generator: str, count: int) -> None:
    dsl.run.confirm_idle_snapshots(generator, count)


@then(
    parsers.re(
        r'link "(?P<link>[^"]+)" delivers what it takes in each snapshot (?P<snapshots>\d+) '
        r"snapshots later"
    ),
    converters={"snapshots": int},
)
def _confirm_link_delay(dsl: Dsl, link: str, snapshots: int) -> None:
    dsl.run.confirm_link_delay(link, snapshots)


@then(
    parsers.re(
        r"the solve is refused because the (?P<weighting>\w+) weighting is 0 at the "
        r"(?P<position>\d+)(?:st|nd|rd|th) snapshot"
    ),
    converters={"position": int},
)
def _confirm_solve_refused(dsl: Dsl, weighting: str, position: int) -> None:
    dsl.run.confirm_solve_refused(weighting, position)
