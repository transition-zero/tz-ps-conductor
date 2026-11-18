import re

from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl
from tests.acceptance.steps.series_reads import VERSION

_QUOTED = r'"[^"]*"'
_NAMES = rf"(?P<names>{_QUOTED}(?:(?:, | and ){_QUOTED})*)"
_LABELS = rf"(?P<labels>{_QUOTED}(?:, {_QUOTED})*)"
_LABEL = re.compile(r'"([^"]*)"')


@when(
    parsers.re(
        rf"the modeller downloads the (?P<attribute>\w+) series of (?P<component_type>\w+) "
        rf'{_NAMES}(?: of network "(?P<network>[^"]+)")? as a sheet(?: at {VERSION})?'
    )
)
def _download_sheet(
    dsl: Dsl,
    attribute: str,
    component_type: str,
    names: str,
    network: str | None,
    version: str | None,
) -> None:
    dsl.series.download_sheet(component_type, names, attribute, version, network)


@then(parsers.re(rf"the sheet has a column for (?P<component_type>\w+) {_NAMES}, in that order"))
def _confirm_sheet_columns(dsl: Dsl, component_type: str, names: str) -> None:
    dsl.series.confirm_sheet_columns(component_type, names)


@then(parsers.re(rf"the sheet holds each one's series as set, over the snapshots {_LABELS}"))
def _confirm_sheet(dsl: Dsl, labels: str) -> None:
    dsl.series.confirm_sheet(_LABEL.findall(labels))


@then(parsers.re(rf"the sheet has no column but the snapshots {_LABELS}"))
def _confirm_sheet_empty(dsl: Dsl, labels: str) -> None:
    dsl.series.confirm_sheet_empty(_LABEL.findall(labels))


@then(parsers.re(rf"the sheet guards {_NAMES} from running as formulas"))
def _confirm_sheet_guards(dsl: Dsl, names: str) -> None:
    dsl.series.confirm_sheet_guards(names)
