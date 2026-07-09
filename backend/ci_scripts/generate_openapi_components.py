"""Generate OpenAPI component schemas from the PyPSA component registry.

Projects the registry artefact (``pypsa.gen.json``, produced by
``generate_registry.py``) into per-component-type OpenAPI schemas:

  - ``<Type>Input``  -- full write schema; ``required`` from the registry status
  - ``<Type>Update`` -- same properties, no required (JSON Merge Patch bodies)
  - ``ComponentTypeName`` / ``ComponentInput`` / ``ComponentUpdate`` -- the
    generic component route family: every registry component with at least
    one input field. Components with none (e.g. SubNetwork -- wholly derived
    by PyPSA, every attribute is Output) are omitted entirely.

The registry is a verbatim snapshot of upstream (typos and all); all
interpretation happens here, at the projection boundary. Each registry row
is parsed into a typed :class:`Attribute` whose constructor normalises
whitespace and validates the ``type``/``status`` vocabulary -- an unknown
token raises rather than silently mis-projecting, so a future PyPSA bump
that introduces new vocabulary fails loudly in CI.

Encoding rules applied mechanically:

  - only registry attributes whose status is Input are projected
  - numeric fields (float / static / static-or-series) with a non-finite
    registry default are ``$ref``s to the shared ``ExtendedFloat`` schema
    (number | the string encodings "Infinity" / "-Infinity" / "NaN"), with
    per-field default and description as ``$ref`` siblings (OpenAPI 3.1
    semantics)
  - registry defaults (raw PyPSA strings) are interpreted: "n/a"/""/"None"
    mean unset; "inf"/"-inf"/"nan" map to the string encodings above;
    "True"/"False" to booleans; numeric text to numbers
  - static-or-series fields are scalar here -- the series form lives at the
    profile endpoints (noted in the description)

The output is committed, carries an ``x-content-hash`` key, and is never
hand-edited. CI runs with ``--check`` and fails on drift.

Usage:
    uv run --group codegen python ci_scripts/generate_openapi_components.py
    uv run --group codegen python ci_scripts/generate_openapi_components.py --check
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Any, Final

import yaml

BACKEND_DIR = Path(__file__).resolve().parent.parent
REGISTRY_DEFAULT = BACKEND_DIR / "src" / "tz_ps_composer" / "registry" / "pypsa.gen.json"
OUTPUT_DEFAULT = BACKEND_DIR.parent / "contracts" / "openapi" / "components.gen.yaml"

NON_FINITE: Final = ("Infinity", "-Infinity", "NaN")
_UNSET: Final = object()

EXTENDED_FLOAT: Final[dict[str, Any]] = {
    "description": (
        "A numeric field that can also carry an unbounded or unset sentinel. A plain JSON "
        'number is used for a concrete value; the strings "Infinity" / "-Infinity" express '
        'an unbounded upper/lower limit, and "NaN" expresses "unset" (PyPSA\'s own '
        "NaN-means-unset convention for these fields) -- null is reserved for genuinely absent "
        'fields elsewhere in the contract, not for "no limit" or "not set" on an '
        "ExtendedFloat field."
    ),
    "oneOf": [{"type": "number"}, {"type": "string", "enum": list(NON_FINITE)}],
}


HEADER = """\
# =========================================================================
# GENERATED FILE -- DO NOT EDIT.
#
# Per-component-type OpenAPI schemas projected from the PyPSA component
# registry (pypsa.gen.json) by ci_scripts/generate_openapi_components.py.
#
# Registry source: {repository} {tag} ({registry_hash})
#
# Regenerate with `make openapi`; CI runs `make openapi-check` and fails
# on drift. The x-content-hash key fingerprints the schema payload.
# =========================================================================
"""


class FieldType(StrEnum):
    """The registry's ``type`` vocabulary. Exhaustive: an unknown token raises."""

    FLOAT = "float"
    INT = "int"
    BOOLEAN = "boolean"
    STRING = "string"
    STATIC = "static"
    STATIC_OR_SERIES = "static or series"
    SERIES = "series"
    GEOMETRY = "geometry"


class Status(StrEnum):
    """The registry's ``status`` vocabulary. Exhaustive: an unknown token raises."""

    INPUT_REQUIRED = "Input (required)"
    INPUT_OPTIONAL = "Input (optional)"
    OUTPUT = "Output"


