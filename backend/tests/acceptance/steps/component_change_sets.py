from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>tech node|\w+) "(?P<name>[^"]+)"'


def _parse_values(text: str) -> list[float]:
    return [float(value) for value in text.split(", ")]


@when(
    parsers.re(
        rf'the modeller plans to add {_COMPONENT}(?: on bus "(?P<bus>[^"]+)")?'
        r'(?: with an? (?P<attribute>\w+) of (?:"(?P<text>[^"]*)"|(?P<number>-?[\d.]+)))?'
    )
)
def _plan_add(
    dsl: Dsl,
    component_type: str,
    name: str,
    bus: str | None,
    attribute: str | None,
    text: str | None,
    number: str | None,
) -> None:
    value = text if number is None else float(number)
    attributes = {} if attribute is None else {attribute: value}
    dsl.component.plan_add(component_type, name, bus, attributes)


@when(
    parsers.re(
        rf"the modeller plans to change {_COMPONENT} to an? (?P<attribute>\w+) of (?P<value>[\d.]+)"
    )
)
def _plan_change(dsl: Dsl, component_type: str, name: str, attribute: str, value: str) -> None:
    dsl.component.plan_change(component_type, name, {attribute: float(value)})


@when(parsers.re(rf'the modeller plans to connect {_COMPONENT} to bus "(?P<bus>[^"]+)"'))
def _plan_connect(dsl: Dsl, component_type: str, name: str, bus: str) -> None:
    dsl.component.plan_change(component_type, name, {"bus": bus})


@when(parsers.re(rf'the modeller plans to rename {_COMPONENT} to "(?P<new_name>[^"]+)"'))
def _plan_rename(dsl: Dsl, component_type: str, name: str, new_name: str) -> None:
    dsl.component.plan_rename(component_type, name, new_name)


@when(parsers.re(rf"the modeller plans to remove {_COMPONENT}(?P<dependents> with what needs it)?"))
def _plan_remove(dsl: Dsl, component_type: str, name: str, dependents: str | None) -> None:
    dsl.component.plan_remove(component_type, name, with_dependents=dependents is not None)


@when(
    parsers.re(
        rf"the modeller plans to set the (?P<attribute>\w+) of {_COMPONENT} to "
        r"(?P<values>[\d., ]+)"
    )
)
def _plan_series(dsl: Dsl, attribute: str, component_type: str, name: str, values: str) -> None:
    dsl.component.plan_series(component_type, name, attribute, _parse_values(values))


@when("the modeller saves the planned edits as one change")
def _save_planned(dsl: Dsl) -> None:
    dsl.component.save_planned()


@then(parsers.re(rf"{_COMPONENT} has an? (?P<attribute>\w+) of (?P<value>-?[\d.]+)"))
def _confirm_value(dsl: Dsl, component_type: str, name: str, attribute: str, value: str) -> None:
    dsl.component.confirm_value(component_type, name, attribute, float(value))


@then(parsers.re(rf"the (?P<attribute>\w+) series of {_COMPONENT} is (?P<values>[\d., ]+)"))
def _confirm_series(dsl: Dsl, attribute: str, component_type: str, name: str, values: str) -> None:
    dsl.network.confirm_series_values(component_type, name, attribute, _parse_values(values))
