import re

from pytest_bdd import parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>\w+) "(?P<name>[^"]+)"'
_REFERENCE = re.compile(r'the (\w+) of (\w+) "([^"]+)"')
_LISTED = re.compile(r'(\w+) "([^"]+)"')


def _parse_references(listed: str) -> list[tuple[str, str, str]]:
    """Reads ``the bus of generator "g" and the idx of shape "s"``."""
    return [
        (component_type, name, attribute)
        for attribute, component_type, name in _REFERENCE.findall(listed)
    ]


@when(parsers.re(rf"the modeller asks what refers to {_COMPONENT}"))
def _read_referrers(dsl: Dsl, component_type: str, name: str) -> None:
    dsl.component.read_referrers(component_type, name)


@then(parsers.re(r"it is (?P<kind>needed|named) by (?P<listed>.+)"))
def _confirm_referrers(dsl: Dsl, kind: str, listed: str) -> None:
    dsl.component.confirm_referrers(kind, _parse_references(listed))


@then(parsers.re(r"its removal with what needs it would take (?P<listed>.+)"))
def _confirm_dependents(dsl: Dsl, listed: str) -> None:
    dsl.component.confirm_dependents(_LISTED.findall(listed))
