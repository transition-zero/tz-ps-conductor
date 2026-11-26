from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl

_CONSTRAINT = r'the constraint "(?P<name>[^"]+)"'


@then(parsers.re(rf"{_CONSTRAINT} is not binding"))
def _confirm_constraint_not_binding(dsl: Dsl, name: str) -> None:
    dsl.run.confirm_constraint_not_binding(name)


@then(parsers.re(rf"{_CONSTRAINT} has a dual"))
def _confirm_constraint_dual(dsl: Dsl, name: str) -> None:
    dsl.run.confirm_constraint_dual(name)


@then(
    parsers.re(
        rf"{_CONSTRAINT} holds a value of (?P<value>[\d.]+) with a slack of (?P<slack>[\d.]+)"
    )
)
def _confirm_constraint_value(dsl: Dsl, name: str, value: str, slack: str) -> None:
    dsl.run.confirm_constraint_value(name, float(value), float(slack))


@then(parsers.re(rf"{_CONSTRAINT} holds a slack of (?P<bound>[\d.]+) less its value"))
def _confirm_constraint_slack_below(dsl: Dsl, name: str, bound: str) -> None:
    dsl.run.confirm_constraint_slack_below(name, float(bound))


@then(
    parsers.re(
        rf"{_CONSTRAINT} holds a value of (?P<value>[\d.]+) with a slack of (?P<slack>[\d.]+) "
        r"in each of the (?P<snapshots>\d+) snapshots"
    )
)
def _confirm_constraint_value_in_each_snapshot(
    dsl: Dsl, name: str, value: str, slack: str, snapshots: str
) -> None:
    dsl.run.confirm_constraint_value_in_each_snapshot(
        name, float(value), float(slack), int(snapshots)
    )


@then(
    parsers.re(
        rf"{_CONSTRAINT} is binding in (?P<binding>\d+) of the (?P<snapshots>\d+) snapshots, "
        r"with a dual in each"
    )
)
def _confirm_constraint_binding_in(dsl: Dsl, name: str, binding: str, snapshots: str) -> None:
    dsl.run.confirm_constraint_binding_in(name, int(binding), int(snapshots))


@then(parsers.re(rf"{_CONSTRAINT} is listed with no cells, and no value, slack or dual"))
def _confirm_constraint_without_cells(dsl: Dsl, name: str) -> None:
    dsl.run.confirm_constraint_without_cells(name)
