from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component>\w+ "[^"]+")'


@given(parsers.re(rf"the solver reports {_COMPONENT} at (?P<dispatch>[\d.]+)"))
def _has_solver_reporting(dsl: Dsl, component: str, dispatch: str) -> None:
    dsl.run.has_solver_reporting(component, float(dispatch))


@given("the solver keeps solving until the run is cancelled")
def _has_solver_solving_until_cancelled(dsl: Dsl) -> None:
    dsl.run.has_solver_solving_until_cancelled()


@when("the modeller submits a run")
def _submit(dsl: Dsl) -> None:
    dsl.run.submit()


@when("the modeller cancels the run")
def _cancel(dsl: Dsl) -> None:
    dsl.run.cancel()


@then(parsers.re(rf"{_COMPONENT} is dispatched at (?P<dispatch>[\d.]+)"))
def _confirm_dispatch(dsl: Dsl, component: str, dispatch: str) -> None:
    dsl.run.confirm_dispatch(component, float(dispatch))


@then("the run is cancelled")
def _confirm_cancelled(dsl: Dsl) -> None:
    dsl.run.confirm_cancelled()
