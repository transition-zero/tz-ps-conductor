import re

from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_LABELS = r'(?P<labels>"[^"]*"(?:, "[^"]*")*|no snapshots)'
_LABEL = re.compile(r'"([^"]*)"')
_SERIES = r'the (?P<attribute>\w+) series of (?P<component_type>\w+) "(?P<component>[^"]+)"'


def _parse_labels(text: str) -> list[str]:
    return _LABEL.findall(text)


def _parse_values(text: str) -> list[float]:
    return [float(value) for value in text.split(", ")]


@given(parsers.re(rf"a project with a (?P<framework>\w+) network over the snapshots {_LABELS}"))
def _has_network_over(dsl: Dsl, framework: str, labels: str) -> None:
    dsl.project.has_network_over(framework, _parse_labels(labels))


@when(parsers.re(rf"the modeller replaces the snapshots with {_LABELS}"))
def _replace_timesteps(dsl: Dsl, labels: str) -> None:
    dsl.network.replace_timesteps(_parse_labels(labels))


@when(parsers.re(rf"the modeller sets {_SERIES} to (?P<values>[\w., ]+)"))
def _set_series(dsl: Dsl, attribute: str, component_type: str, component: str, values: str) -> None:
    dsl.network.set_series(component_type, component, attribute, _parse_values(values))


@when(parsers.re(rf"the modeller removes {_SERIES}"))
def _remove_series(dsl: Dsl, attribute: str, component_type: str, component: str) -> None:
    dsl.network.remove_series(component_type, component, attribute)


@then(parsers.re(rf"the network's snapshots are {_LABELS}"))
def _confirm_timesteps(dsl: Dsl, labels: str) -> None:
    dsl.network.confirm_timesteps(_parse_labels(labels))


@then("the network is not run")
def _confirm_not_run(dsl: Dsl) -> None:
    dsl.network.confirm_not_run()


@then("the network's results cannot be read")
def _confirm_results_unreadable(dsl: Dsl) -> None:
    dsl.network.confirm_results_unreadable()
