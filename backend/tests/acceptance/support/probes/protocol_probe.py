from pytest_bdd import given, scenarios

from tests.acceptance.dsl.root import Dsl

scenarios("protocol_probe.feature")


@given("the scenario has a DSL")
def _has_dsl(dsl: Dsl) -> None:
    dsl.alias("probe")
