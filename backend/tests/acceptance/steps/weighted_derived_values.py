from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'\w+ "[^"]+"'


@then(
    parsers.re(
        rf"the capacity factor of (?P<component>{_COMPONENT}) is PyPSA\'s for the "
        r'"(?P<template>[^"]+)" network'
    )
)
def _confirm_capacity_factor_matches_reference(dsl: Dsl, component: str, template: str) -> None:
    dsl.run.confirm_derived_value_matches_reference("capacity_factor", component, template)


@then(
    parsers.re(
        rf'the derived value "(?P<expression>[^"]+)" of (?P<component>{_COMPONENT}) is the '
        rf"total (?P<measure>\w+) of (?P<measured>{_COMPONENT})"
    )
)
def _confirm_derived_value_is_measure_total(
    dsl: Dsl, expression: str, component: str, measure: str, measured: str
) -> None:
    dsl.run.confirm_derived_value_is_measure_total(expression, component, measure, measured)
