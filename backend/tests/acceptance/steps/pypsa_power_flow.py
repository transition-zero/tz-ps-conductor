from pytest_bdd import given, parsers, then

from tests.acceptance.dsl.root import Dsl


@given("a project with a PyPSA grid whose line carries its load at every snapshot")
def _has_grid(dsl: Dsl) -> None:
    dsl.project.has_grid(())


@given("a project with a PyPSA grid whose line carries its load at no snapshot")
def _has_grid_carrying_nowhere(dsl: Dsl) -> None:
    dsl.project.has_grid_carrying_nowhere()


@given(
    parsers.re(
        r"a project with a PyPSA grid whose line cannot carry its load at snapshot "
        r'"(?P<snapshot>[^"]+)"'
    )
)
def _has_grid_not_carrying_at(dsl: Dsl, snapshot: str) -> None:
    dsl.project.has_grid((snapshot,))


@then("the run warns of nothing")
def _confirm_no_warnings(dsl: Dsl) -> None:
    dsl.run.confirm_no_warnings()


@then(
    parsers.re(
        r"the run warns only that (?P<warning>the power flow did not converge): (?P<detail>.+)"
    )
)
def _confirm_only_warning(dsl: Dsl, warning: str, detail: str) -> None:
    dsl.run.confirm_only_warning(warning, detail)


@then(parsers.re(r"the run fails as (?P<reason>a solver error|invalid): (?P<detail>.+)"))
def _confirm_failed_with(dsl: Dsl, reason: str, detail: str) -> None:
    dsl.run.confirm_failed(reason, detail)
