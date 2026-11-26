from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_PROBLEM = r"at characters (?P<position>\d+) to (?P<end>\d+): (?P<message>.+)"


@given(parsers.re(r'the network holds the constraint "(?P<name>[^"]+)" of "(?P<expression>[^"]+)"'))
def _has_constraint(dsl: Dsl, name: str, expression: str) -> None:
    dsl.network.has_constraint(name, expression)


@given("the network holds the constraints")
def _has_constraints(dsl: Dsl, datatable: list[list[str]]) -> None:
    dsl.network.has_constraints(datatable)


@when("the modeller sets the constraints")
def _set_constraints(dsl: Dsl, datatable: list[list[str]]) -> None:
    dsl.network.set_constraints(datatable)


@when(
    parsers.re(
        r'the modeller sets the constraint "(?P<name>[^"]+)" to "(?P<expression>[^"]+)", '
        r'titled "(?P<title>[^"]+)"'
    )
)
def _set_constraint_titled(dsl: Dsl, name: str, expression: str, title: str) -> None:
    dsl.network.set_constraint(name, expression, title)


@when("the modeller removes every constraint")
def _remove_constraints(dsl: Dsl) -> None:
    dsl.network.remove_constraints()


@when(parsers.re(r"the modeller makes a (?P<framework>\w+) network holding the constraints"))
def _make_with_constraints(dsl: Dsl, framework: str, datatable: list[list[str]]) -> None:
    dsl.network.make_with_constraints(framework, datatable)


@then("the network holds the constraints")
def _confirm_constraints(dsl: Dsl, datatable: list[list[str]]) -> None:
    dsl.network.confirm_constraints(datatable)


@then("the network holds no custom constraints")
def _confirm_no_constraints(dsl: Dsl) -> None:
    dsl.network.confirm_no_constraints()


@then(
    parsers.re(
        r"(?P<version>the version before the network's last change|the version the run saved) "
        r"holds the constraints"
    )
)
def _confirm_version_constraints(dsl: Dsl, version: str, datatable: list[list[str]]) -> None:
    dsl.network.confirm_constraints(datatable, version)


@then("the network is not made")
def _confirm_not_made(dsl: Dsl) -> None:
    dsl.network.confirm_not_made()


@then(
    parsers.re(rf'constraint "(?P<name>[^"]+)" is refused {_PROBLEM}'),
    converters={"position": int, "end": int},
)
def _confirm_constraint_refused(dsl: Dsl, name: str, position: int, end: int, message: str) -> None:
    dsl.network.confirm_constraint_refused(name, position, end, message)


@then(parsers.re(r'the constraints are refused because two share the name "(?P<name>[^"]+)"'))
def _confirm_constraints_refused_as_repeated(dsl: Dsl, name: str) -> None:
    dsl.network.confirm_constraints_refused_as_repeated(name)


@then(
    parsers.re(
        r'the comparison shows constraint "(?P<name>[^"]+)" (?P<change>added|removed|unchanged)'
    )
)
def _confirm_constraint_compared(dsl: Dsl, name: str, change: str) -> None:
    dsl.network.confirm_constraint_compared(name, change)


@then(parsers.re(r'the comparison shows constraint "(?P<name>[^"]+)" changed in (?P<fields>.+)'))
def _confirm_constraint_changed(dsl: Dsl, name: str, fields: str) -> None:
    dsl.network.confirm_constraint_changed(name, fields)
