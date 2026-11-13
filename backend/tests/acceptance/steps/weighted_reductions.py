from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'\w+ "[^"]+"'
_DERIVED_VALUE = rf'the derived value "(?P<expression>[^"]+)" of (?P<component>{_COMPONENT})'


@then(
    parsers.re(
        rf'the derived value "(?P<expression>[^"]+)"(?: of (?P<component>{_COMPONENT}))? is '
        r"(?P<value>[\d.]+)(?: hours)?"
    ),
    converters={"value": float},
)
def _confirm_derived_value(dsl: Dsl, expression: str, component: str | None, value: float) -> None:
    dsl.run.confirm_derived_value(expression, component, value)


@then(parsers.re(rf'{_DERIVED_VALUE} is PyPSA\'s for the "(?P<template>[^"]+)" network'))
def _confirm_derived_value_matches_reference(
    dsl: Dsl, expression: str, component: str, template: str
) -> None:
    dsl.run.confirm_derived_value_matches_reference(expression, component, template)


@then(
    parsers.re(rf"{_DERIVED_VALUE} is PyPSA\'s mean (?P<measure>\w+) of (?P<measured>{_COMPONENT})")
)
def _confirm_derived_value_is_measure_mean(
    dsl: Dsl, expression: str, component: str, measure: str, measured: str
) -> None:
    dsl.run.confirm_derived_value_is_measure_mean(expression, component, measure, measured)


@then(
    parsers.re(
        rf"the total of {_DERIVED_VALUE} is the total (?P<measure>\w+) of "
        rf"(?P<measured>{_COMPONENT})"
    )
)
def _confirm_derived_value_total_is_measure_total(
    dsl: Dsl, expression: str, component: str, measure: str, measured: str
) -> None:
    dsl.run.confirm_derived_value_total_is_measure_total(expression, component, measure, measured)


@then(parsers.re(rf"{_DERIVED_VALUE} is refused, because it (?P<reason>.+)"))
def _confirm_derived_value_refused(dsl: Dsl, expression: str, component: str, reason: str) -> None:
    dsl.run.confirm_derived_value_refused(expression, component, reason)