@dataclass(frozen=True)
class Attribute:
    """One registry attribute row, normalised and vocabulary-checked."""

    name: str
    type: FieldType
    unit: str
    default: str
    description: str
    status: Status

    @classmethod
    def from_row(cls, row: dict[str, str]) -> Attribute:
        """Parse a raw registry row; whitespace is normalised, vocabulary enforced.

        The ``.strip()`` calls absorb upstream data typos (PyPSA 1.2.4's
        transformers.csv has ``' Input (required)'`` on ``model``); an
        unrecognised type or status raises ``ValueError``.
        """
        return cls(
            name=row["attribute"].strip(),
            type=FieldType(row["type"].strip()),
            unit=row["unit"],
            default=row["default"],
            description=row["description"],
            status=Status(row["status"].strip()),
        )

    @property
    def is_input(self) -> bool:
        """Whether this attribute is writable (projected into Input schemas)."""
        return self.status is not Status.OUTPUT


def parse_attributes(stem: str, component: dict[str, Any]) -> list[Attribute]:
    """Parse one component's registry rows, with component/field error context."""
    attributes: list[Attribute] = []
    for row in component["attributes"]:
        try:
            attribute = Attribute.from_row(row)
        except KeyError as error:
            raise ValueError(
                f"{stem}.{row.get('attribute', '?')}: registry row is missing column {error}."
            ) from error
        except ValueError as error:
            raise ValueError(
                f"{stem}.{row.get('attribute', '?')}: unrecognised registry vocabulary "
                f"({error}); extend FieldType/Status if PyPSA has added a token."
            ) from error
        if attribute.is_input and attribute.type is FieldType.SERIES:
            raise ValueError(
                f"{stem}.{attribute.name}: series-typed Input attribute -- these are "
                "never projected; an Input series field needs an explicit decision."
            )
        attributes.append(attribute)
    return attributes


def interpret_default(raw: str) -> object:
    """Interpret a raw registry default value; returns _UNSET when none applies."""
    text = raw.strip()
    if text in {"", "n/a", "None"}:
        return _UNSET
    lowered = text.lower()
    if lowered in {"inf", "infinity"}:
        return "Infinity"
    if lowered in {"-inf", "-infinity"}:
        return "-Infinity"
    if lowered == "nan":
        return "NaN"
    if text in {"True", "False"}:
        return text == "True"
    try:
        return int(text)
    except ValueError:
        pass
    try:
        return float(text)
    except ValueError:
        return text


def _base_schema(ftype: FieldType, default: object) -> dict[str, Any]:
    """Return the type skeleton for one registry field type.

    The match is exhaustive over :class:`FieldType` with no catch-all: a new
    registry type token fails at :meth:`Attribute.from_row`, and an
    unprojected member fails here -- never a silent ``string`` fallback.
    """
    match ftype:
        case FieldType.FLOAT | FieldType.STATIC | FieldType.STATIC_OR_SERIES:
            if default in NON_FINITE:
                return {"$ref": "#/ExtendedFloat"}
            return {"type": "number"}
        case FieldType.INT:
            return {"type": "integer"}
        case FieldType.BOOLEAN:
            return {"type": "boolean"}
        case FieldType.STRING | FieldType.GEOMETRY:
            return {"type": "string"}
        case FieldType.SERIES:
            raise ValueError(
                "series-typed attributes are Output-only in the registry and are "
                "never projected; an Input series field needs an explicit decision here."
            )


def _description(attr: Attribute) -> str:
    """Compose the property description from description, unit, and type notes."""
    desc = attr.description.strip()
    unit = attr.unit.strip()
    if unit and unit != "n/a":
        desc = f"{desc} [{unit}]" if desc else f"[{unit}]"
    if attr.type is FieldType.STATIC_OR_SERIES:
        desc += " Static scalar here; per-snapshot series via the profile endpoints."
    if attr.type is FieldType.GEOMETRY:
        desc += " WKT geometry string."
    return desc.strip()


def prop_schema(attr: Attribute) -> dict[str, Any]:
    """Project one registry attribute onto an OpenAPI property schema."""
    default = interpret_default(attr.default)
    schema = _base_schema(attr.type, default)
    if default is not _UNSET and default != "":
        schema["default"] = default
    description = _description(attr)
    if description:
        schema["description"] = description
    return schema


def _discriminator(list_name: str) -> dict[str, str]:
    """The component_type discriminator property.

    NB: it cannot be named `type` -- PyPSA components have a real `type`
    attribute (on Line/Transformer it references the standard type catalogues).
    """
    return {
        "type": "string",
        "const": list_name,
        "description": f"Component-type discriminator; always `{list_name}`.",
    }


def component_properties(
    list_name: str, attributes: list[Attribute]
) -> tuple[dict[str, Any], list[str]]:
    """Return (properties, required) for one component's input fields."""
    properties: dict[str, Any] = {}
    required: list[str] = []
    for attr in attributes:
        if not attr.is_input:
            continue
        properties[attr.name] = prop_schema(attr)
        if attr.name == "name":  # discriminator sits right after name
            properties["component_type"] = _discriminator(list_name)
        if attr.status is Status.INPUT_REQUIRED:
            required.append(attr.name)
    if "component_type" not in properties:
        properties["component_type"] = _discriminator(list_name)
    required.insert(required.index("name") + 1 if "name" in required else 0, "component_type")
    return properties, required


