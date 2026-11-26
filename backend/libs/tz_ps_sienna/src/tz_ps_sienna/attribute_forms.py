"""How each schema property of a modelled type is held as Composer attributes.

A scalar is one attribute. An object whose fields are all scalar, such as a limits pair, is
one attribute per field, named `<attribute>_<field>`. Any other object, array or choice of
objects is one text attribute holding its canonical JSON.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any, Final

from tz_ps_models.parameter import ValueType

_SCALARS: Final[Mapping[str, ValueType]] = {
    "number": ValueType.FLOAT,
    "integer": ValueType.INT,
    "string": ValueType.STRING,
    "boolean": ValueType.BOOL,
}


def list_enum_values(schema: Mapping[str, Any], definitions: Mapping[str, Any]) -> tuple[str, ...]:
    return tuple(_find_definition(schema, definitions).get("enum", ()))


def find_value_type(schema: Mapping[str, Any], definitions: Mapping[str, Any]) -> ValueType | None:
    """None for an object, an array or a choice of objects."""
    if list_enum_values(schema, definitions):
        return ValueType.STRING
    if "$ref" in schema or "oneOf" in schema:
        return None
    declared = schema.get("type")
    if isinstance(declared, list):
        declared = next((kind for kind in declared if kind != "null"), None)
    return _SCALARS.get(declared) if isinstance(declared, str) else None


def find_pair_fields(
    schema: Mapping[str, Any], definitions: Mapping[str, Any]
) -> Mapping[str, Mapping[str, Any]] | None:
    """The fields of an object every field of which is a scalar, or None for any other
    property."""
    if "oneOf" in schema:
        return None
    fields: Mapping[str, Mapping[str, Any]] = _find_definition(schema, definitions).get(
        "properties", {}
    )
    if not fields or any(find_value_type(field, definitions) is None for field in fields.values()):
        return None
    return fields


def build_leaf_name(attribute: str, field: str) -> str:
    return f"{attribute}_{field}"


def encode_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def build_attribute_values(
    attribute: str, value: Any, schema: Mapping[str, Any], definitions: Mapping[str, Any]
) -> dict[str, Any]:
    """The Composer attributes one document value becomes."""
    if find_value_type(schema, definitions) is not None:
        return {attribute: value}
    fields = find_pair_fields(schema, definitions)
    if fields is not None and value is None:
        return {build_leaf_name(attribute, field): None for field in fields}
    if fields is not None and isinstance(value, Mapping):
        return {build_leaf_name(attribute, field): held for field, held in value.items()}
    return {attribute: None if value is None else encode_json(value)}


def _find_definition(
    schema: Mapping[str, Any], definitions: Mapping[str, Any]
) -> Mapping[str, Any]:
    reference = schema.get("$ref", "")
    found: Mapping[str, Any] = definitions.get(reference.removeprefix("#/definitions/"), {})
    return found
