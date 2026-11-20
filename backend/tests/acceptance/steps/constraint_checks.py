from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl


@given("a project with the PyPSA battery network")
def _has_battery_network(dsl: Dsl) -> None:
    dsl.project.has_battery_network()


@given(
    parsers.re(
        r'the network holds an inactive extendable generator "(?P<name>[^"]+)" with carrier '
        r'"(?P<carrier>[^"]+)" on bus "(?P<bus>[^"]+)"'
    )
)
def _has_inactive_extendable_generator(dsl: Dsl, name: str, carrier: str, bus: str) -> None:
    dsl.component.has_inactive_extendable_generator(name, carrier, bus)


@when("the modeller checks the constraints")
def _check_constraints(dsl: Dsl, datatable: list[list[str]]) -> None:
    dsl.network.check_constraints(datatable)


@when(parsers.re(r'the modeller checks the constraint "(?P<name>[^"]+)" of "(?P<expression>.+)"'))
def _check_constraint(dsl: Dsl, name: str, expression: str) -> None:
    dsl.network.check_constraint(name, expression)


@then(parsers.re(r'the check counts, for constraint "(?P<name>[^"]+)"'))
def _confirm_check_counted(dsl: Dsl, name: str, datatable: list[list[str]]) -> None:
    dsl.network.confirm_check_counted(name, datatable)


@then(
    parsers.re(
        r"the check counts (?P<variables>\d+) variables? and (?P<constants>\d+) constants? of "
        r'(?P<quantity>\S+) at character (?P<position>\d+) for constraint "(?P<name>[^"]+)"'
    ),
    converters={"variables": int, "constants": int, "position": int},
)
def _confirm_check_counted_one(
    dsl: Dsl, name: str, quantity: str, position: int, variables: int, constants: int
) -> None:
    dsl.network.confirm_check_counted_one(name, quantity, position, variables, constants)


@then(parsers.re(r'the check counts nothing for constraint "(?P<name>[^"]+)"'))
def _confirm_check_counted_nothing(dsl: Dsl, name: str) -> None:
    dsl.network.confirm_check_counted_nothing(name)
