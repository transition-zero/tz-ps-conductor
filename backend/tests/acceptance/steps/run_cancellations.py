from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl


@then(parsers.re(r"the cancel is refused because (?P<reason>the run has finished)"))
def _confirm_cancel_refused(dsl: Dsl, reason: str) -> None:
    dsl.run.confirm_cancel_refused(reason)


@then("every cancel is accepted")
def _confirm_every_cancel_accepted(dsl: Dsl) -> None:
    dsl.run.confirm_every_cancel_accepted()


@then("the results of the run can be read")
def _confirm_results_readable(dsl: Dsl) -> None:
    dsl.run.confirm_results_readable()
