"""Generate OpenAPI component schemas from the PyPSA component registry.

Projects the registry artefact (``pypsa.gen.json``, produced by
``generate_registry.py``) into per-component-type OpenAPI schemas:

  - ``<Type>``       -- read schema; the Input properties plus ``unmapped``,
    which an import fills and a request body may not name
  - ``<Type>Input``  -- full write schema; ``required`` means a required
    registry status with **no** default (``Attribute.is_required_input`` --
    fields with defaults are filled by the framework, so writes may omit them)
  - ``<Type>Update`` -- same properties, no required, and ``null`` admitted for
    every attribute (JSON Merge Patch bodies, where ``null`` clears one)
  - ``ComponentTypeUrlSegment`` / ``ComponentTypeDiscriminator`` /
    ``Component`` / ``ComponentInput`` / ``ComponentUpdate`` -- the generic
    component route family: every registry component with at least one input
    field.
    Components with none (e.g. SubNetwork -- wholly derived by PyPSA, every
    attribute is Output) are omitted entirely.

The registry is a verbatim snapshot of upstream (typos and all); its
interpretation -- vocabulary enums, typed row parsing, default handling --
lives in ``tz_ps_pypsa.registry.vocabulary``, shared with the Pydantic
model generator so every projection reads rows identically. An unknown
type or status token raises rather than silently mis-projecting, so a
future PyPSA bump that introduces new vocabulary fails loudly in CI.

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
  - static-or-series fields are scalar here -- a per-timestep series is set
    separately, not in the component body (noted in the description)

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
from copy import deepcopy
from pathlib import Path
from typing import Any, Final

import yaml
from tz_ps_models.values import BREAKPOINT_PATTERN
from tz_ps_pypsa.registry import (
    NON_FINITE,
    SERIES_CAPABLE_TYPES,
    UNSET,
    Attribute,
    FieldType,
    parse_attributes,
    parse_curve_fields,
    parse_default,
)

BACKEND_DIR = Path(__file__).resolve().parent.parent
REGISTRY_DEFAULT = (
    BACKEND_DIR / "libs" / "tz_ps_pypsa" / "src" / "tz_ps_pypsa" / "registry" / "pypsa.gen.json"
)
OUTPUT_DEFAULT = BACKEND_DIR.parent / "contracts" / "openapi" / "components.gen.yaml"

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


_CURVE_SCHEMA: Final = {
    "type": "object",
    "description": (
        "A piecewise linear curve, as breakpoint to value. Each key is a number "
        "written as a string, because a JSON object has string keys. Two keys "
        "naming the same number are refused. The order they are written in does "
        "not matter: a JSON object carries none, so the breakpoints are sorted on "
        "the way in."
    ),
    "additionalProperties": {"type": "number"},
    # The write path's own grammar, so a validating client never refuses a body
    # the API accepts nor accepts one it refuses. Anchored here because the
    # shared pattern is not. The tail is a lookahead rather than `$`: in Python's
    # regex `$` also matches before a trailing newline, so a validator built on
    # it would pass `"5\n"`, which the write path refuses.
    "propertyNames": {"pattern": f"^{BREAKPOINT_PATTERN}(?![\\s\\S])"},
    "minProperties": 2,
}


def _base_schema(
    ftype: FieldType, default: object, *, takes_a_curve: bool = False
) -> dict[str, Any]:
    """Return the type skeleton for one registry field type.

    The match is exhaustive over :class:`FieldType` with no catch-all: a new
    registry type token fails at :meth:`Attribute.parse_row`, and an
    unprojected member fails here -- never a silent ``string`` fallback.

    Curve capability is separate from the type token and cannot be read off it:
    every ``capital_cost`` takes a curve while typed ``float``. The registry's
    ``curves`` block is the only source, so the caller passes the answer in.
    """
    scalar = _scalar_schema(ftype, default)
    if not takes_a_curve:
        return scalar
    return {"oneOf": [scalar, deepcopy(_CURVE_SCHEMA)]}


def _scalar_schema(ftype: FieldType, default: object) -> dict[str, Any]:
    match ftype:
        case (
            FieldType.FLOAT
            | FieldType.STATIC
            | FieldType.STATIC_OR_SERIES
            | FieldType.STATIC_OR_PIECEWISE_OR_SERIES
        ):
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


def _description(attr: Attribute, *, takes_a_curve: bool = False) -> str:
    """Compose the property description from description, unit, and type notes."""
    desc = attr.description.strip()
    unit = attr.unit.strip()
    if unit and unit != "n/a":
        desc = f"{desc} [{unit}]" if desc else f"[{unit}]"
    if attr.type in SERIES_CAPABLE_TYPES:
        desc += " A static scalar in the component body; a per-timestep series is set separately."
    if takes_a_curve:
        desc += (
            " May also be a piecewise linear curve, written in the component body as "
            "an object of breakpoint to value."
        )
    if attr.type is FieldType.GEOMETRY:
        desc += " WKT geometry string."
    return desc.strip()


def prop_schema(attr: Attribute, *, takes_a_curve: bool = False) -> dict[str, Any]:
    """Project one registry attribute onto an OpenAPI property schema."""
    default = parse_default(attr.default)
    schema = _base_schema(attr.type, default, takes_a_curve=takes_a_curve)
    if default is not UNSET and default != "":
        schema["default"] = default
    description = _description(attr, takes_a_curve=takes_a_curve)
    if description:
        schema["description"] = description
    return schema


def _discriminator(stem: str) -> dict[str, str]:
    """The component_type discriminator property.

    The const must equal the ``Literal`` on the generated Pydantic model
    (``Link``, not ``links``), or the two projections describe different
    payloads for the same request.

    NB: it cannot be named `type` -- PyPSA components have a real `type`
    attribute (on Line/Transformer it references the standard type catalogues).
    """
    return {
        "type": "string",
        "const": stem,
        "description": f"Component-type discriminator; always `{stem}`.",
    }


def component_properties(
    stem: str, attributes: list[Attribute], curves: frozenset[str] = frozenset()
) -> tuple[dict[str, Any], list[str]]:
    """Return (properties, required) for one component's input fields."""
    properties: dict[str, Any] = {}
    required: list[str] = []
    for attr in attributes:
        if not attr.is_input:
            continue
        properties[attr.name] = prop_schema(attr, takes_a_curve=attr.name in curves)
        if attr.name == "name":  # discriminator sits right after name
            properties["component_type"] = _discriminator(stem)
        if attr.is_required_input:
            required.append(attr.name)
    if "component_type" not in properties:
        properties["component_type"] = _discriminator(stem)
    required.insert(required.index("name") + 1 if "name" in required else 0, "component_type")
    return properties, required


