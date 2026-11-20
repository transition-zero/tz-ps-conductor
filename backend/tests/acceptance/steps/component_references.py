from pytest_bdd import given, parsers, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>global constraint|\w+) "(?P<name>[^"]+)"'


@given(parsers.re(r'the network holds line type "(?P<name>[^"]+)"'))
def _has_line_type(dsl: Dsl, name: str) -> None:
    dsl.component.has_component("line type", name)


@when(
    parsers.re(
        rf'the modeller adds {_COMPONENT}(?: on bus "(?P<bus>[^"]+)")?'
        r'(?: with carrier "(?P<carrier>[^"]*)")?'
        r"(?: with an? (?P<attribute>\w+) of (?P<value>-?[\d.]+))?"
    )
)
def _add(
    dsl: Dsl,
    component_type: str,
    name: str,
    bus: str | None,
    carrier: str | None,
    attribute: str | None,
    value: str | None,
) -> None:
    attributes: dict[str, object] = {}
    if carrier is not None:
        attributes["carrier"] = carrier
    if attribute is not None and value is not None:
        attributes[attribute] = float(value)
    dsl.component.add(component_type, name, bus, attributes)


@when(
    parsers.re(
        r'the modeller adds (?P<component_type>link) "(?P<name>[^"]+)" from bus "(?P<bus0>[^"]+)" '
        r'to bus "(?P<bus1>[^"]+)" and bus "(?P<bus2>[^"]+)"'
    )
)
def _add_link(dsl: Dsl, component_type: str, name: str, bus0: str, bus1: str, bus2: str) -> None:
    dsl.component.add_with_ports(component_type, name, [bus0, bus1, bus2])


@when(
    parsers.re(
        r'the modeller adds (?P<component_type>line|transformer) "(?P<name>[^"]+)" from bus '
        r'"(?P<bus0>[^"]+)" to bus "(?P<bus1>[^"]+)" of type "(?P<line_type>[^"]+)"'
    )
)
def _add_typed(
    dsl: Dsl, component_type: str, name: str, bus0: str, bus1: str, line_type: str
) -> None:
    dsl.component.add_with_ports(component_type, name, [bus0, bus1], {"type": line_type})


@when(
    parsers.re(
        r'the modeller adds shape "(?P<name>[^"]+)" drawn for '
        r'(?P<component_type>\w+) "(?P<component>[^"]+)"'
    )
)
def _add_shape(dsl: Dsl, name: str, component_type: str, component: str) -> None:
    dsl.component.add_shape(name, component_type, component)


@when(
    parsers.re(
        rf'the modeller changes the (?P<attribute>\w+) of {_COMPONENT} to "(?P<value>[^"]*)"'
    )
)
def _change_text(dsl: Dsl, attribute: str, component_type: str, name: str, value: str) -> None:
    dsl.component.change(component_type, name, {attribute: value})
