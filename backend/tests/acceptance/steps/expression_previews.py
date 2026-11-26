from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl


@when(
    parsers.re(
        r'the modeller previews "(?P<reference>.+)" as an? (?P<mode>derived value|constraint)'
        r"(?:, showing at most (?P<limit>\d+))?"
    )
)
def _preview(dsl: Dsl, reference: str, mode: str, limit: str | None) -> None:
    dsl.network.preview(reference, mode, None if limit is None else int(limit))


@then(parsers.re(r'the preview matches (?P<count>\d+) components and shows "(?P<names>[^"]+)"'))
def _confirm_preview_matched(dsl: Dsl, count: str, names: str) -> None:
    dsl.network.confirm_preview_matched(int(count), names)


@then(
    parsers.re(
        r'the preview holds "(?P<listed>[^"]+)" (?P<dimensions>over components(?: and time)?)'
    )
)
def _confirm_preview_holds(dsl: Dsl, listed: str, dimensions: str) -> None:
    dsl.network.confirm_preview_holds(listed, dimensions)


@then("the preview holds no value")
def _confirm_preview_holds_no_value(dsl: Dsl) -> None:
    dsl.network.confirm_preview_holds_no_value()


@then(parsers.re(r"the preview covers the first (?P<count>\d+) snapshots of the network"))
def _confirm_preview_snapshots(dsl: Dsl, count: str) -> None:
    dsl.network.confirm_preview_snapshots(int(count))


@then(
    parsers.re(
        r"the preview is refused at characters (?P<position>\d+) to (?P<end>\d+): (?P<message>.+)"
    )
)
def _confirm_preview_refused(dsl: Dsl, position: str, end: str, message: str) -> None:
    dsl.network.confirm_preview_refused(int(position), int(end), message)
