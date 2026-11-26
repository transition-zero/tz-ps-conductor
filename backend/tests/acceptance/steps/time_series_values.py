import re

from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>\w+) "(?P<name>[^"]+)"'
_BUSES = r'(?: on bus "(?P<bus>[^"]+)"| on buses (?P<buses>"[^"]*"(?:, "[^"]*")*))?'
_LABEL = re.compile(r'"([^"]*)"')


@given(parsers.re(r"a project with a (?P<framework>\w+) network over no snapshots"))
def _has_network_over_no_snapshots(dsl: Dsl, framework: str) -> None:
    dsl.project.has_network_over(framework, [])


@when(
    parsers.re(
        rf"the modeller (?P<verb>adds or replaces|adds) {_COMPONENT}{_BUSES} to the network "
        r"object(?:, with (?P<values>the \w+ set to .+))?"
    )
)
def _add_with_values(
    dsl: Dsl,
    verb: str,
    component_type: str,
    name: str,
    bus: str | None,
    buses: str | None,
    values: str | None,
) -> None:
    named = [bus] if bus is not None else _LABEL.findall(buses or "")
    dsl.network_object.add_with_values(
        component_type, name, named, values, replace=verb == "adds or replaces"
    )


@when(
    parsers.re(
        r"the modeller sets the network object's snapshots to (?P<hours>the \d+ hours from .+)"
    )
)
def _set_hourly_snapshots(dsl: Dsl, hours: str) -> None:
    dsl.network_object.set_hourly_snapshots(hours)


@then("the call lands")
def _confirm_landed(dsl: Dsl) -> None:
    dsl.network_object.confirm_landed()


@then(parsers.re(r"the call is refused because (?P<reasons>.+)"))
def _confirm_refused_because(dsl: Dsl, reasons: str) -> None:
    dsl.network_object.confirm_refused_because(reasons)


@then(
    parsers.re(
        rf"the network object's {_COMPONENT} holds the (?P<attribute>\w+) "
        r"(?P<values>[\d.]+(?:, [\d.]+)*)"
    )
)
def _confirm_holds_values(
    dsl: Dsl, component_type: str, name: str, attribute: str, values: str
) -> None:
    dsl.network_object.confirm_holds_values(component_type, name, attribute, values)


@then(parsers.re(rf"the network object's {_COMPONENT} holds no (?P<attribute>\w+)"))
def _confirm_holds_no_values(dsl: Dsl, component_type: str, name: str, attribute: str) -> None:
    dsl.network_object.confirm_holds_values(component_type, name, attribute, None)


@then(parsers.re(r"the network object keeps the snapshots (?P<labels>.+)"))
def _confirm_snapshots(dsl: Dsl, labels: str) -> None:
    dsl.network_object.confirm_snapshots(labels)