def component_schemas(stem: str, list_name: str, attributes: list[Attribute]) -> dict[str, Any]:
    """Build the Input and Update schemas for one component type."""
    properties, required = component_properties(list_name, attributes)
    return {
        f"{stem}Input": {
            "type": "object",
            "description": (
                f"{stem} write schema (input fields only). Exact validation is "
                "performed at runtime against the registry."
            ),
            "required": required,
            "properties": properties,
        },
        f"{stem}Update": {
            "type": "object",
            "description": (
                f"{stem} partial-update schema -- {stem}Input without required-field "
                "constraints, for JSON Merge Patch bodies (include `component_type` "
                "when discriminated codegen needs it)."
            ),
            "properties": properties,
        },
    }


def generic_schemas(list_names: dict[str, str]) -> dict[str, Any]:
    """Build ComponentTypeName / ComponentInput / ComponentUpdate across all components."""
    stems = list(list_names)
    schemas: dict[str, Any] = {
        "ComponentTypeName": {
            "type": "string",
            "enum": [list_names[stem] for stem in stems],
            "description": (
                "Registry-derived component-type tokens -- used as URI segments "
                "and as the `component_type` discriminator value."
            ),
        }
    }
    bodies = (
        (
            "ComponentInput",
            "Input",
            "A component write body for the generic component routes; the "
            "`component_type` discriminator selects the variant and must match "
            "the component-type path parameter.",
        ),
        (
            "ComponentUpdate",
            "Update",
            "A component merge-patch body for the generic routes.",
        ),
    )
    for name, suffix, blurb in bodies:
        schemas[name] = {
            "description": blurb,
            "oneOf": [{"$ref": f"#/{stem}{suffix}"} for stem in stems],
            "discriminator": {
                "propertyName": "component_type",
                "mapping": {list_names[stem]: f"#/{stem}{suffix}" for stem in stems},
            },
        }
    return schemas


def content_hash(spec: dict[str, Any]) -> str:
    """Return the sha256 of the spec's canonical JSON, excluding the hash itself."""
    payload = {key: value for key, value in spec.items() if key != "x-content-hash"}
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return "sha256:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def build(registry: dict[str, Any]) -> dict[str, Any]:
    """Project the registry onto the OpenAPI schema mapping."""
    spec: dict[str, Any] = {"ExtendedFloat": EXTENDED_FLOAT}
    list_names: dict[str, str] = {}
    for stem, component in registry["components"].items():
        attributes = parse_attributes(stem, component)
        if not any(attr.is_input for attr in attributes):
            continue  # wholly derived (e.g. SubNetwork) -- no schemas
        list_name: str = component["list_name"]
        if list_name in list_names.values():
            raise ValueError(
                f"{stem}: duplicate list_name {list_name!r} in registry -- would corrupt "
                "the ComponentTypeName enum and discriminator mapping."
            )
        list_names[stem] = list_name
        spec.update(component_schemas(stem, list_name, attributes))
    spec.update(generic_schemas(list_names))
    spec["x-content-hash"] = content_hash(spec)
    return spec


def render(spec: dict[str, Any], source: dict[str, str], registry_hash: str) -> str:
    """Serialise the spec deterministically, with a provenance header."""
    header = HEADER.format(
        repository=source["repository"], tag=source["tag"], registry_hash=registry_hash
    )
    body: str = yaml.dump(spec, sort_keys=False, allow_unicode=True, width=88)
    return header + body


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate OpenAPI component schemas.")
    parser.add_argument("--registry", type=Path, default=REGISTRY_DEFAULT)
    parser.add_argument("--out", type=Path, default=OUTPUT_DEFAULT)
    parser.add_argument(
        "--check",
        action="store_true",
        help="verify the committed file matches the registry, without writing",
    )
    args = parser.parse_args(argv)

    if not args.registry.exists():
        print(
            f"error: registry not found at {args.registry}; run `make registry` first.",
            file=sys.stderr,
        )
        return 2
    registry = json.loads(args.registry.read_text(encoding="utf-8"))
    generated = render(build(registry), registry["source"], registry["content_hash"])

    if args.check:
        current = args.out.read_text(encoding="utf-8") if args.out.exists() else ""
        if current != generated:
            print(f"{args.out} is out of date; run `make openapi`.")
            return 1
        print(f"{args.out} is up to date.")
        return 0

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(generated, encoding="utf-8")
    print(f"wrote {args.out} (pypsa {registry['source']['pypsa_version']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
