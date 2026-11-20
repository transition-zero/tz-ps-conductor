from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_RUNS = r"(?P<runs>no runs|the first run|the second run|the second run and then the first run)"


@when(parsers.re(r'the modeller renames the network to "(?P<new_name>[^"]*)"'))
def _rename(dsl: Dsl, new_name: str) -> None:
    dsl.network.rename(new_name)


@when(
    parsers.re(
        r'(?P<later>a second later )?the modeller makes network "(?P<network>[^"]+)" again'
        r'(?: from the "(?P<template>[^"]+)" network)?'
    )
)
def _remake_network(dsl: Dsl, later: str | None, network: str, template: str | None) -> None:
    dsl.project.remake_network(network, template, later=later is not None)


@then(
    parsers.re(
        r'network "(?P<network>[^"]+)" keeps every version it held, with one more titled '
        r'"(?P<title>[^"]+)"'
    )
)
def _confirm_rename_kept_versions(dsl: Dsl, network: str, title: str) -> None:
    dsl.network.confirm_rename_kept_versions(network, title)


@then(parsers.re(r'the project no longer lists network "(?P<network>[^"]+)"'))
def _confirm_not_listed(dsl: Dsl, network: str) -> None:
    dsl.network.confirm_not_listed(network)


@then(parsers.re(r"the network rename is refused because (?P<reason>.+)"))
def _confirm_rename_refused(dsl: Dsl, reason: str) -> None:
    dsl.network.confirm_rename_refused(reason)


@then(parsers.re(rf'network "(?P<network>[^"]+)" lists {_RUNS}'))
def _confirm_network_runs_listed(dsl: Dsl, network: str, runs: str) -> None:
    dsl.run.confirm_runs_listed(runs, network)


@then(parsers.re(rf"the project lists {_RUNS}"))
def _confirm_project_runs_listed(dsl: Dsl, runs: str) -> None:
    dsl.run.confirm_runs_listed(runs)


@then(parsers.re(rf"the project's old name lists {_RUNS}"))
def _confirm_old_project_runs_listed(dsl: Dsl, runs: str) -> None:
    dsl.run.confirm_runs_listed(runs, old_project=True)
