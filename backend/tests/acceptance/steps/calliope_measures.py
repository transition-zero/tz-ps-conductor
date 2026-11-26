from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl


@then(
    parsers.re(
        r'"(?P<name>[^"]+)" works out, for tech node "(?P<component>[^"]+)", to the capacity '
        r'factor Calliope reports for tech "(?P<tech>[^"]+)"'
    )
)
def _confirm_calculated_is_capacity_factor(dsl: Dsl, name: str, component: str, tech: str) -> None:
    dsl.run.confirm_calculated_is_calliope_capacity_factor(name, component, tech)


@then(parsers.re(r'"(?P<name>[^"]+)" works out to the run\'s objective'))
def _confirm_calculated_is_objective(dsl: Dsl, name: str) -> None:
    dsl.run.confirm_calculated_is_objective(name)


@then(
    parsers.re(
        r"the run's (?P<measure>\w+)"
        r'(?P<narrowing> of the tech nodes| at node "[^"]+"| of tech "[^"]+")? '
        r"by (?P<key>\w+)(?P<over_time>, in each snapshot,)? has one group for each of "
        r'"(?P<groups>[^"]+)"'
    )
)
def _confirm_measure_group_names(
    dsl: Dsl,
    measure: str,
    narrowing: str | None,
    key: str,
    over_time: str | None,
    groups: str,
) -> None:
    dsl.run.confirm_measure_group_names(
        measure, (narrowing or "").strip(), key, over_time is not None, groups
    )
