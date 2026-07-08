"""Generate OpenAPI component schemas from the PyPSA component registry.

Projects the registry artefact (``pypsa.gen.json``, produced by
``generate_registry.py``) into per-component-type OpenAPI schemas:

  - ``<Type>Input``  -- full write schema; ``required`` from the registry status
  - ``<Type>Update`` -- same properties, no required (JSON Merge Patch bodies)
  - ``ComponentTypeName`` / ``ComponentInput`` / ``ComponentUpdate`` -- the
    generic component route family: every registry component with at least
    one input field. Components with none (e.g. SubNetwork -- wholly derived
    by PyPSA, every attribute is Output) are omitted entirely.

Encoding rules applied mechanically:

  - only registry attributes whose status is Input are projected
  - float and static-or-series fields with a non-finite registry default are
    ``$ref``s to the shared ``ExtendedFloat`` schema (number | the string
    encodings "Infinity" / "-Infinity" / "NaN"), with per-field default and
    description as ``$ref`` siblings (OpenAPI 3.1 semantics)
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


def _base_schema(ftype: str, default: object) -> dict[str, Any]:
    """Return the type skeleton for one registry field type."""
    if ftype in {"float", "static or series"}:
        if default in NON_FINITE:
            return {"$ref": "#/ExtendedFloat"}
        return {"type": "number"}
    if ftype == "int":
        return {"type": "integer"}
    if ftype == "boolean":
        return {"type": "boolean"}
    return {"type": "string"}


def _description(attr: dict[str, str], ftype: str) -> str:
    """Compose the property description from description, unit, and type notes."""
    desc = attr["description"].strip()
    unit = attr["unit"].strip()
    if unit and unit != "n/a":
        desc = f"{desc} [{unit}]" if desc else f"[{unit}]"
    if ftype == "static or series":
        desc += " Static scalar here; per-snapshot series via the profile endpoints."
    if ftype == "geometry":
        desc += " WKT geometry string."
    return desc.strip()


def prop_schema(attr: dict[str, str]) -> dict[str, Any]:
    """Project one registry attribute row onto an OpenAPI property schema."""
    ftype = attr["type"]
    default = interpret_default(attr["default"])
    schema = _base_schema(ftype, default)
    if default is not _UNSET and default != "":
        schema["default"] = default
    description = _description(attr, ftype)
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


def component_properties(component: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    """Return (properties, required) for one registry component's input fields."""
    properties: dict[str, Any] = {}
    required: list[str] = []
    for attr in component["attributes"]:
        if not attr["status"].startswith("Input"):
            continue
        properties[attr["attribute"]] = prop_schema(attr)
        if attr["attribute"] == "name":  # discriminator sits right after name
            properties["component_type"] = _discriminator(component["list_name"])
        if attr["status"] == "Input (required)":
            required.append(attr["attribute"])
    if "component_type" not in properties:
        properties["component_type"] = _discriminator(component["list_name"])
    required.insert(required.index("name") + 1 if "name" in required else 0, "component_type")
    return properties, required


def component_schemas(stem: str, component: dict[str, Any]) -> dict[str, Any]:
    """Build the Input and Update schemas for one component type."""
    properties, required = component_properties(component)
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


def _has_input_fields(component: dict[str, Any]) -> bool:
    """A component with no input fields is wholly derived and gets no schemas."""
    return any(attr["status"].startswith("Input") for attr in component["attributes"])


def build(registry: dict[str, Any]) -> dict[str, Any]:
    """Project the registry onto the OpenAPI schema mapping."""
    spec: dict[str, Any] = {"ExtendedFloat": EXTENDED_FLOAT}
    list_names: dict[str, str] = {}
    for stem, component in registry["components"].items():
        if not _has_input_fields(component):
            continue
        list_names[stem] = component["list_name"]
        spec.update(component_schemas(stem, component))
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
