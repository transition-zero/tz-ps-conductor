from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_STEP = r'the step "(?P<step_key>[^"]+)"'


@given("a project with the wind network")
def _has_wind_network(dsl: Dsl) -> None:
    dsl.workflow.has_wind_network()


@when(
    parsers.re(
        r'the modeller runs the cap-gas workflow to its end, which adds "gas-cap" with a bound '
        r"of (?P<bound>[\d.]+) and scales the bound by (?P<cut>[\d.]+)"
    )
)
def _run_cap_gas(dsl: Dsl, bound: str, cut: str) -> None:
    dsl.workflow.run_cap_gas(float(bound), float(cut))


@when(
    parsers.re(r'the modeller runs the uncap workflow to its end, which removes "(?P<name>[^"]+)"')
)
def _run_uncap(dsl: Dsl, name: str) -> None:
    dsl.workflow.run_uncap(name)


@then(parsers.re(rf"the solve of {_STEP} gives (?P<energy>[\d.]+) MWh of gas"))
def _confirm_gas_energy(dsl: Dsl, step_key: str, energy: str) -> None:
    dsl.workflow.confirm_gas_energy(step_key, float(energy))


@then(parsers.re(r"the current version of the network gives (?P<energy>[\d.]+) MWh of gas"))
def _confirm_current_gas_energy(dsl: Dsl, energy: str) -> None:
    dsl.workflow.confirm_current_gas_energy(float(energy))


@then(
    parsers.re(
        rf"the solve of {_STEP} gives the objective, the wind capacity and the hourly gas "
        r"dispatch of the network's current version"
    )
)
def _confirm_solve_matches_current(dsl: Dsl, step_key: str) -> None:
    dsl.workflow.confirm_solve_matches_current(step_key)
