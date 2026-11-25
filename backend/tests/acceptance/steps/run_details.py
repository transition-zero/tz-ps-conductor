from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl


@then("the run was submitted, started and finished in that order")
def _confirm_times_in_order(dsl: Dsl) -> None:
    dsl.run.confirm_times_in_order()


@then(parsers.re(r"the run reports an objective of (?P<objective>-?[\d.]+) and a solve time"))
def _confirm_measurements(dsl: Dsl, objective: str) -> None:
    dsl.run.confirm_measurements(float(objective))


@then("the run reports no objective and no solve time")
def _confirm_no_measurements(dsl: Dsl) -> None:
    dsl.run.confirm_no_measurements()


@then("the run reports no failure")
def _confirm_no_failure(dsl: Dsl) -> None:
    dsl.run.confirm_no_failure()
