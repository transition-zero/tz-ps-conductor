from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl


@then(parsers.re(r"the (?P<framework>PyPSA|Calliope) (?P<group>measures|built-ins) are"))
def _confirm_measures(dsl: Dsl, framework: str, group: str, datatable: list[list[str]]) -> None:
    dsl.framework.confirm_measures(framework, group, datatable)
