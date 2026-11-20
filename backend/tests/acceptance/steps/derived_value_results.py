from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_NAME = r'"(?P<name>[^"]+)"'
_NUMBER = r"-?[\d.]+"


@when("the modeller works out the run's derived values")
def _calculate_derived_values(dsl: Dsl) -> None:
    dsl.run.calculate_derived_values()


@when("the modeller drafts derived values against the run")
def _draft_derived_values(dsl: Dsl, datatable: list[list[str]]) -> None:
    dsl.run.draft_derived_values(datatable)


@when("the modeller works out the derived values of the network's results")
def _calculate_results_derived_values(dsl: Dsl) -> None:
    dsl.run.calculate_results_derived_values()


@then(parsers.re(rf"{_NAME} works out to (?P<value>{_NUMBER})"))
def _confirm_calculated_number(dsl: Dsl, name: str, value: str) -> None:
    dsl.run.confirm_calculated_number(name, float(value))


@then(parsers.re(rf"{_NAME} works out to (?P<values>{_NUMBER}(?: then {_NUMBER})+) over time"))
def _confirm_calculated_over_time(dsl: Dsl, name: str, values: str) -> None:
    dsl.run.confirm_calculated_over_time(name, [float(value) for value in values.split(" then ")])


@then(
    parsers.re(
        rf'{_NAME} works out to "(?P<listed>[^"]+)" '
        r"(?P<dimensions>over components(?: and time)?)"
    )
)
def _confirm_calculated_rows(dsl: Dsl, name: str, listed: str, dimensions: str) -> None:
    dsl.run.confirm_calculated_rows(name, listed, dimensions)


@then(parsers.re(rf"{_NAME} works out to a gap"))
def _confirm_calculated_gap(dsl: Dsl, name: str) -> None:
    dsl.run.confirm_calculated_gap(name)


@then(parsers.re(rf"{_NAME} works out to a total that is not a number"))
def _confirm_calculated_not_a_number(dsl: Dsl, name: str) -> None:
    dsl.run.confirm_calculated_not_a_number(name)


@then(parsers.re(rf'{_NAME} works out in "(?P<unit>[^"]*)"'))
def _confirm_calculated_unit(dsl: Dsl, name: str, unit: str) -> None:
    dsl.run.confirm_calculated_unit(name, unit)


@then(
    parsers.re(
        rf"{_NAME} cannot be worked out at characters (?P<position>\d+) to (?P<end>\d+): "
        r"(?P<message>.+)"
    ),
    converters={"position": int, "end": int},
)
def _confirm_calculated_problem(dsl: Dsl, name: str, position: int, end: int, message: str) -> None:
    dsl.run.confirm_calculated_problem(name, position, end, message)


@then(parsers.re(r'the derived values worked out are "(?P<names>[^"]+)"'))
def _confirm_calculated_names(dsl: Dsl, names: str) -> None:
    dsl.run.confirm_calculated_names(names)


@then("the derived values worked out cover each snapshot of the network")
def _confirm_calculated_over_each_snapshot(dsl: Dsl) -> None:
    dsl.run.confirm_calculated_over_each_snapshot()


@then("the derived values worked out are of the network's current version")
def _confirm_calculated_at_current_version(dsl: Dsl) -> None:
    dsl.run.confirm_calculated_at_current_version()


@then("the derived values cannot be worked out because the network holds no results")
def _confirm_calculation_refused_as_unsolved(dsl: Dsl) -> None:
    dsl.run.confirm_calculation_refused_as_unsolved()
