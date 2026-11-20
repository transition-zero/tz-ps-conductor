from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>\w+) "(?P<name>[^"]+)"'


@when(
    parsers.re(
        r"the modeller reads the network's (?P<version>current version|first version|"
        r"version before its last change)"
    )
)
def _read_version(dsl: Dsl, version: str) -> None:
    dsl.network.read_version(version)


@when("the modeller reads a version the network does not hold")
def _read_missing_version(dsl: Dsl) -> None:
    dsl.network.read_version("missing")


@then(parsers.re(rf"the version read holds (?P<absent>no )?{_COMPONENT}"))
def _confirm_version_read_holds(
    dsl: Dsl, absent: str | None, component_type: str, name: str
) -> None:
    dsl.network.confirm_version_read_holds(component_type, name, held=absent is None)


@then("the read is refused because the network holds no such version")
def _confirm_read_refused(dsl: Dsl) -> None:
    dsl.network.confirm_refused_as_missing_version()


@then(
    parsers.re(
        r"the network's (?P<finding>solved versions|succeeded versions|versions by the run|"
        r"versions saved from the version solved) are only the one the run saved"
    )
)
def _confirm_found_only_the_saved_version(dsl: Dsl, finding: str) -> None:
    dsl.run.confirm_found_only_the_saved_version(finding)


@then("the network's unsolved versions are every version but the run's, and none names a run")
def _confirm_unsolved_versions(dsl: Dsl) -> None:
    dsl.run.confirm_unsolved_versions_name_no_run()


@given(parsers.re(r"an empty (?P<kind>\S+) warehouse"))
def _has_empty_warehouse(dsl: Dsl, kind: str) -> None:
    dsl.project.has_empty_warehouse(kind)


@then("the network has no solved version")
def _confirm_no_solved_version(dsl: Dsl) -> None:
    dsl.run.confirm_no_solved_version()


@then("the network has no solved version that failed")
def _confirm_no_failed_solved_version(dsl: Dsl) -> None:
    dsl.run.confirm_no_failed_solved_version()
