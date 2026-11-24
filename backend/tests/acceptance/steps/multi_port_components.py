from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_PORTED = (
    r'(?P<component_type>link|process) "(?P<name>[^"]+)" from bus "(?P<bus0>[^"]+)" '
    r'to bus "(?P<bus1>[^"]+)"'
)


@when(
    parsers.re(
        rf'the modeller adds {_PORTED} and bus "(?P<bus2>[^"]+)", with an? '
        r"(?P<attribute>\w+) of (?P<value>[\d.]+)"
    )
)
def _add_with_value(
    dsl: Dsl,
    component_type: str,
    name: str,
    bus0: str,
    bus1: str,
    bus2: str,
    attribute: str,
    value: str,
) -> None:
    dsl.component.add_with_ports(
        component_type, name, [bus0, bus1, bus2], {attribute: float(value)}
    )


@when(
    parsers.re(
        rf'the modeller adds {_PORTED}, with (?:bus "(?P<bus>[^"]+)"|no bus) at its '
        r"(?P<attribute>\w+)"
    )
)
def _add_with_port(
    dsl: Dsl,
    component_type: str,
    name: str,
    bus0: str,
    bus1: str,
    bus: str | None,
    attribute: str,
) -> None:
    dsl.component.add_with_ports(component_type, name, [bus0, bus1], {attribute: bus or ""})


@when(parsers.re(rf'the modeller plans to add {_PORTED} and bus "(?P<bus2>[^"]+)"'))
def _plan_add_with_ports(
    dsl: Dsl, component_type: str, name: str, bus0: str, bus1: str, bus2: str
) -> None:
    dsl.component.plan_add_with_ports(component_type, name, [bus0, bus1, bus2])


@then(
    parsers.re(
        r'(?P<component_type>\w+) "(?P<name>[^"]+)" is connected to no bus through '
        r"(?P<port>bus\d+)"
    )
)
def _confirm_connected_to_nothing(dsl: Dsl, component_type: str, name: str, port: str) -> None:
    dsl.component.confirm_connected(component_type, name, "", port)
