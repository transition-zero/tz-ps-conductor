from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl


@then(parsers.re(r'network "(?P<network>[^"]+)" counts (?P<counts>.+)'))
def _confirm_counts(dsl: Dsl, network: str, counts: str) -> None:
    dsl.network.confirm_counts(network, counts)
