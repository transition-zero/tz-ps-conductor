from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_COMPONENT = r'(?P<component_type>\w+) "(?P<name>[^"]+)"'
_CURVE = r"(?P<curve>[\w.:, -]+)"


@when(
    parsers.re(
        r'the modeller adds (?P<component_type>link) "(?P<name>[^"]+)" from bus "(?P<bus0>[^"]+)" '
        rf'to bus "(?P<bus1>[^"]+)", with a p_nom of (?P<p_nom>[\d.]+) and an? (?P<attribute>\w+) '
        rf"curve through {_CURVE}"
    )
)
def _add_with_ports_and_curve(
    dsl: Dsl,
    component_type: str,
    name: str,
    bus0: str,
    bus1: str,
    p_nom: str,
    attribute: str,
    curve: str,
) -> None:
    dsl.component.add_with_ports_and_curve(
        component_type, name, [bus0, bus1], float(p_nom), attribute, curve
    )


@when(
    parsers.re(
        rf'the modeller adds {_COMPONENT}(?: on bus "(?P<bus>[^"]+)")?, with an? '
        rf"(?P<attribute>\w+) curve through {_CURVE}"
    )
)
def _add_with_curve(
    dsl: Dsl, component_type: str, name: str, bus: str | None, attribute: str, curve: str
) -> None:
    dsl.component.add_with_curve(component_type, name, bus, attribute, curve)


@then(parsers.re(rf"{_COMPONENT} holds an? (?P<attribute>\w+) curve through {_CURVE}"))
def _confirm_curve(dsl: Dsl, component_type: str, name: str, attribute: str, curve: str) -> None:
    dsl.component.confirm_curve(component_type, name, attribute, curve)


@then(parsers.re(rf"{_COMPONENT} holds no single (?P<attribute>\w+)"))
def _confirm_no_single_value(dsl: Dsl, component_type: str, name: str, attribute: str) -> None:
    dsl.component.confirm_no_single_value(component_type, name, attribute)


@given(
    parsers.re(
        r'(?:a PyPSA file holding|the file also holds) generator "(?P<name>[^"]+)" with an? '
        rf"(?P<attribute>\w+) curve through {_CURVE}"
    )
)
def _has_pypsa_file_with_curve(dsl: Dsl, name: str, attribute: str, curve: str) -> None:
    dsl.import_.has_pypsa_file_with_curve(name, attribute, curve)


@then(parsers.re(rf"the imported {_COMPONENT} holds an? (?P<attribute>\w+) curve through {_CURVE}"))
def _confirm_imported_curve(
    dsl: Dsl, component_type: str, name: str, attribute: str, curve: str
) -> None:
    dsl.import_.confirm_imported_curve(component_type, name, attribute, curve)


@then(parsers.re(rf"the imported {_COMPONENT} holds no (?P<attribute>\w+) curve"))
def _confirm_imported_no_curve(dsl: Dsl, component_type: str, name: str, attribute: str) -> None:
    dsl.import_.confirm_imported_curve(component_type, name, attribute, None)


@then(parsers.re(rf"the imported {_COMPONENT} holds no single (?P<attribute>\w+)"))
def _confirm_imported_no_single_value(
    dsl: Dsl, component_type: str, name: str, attribute: str
) -> None:
    dsl.import_.confirm_imported_no_single_value(component_type, name, attribute)


@then(
    parsers.re(
        rf"the import warns only that the (?P<attribute>\w+) curve of {_COMPONENT} does not rise"
    )
)
def _confirm_warned_not_rising(dsl: Dsl, attribute: str, component_type: str, name: str) -> None:
    dsl.import_.confirm_warned_not_rising(attribute, component_type, name)
