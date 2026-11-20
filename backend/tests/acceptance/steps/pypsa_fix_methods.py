from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl


@then(parsers.re(r'(?P<component_type>\w+) "(?P<name>[^"]+)" is not extendable'))
def _confirm_not_extendable(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.component.confirm_not_extendable(component_type, name)
