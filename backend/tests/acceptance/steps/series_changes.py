from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>tech node|\w+) "(?P<name>[^"]+)"'
_ONE_SERIES = rf"the (?P<attribute>\w+) of {_COMPONENT}"
_VALUES = r"(?P<values>-?[\w.]+(?:, -?[\w.]+)*)"


def _parse_values(text: str) -> list[float]:
    return [float(value) for value in text.split(", ")]


@given(parsers.re(r"the modeller has changed the series, setting (?P<series>.+)"))
@when(parsers.re(r"the modeller changes the series, setting (?P<series>.+)"))
def _sets(dsl: Dsl, series: str) -> None:
    dsl.series.sets(series)


@when(
    parsers.re(
        rf"the modeller changes the series, clearing {_ONE_SERIES}"
        r"(?: with (?P<how>no values|an empty list))?"
    )
)
def _clears(dsl: Dsl, attribute: str, component_type: str, name: str, how: str | None) -> None:
    dsl.series.clears(component_type, name, attribute, as_empty=how == "an empty list")


@given(parsers.re(rf"the network's {_COMPONENT} has an? (?P<attribute>\w+) of (?P<value>-?[\d.]+)"))
def _has_value(dsl: Dsl, component_type: str, name: str, attribute: str, value: str) -> None:
    dsl.component.has_value(component_type, name, attribute, value)


@then("the change makes a new version of the network")
def _confirm_new_version(dsl: Dsl) -> None:
    dsl.series.confirm_new_version()


@then("the change makes no new version of the network")
def _confirm_no_new_version(dsl: Dsl) -> None:
    dsl.series.confirm_no_new_version()


@then(
    parsers.re(r"the change names as changed (?P<changed>.+), and as unchanged (?P<unchanged>.+)")
)
def _confirm_changed(dsl: Dsl, changed: str, unchanged: str) -> None:
    dsl.series.confirm_changed(changed, unchanged)


@then(parsers.re(rf"the change is refused for {_ONE_SERIES}, because (?P<reason>.+)"))
def _confirm_change_refused(
    dsl: Dsl, attribute: str, component_type: str, name: str, reason: str
) -> None:
    dsl.series.confirm_change_refused(component_type, name, attribute, reason)


@then(parsers.re(rf"the (?P<attribute>\w+) series of {_COMPONENT} is {_VALUES}"))
def _confirm_values(dsl: Dsl, attribute: str, component_type: str, name: str, values: str) -> None:
    dsl.series.confirm_values(component_type, name, attribute, _parse_values(values))


@then(parsers.re(rf"{_COMPONENT} holds no (?P<attribute>\w+) series"))
def _confirm_no_series(dsl: Dsl, component_type: str, name: str, attribute: str) -> None:
    dsl.series.confirm_values(component_type, name, attribute, None)


@then("the results of the network's current version can be read")
def _confirm_current_results(dsl: Dsl) -> None:
    dsl.network.confirm_results_cover(None, "current version")


@then(parsers.re(rf'(?P<component>\w+ "[^"]+") produces {_VALUES}'))
def _confirm_produced(dsl: Dsl, component: str, values: str) -> None:
    dsl.run.confirm_output(component, "p", _parse_values(values))


@then(parsers.re(r"the objective is (?P<objective>-?[\d.]+)"))
def _confirm_objective(dsl: Dsl, objective: str) -> None:
    dsl.run.confirm_objective(float(objective))
