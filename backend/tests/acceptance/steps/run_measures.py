from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl

_NARROWED_MEASURE = (
    r"the run's (?P<measure>\w+) of (?P<narrowing>the \w+|carrier \"[^\"]+\") "
    r"by (?P<keys>\w+(?: and \w+)*)"
)


@then(parsers.re(rf"{_NARROWED_MEASURE} is"))
def _confirm_measure_groups(
    dsl: Dsl, measure: str, narrowing: str, keys: str, datatable: list[list[str]]
) -> None:
    dsl.run.confirm_measure_groups(measure, narrowing, keys, datatable)


@then(parsers.re(rf"{_NARROWED_MEASURE} in each snapshot is"))
def _confirm_measure_groups_in_each_snapshot(
    dsl: Dsl, measure: str, narrowing: str, keys: str, datatable: list[list[str]]
) -> None:
    dsl.run.confirm_measure_groups_in_each_snapshot(measure, narrowing, keys, datatable)


@then(parsers.re(r"the run's (?P<measure>\w+) holds no value in each snapshot"))
def _confirm_measure_not_over_time(dsl: Dsl, measure: str) -> None:
    dsl.run.confirm_measure_not_over_time(measure)
