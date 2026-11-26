from pytest_bdd import given, parsers, then

from tests.acceptance.dsl.root import Dsl

_CONSTRAINT = r'the constraint "(?P<name>[^"]+)"'


@given(
    parsers.re(
        r'the network holds global constraint "(?P<name>[^"]+)" capping the capacity of '
        r'carrier "(?P<carrier>[^"]+)" at (?P<limit>[\d.]+)'
    )
)
def _has_capacity_limit(dsl: Dsl, name: str, carrier: str, limit: str) -> None:
    dsl.component.has_capacity_limit(name, carrier, float(limit))


@then(parsers.re(r'the solve builds (?P<component>\w+ "[^"]+") at (?P<capacity>[\d.]+)'))
def _confirm_built(dsl: Dsl, component: str, capacity: str) -> None:
    dsl.run.confirm_built(component, float(capacity))


@then("the run reports the constraints")
def _confirm_constraints(dsl: Dsl, datatable: list[list[str]]) -> None:
    dsl.run.confirm_constraints(datatable)


@then("the run reports the global constraints")
def _confirm_global_constraints(dsl: Dsl, datatable: list[list[str]]) -> None:
    dsl.run.confirm_global_constraints(datatable)


@then("the run reports no constraints")
def _confirm_no_constraints(dsl: Dsl) -> None:
    dsl.run.confirm_no_constraints()


@then("the run reports no global constraints")
def _confirm_no_global_constraints(dsl: Dsl) -> None:
    dsl.run.confirm_no_global_constraints()


@then(parsers.re(rf"{_CONSTRAINT} reports by (?P<by>generator and snapshot|generator|snapshot)"))
def _confirm_constraint_cells(dsl: Dsl, name: str, by: str, datatable: list[list[str]]) -> None:
    dsl.run.confirm_constraint_cells(name, by, datatable)


@then(
    parsers.re(
        rf'{_CONSTRAINT} holds, for (?P<component>\w+ "[^"]+"), a value of (?P<value>[\d.]+) '
        r"with a slack of (?P<slack>[\d.]+)"
    )
)
def _confirm_constraint_component_value(
    dsl: Dsl, name: str, component: str, value: str, slack: str
) -> None:
    dsl.run.confirm_constraint_component_value(name, component, float(value), float(slack))


@then("the version the run saved is invalid, with no metadata")
def _confirm_saved_version_invalid(dsl: Dsl) -> None:
    dsl.run.confirm_saved_version_invalid()
