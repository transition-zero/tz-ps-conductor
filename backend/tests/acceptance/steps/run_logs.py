from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl


@then(parsers.re(r'the run\'s log holds a line from the solver containing "(?P<text>[^"]+)"'))
def _confirm_log_contains(dsl: Dsl, text: str) -> None:
    dsl.run.confirm_log_contains(text)
