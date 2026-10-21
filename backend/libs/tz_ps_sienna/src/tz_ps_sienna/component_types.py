"""Sienna's thirteen component types, built from the registry.

An attribute whose schema is an object or a choice of objects, such as a limits pair or an
operation cost, is not described here: how such a value is held as Composer attributes is
not decided yet.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final, NamedTuple

from tz_ps_models import ComponentType
from tz_ps_models.parameter import (
    FieldReference,
    ParameterType,
    ReferenceKind,
    ReferenceStrength,
    SeriesSupport,
    ValueType,
)

from tz_ps_sienna._constants import FRAMEWORK_NAME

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

_SCALARS: Final[Mapping[str, ValueType]] = {
    "number": ValueType.FLOAT,
    "integer": ValueType.INT,
    "string": ValueType.STRING,
    "boolean": ValueType.BOOL,
}

# The component's own identity in Composer, which is not one of its attributes.
_IDENTITY: Final = frozenset({"name"})


def build_component_types(registry: Mapping[str, Any]) -> tuple[ComponentType, ...]:
    modelled = registry["modelled_types"]
    definitions = registry["definitions"]
    return tuple(_build_component_type(name, modelled[name], definitions) for name in URL_TOKENS)


def list_enum_values(schema: Mapping[str, Any], definitions: Mapping[str, Any]) -> tuple[str, ...]:
    reference = schema.get("$ref", "")
    definition = definitions.get(reference.removeprefix("#/definitions/"), {})
    return tuple(definition.get("enum", ()))


def find_value_type(schema: Mapping[str, Any], definitions: Mapping[str, Any]) -> ValueType | None:
    """None for an object or a choice of objects."""
    if list_enum_values(schema, definitions):
        return ValueType.STRING
    declared = schema.get("type")
    if isinstance(declared, list):
        declared = next((kind for kind in declared if kind != "null"), None)
    return _SCALARS.get(declared) if isinstance(declared, str) else None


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
                and (
                    parameter := _build_input(
                        _Input(attribute, body, attribute in required, references.get(attribute)),
                        definitions,
                    )
                )
                is not None
            ),
            *(_build_output(attribute, body) for attribute, body in described["outputs"].items()),
        ),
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


def _build_input(held: _Input, definitions: Mapping[str, Any]) -> ParameterType | None:
    value_type = find_value_type(held.body, definitions)
    if value_type is None:
        return None
    default = held.body.get("default")
    return ParameterType(
        name=held.attribute,
        framework_name=FRAMEWORK_NAME,
        value_type=value_type if held.reference is None else ValueType.STRING,
        display_name=held.attribute,
        description=_build_description(held.body),
        is_output_field=False,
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
