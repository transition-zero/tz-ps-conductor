from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl
from tests.acceptance.steps.series_reads import VERSION


@when(
    parsers.re(
        r"the modeller reads the output (?P<attribute>\w+) series of (?P<component_type>\w+) "
        rf'"(?P<name>[^"]+)"(?: at {VERSION})?'
    )
)
def _read_one_output(
    dsl: Dsl, attribute: str, component_type: str, name: str, version: str | None
) -> None:
    dsl.series.read_one(component_type, name, attribute, version, of_outputs=True)


@when(
    parsers.re(
        r"the modeller reads the network's output series(?: of (?P<narrowing>.+?))?"
        rf"(?: at {VERSION})?"
    )
)
def _read_outputs(dsl: Dsl, narrowing: str | None, version: str | None) -> None:
    dsl.series.read(narrowing, version, of_outputs=True)


@then("the series read is refused because the version holds no results")
def _confirm_refused_as_unsolved(dsl: Dsl) -> None:
    dsl.series.confirm_refused("results")
