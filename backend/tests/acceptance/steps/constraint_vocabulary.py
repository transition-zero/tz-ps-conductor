from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl

_VOCABULARY = r"the (?P<framework>PyPSA|Calliope) constraint vocabulary"


@then(parsers.re(r"the (?P<framework>PyPSA|Calliope) framework takes custom constraints"))
def _confirm_takes_constraints(dsl: Dsl, framework: str) -> None:
    dsl.framework.confirm_takes_constraints(framework)


@then(parsers.re(rf"{_VOCABULARY} includes these quantities"))
def _confirm_vocabulary_includes(dsl: Dsl, framework: str, datatable: list[list[str]]) -> None:
    dsl.framework.confirm_vocabulary_includes(framework, datatable)


@then(parsers.re(rf"{_VOCABULARY} lists these quantities in this order"))
def _confirm_vocabulary_lists(dsl: Dsl, framework: str, datatable: list[list[str]]) -> None:
    dsl.framework.confirm_vocabulary_lists(framework, datatable)


@then(parsers.re(rf"{_VOCABULARY} names none of (?P<names>.+)"))
def _confirm_vocabulary_names_none(dsl: Dsl, framework: str, names: str) -> None:
    dsl.framework.confirm_vocabulary_names_none(framework, names)


@then(
    parsers.re(
        rf"{_VOCABULARY} lists the quantities of (?P<types>.+) in that order, each type's "
        r"variables before its inputs"
    )
)
def _confirm_vocabulary_order(dsl: Dsl, framework: str, types: str) -> None:
    dsl.framework.confirm_vocabulary_order(framework, types)


@then(parsers.re(rf"{_VOCABULARY} filters by (?P<keys>.+)"))
def _confirm_vocabulary_filter_keys(dsl: Dsl, framework: str, keys: str) -> None:
    dsl.framework.confirm_vocabulary_filter_keys(framework, keys)


@then(parsers.re(r"the (?P<framework>PyPSA|Calliope) measures group by (?P<keys>.+)"))
def _confirm_measure_keys(dsl: Dsl, framework: str, keys: str) -> None:
    dsl.framework.confirm_measure_keys(framework, keys)


@then(
    parsers.re(
        r'the constraint vocabulary of framework "(?P<framework>[^"]+)" is refused as not '
        r"installed"
    )
)
def _confirm_vocabulary_not_installed(dsl: Dsl, framework: str) -> None:
    dsl.framework.confirm_vocabulary_not_installed(framework)
