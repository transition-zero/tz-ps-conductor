from pytest_bdd import parsers, then

from tests.acceptance.dsl.root import Dsl

_FRAMEWORK = r"(?P<framework>PyPSA|Calliope)"
_TYPE = rf'the {_FRAMEWORK} "(?P<component_type>[^"]+)"'
_FIELD = rf'field "(?P<field>[^"]+)" of {_TYPE}'
_FAMILY = rf'{_TYPE} family "(?P<family>[^"]+)"'


@then(
    parsers.re(
        r'the installed frameworks include "(?P<framework>[^"]+)" at version "(?P<version>[^"]+)"'
    )
)
def _confirm_installed(dsl: Dsl, framework: str, version: str) -> None:
    dsl.framework.confirm_installed(framework, version)


@then(
    parsers.re(
        r'framework "(?P<spelling>[^"]+)" reads as "(?P<framework>[^"]+)" '
        r'at version "(?P<version>[^"]+)"'
    )
)
def _confirm_read_as(dsl: Dsl, spelling: str, framework: str, version: str) -> None:
    dsl.framework.confirm_read_as(spelling, framework, version)


@then(parsers.re(r'framework "(?P<framework>[^"]+)" is refused as not installed'))
def _confirm_not_installed(dsl: Dsl, framework: str) -> None:
    dsl.framework.confirm_not_installed(framework)


@then(parsers.re(rf"{_FRAMEWORK} declares (?P<count>\d+) component types"))
def _confirm_type_count(dsl: Dsl, framework: str, count: str) -> None:
    dsl.framework.confirm_component_type_count(framework, int(count))


@then(
    parsers.re(
        rf'the {_FRAMEWORK} component type "(?P<component_type>[^"]+)" is refused as not declared'
    )
)
def _confirm_not_declared(dsl: Dsl, framework: str, component_type: str) -> None:
    dsl.framework.confirm_not_declared(framework, component_type)


@then(parsers.re(rf"no field of {_TYPE} names its unit in its description"))
def _confirm_no_unit_in_descriptions(dsl: Dsl, framework: str, component_type: str) -> None:
    dsl.framework.confirm_no_unit_in_descriptions(framework, component_type)


@then(
    parsers.re(
        rf"{_FIELD} has unit (?P<unit>\S+), default (?P<default>\S+) and required (?P<required>\S+)"
    )
)
def _confirm_field_settings(
    dsl: Dsl,
    framework: str,
    component_type: str,
    field: str,
    unit: str,
    default: str,
    required: str,
) -> None:
    dsl.framework.confirm_field_settings(
        framework, component_type, field, unit=unit, default=default, required=required
    )


@then(parsers.re(rf"{_TYPE} ranks its (?P<kind>inputs|outputs) (?P<fields>.+)"))
def _confirm_ranked(dsl: Dsl, framework: str, component_type: str, kind: str, fields: str) -> None:
    dsl.framework.confirm_ranked(framework, component_type, kind, fields)


@then(parsers.re(rf"{_FIELD} has no default rank"))
def _confirm_no_default_rank(dsl: Dsl, framework: str, component_type: str, field: str) -> None:
    dsl.framework.confirm_no_default_rank(framework, component_type, field)


@then(
    parsers.re(
        rf'{_FIELD} takes a curve along "(?P<along>[^"]+)", '
        r'scaled by (?P<scaled_by>"[^"]+"|nothing), of (?P<sign>one sign|either sign)'
    )
)
def _confirm_curve(
    dsl: Dsl,
    framework: str,
    component_type: str,
    field: str,
    along: str,
    scaled_by: str,
    sign: str,
) -> None:
    dsl.framework.confirm_curve(
        framework, component_type, field, along=along, scaled_by=scaled_by, sign=sign
    )


@then(parsers.re(rf"{_FIELD} takes no curve"))
def _confirm_no_curve(dsl: Dsl, framework: str, component_type: str, field: str) -> None:
    dsl.framework.confirm_no_curve(framework, component_type, field)


@then(parsers.re(rf"{_FIELD} is read by an expression as (?P<kind>an input|a variable|a result)"))
def _confirm_field_kind(
    dsl: Dsl, framework: str, component_type: str, field: str, kind: str
) -> None:
    dsl.framework.confirm_field_kind(framework, component_type, field, kind)


@then(
    parsers.re(
        rf'{_FIELD} names an? (?P<strength>required|advisory) "(?P<target>[^"]+)"'
        r"(?P<or_standard_type> or a standard type)?"
    )
)
def _confirm_names_component(
    dsl: Dsl,
    framework: str,
    component_type: str,
    field: str,
    strength: str,
    target: str,
    or_standard_type: str | None,
) -> None:
    dsl.framework.confirm_names_component(
        framework,
        component_type,
        field,
        strength=strength,
        target=target,
        or_standard_type=or_standard_type is not None,
    )


@then(
    parsers.re(
        rf"{_FIELD} names an? (?P<strength>required|advisory) component of the type its field "
        r'"(?P<held_by>[^"]+)" holds'
    )
)
def _confirm_names_type_held(
    dsl: Dsl, framework: str, component_type: str, field: str, strength: str, held_by: str
) -> None:
    dsl.framework.confirm_names_type_held(
        framework, component_type, field, strength=strength, held_by=held_by
    )


