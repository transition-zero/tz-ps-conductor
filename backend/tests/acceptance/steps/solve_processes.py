from pytest_bdd import then

from tests.acceptance.dsl.root import Dsl


@then("every run the modeller submitted succeeds")
def _confirm_every_run_succeeded(dsl: Dsl) -> None:
    dsl.run.confirm_every_run_succeeded()
