from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl

_MEASURE_OF_COMPONENT = r'the (?P<measure>\w+) of (?P<component>\w+ "[^"]+") in each snapshot'


@then(parsers.re(rf'{_MEASURE_OF_COMPONENT} is PyPSA\'s for the "(?P<template>[^"]+)" network'))
def _confirm_measure_matches_reference(
    dsl: Dsl, measure: str, component: str, template: str
) -> None:
    dsl.run.confirm_measure_matches_reference(measure, component, template)


@then(parsers.re(rf"{_MEASURE_OF_COMPONENT} adds up to its total"))
def _confirm_measure_sums_to_total(dsl: Dsl, measure: str, component: str) -> None:
    dsl.run.confirm_measure_sums_to_total(measure, component)
