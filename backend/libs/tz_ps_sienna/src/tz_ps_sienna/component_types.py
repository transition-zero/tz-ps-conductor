"""Sienna's thirteen component types, built from the registry."""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from typing import Any, Final, NamedTuple

from tz_ps_expressions import AttributeKind
from tz_ps_models import ComponentType, PortFamily
from tz_ps_models.parameter import (
    FieldReference,
    ParameterType,
    ReferenceKind,
    ReferenceStrength,
    SeriesSupport,
    ValueType,
)

from tz_ps_sienna._constants import FRAMEWORK_NAME
from tz_ps_sienna.attribute_forms import build_leaf_name, find_pair_fields, find_value_type

URL_TOKENS: Final[Mapping[str, str]] = {
    "ACBus": "ac_buses",
    "Arc": "arcs",
    "Line": "lines",
    "TwoWindingTransformer": "two_winding_transformers",
    "TransformerCircuit": "transformer_circuits",
    "Area": "areas",
    "LoadZone": "load_zones",
    "PowerLoad": "power_loads",
    "ThermalStandard": "thermal_standards",
    "RenewableDispatch": "renewable_dispatches",
    "RenewableNonDispatch": "renewable_non_dispatches",
    "HydroDispatch": "hydro_dispatches",
    "EnergyReservoirStorage": "energy_reservoir_storages",
}

SIENNA_ID: Final = "id"

# The component's own identity in Composer, which is not one of its attributes.
_IDENTITY: Final = frozenset({"name"})

SERIES: Final = "series"
# The constant a formulation multiplies a series by, such as a load's max_active_power, is
# an attribute of its own, so a series sits beside it under its own name.
SERIES_BASE: Final = ParameterType(
    name=SERIES,
    framework_name=FRAMEWORK_NAME,
    value_type=ValueType.FLOAT,
    series_support=SeriesSupport.REQUIRED,
    display_name=SERIES,
    description=(
        "A time series, held as series[name=<series>]; the formulation multiplies it by a "
        "fixed attribute, such as a load's max_active_power."
    ),
    is_output_field=False,
    kind=AttributeKind.INPUT,
)
SERIES_FAMILY: Final = PortFamily(
    name=SERIES,
    base=SERIES,
    input=True,
    pattern=r"^series\[name=[^\[\],=\s]+\](?![\s\S])",
)

SERIES_INFO: Final = "series_info"
# The association fields of a SingleTimeSeries that its values, the time axis and the
# component do not give, each with the type of its value. A writer derives the rest.
SERIES_INFO_FIELDS: Final[Mapping[str, ValueType]] = {
    "association_id": ValueType.INT,
    "features": ValueType.STRING,
    "units": ValueType.STRING,
    "quantity_kind": ValueType.STRING,
    "unit_system": ValueType.STRING,
    "time_reference": ValueType.STRING,
    "component_field": ValueType.STRING,
    "application_data": ValueType.STRING,
}


def build_series_info_base(field: str) -> str:
    return f"{SERIES_INFO}_{field}"


SERIES_INFO_BASES: Final = tuple(
    ParameterType(
        name=build_series_info_base(field),
        framework_name=FRAMEWORK_NAME,
        value_type=value_type,
        display_name=build_series_info_base(field),
        description=(
            f"The {field} of a series' association row, held as "
            f"series_info[name=<series>,field={field}]"
            + ("; a map of features as canonical JSON." if field == "features" else ".")
        ),
        is_output_field=False,
        kind=AttributeKind.INPUT,
    )
    for field, value_type in SERIES_INFO_FIELDS.items()
)
SERIES_INFO_FAMILIES: Final = tuple(
    PortFamily(
        name=build_series_info_base(field),
        base=build_series_info_base(field),
        input=True,
        pattern=rf"^series_info\[name=[^\[\],=\s]+,field={field}\](?![\s\S])",
    )
    for field in SERIES_INFO_FIELDS
)
# Each family's base describes its members and is never held itself.
FAMILY_BASES: Final = frozenset({SERIES, *(base.name for base in SERIES_INFO_BASES)})


def build_component_types(registry: Mapping[str, Any]) -> tuple[ComponentType, ...]:
    modelled = registry["modelled_types"]
    definitions = registry["definitions"]
    return tuple(_build_component_type(name, modelled[name], definitions) for name in URL_TOKENS)


