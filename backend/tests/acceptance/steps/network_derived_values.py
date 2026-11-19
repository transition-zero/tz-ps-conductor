import re

from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_PROBLEM = r"at characters (?P<position>\d+) to (?P<end>\d+): (?P<message>.+)"
_FIELD = re.compile(r'(?P<field>\w+) from "(?P<before>.*?)" to "(?P<after>.*?)"(?=$| and )')


def _parse_changed_fields(text: str) -> list[tuple[str, str, str]]:
    parsed = []
    position = 0
    while True:
        match = _FIELD.match(text, position)
        if match is None:
            raise ValueError(
                f"{text[position:]!r} is not a field changed from one value to another"
            )
        parsed.append((match["field"], match["before"], match["after"]))
        if match.end() == len(text):
            return parsed
        position = match.end() + len(" and ")


@given(
    parsers.re(r'the network holds the derived value "(?P<name>[^"]+)" of "(?P<expression>[^"]+)"')
)
def _has_derived_value(dsl: Dsl, name: str, expression: str) -> None:
    dsl.network.has_derived_value(name, expression)


@given("the network holds the derived values")
def _has_derived_values(dsl: Dsl, datatable: list[list[str]]) -> None:
    dsl.network.has_derived_values(datatable)


@when(
    parsers.re(
        r'the modeller sets the derived value "(?P<name>[^"]+)" to "(?P<expression>[^"]+)", '
        r'titled "(?P<title>[^"]+)"'
    )
)
def _set_derived_value_titled(dsl: Dsl, name: str, expression: str, title: str) -> None:
    dsl.network.set_derived_value(name, expression, title)


@when("the modeller sets the derived values")
def _set_derived_values(dsl: Dsl, datatable: list[list[str]]) -> None:
    dsl.network.set_derived_values(datatable)


@when("the modeller removes every derived value")
def _remove_derived_values(dsl: Dsl) -> None:
    dsl.network.remove_derived_values()


@when("the modeller checks the derived values")
def _check_derived_values(dsl: Dsl, datatable: list[list[str]]) -> None:
    dsl.network.check_derived_values(datatable)


@then("the network holds the derived values")
def _confirm_derived_values(dsl: Dsl, datatable: list[list[str]]) -> None:
    dsl.network.confirm_derived_values(datatable)


@then("the network holds no derived values")
def _confirm_no_derived_values(dsl: Dsl) -> None:
    dsl.network.confirm_no_derived_values()


@then(parsers.re(r'the network\'s current version is titled "(?P<title>[^"]+)"'))
def _confirm_current_version_titled(dsl: Dsl, title: str) -> None:
    dsl.network.confirm_current_version_titled(title)


@then(
    parsers.re(rf'derived value "(?P<name>[^"]+)" is refused {_PROBLEM}'),
    converters={"position": int, "end": int},
)
def _confirm_derived_value_refused(
    dsl: Dsl, name: str, position: int, end: int, message: str
) -> None:
    dsl.network.confirm_derived_value_refused(name, position, end, message)


@then(parsers.re(r'the derived values are refused because two share the name "(?P<name>[^"]+)"'))
def _confirm_derived_values_refused_as_repeated(dsl: Dsl, name: str) -> None:
    dsl.network.confirm_derived_values_refused_as_repeated(name)


@then(parsers.re(r'the check finds nothing wrong with derived value "(?P<name>[^"]+)"'))
def _confirm_check_found_nothing(dsl: Dsl, name: str) -> None:
    dsl.network.confirm_check_found_nothing(name)


@then(
    parsers.re(rf'the check finds derived value "(?P<name>[^"]+)" wrong {_PROBLEM}'),
    converters={"position": int, "end": int},
)
def _confirm_check_found(dsl: Dsl, name: str, position: int, end: int, message: str) -> None:
    dsl.network.confirm_check_found(name, position, end, message)


@then(
    parsers.re(rf'the check warns of derived value "(?P<name>[^"]+)" {_PROBLEM}'),
    converters={"position": int, "end": int},
)
def _confirm_check_warned(dsl: Dsl, name: str, position: int, end: int, message: str) -> None:
    dsl.network.confirm_check_warned(name, position, end, message)


@then(
    parsers.re(
        r'the comparison shows derived value "(?P<name>[^"]+)" (?P<change>added|removed|unchanged)'
    )
)
def _confirm_derived_value_compared(dsl: Dsl, name: str, change: str) -> None:
    dsl.network.confirm_derived_value_compared(name, change)


@then(parsers.re(r'the comparison shows derived value "(?P<name>[^"]+)" changed in (?P<fields>.+)'))
def _confirm_derived_value_changed(dsl: Dsl, name: str, fields: str) -> None:
    dsl.network.confirm_derived_value_changed(name, _parse_changed_fields(fields))


@then("the network's results are those of its current version")
def _confirm_results_from_current_version(dsl: Dsl) -> None:
    dsl.network.confirm_results_from("current version")
