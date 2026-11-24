from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_VERSION = (
    r"(?P<version>the version noted|the version the run saved|the current version|"
    r"the first version|a version the network does not hold)"
)


@when(parsers.re(rf"the modeller restores {_VERSION}"))
def _restore(dsl: Dsl, version: str) -> None:
    dsl.network.restore(version)


@then(parsers.re(rf"the network's current version was restored from {_VERSION}"))
def _confirm_restored_from(dsl: Dsl, version: str) -> None:
    dsl.network.confirm_restored_from(version)


@then(
    parsers.re(
        r"the network holds no (?P<attribute>\w+) series for (?P<component_type>\w+) "
        r'"(?P<component>[^"]+)"'
    )
)
def _confirm_no_series(dsl: Dsl, attribute: str, component_type: str, component: str) -> None:
    dsl.network.confirm_no_series(component_type, component, attribute)


@then("the network's current version holds no results")
def _confirm_current_version_unsolved(dsl: Dsl) -> None:
    dsl.network.confirm_results_unreadable("the current version")


@then("the results of the version the run saved can be read")
def _confirm_run_version_results_readable(dsl: Dsl) -> None:
    dsl.network.confirm_results_cover(None, "the version the run saved")


@then("the network's results are those of the version the run saved")
def _confirm_results_saved_by_run(dsl: Dsl) -> None:
    dsl.network.confirm_results_from("the version the run saved")
