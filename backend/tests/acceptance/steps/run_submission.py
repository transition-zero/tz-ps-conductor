from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component>\w+ "[^"]+")'


@given(parsers.re(rf"the solver reports {_COMPONENT} at (?P<dispatch>[\d.]+)"))
def _has_solver_reporting(dsl: Dsl, component: str, dispatch: str) -> None:
    dsl.run.has_solver_reporting(component, float(dispatch))


@given("the solver keeps solving until the run is cancelled")
def _has_solver_solving_until_cancelled(dsl: Dsl) -> None:
    dsl.run.has_solver_solving_until_cancelled()


@given("the modeller has solved the network")
def _has_solved(dsl: Dsl) -> None:
    dsl.run.solve()


@when(
    parsers.re(
        r"the modeller submits a run"
        r'(?: of network "(?P<network>[^"]+)")?'
        r'(?: of project "(?P<project>[^"]+)")?'
        r'(?: with method "(?P<method>[^"]+)")?'
        r'(?: (?:with|and) idempotency key "(?P<key>[^"]+)")?'
    )
)
def _submit(
    dsl: Dsl, network: str | None, project: str | None, method: str | None, key: str | None
) -> None:
    dsl.run.submit(network=network, project=project, method=method, idempotency_key=key)


@when("the modeller cancels the run")
def _cancel(dsl: Dsl) -> None:
    dsl.run.cancel()


@then(parsers.re(rf"{_COMPONENT} is dispatched at (?P<dispatch>[\d.]+)"))
def _confirm_dispatch(dsl: Dsl, component: str, dispatch: str) -> None:
    dsl.run.confirm_dispatch(component, float(dispatch))


@then("the run is cancelled")
def _confirm_cancelled(dsl: Dsl) -> None:
    dsl.run.confirm_cancelled()


@then("the run names the network at the version it held when the run was submitted")
def _confirm_names_submitted_version(dsl: Dsl) -> None:
    dsl.run.confirm_names_submitted_version()


@then(parsers.re(r'the run solves with method "(?P<method>[^"]+)"'))
def _confirm_method(dsl: Dsl, method: str) -> None:
    dsl.run.confirm_method(method)


@then(
    parsers.re(
        r"the (?:run|second submission) is refused because "
        r"(?P<reason>the framework has no such method|the project does not exist|"
        r"the network does not exist|its key was used for another run|"
        r"the version holds no results)"
    )
)
def _confirm_submission_refused(dsl: Dsl, reason: str) -> None:
    dsl.run.confirm_submission_refused(reason)


@then(
    parsers.re(
        r"the results of the run are refused because "
        r"(?P<reason>the run has not succeeded|its method changes the inputs|"
        r"the run was cancelled)"
    )
)
def _confirm_results_refused(dsl: Dsl, reason: str) -> None:
    dsl.run.confirm_results_refused(reason)


@then(parsers.re(r"the run fails because the network is (?P<reason>infeasible)"))
def _confirm_failed(dsl: Dsl, reason: str) -> None:
    dsl.run.confirm_failed(reason)
