from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_NETWORK = r'network "(?P<network>[^"]+)"(?: of project "(?P<project>[^"]+)")?'


@when("the modeller renames the project")
def _rename_project(dsl: Dsl) -> None:
    dsl.project.rename()


@then(parsers.re(rf'{_NETWORK} is described as "(?P<description>[^"]*)"'))
def _confirm_description(dsl: Dsl, network: str, project: str | None, description: str) -> None:
    dsl.network.confirm_description(network, project, description)


@then(
    parsers.re(
        r'the project lists network "(?P<network>[^"]+)"'
        r'(?: described as "(?P<description>[^"]*)"| counting (?P<counts>.+))?'
    )
)
def _confirm_listed(dsl: Dsl, network: str, description: str | None, counts: str | None) -> None:
    dsl.network.confirm_listed(network, description, counts)
