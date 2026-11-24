import re

from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_LABELS = r'(?P<labels>"[^"]*"(?:, "[^"]*")*)'
_LABEL = re.compile(r'"([^"]*)"')


def _parse_labels(text: str | None) -> list[str]:
    return [] if text is None else _LABEL.findall(text)


@when(parsers.re(r"the modeller slices the time axis to keep every (?P<rule>.+)"))
def _slice_every(dsl: Dsl, rule: str) -> None:
    dsl.network.slice_every(rule)


@when(
    parsers.re(
        rf"the modeller slices the time axis to keep (?:the snapshots {_LABELS}|no snapshots)"
    )
)
def _slice_to(dsl: Dsl, labels: str | None) -> None:
    dsl.network.slice_to(_parse_labels(labels))


@then("the network holds every series as before, cut to the snapshots kept")
def _confirm_series_cut(dsl: Dsl) -> None:
    dsl.network.confirm_series_cut()


@then("the network's snapshots are the ones kept")
def _confirm_timesteps_kept(dsl: Dsl) -> None:
    dsl.network.confirm_timesteps_kept()


@then(parsers.re(rf"the network's results cover the snapshots {_LABELS}"))
def _confirm_results_cover(dsl: Dsl, labels: str) -> None:
    dsl.network.confirm_results_cover(_parse_labels(labels))


@then(parsers.re(rf"the results of the version the run saved cover the snapshots {_LABELS}"))
def _confirm_run_version_results_cover(dsl: Dsl, labels: str) -> None:
    dsl.network.confirm_results_cover(_parse_labels(labels), "the version the run saved")


@then(
    parsers.re(
        r'the slice is refused because (?:"(?P<label>[^"]+)" (?P<reason>is not one of the '
        r"network's snapshots|comes before a snapshot kept ahead of it|is kept twice)|it keeps "
        r"no snapshot)"
    )
)
def _confirm_slice_refused(dsl: Dsl, label: str | None, reason: str | None) -> None:
    dsl.network.confirm_slice_refused(label or "", reason or "")