def _port_properties(
    expansion: dict[str, Any] | None, properties: dict[str, Any]
) -> dict[str, Any]:
    """The `patternProperties` entry admitting a declared port family, if any.

    PyPSA grows `bus2`, `efficiency2` and so on per network instance, so they
    cannot be listed as properties. Each family is admitted under the schema of
    the attribute it expands, which is why `additionalProperties: false` can sit
    beside it: everything else is still refused.

    OpenAPI 3.0 has no `patternProperties`; `core-api.yaml` declares 3.1, which
    is JSON Schema 2020-12, where it exists.
    """
    if expansion is None:
        return {}
    admitted = [
        family
        for family in expansion["families"]
        if family["input"] and family["base"] in properties
    ]
    if not admitted:
        return {}
    # One entry per family, each carrying its own base's schema. Sharing a single
    # entry across the families would type bus2 as a number and delay2 as a
    # string, and any value fitting more than one of them would be refused.
    # Deep-copied for the same reason `component_schemas` deep-copies: a spread
    # shares the base's nested objects, and a shared object is dumped once and
    # aliased everywhere else.
    patterns = {
        f"^{family['name']}{expansion['port_pattern']}$": {
            **deepcopy(properties[family["base"]]),
            "description": (
                f"An additional {family['name']} port attribute, expanded from "
                f"{family['base']}. PyPSA creates these per network instance."
            ),
        }
        for family in admitted
    }
    return {"patternProperties": patterns}


_UNMAPPED: dict[str, Any] = {
    "type": "object",
    "description": (
        "Values the source file held that this framework declares no attribute for, "
        "carried verbatim so an import loses nothing. Set when a network is imported "
        "and never accepted on input, which is why it is named on the read schema only "
        "- a request body carrying it is rejected with a 422."
    ),
    "additionalProperties": {"type": ["boolean", "integer", "number", "string"]},
}