@then(parsers.re(rf'{_FIELD} names an attribute of a "(?P<target>[^"]+)"'))
def _confirm_names_attribute(
    dsl: Dsl, framework: str, component_type: str, field: str, target: str
) -> None:
    dsl.framework.confirm_names_attribute(framework, component_type, field, target)


@then(parsers.re(rf"{_FIELD} names nothing"))
def _confirm_names_nothing(dsl: Dsl, framework: str, component_type: str, field: str) -> None:
    dsl.framework.confirm_names_nothing(framework, component_type, field)


@then(
    parsers.re(
        rf'{_TYPE} has the (?P<direction>input|output) port family "(?P<family>[^"]+)" '
        r'based on "(?P<base>[^"]+)"'
    )
)
def _confirm_port_family(
    dsl: Dsl, framework: str, component_type: str, direction: str, family: str, base: str
) -> None:
    dsl.framework.confirm_port_family(
        framework, component_type, family, base=base, direction=direction
    )


@then(parsers.re(rf"{_TYPE} has no port families"))
def _confirm_no_port_families(dsl: Dsl, framework: str, component_type: str) -> None:
    dsl.framework.confirm_no_port_families(framework, component_type)


@then(
    parsers.re(
        rf'{_FAMILY} has a pattern that matches "(?P<member>[^"]+)" and not "(?P<non_member>[^"]+)"'
    )
)
def _confirm_family_pattern(
    dsl: Dsl, framework: str, component_type: str, family: str, member: str, non_member: str
) -> None:
    dsl.framework.confirm_family_pattern(framework, component_type, family, member, non_member)


@then(parsers.re(rf'{_FAMILY} lists its members as "(?P<members>[^"]+)"'))
def _confirm_family_members(
    dsl: Dsl, framework: str, component_type: str, family: str, members: str
) -> None:
    dsl.framework.confirm_family_members(framework, component_type, family, members)


@then(
    parsers.re(rf'port family "(?P<family>[^"]+)" of {_TYPE} names a required "(?P<target>[^"]+)"')
)
def _confirm_family_names_component(
    dsl: Dsl, framework: str, component_type: str, family: str, target: str
) -> None:
    dsl.framework.confirm_family_names_component(framework, component_type, family, target)


@then(parsers.re(rf'port family "(?P<family>[^"]+)" of {_TYPE} names nothing'))
def _confirm_family_names_nothing(
    dsl: Dsl, framework: str, component_type: str, family: str
) -> None:
    dsl.framework.confirm_family_names_nothing(framework, component_type, family)


@then(parsers.re(rf"{_TYPE} is named by (?P<referrers>[\w.]+(?:, [\w.]+)*)(?P<alone> alone)?"))
def _confirm_referrers(
    dsl: Dsl, framework: str, component_type: str, referrers: str, alone: str | None
) -> None:
    dsl.framework.confirm_referrers(framework, component_type, referrers, exactly=alone is not None)


@then(parsers.re(rf"{_TYPE} is not named by (?P<referrer>[\w.]+)"))
def _confirm_not_referrer(dsl: Dsl, framework: str, component_type: str, referrer: str) -> None:
    dsl.framework.confirm_not_referrer(framework, component_type, referrer)


@then(
    parsers.re(
        rf'{_TYPE} is named by the "(?P<family>[^"]+)" port family of "(?P<first>[^"]+)" and '
        r'"(?P<second>[^"]+)", each with its pattern'
    )
)
def _confirm_family_referrers(
    dsl: Dsl, framework: str, component_type: str, family: str, first: str, second: str
) -> None:
    dsl.framework.confirm_family_referrers(framework, component_type, family, [first, second])


@then(parsers.re(rf"{_TYPE} lists its referrers by url token, then in declared order"))
def _confirm_referrer_order(dsl: Dsl, framework: str, component_type: str) -> None:
    dsl.framework.confirm_referrer_order(framework, component_type)


@then(
    parsers.re(
        rf'the {_FRAMEWORK} standard types of "(?P<component_type>[^"]+)" are the ones '
        r"(?:PyPSA|Calliope) ships, by name"
    )
)
def _confirm_shipped_standard_types(dsl: Dsl, framework: str, component_type: str) -> None:
    dsl.framework.confirm_shipped_standard_types(framework, component_type)


@then(
    parsers.re(
        rf'the {_FRAMEWORK} standard type "(?P<name>[^"]+)" of "(?P<component_type>[^"]+)" has '
        r"r_per_length (?P<r_per_length>\S+), f_nom (?P<f_nom>\S+) and mounting (?P<mounting>\S+)"
    )
)
def _confirm_standard_type(
    dsl: Dsl,
    framework: str,
    name: str,
    component_type: str,
    r_per_length: str,
    f_nom: str,
    mounting: str,
) -> None:
    dsl.framework.confirm_standard_type(
        framework,
        component_type,
        name,
        {"r_per_length": r_per_length, "f_nom": f_nom, "mounting": mounting},
    )


@then(parsers.re(rf"{_TYPE} has no standard types"))
def _confirm_no_standard_types(dsl: Dsl, framework: str, component_type: str) -> None:
    dsl.framework.confirm_no_standard_types(framework, component_type)
