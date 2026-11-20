from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl


@then(
    parsers.re(
        r"the run's log holds (?P<count>a|no|\d+) lines? from "
        r'(?P<source>the solver|PyPSA|Conductor) containing "(?P<text>[^"]+)"'
    )
)
def _confirm_log_lines(dsl: Dsl, count: str, source: str, text: str) -> None:
    dsl.run.confirm_log_lines(count, source, text)
