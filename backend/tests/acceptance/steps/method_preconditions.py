from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl


@then(parsers.re(r'method "(?P<method>[^"]+)" can run on the network'))
def _confirm_method_available(dsl: Dsl, method: str) -> None:
    dsl.run.confirm_method_available(method)


@then(
    parsers.re(
        r'method "(?P<method>[^"]+)" cannot run on the network because '
        r"(?P<reason>the version holds no results)"
    )
)
def _confirm_method_unavailable(dsl: Dsl, method: str, reason: str) -> None:
    dsl.run.confirm_method_unavailable(method, reason)
