from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl


@when(
    parsers.re(r'the modeller sets the derived value "(?P<name>[^"]+)" to "(?P<expression>[^"]+)"')
)
def _set_derived_value(dsl: Dsl, name: str, expression: str) -> None:
    dsl.network.set_derived_value(name, expression)


@then("the network names the run as the source of its results")
def _confirm_results_name_run(dsl: Dsl) -> None:
    dsl.run.confirm_results_name_run()


@then("the network names no run as the source of its results")
def _confirm_results_name_no_run(dsl: Dsl) -> None:
    dsl.network.confirm_results_name_no_run()
