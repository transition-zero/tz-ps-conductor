from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl
from tests.acceptance.steps.series_reads import VERSION


@when(
    parsers.re(
        r"the modeller lists the network's series(?: of (?P<narrowing>.+?))?"
        rf"(?: at {VERSION})?"
    )
)
def _list_series(dsl: Dsl, narrowing: str | None, version: str | None) -> None:
    dsl.series.list_series(narrowing, version)


@when(parsers.re(r'the modeller lists the series of network "(?P<network>[^"]+)"'))
def _list_network_series(dsl: Dsl, network: str) -> None:
    dsl.series.list_series(network=network)


@then("the list gives every series set its length")
def _confirm_listed(dsl: Dsl) -> None:
    dsl.series.confirm_listed()


@then(parsers.re(r"the list names (?:only )?(?P<held>.+)"))
def _confirm_listed_only(dsl: Dsl, held: str) -> None:
    dsl.series.confirm_listed_only(held)