def list_pair_leaves(registry: Mapping[str, Any], type_name: str) -> dict[str, tuple[str, ...]]:
    """Each attribute held as one leaf per field, with the names of its leaves."""
    definitions = registry["definitions"]
    properties = registry["modelled_types"][type_name]["schema"]["properties"]
    return {
        attribute: tuple(build_leaf_name(attribute, field) for field in fields)
        for attribute, body in properties.items()
        if find_value_type(body, definitions) is None
        and (fields := find_pair_fields(body, definitions)) is not None
    }


def _build_component_type(
    name: str, described: Mapping[str, Any], definitions: Mapping[str, Any]
) -> ComponentType:
    schema = described["schema"]
    required = frozenset(schema.get("required", ()))
    references = {
        attribute: reference
        for attribute, held in described["references"].items()
        if (reference := build_name_reference(held["targets"])) is not None
    }
    return ComponentType(
        name=name,
        framework_name=FRAMEWORK_NAME,
        url_token=URL_TOKENS[name],
        description=schema.get("description", ""),
        parameter_types=(
            *(
                parameter
                for attribute, body in schema["properties"].items()
                if attribute not in _IDENTITY
                for parameter in _iterate_inputs(
                    _Input(attribute, body, attribute in required, references.get(attribute)),
                    definitions,
                )
            ),
            SERIES_BASE,
            *SERIES_INFO_BASES,
            *(_build_output(attribute, body) for attribute, body in described["outputs"].items()),
        ),
        port_families=(SERIES_FAMILY, *SERIES_INFO_FAMILIES),
    )


def _build_output(attribute: str, body: Mapping[str, Any]) -> ParameterType:
    return ParameterType(
        name=attribute,
        framework_name=FRAMEWORK_NAME,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.REQUIRED,
        display_name=attribute,
        description=body["description"],
        is_output_field=True,
        kind=AttributeKind.RESULT,
        unit=body["unit"],
    )


def build_name_reference(targets: list[str] | str) -> FieldReference | None:
    """A Sienna id that names a modelled type is held as that component's name, as every
    Composer reference is. One whose targets are any type, or only types Composer carries,
    stays the id the document gives."""
    if not isinstance(targets, list):
        return None
    modelled = tuple(target for target in targets if target in URL_TOKENS)
    if not modelled:
        return None
    return FieldReference(
        kind=ReferenceKind.COMPONENT,
        component_types=modelled,
        strength=ReferenceStrength.REQUIRED,
    )


class _Input(NamedTuple):
    attribute: str
    body: Mapping[str, Any]
    required: bool
    reference: FieldReference | None


def _iterate_inputs(held: _Input, definitions: Mapping[str, Any]) -> Iterator[ParameterType]:
    value_type = find_value_type(held.body, definitions)
    fields = None if value_type is not None else find_pair_fields(held.body, definitions)
    if value_type is not None:
        yield _build_input(held, value_type, held.body.get("default"))
    elif fields is not None:
        defaults = held.body.get("default")
        for field, body in fields.items():
            leaf = held._replace(attribute=build_leaf_name(held.attribute, field))
            default = defaults.get(field) if isinstance(defaults, Mapping) else body.get("default")
            leaf_type = find_value_type(body, definitions) or ValueType.FLOAT
            yield _build_input(leaf, leaf_type, default, f"{field} of {held.attribute}: ")
    else:
        yield _build_input(held, ValueType.STRING, None, suffix=" Held as canonical JSON.")


def _build_input(
    held: _Input, value_type: ValueType, default: Any, prefix: str = "", suffix: str = ""
) -> ParameterType:
    return ParameterType(
        name=held.attribute,
        framework_name=FRAMEWORK_NAME,
        value_type=value_type if held.reference is None else ValueType.STRING,
        display_name=held.attribute,
        description=prefix + _build_description(held.body) + suffix,
        is_output_field=False,
        kind=AttributeKind.INPUT,
        unit=held.body.get("x-unit"),
        default=default if isinstance(default, (bool, int, float, str)) else None,
        required=held.required,
        references=held.reference,
        is_read_only=held.attribute == SIENNA_ID,
    )


def _build_description(body: Mapping[str, Any]) -> str:
    """A value is stored in the convention its units attribute names and never converted,
    so the description says which conventions it may be read in."""
    described: str = body.get("description", "")
    discriminator = body.get("x-unit-discriminator")
    natural = body.get("x-units", {}).get("NATURAL_UNITS")
    if discriminator is None or natural is None:
        return described
    base = "base_power" if discriminator == "power_units" else "own base"
    return (
        f"{described} A value is in natural units ({natural}) or per unit of the "
        f"component's {base}, as {discriminator} says."
    )
