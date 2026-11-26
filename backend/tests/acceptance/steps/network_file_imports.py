from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_NAMED = r'network "(?P<network>[^"]+)"'


@given(parsers.re(r'the example network file "(?P<file_name>[^"]+)"'))
def _has_example_file(dsl: Dsl, file_name: str) -> None:
    dsl.import_.has_example_file(file_name)


@given(parsers.re(r"a network file (?P<description>.+)"))
def _has_file(dsl: Dsl, description: str) -> None:
    dsl.import_.has_file(description)


@when(parsers.re(rf"the modeller imports the file as {_NAMED}"))
def _imports(dsl: Dsl, network: str) -> None:
    dsl.import_.imports(network)


@when(parsers.re(rf"the modeller tries to import the file as {_NAMED}"))
def _tries_to_import(dsl: Dsl, network: str) -> None:
    dsl.import_.tries_to_import(network)


@then("the network holds what the file holds")
def _confirm_imported(dsl: Dsl) -> None:
    dsl.import_.confirm_imported()


@then(parsers.re(r"the import is refused because (?P<reason>.+)"))
def _confirm_import_refused(dsl: Dsl, reason: str) -> None:
    dsl.import_.confirm_import_refused(reason)


@then(parsers.re(rf"the project lists no {_NAMED}"))
def _confirm_not_listed(dsl: Dsl, network: str) -> None:
    dsl.network.confirm_not_listed(network)


@then(
    parsers.re(
        r'(?P<component_type>\w+) "(?P<name>[^"]+)" keeps the undeclared "(?P<column>[^"]+)" '
        r'as (?:"(?P<text>[^"]*)"|(?P<number>-?[\d.]+))'
    )
)
def _confirm_undeclared_kept(
    dsl: Dsl, component_type: str, name: str, column: str, text: str | None, number: str | None
) -> None:
    value: str | float = float(number) if number is not None else text or ""
    dsl.import_.confirm_undeclared_kept(component_type, name, column, value)


@then("the import warns of nothing")
def _confirm_no_warnings(dsl: Dsl) -> None:
    dsl.import_.confirm_warnings([])


@then(parsers.re(r'the import warns only of "(?P<text>[^"]+)" at "(?P<location>[^"]+)"'))
def _confirm_only_warning(dsl: Dsl, text: str, location: str) -> None:
    dsl.import_.confirm_warnings([(location, [text])])


@then(
    parsers.re(
        r'the import warns only that it left out the value at "(?P<location>[^"]+)", naming '
        r'"(?P<value>[^"]+)" and "(?P<reason>[^"]+)"'
    )
)
def _confirm_value_left_out(dsl: Dsl, location: str, value: str, reason: str) -> None:
    dsl.import_.confirm_warned_value_left_out(location, [value, reason])


@then(parsers.re(r'the network holds the constraints "(?P<names>[^"]+)"'))
def _confirm_constraints(dsl: Dsl, names: str) -> None:
    dsl.import_.confirm_constraints(names.split(", "))


@then("the network holds no constraints")
def _confirm_no_constraints(dsl: Dsl) -> None:
    dsl.import_.confirm_constraints([])


@then(
    parsers.re(
        r'constraint "(?P<name>[^"]+)" reads "(?P<expression>[^"]+)" described as '
        r'"(?P<description>[^"]+)"'
    )
)
def _confirm_constraint(dsl: Dsl, name: str, expression: str, description: str) -> None:
    dsl.import_.confirm_constraint(name, expression, description)