def component_schemas(
    stem: str,
    attributes: list[Attribute],
    expansion: dict[str, Any] | None = None,
    curves: frozenset[str] = frozenset(),
) -> dict[str, Any]:
    """Build the read, Input and Update schemas for one component type."""
    properties, required = component_properties(stem, attributes, curves)
    ports = _port_properties(expansion, properties)
    closed = {"additionalProperties": False}
    # Deep-copied, so the read schema shares no nested object with the write ones.
    # A shared object is dumped once and aliased everywhere else, and an OpenAPI file
    # threaded with YAML anchors is hard to read and not every tool resolves them.
    read = deepcopy({"properties": properties, **ports})
    read["properties"]["unmapped"] = _UNMAPPED
    return {
        stem: {
            "type": "object",
            "description": (
                f"{stem} read schema -- what a response carries. Everything "
                f"{stem}Input holds, plus `unmapped`, which an import fills and a "
                "request body may not name."
            ),
            "required": list(required),
            **read,
            **closed,
        },
        f"{stem}Input": {
            "type": "object",
            "description": (
                f"{stem} write schema (input fields only). Exact validation is "
                "performed at runtime against the registry."
            ),
            "required": required,
            "properties": properties,
            **ports,
            **closed,
        },
        f"{stem}Update": {
            "type": "object",
            "description": (
                f"{stem} partial-update schema -- {stem}Input without required-field "
                "constraints, for JSON Merge Patch bodies, where `null` clears an "
                "attribute (include `component_type` when discriminated codegen needs it)."
            ),
            **_build_clearable(properties, ports),
            **closed,
        },
    }


_IDENTITY_PROPERTIES = ("name", "component_type")


def _build_clearable(properties: dict[str, Any], ports: dict[str, Any]) -> dict[str, Any]:
    """The Update properties, each attribute also admitting the `null` that clears it.
    The identity is not an attribute, so it admits no `null`."""
    clearable = {
        name: deepcopy(schema) if name in _IDENTITY_PROPERTIES else _build_nullable(schema)
        for name, schema in properties.items()
    }
    patterns = {
        pattern: _build_nullable(schema)
        for pattern, schema in ports.get("patternProperties", {}).items()
    }
    return {"properties": clearable, **({"patternProperties": patterns} if patterns else {})}


def _build_nullable(schema: dict[str, Any]) -> dict[str, Any]:
    annotations = {key: schema[key] for key in ("default", "description") if key in schema}
    core = {key: value for key, value in schema.items() if key not in annotations}
    options = core["oneOf"] if set(core) == {"oneOf"} else [core]
    return {"oneOf": [*deepcopy(options), {"type": "null"}], **deepcopy(annotations)}


def generic_schemas(list_names: dict[str, str]) -> dict[str, Any]:
    """Build the schemas shared across component types, not tied to one of them."""
    stems = list(list_names)
    schemas: dict[str, Any] = {
        # Named for where each value goes. `Name`/`Token` said the opposite of
        # what they held: the plural was described as a token, the singular as
        # a name, and a client could not tell which belonged in a URL.
        "ComponentTypeUrlSegment": {
            "type": "string",
            "enum": [list_names[stem] for stem in stems],
            "description": (
                "The plural `{type}` path segment, which addresses the collection "
                "of components of one type, e.g. `links`. A request body names its "
                "type differently -- see ComponentTypeDiscriminator."
            ),
        },
        "ComponentTypeDiscriminator": {
            "type": "string",
            "enum": list(stems),
            "description": (
                "The singular value a component body carries in its `component_type` "
                "field, e.g. `Link`. Nothing references this enum directly - each "
                "component schema states its own value as a const - so it stands as "
                "the published list of them. The plural path form is "
                "ComponentTypeUrlSegment."
            ),
        },
    }
    bodies = (
        (
            "Component",
            "",
            "A component as a response carries it, for the generic component "
            "routes; the `component_type` discriminator selects the variant.",
        ),
        (
            "ComponentInput",
            "Input",
            "A component write body for the generic component routes; the "
            "`component_type` discriminator selects the variant and must name "
            "the same component type as the path parameter.",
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
                # Must key on the same value as each variant's const.
                "mapping": {stem: f"#/{stem}{suffix}" for stem in stems},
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
                "the ComponentTypeUrlSegment enum."
            )
        list_names[stem] = list_name
        spec.update(
            component_schemas(
                stem,
                attributes,
                component.get("port_expansion"),
                parse_curve_fields(component, attributes),
            )
        )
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
