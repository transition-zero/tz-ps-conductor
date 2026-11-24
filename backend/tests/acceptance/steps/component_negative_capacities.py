from pytest_bdd import given, parsers, then, when

from tests.acceptance.dsl.root import Dsl

_BELOW_ZERO = (
    r'the (?P<attribute>\w+) of (?P<component_type>\w+) "(?P<name>[^"]+)" is '
    r"(?P<value>-[\d.]+), below zero"
)


@then(parsers.re(rf"the (?:addition warns|change warns|edits warn) that {_BELOW_ZERO}"))
def _confirm_warned_below_zero(
    dsl: Dsl, attribute: str, component_type: str, name: str, value: str
) -> None:
    dsl.component.confirm_warned_below_zero(attribute, component_type, name, float(value))


@when(
    parsers.re(
        r'the modeller clears the (?P<attribute>\w+) of (?P<component_type>\w+) "(?P<name>[^"]+)"'
    )
)
def _update_by_clearing(dsl: Dsl, attribute: str, component_type: str, name: str) -> None:
    dsl.component.change(component_type, name, {}, attribute)


@given(
    parsers.re(
        r'a PyPSA file holding generator "(?P<name>[^"]+)" with a p_nom of (?P<value>-?[\d.]+)'
    )
)
def _has_pypsa_file_with_generator(dsl: Dsl, name: str, value: str) -> None:
    dsl.import_.has_pypsa_file_with_generator(name, float(value))


@then(parsers.re(rf"the import warns only that {_BELOW_ZERO}"))
def _confirm_import_warned_below_zero(
    dsl: Dsl, attribute: str, component_type: str, name: str, value: str
) -> None:
    dsl.import_.confirm_warned_below_zero(attribute, component_type, name, float(value))


@then(
    parsers.re(
        r'the imported (?P<component_type>\w+) "(?P<name>[^"]+)" has an? (?P<attribute>\w+) of '
        r"(?P<value>-?[\d.]+)"
    )
)
def _confirm_imported_value(
    dsl: Dsl, component_type: str, name: str, attribute: str, value: str
) -> None:
    dsl.import_.confirm_imported_value(component_type, name, attribute, float(value))
