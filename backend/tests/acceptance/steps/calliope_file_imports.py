from pytest_bdd import given, parsers, then

from tests.acceptance.dsl.root import Dsl

_QUOTED_LIST = r'"[^"]+"(?: and "[^"]+")+'


@given(parsers.re(r"the Calliope file of the (?P<example>[\w-]+) example"))
def _has_calliope_example(dsl: Dsl, example: str) -> None:
    dsl.import_.has_calliope_example(example)


@given(parsers.re(r"a Calliope file of the national-scale example in which (?P<change>.+)"))
def _has_changed_calliope_file(dsl: Dsl, change: str) -> None:
    dsl.import_.has_changed_calliope_file(change)


@then(
    parsers.re(
        r"(?P<count>\d+) of the network's techs are transmission techs, and no tech node names "
        r"one"
    )
)
def _confirm_transmission_techs(dsl: Dsl, count: str) -> None:
    dsl.import_.confirm_transmission_techs(int(count))


@then(parsers.re(r'the network\'s custom maths holds only "(?P<entry>[^"]+)"'))
def _confirm_custom_maths(dsl: Dsl, entry: str) -> None:
    dsl.import_.confirm_custom_maths([entry])


@then(
    parsers.re(
        r'each tech the file gives a "(?P<attribute>\w+)" keeps it as undeclared, and no other '
        r"component holds one"
    )
)
def _confirm_undeclared_as_in_file(dsl: Dsl, attribute: str) -> None:
    dsl.import_.confirm_undeclared_as_in_file(attribute)


@then(parsers.re(r'no component of the network holds "(?P<attribute>\w+)"'))
def _confirm_held_by_no_component(dsl: Dsl, attribute: str) -> None:
    dsl.import_.confirm_held_by_no_component(attribute)


@then(
    parsers.re(r"the import is refused as a model Conductor cannot represent, naming (?P<named>.+)")
)
def _confirm_refused_as_unrepresentable(dsl: Dsl, named: str) -> None:
    dsl.import_.confirm_refused_as_unrepresentable(named)


@then(parsers.re(rf'the import warns only of (?P<texts>{_QUOTED_LIST}) at (?P<locations>"[^"]+")'))
@then(parsers.re(rf'the import warns only of (?P<texts>"[^"]+") at (?P<locations>{_QUOTED_LIST})'))
def _confirm_warned_at(dsl: Dsl, texts: str, locations: str) -> None:
    dsl.import_.confirm_warned_at(texts, locations)
