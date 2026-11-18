import re

from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl
from tests.acceptance.steps.series_reads import VERSION

_LABEL = re.compile(r'"([^"]*)"')


@when(
    parsers.re(
        r"the modeller reads the (?P<attribute>\w+) series of (?P<component_type>\w+) "
        rf'"(?P<name>[^"]+)"(?: at {VERSION})?(?: over the (?P<window>.+))?'
    )
)
def _read_one(
    dsl: Dsl,
    attribute: str,
    component_type: str,
    name: str,
    version: str | None,
    window: str | None,
) -> None:
    dsl.series.read_one(component_type, name, attribute, version, window)


@then(
    parsers.re(
        r"the series read holds (?P<values>[\w., ]+) over the snapshots "
        r'(?P<labels>"[^"]*"(?:, "[^"]*")*)'
    )
)
def _confirm_read_one(dsl: Dsl, values: str, labels: str) -> None:
    dsl.series.confirm_read_one(
        [float(value) for value in values.split(", ")], _LABEL.findall(labels)
    )
