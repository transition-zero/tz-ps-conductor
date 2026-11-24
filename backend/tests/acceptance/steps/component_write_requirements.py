import re

from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>\w+) "(?P<name>[^"]+)"'


@when(
    parsers.re(
        r'the modeller adds (?P<component_type>transformer) "(?P<name>[^"]+)" from bus '
        r'"(?P<bus0>[^"]+)"(?: to bus "(?P<bus1>[^"]+)"| alone)'
    )
)
def _add_between(dsl: Dsl, component_type: str, name: str, bus0: str, bus1: str | None) -> None:
    buses = [bus0] if bus1 is None else [bus0, bus1]
    dsl.component.add_with_ports(component_type, name, buses)


@then(parsers.re(rf"{_COMPONENT} holds nothing of its own but (?P<attributes>.+)"))
def _confirm_holds_only(dsl: Dsl, component_type: str, name: str, attributes: str) -> None:
    dsl.component.confirm_holds_only(component_type, name, re.split(r", | and ", attributes))


@then(parsers.re(rf"{_COMPONENT} holds no (?P<attributes>.+) of its own"))
def _confirm_unset(dsl: Dsl, component_type: str, name: str, attributes: str) -> None:
    dsl.component.confirm_unset(component_type, name, re.split(r", | or ", attributes))
