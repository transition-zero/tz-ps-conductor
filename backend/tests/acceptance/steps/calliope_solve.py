from pytest_bdd import given, parsers, then

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>tech node|tech|node) "(?P<name>[^"]+)"'


@given("a project with the Calliope two-region notebook network without its global")
def _has_calliope_notebook_network_without_global(dsl: Dsl) -> None:
    dsl.project.has_calliope_notebook_network(with_global=False)


@then(parsers.re(r'the run reports "(?P<attribute>[^"]+)" for the whole network'))
def _confirm_network_output(dsl: Dsl, attribute: str) -> None:
    dsl.run.confirm_network_output(attribute)


@then("the solve adds no component to the network")
def _confirm_no_component_added(dsl: Dsl) -> None:
    dsl.run.confirm_no_component_added()


@then(
    parsers.re(
        rf'{_COMPONENT} reports different values for "(?P<first>[^"]+)" and "(?P<second>[^"]+)"'
    )
)
def _confirm_outputs_differ(
    dsl: Dsl, component_type: str, name: str, first: str, second: str
) -> None:
    dsl.run.confirm_outputs_differ(component_type, name, first, second)


@then(
    parsers.re(
        rf"the outputs of {_COMPONENT} that name a node name only "
        r'"(?P<first>[^"]+)" and "(?P<second>[^"]+)"'
    )
)
def _confirm_output_nodes(
    dsl: Dsl, component_type: str, name: str, first: str, second: str
) -> None:
    dsl.run.confirm_output_nodes(component_type, name, (first, second))


@then(
    parsers.re(
        rf'{_COMPONENT} reports an? "(?P<attribute>[^"]+)" above (?P<floor>-?[\d.]+) in some '
        r"snapshot"
    )
)
def _confirm_output_exceeds(
    dsl: Dsl, component_type: str, name: str, attribute: str, floor: str
) -> None:
    dsl.run.confirm_output_exceeds(component_type, name, attribute, float(floor))
