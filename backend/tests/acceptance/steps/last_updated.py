import re

from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_LISTED_NETWORK = re.compile(r'network "(?P<network>[^"]+)"(?: of project "(?P<project>[^"]+)")?')
_LISTED_PROJECT = re.compile(r'the project|project "(?P<project>[^"]+)"')
_ORDER = r"(?P<order>by name|with the last updated (?:first|last))"


@when("a second later the modeller solves the network")
def _solve_later(dsl: Dsl) -> None:
    dsl.run.solve(later=True)


@when("the run starts solving")
def _wait_until_solving(dsl: Dsl) -> None:
    dsl.run.wait_until_solving()


@when("the modeller cancels the first run")
def _cancel_first(dsl: Dsl) -> None:
    dsl.run.cancel_first()


@when("the modeller deletes the network")
def _delete(dsl: Dsl) -> None:
    dsl.network.delete()


@then(parsers.re(rf"the networks listed {_ORDER} are (?P<networks>.+)"))
def _confirm_networks_listed(dsl: Dsl, order: str, networks: str) -> None:
    dsl.network.confirm_listed_order(
        order,
        [(match["project"], match["network"]) for match in _LISTED_NETWORK.finditer(networks)],
    )


@then(parsers.re(rf"the projects listed {_ORDER} are (?P<projects>.+)"))
def _confirm_projects_listed(dsl: Dsl, order: str, projects: str) -> None:
    dsl.project.confirm_listed_order(
        order, [match["project"] for match in _LISTED_PROJECT.finditer(projects)]
    )


@then('network "baseline" is listed as last updated when the run saved its version')
def _confirm_listed_as_updated_by_run(dsl: Dsl) -> None:
    dsl.run.confirm_listed_as_updated_by_run()


@then(parsers.re(r'network "(?P<network>[^"]+)" is listed counting (?P<count>\d+) snapshots'))
def _confirm_listed_snapshots(dsl: Dsl, network: str, count: str) -> None:
    dsl.network.confirm_listed_snapshots(network, int(count))


@then(parsers.re(r'network "(?P<network>[^"]+)" is listed as (?P<status>not run|succeeded)'))
def _confirm_listed_status(dsl: Dsl, network: str, status: str) -> None:
    dsl.network.confirm_listed_status(network, status)


@then(
    parsers.re(
        r'network "(?P<network>[^"]+)" is listed with '
        r"(?:no unfinished run|an unfinished run that is (?P<status>\w+))"
    )
)
def _confirm_listed_unfinished_run(dsl: Dsl, network: str, status: str | None) -> None:
    dsl.network.confirm_listed_unfinished_run(network, status)


@then("the version read was last updated when it was saved")
def _confirm_version_read_updated(dsl: Dsl) -> None:
    dsl.network.confirm_version_read_updated_when_saved()


@then(
    parsers.re(
        r'(?:the project|project "(?P<project>[^"]+)") counts (?P<count>\d+) networks?, and '
        r"was last updated when it or its last network was"
    )
)
def _confirm_project_counts(dsl: Dsl, project: str | None, count: str) -> None:
    dsl.project.confirm_counts(project, int(count))


@then("the first run is cancelled")
def _confirm_first_cancelled(dsl: Dsl) -> None:
    dsl.run.confirm_first_cancelled()
