from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_NETWORK = r'network "(?P<network>[^"]+)"(?: of project "(?P<project>[^"]+)")?'
_UNASSIGNED = "the unassigned project"


def _parse_values(text: str) -> list[float]:
    return [float(value) for value in text.split(", ")]


@given(parsers.re(r'project "(?P<project>[^"]+)"(?P<later>, made later)?'))
def _has_named_project(dsl: Dsl, project: str, later: str | None) -> None:
    dsl.project.has_named_project(project, later=later is not None)


@given(
    parsers.re(
        r'(?:the project|project "(?P<project>[^"]+)") holds network "(?P<network>[^"]+)"'
        r'(?: described as "(?P<description>[^"]*)")?(?P<later>, made later)?'
    )
)
def _has_other_network(
    dsl: Dsl, project: str | None, network: str, description: str | None, later: str | None
) -> None:
    dsl.project.has_other_network(project, network, description, later=later is not None)


@given(parsers.re(r'the network is described as "(?P<description>[^"]*)"'))
def _has_description(dsl: Dsl, description: str) -> None:
    dsl.network.has_description(description)


@then(parsers.re(rf"{_NETWORK} holds the network's snapshots"))
def _confirm_snapshots_of_network(dsl: Dsl, network: str, project: str | None) -> None:
    dsl.network.confirm_snapshots_of_network(network, project)


@given(parsers.re(r'the unassigned project holds network "(?P<network>[^"]+)"'))
def _has_unassigned_network(dsl: Dsl, network: str) -> None:
    dsl.project.has_other_network(_UNASSIGNED, network, None, later=False)


@when(
    parsers.re(r'the modeller copies the network into the unassigned project as "(?P<name>[^"]+)"')
)
def _copy_into_unassigned(dsl: Dsl, name: str) -> None:
    dsl.network.copy(name, _UNASSIGNED)


@when(
    parsers.re(
        r"the modeller copies (?P<version>the network|the version before the network's last "
        r"change|the version the modeller read)"
        r'(?: into project "(?P<project>[^"]+)")? as "(?P<name>[^"]+)"'
        r'(?: titled "(?P<title>[^"]+)" and described as "(?P<description>[^"]+)")?'
    )
)
def _copy_as(
    dsl: Dsl,
    version: str,
    project: str | None,
    name: str,
    title: str | None,
    description: str | None,
) -> None:
    dsl.network.copy(name, project, version, title, description)


@when(
    parsers.re(
        r"(?P<later>a second later )?the modeller describes "
        rf'(?:the network|{_NETWORK}) as "(?P<description>[^"]*)"'
    )
)
def _describe(
    dsl: Dsl, later: str | None, network: str | None, project: str | None, description: str
) -> None:
    dsl.network.describe(description, network, project, later=later is not None)


@then(parsers.re(rf'{_NETWORK} holds (?P<component_type>\w+) "(?P<name>[^"]+)"'))
def _confirm_holds(
    dsl: Dsl, network: str, project: str | None, component_type: str, name: str
) -> None:
    dsl.component.confirm_present_in(network, project, component_type, name)


@then(
    parsers.re(
        r'network "(?P<network>[^"]+)" of the unassigned project holds '
        r'(?P<component_type>\w+) "(?P<name>[^"]+)"'
    )
)
def _confirm_unassigned_holds(dsl: Dsl, network: str, component_type: str, name: str) -> None:
    dsl.component.confirm_present_in(network, _UNASSIGNED, component_type, name)


@then(
    parsers.re(
        rf'{_NETWORK} holds (?P<component_type>\w+) "(?P<name>[^"]+)" on bus "(?P<bus>[^"]+)"'
    )
)
def _confirm_holds_on_bus(
    dsl: Dsl, network: str, project: str | None, component_type: str, name: str, bus: str
) -> None:
    dsl.component.confirm_present_in(network, project, component_type, name, bus)


@then(parsers.re(rf'load "(?P<load>[^"]+)" of {_NETWORK} demands (?P<values>[\w., ]+)'))
def _confirm_demand(dsl: Dsl, load: str, network: str, project: str | None, values: str) -> None:
    dsl.network.confirm_demand(load, network, project, _parse_values(values))


@then(parsers.re(rf'load "(?P<load>[^"]+)" of {_NETWORK} holds no demand series'))
def _confirm_no_demand(dsl: Dsl, load: str, network: str, project: str | None) -> None:
    dsl.network.confirm_demand(load, network, project, None)


@then(parsers.re(rf"{_NETWORK} is not solved"))
def _confirm_not_solved(dsl: Dsl, network: str, project: str | None) -> None:
    dsl.network.confirm_not_solved(network, project)


@then("the network's results can still be read")
def _confirm_results_readable(dsl: Dsl) -> None:
    dsl.network.confirm_results_readable()


@then(parsers.re(rf'the first version of {_NETWORK} is titled "(?P<title>[^"]+)"'))
def _confirm_first_version_titled(dsl: Dsl, network: str, project: str | None, title: str) -> None:
    dsl.network.confirm_first_version_titled(network, project, title)


@then(parsers.re(rf'the first version of {_NETWORK} is described as "(?P<description>[^"]+)"'))
def _confirm_first_version_described(
    dsl: Dsl, network: str, project: str | None, description: str
) -> None:
    dsl.network.confirm_first_version_described(network, project, description)


@then(
    parsers.re(
        rf"the first version of {_NETWORK} was copied from (?:the version before the network's "
        r"last change|the network)"
    )
)
def _confirm_first_version_copied(dsl: Dsl, network: str, project: str | None) -> None:
    dsl.network.confirm_first_version_copied(network, project)


@then(parsers.re(rf"no version of {_NETWORK} was copied from anything"))
def _confirm_no_version_copied(dsl: Dsl, network: str, project: str | None) -> None:
    dsl.network.confirm_no_version_copied(network, project)


@then(parsers.re(rf"no later version of {_NETWORK} was copied from anything"))
def _confirm_later_versions_not_copied(dsl: Dsl, network: str, project: str | None) -> None:
    dsl.network.confirm_later_versions_not_copied(network, project)


@then(parsers.re(rf"{_NETWORK} holds one version"))
def _confirm_one_version(dsl: Dsl, network: str, project: str | None) -> None:
    dsl.network.confirm_only_first_version(network, project)


@then(parsers.re(r"the copy is refused because (?P<reason>.+)"))
def _confirm_copy_refused(dsl: Dsl, reason: str) -> None:
    dsl.network.confirm_copy_refused(reason)


@then(parsers.re(rf"{_NETWORK} holds only its first version"))
def _confirm_only_first_version(dsl: Dsl, network: str, project: str | None) -> None:
    dsl.network.confirm_only_first_version(network, project)
