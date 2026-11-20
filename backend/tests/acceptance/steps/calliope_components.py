from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_CALLIOPE_COMPONENT = r'(?P<component_type>global|node|tech node|tech) "(?P<name>[^"]+)"'
_TECH_NODE_OF = r'tech node "(?P<name>[^"]+)" of tech "(?P<tech>[^"]+)" at node "(?P<node>[^"]+)"'


@given("a project with the Calliope two-region notebook network")
def _has_calliope_notebook_network(dsl: Dsl) -> None:
    dsl.project.has_calliope_notebook_network()


@given(parsers.re(rf"the network holds {_CALLIOPE_COMPONENT} holding (?P<holdings>.+)"))
def _has_holding(dsl: Dsl, component_type: str, name: str, holdings: str) -> None:
    dsl.component.has_holding(component_type, name, holdings)


@given(
    parsers.re(
        r'the network holds transmission tech "(?P<name>[^"]+)" from node "(?P<link_from>[^"]+)" '
        r'to node "(?P<link_to>[^"]+)"'
    )
)
def _has_transmission_tech(dsl: Dsl, name: str, link_from: str, link_to: str) -> None:
    dsl.component.has_transmission_tech(name, link_from, link_to)


@when("the modeller adds the components of the two-region notebook one at a time")
def _add_calliope_notebook(dsl: Dsl) -> None:
    dsl.component.add_calliope_notebook()


@when(parsers.re(rf"the modeller adds {_CALLIOPE_COMPONENT} holding (?P<holdings>.+)"))
def _add_holding(dsl: Dsl, component_type: str, name: str, holdings: str) -> None:
    dsl.component.add_holding(component_type, name, holdings)


@when(parsers.re(r'the modeller adds tech node "(?P<name>[^"]+)"'))
def _add_tech_node_by_name(dsl: Dsl, name: str) -> None:
    dsl.component.add_holding("tech node", name)


@when(parsers.re(rf"the modeller adds {_TECH_NODE_OF}"))
def _add_tech_node(dsl: Dsl, name: str, tech: str, node: str) -> None:
    dsl.component.add_tech_node(name, tech, node)


@when(parsers.re(rf"the modeller changes {_CALLIOPE_COMPONENT} to hold (?P<holdings>.+)"))
def _change_to_hold(dsl: Dsl, component_type: str, name: str, holdings: str) -> None:
    dsl.component.change_to_hold(component_type, name, holdings)


@when(parsers.re(rf"the modeller plans to add {_CALLIOPE_COMPONENT} holding (?P<holdings>.+)"))
def _plan_add_holding(dsl: Dsl, component_type: str, name: str, holdings: str) -> None:
    dsl.component.plan_add_holding(component_type, name, holdings)


@when(parsers.re(rf"the modeller plans to add {_TECH_NODE_OF}(?: holding (?P<holdings>.+))?"))
def _plan_add_tech_node(dsl: Dsl, name: str, tech: str, node: str, holdings: str | None) -> None:
    dsl.component.plan_add_tech_node(name, tech, node, holdings)


@when(parsers.re(rf"the modeller plans to change {_CALLIOPE_COMPONENT} to hold (?P<holdings>.+)"))
def _plan_change_to_hold(dsl: Dsl, component_type: str, name: str, holdings: str) -> None:
    dsl.component.plan_change_to_hold(component_type, name, holdings)


@when(
    parsers.re(r'the modeller adds tech node "(?P<name>[^"]+)" to the network object and solves it')
)
def _solve_with_unsaved_tech_node(dsl: Dsl, name: str) -> None:
    dsl.run.solve_with_unsaved_tech_node(name)


@then(parsers.re(rf"{_CALLIOPE_COMPONENT} holds (?P<attribute>\S+) as (?P<value>.+)"))
def _confirm_held(dsl: Dsl, component_type: str, name: str, attribute: str, value: str) -> None:
    dsl.component.confirm_held(component_type, name, attribute, value)


@then("the edits are refused, breaking these rules")
def _confirm_refused_for_rules(dsl: Dsl, datatable: list[list[str]]) -> None:
    dsl.component.confirm_refused_for_rules(datatable)
