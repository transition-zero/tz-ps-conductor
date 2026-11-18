from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>\w+) "(?P<name>[^"]+)"'


@given(
    parsers.re(
        r'the network holds line "(?P<name>[^"]+)" from bus "(?P<bus0>[^"]+)" to bus '
        r'"(?P<bus1>[^"]+)"'
    )
)
def _has_line(dsl: Dsl, name: str, bus0: str, bus1: str) -> None:
    dsl.component.has_line(name, [bus0, bus1])


@when(parsers.re(rf"the modeller removes {_COMPONENT} with what needs it"))
def _remove_with_dependents(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.component.remove(component_type, name, with_dependents=True)


@then(parsers.re(r"the (?:removal makes|edits make|edit makes) one new version of the network"))
def _confirm_new_version(dsl: Dsl) -> None:
    dsl.component.confirm_new_version()


@then(parsers.re(r"the (?:removal makes|edits make|edit makes) no new version of the network"))
def _confirm_no_new_version(dsl: Dsl) -> None:
    dsl.component.confirm_no_new_version()


@then(parsers.re(r"the (?:removal is|edits are|edit is) refused because (?P<reason>.+)"))
def _confirm_write_refused(dsl: Dsl, reason: str) -> None:
    dsl.component.confirm_refused(reason)


@then("the removal warns of nothing")
def _confirm_warned_of_nothing(dsl: Dsl) -> None:
    dsl.component.confirm_warned_of_nothing()


@then(
    parsers.re(
        r"the (?:removal warns|edits warn) that the (?P<attribute>\w+) of "
        rf"{_COMPONENT} names nothing"
    )
)
def _confirm_warned_names_nothing(dsl: Dsl, attribute: str, component_type: str, name: str) -> None:
    dsl.component.confirm_warned_names_nothing(attribute, component_type, name)
