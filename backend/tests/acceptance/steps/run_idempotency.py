from pytest_bdd import then

from tests.acceptance.dsl.root import Dsl


@then("the second submission is the first run")
def _confirm_second_is_first(dsl: Dsl) -> None:
    dsl.run.confirm_second_is_first()


@then("the second submission is a run of its own")
def _confirm_second_is_new(dsl: Dsl) -> None:
    dsl.run.confirm_second_is_new()
