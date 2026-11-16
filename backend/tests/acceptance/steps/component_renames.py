from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>\w+) "(?P<name>[^"]+)"'


def _parse_values(text: str) -> list[float]:
    return [float(value) for value in text.split(", ")]


@given(
    parsers.re(
        r"a project with a PyPSA dispatch network over (?P<snapshots>\d+) "
        r"(?:(?P<spacing>[\w-]+) )?snapshots"
    ),
    converters={"snapshots": int},
)
def _has_dispatch_network(dsl: Dsl, snapshots: int, spacing: str | None) -> None:
    dsl.project.has_dispatch_network(snapshots, spacing)


@given(parsers.re(rf"the network holds {_COMPONENT}"))
def _has_component(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.component.has_component(component_type, name)


@given(
    parsers.re(
        rf'the network holds {_COMPONENT} on bus "(?P<bus>[^"]+)" with carrier '
        r'"(?P<carrier>[^"]+)"'
    )
)
def _has_component_on_bus(dsl: Dsl, component_type: str, name: str, bus: str, carrier: str) -> None:
    dsl.component.has_component(component_type, name, bus=bus, carrier=carrier)


@given(
    parsers.re(
        r'the network holds shape "(?P<name>[^"]+)" drawn for '
        r'(?P<component_type>\w+) "(?P<component>[^"]+)"'
    )
)
def _has_shape(dsl: Dsl, name: str, component_type: str, component: str) -> None:
    dsl.component.has_shape(name, component_type, component)


@given(parsers.re(r'the network\'s load "(?P<load>[^"]+)" demands (?P<values>[\d., ]+)'))
def _has_demand(dsl: Dsl, load: str, values: str) -> None:
    dsl.network.has_demand(load, _parse_values(values))


@when(parsers.re(rf'the modeller renames {_COMPONENT} to "(?P<new_name>[^"]*)"'))
def _rename(dsl: Dsl, component_type: str, name: str, new_name: str) -> None:
    dsl.component.rename(component_type, name, new_name)


@when(parsers.re(rf"the modeller renames {_COMPONENT} to a name holding a slash"))
def _rename_to_slashed_name(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.component.rename_to_slashed_name(component_type, name)


@then("the rename gives no warnings")
def _confirm_no_warnings(dsl: Dsl) -> None:
    dsl.component.confirm_no_warnings()


@then("the rename makes a new version of the network")
def _confirm_new_version(dsl: Dsl) -> None:
    dsl.component.confirm_new_version()


@then("the rename makes no new version of the network")
def _confirm_no_new_version(dsl: Dsl) -> None:
    dsl.component.confirm_no_new_version()


@then(parsers.re(r"the rename is refused because (?P<reason>.+)"))
def _confirm_refused(dsl: Dsl, reason: str) -> None:
    dsl.component.confirm_refused(reason)


@then(parsers.re(rf"the network holds {_COMPONENT}"))
def _confirm_present(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.component.confirm_present(component_type, name)


@then(parsers.re(r"the network holds the (?P<component_type>\w+) under the name holding a slash"))
def _confirm_present_under_slashed_name(dsl: Dsl, component_type: str) -> None:
    dsl.component.confirm_present_under_slashed_name(component_type)


@then(parsers.re(rf"{_COMPONENT} is no longer in the network"))
def _confirm_absent(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.component.confirm_absent(component_type, name)


@then(
    parsers.re(rf'{_COMPONENT} is connected to bus "(?P<bus>[^"]+)"(?: through (?P<port>bus\d+))?')
)
def _confirm_connected(
    dsl: Dsl, component_type: str, name: str, bus: str, port: str | None
) -> None:
    dsl.component.confirm_connected(component_type, name, bus, port)


@then(parsers.re(rf'{_COMPONENT} has carrier "(?P<carrier>[^"]+)"'))
def _confirm_carrier(dsl: Dsl, component_type: str, name: str, carrier: str) -> None:
    dsl.component.confirm_carrier(component_type, name, carrier)


@then(
    parsers.re(
        r'shape "(?P<name>[^"]+)" is drawn for (?P<component_type>\w+) "(?P<component>[^"]+)"'
    )
)
def _confirm_shape_drawn_for(dsl: Dsl, name: str, component_type: str, component: str) -> None:
    dsl.component.confirm_shape_drawn_for(name, component_type, component)


@then(
    parsers.re(
        r'the (?P<measure>\w+) of (?P<component>\w+ "[^"]+") in each snapshot is '
        r"(?P<values>[\d., ]+)"
    )
)
def _confirm_measure(dsl: Dsl, measure: str, component: str, values: str) -> None:
    dsl.run.confirm_measure(measure, component, _parse_values(values))
