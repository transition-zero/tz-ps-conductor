"""Generate Pydantic component models from the PyPSA component registry.

Third projection from ``pypsa.gen.json`` (alongside the OpenAPI schemas):
one Pydantic model per component type with at least one input field,
emitted as committed source under ``libs/tz_ps_pypsa/src/tz_ps_pypsa/models/``,
plus a generated ``__init__`` exposing a discriminated union.

Rules applied mechanically (see issue #25):

  - ``component_type: Literal["<token>"] = "<token>"`` per model; the
    package ``__init__`` builds ``Component`` discriminated on it
  - registry defaults are documentation (``json_schema_extra``), never
    Pydantic defaults -- optional fields are ``<type> | None = None`` and
    sparse wire bodies come from ``ComponentModel.to_wire``
  - numeric fields with a non-finite registry default use ``ExtendedFloat``
    (number | "Infinity" / "-Infinity" / "NaN"), matching the OpenAPI
    projection byte-for-byte in semantics
  - a field is a required model field only when its registry status is
    required AND it has no default (``Attribute.is_required_input``);
    required-with-default fields (Line.r, Transformer.model) are filled by
    the framework and must stay omittable

Emitted modules are piped through ``ruff format`` so the committed output
is format-stable by construction; ``--check`` formats a scratch copy before
comparing. The output is committed and never hand-edited. CI runs with
``--check`` and fails on drift.

Usage:
    uv run python ci_scripts/generate_pydantic_models.py
    uv run python ci_scripts/generate_pydantic_models.py --check
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
from pathlib import Path
from typing import Any

from tz_ps_pypsa.registry.vocabulary import (
    NON_FINITE,
    UNSET,
    Attribute,
    FieldType,
    interpret_default,
    parse_attributes,
)

BACKEND_DIR = Path(__file__).resolve().parent.parent
REGISTRY_DEFAULT = (
    BACKEND_DIR / "libs" / "tz_ps_pypsa" / "src" / "tz_ps_pypsa" / "registry" / "pypsa.gen.json"
)
OUTPUT_DEFAULT = BACKEND_DIR / "libs" / "tz_ps_pypsa" / "src" / "tz_ps_pypsa" / "models"

_WRAP = 72  # description chunk width; keeps emitted lines inside the 100 limit


def _header(source: dict[str, str], registry_hash: str) -> str:
    return (
        "# GENERATED FILE -- DO NOT EDIT.\n"
        "# Projected from the component registry by"
        " backend/ci_scripts/generate_pydantic_models.py.\n"
        f"# Registry source: {source['repository']} {source['tag']}\n"
        f"# Registry hash: {registry_hash}\n"
        "# Regenerate with `make models`; CI runs `make models-check`.\n"
    )


def _snake(stem: str) -> str:
    return re.sub(r"(?<!^)(?=[A-Z])", "_", stem).lower()


def _python_type(attr: Attribute, default: object) -> str:
    """The annotation for one field. Exhaustive over FieldType, no catch-all."""
    match attr.type:
        case FieldType.FLOAT | FieldType.STATIC | FieldType.STATIC_OR_SERIES:
            return "ExtendedFloat" if default in NON_FINITE else "float"
        case FieldType.INT:
            return "int"
        case FieldType.BOOLEAN:
            return "bool"
        case FieldType.STRING | FieldType.GEOMETRY:
            return "str"
        case FieldType.SERIES:
            raise ValueError(
                "series-typed attributes are Output-only and never projected; "
                "an Input series field needs an explicit decision here."
            )


def _description(attr: Attribute) -> str:
    desc = attr.description.strip()
    unit = attr.unit.strip()
    if unit and unit != "n/a":
        desc = f"{desc} [{unit}]" if desc else f"[{unit}]"
    if attr.type is FieldType.STATIC_OR_SERIES:
        desc += " Static scalar here; per-snapshot series via the profile endpoints."
    if attr.type is FieldType.GEOMETRY:
        desc += " WKT geometry string."
    return desc.strip()


def _literal(value: object) -> str:
    """A Python source literal, double-quoted for strings (ruff-format style)."""
    return json.dumps(value) if isinstance(value, str) else repr(value)


def _description_lines(text: str) -> list[str]:
    chunks = textwrap.wrap(text, width=_WRAP, break_long_words=False, break_on_hyphens=False)
    joined = [
        json.dumps(chunk + (" " if i < len(chunks) - 1 else "")) for i, chunk in enumerate(chunks)
    ]
    if len(joined) == 1:
        return [f"        description={joined[0]},"]
    lines = ["        description=("]
    lines += [f"            {chunk}" for chunk in joined]
    lines += ["        ),"]
    return lines


def _field_lines(attr: Attribute) -> list[str]:
    """Emit one model field: annotation plus Field(...) metadata."""
    default = interpret_default(attr.default)
    annotation = _python_type(attr, default)
    required = attr.is_required_input
    if not required:
        annotation += " | None"

    field_args: list[str] = [] if required else ["        default=None,"]
    description = _description(attr)
    if description:
        field_args += _description_lines(description)
    if default is not UNSET:
        field_args.append(f'        json_schema_extra={{"registry_default": {_literal(default)}}},')

    if not field_args:
        suffix = "" if required else " = None"
        return [f"    {attr.name}: {annotation}{suffix}"]
    return [f"    {attr.name}: {annotation} = Field(", *field_args, "    )"]


def _model_module(stem: str, list_name: str, attributes: list[Attribute], header: str) -> str:
    """Emit one component type's module."""
    inputs = [a for a in attributes if a.is_input]
    uses_extended = any(
        _python_type(a, interpret_default(a.default)) == "ExtendedFloat" for a in inputs
    )
    types_import = "from tz_ps_dw_models import ComponentModel" + (
        ", ExtendedFloat" if uses_extended else ""
    )
    lines = [
        header,
        f'"""{stem} component model (input fields only)."""',
        "",
        "from typing import Literal",
        "",
        "from pydantic import ConfigDict, Field",
        types_import,
        "",
        "",
        f"class {stem}(ComponentModel):",
        f'    """{stem} write model; exact validation happens server-side against the registry."""',
        "",
        '    model_config = ConfigDict(extra="forbid", validate_assignment=True)',
        "",
    ]
    discriminator = f'    component_type: Literal["{stem}"] = "{stem}"'
    emitted_discriminator = False
    for attr in inputs:
        lines += _field_lines(attr)
        if attr.name == "name":  # discriminator sits right after name
            lines.append(discriminator)
            emitted_discriminator = True
    if not emitted_discriminator:  # a type without a name input still needs its Literal
        lines.append(discriminator)
    lines.append("")
    lines.append("    @classmethod")
    lines.append("    def list_name(cls) -> str:")
    lines.append(f"        return '{list_name}'")
    lines.append("")
    return "\n".join(lines)


def _component_type_literal(stem: str, list_name: str, description: str) -> str:
    """Emit one ComponentType(...) entry for the component_types tuple."""
    return textwrap.indent(
        textwrap.dedent(
            f"""\
            ComponentType(
                name={stem!r},
                framework_name=FRAMEWORK_NAME,
                list_name={list_name!r},
                description={description!r},  # noqa: E501
            ),"""
        ),
        "    ",
    )


def _init_module(stems: dict[str, str], header: str, descriptions: dict[str, str]) -> str:
    """Emit the models package __init__ with the discriminated union."""
    lines = [
        header,
        '"""Generated component models and their discriminated union."""',
        "from __future__ import annotations",
        "",
        "from typing import Annotated, Any, TypeAlias",
        "",
        "from pydantic import Field, TypeAdapter",
        "from tz_ps_dw_models import ComponentModel, ComponentType",
        "",
        "from tz_ps_pypsa._constants import FRAMEWORK_NAME",
    ]
    lines += [f"from tz_ps_pypsa.models.{_snake(stem)} import {stem}" for stem in stems]
    members = list(stems)
    union_lines = [f"    {members[0]}"] + [f"    | {stem}" for stem in members[1:]]
    union_lines[-1] += ","
    lines += [
        "",
        "Component: TypeAlias = Annotated[",
        *union_lines,
        '    Field(discriminator="component_type"),',
        "]",
        '"""Any component write model, discriminated on `component_type`."""',
        "",
        "_COMPONENT_ADAPTER: TypeAdapter[Component] = TypeAdapter(Component)",
        "",
        "def create_component(metadata: dict[str, Any]) -> ComponentModel:",
        '    """Factory method to make a typed PyPSA Component."""',
        "    return _COMPONENT_ADAPTER.validate_python(metadata)",
        "",
        "component_types = (",
    ]

    lines += [_component_type_literal(stem, stems[stem], descriptions[stem]) for stem in stems]
    lines += [
        ")",
        "",
        "__all__ = [",
        *[f'    "{stem}",' for stem in sorted(stems)],
        '    "Component",',
        "]",
        "",
    ]
    return "\n".join(lines)


def build(registry: dict[str, Any]) -> dict[str, str]:
    """Return {relative filename: content} for every generated module."""
    header = _header(registry["source"], registry["content_hash"])
    files: dict[str, str] = {}
    stems: dict[str, str] = {}
    descriptions: dict[str, str] = {}
    for stem, component in registry["components"].items():
        if stem in stems:
            raise ValueError(
                f"{stem}: duplicate component_type {stem!r} in registry -- would corrupt "
                "the discriminated union."
            )

        attributes = parse_attributes(stem, component)
        if not any(attr.is_input for attr in attributes):
            continue  # wholly derived (e.g. SubNetwork) -- no model

        list_name: str = component["list_name"]
        if list_name in stems.values():
            raise ValueError(
                f"{stem}: duplicate list_name {list_name!r} in registry -- would cause "
                "issues in the REST API."
            )

        stems[stem] = list_name
        files[f"{_snake(stem)}.py"] = _model_module(stem, list_name, attributes, header)
        descriptions[stem] = component["description"].replace("'", "\\'")
    files["__init__.py"] = _init_module(stems, header, descriptions)
    return files


def _write_formatted(files: dict[str, str], out: Path) -> None:
    """Write the generated modules and normalise them with ruff format."""
    ruff = shutil.which("ruff")
    if ruff is None:
        raise RuntimeError("ruff is required to generate models; install the dev group.")
    out.mkdir(parents=True, exist_ok=True)
    for name, content in files.items():
        (out / name).write_text(content, encoding="utf-8")
    subprocess.run([ruff, "format", "--quiet", str(out)], check=True)


def _drift(files: dict[str, str], out: Path) -> list[str]:
    """Names that differ from a freshly generated + formatted copy."""
    with tempfile.TemporaryDirectory() as scratch_dir:
        scratch = Path(scratch_dir)
        _write_formatted(files, scratch)
        stale = [
            name
            for name in files
            if not (out / name).exists()
            or (out / name).read_text(encoding="utf-8")
            != (scratch / name).read_text(encoding="utf-8")
        ]
    extra = sorted(p.name for p in out.glob("*.py") if p.name not in files)
    return stale + [f"unexpected:{name}" for name in extra]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate Pydantic component models.")
    parser.add_argument("--registry", type=Path, default=REGISTRY_DEFAULT)
    parser.add_argument("--out", type=Path, default=OUTPUT_DEFAULT)
    parser.add_argument(
        "--check",
        action="store_true",
        help="verify the committed models match the registry, without writing",
    )
    args = parser.parse_args(argv)

    if not args.registry.exists():
        print(
            f"error: registry not found at {args.registry}; run `make registry` first.",
            file=sys.stderr,
        )
        return 2
    registry = json.loads(args.registry.read_text(encoding="utf-8"))
    files = build(registry)

    if args.check:
        drift = _drift(files, args.out)
        if drift:
            print(f"{args.out} is out of date ({', '.join(drift)}); run `make models`.")
            return 1
        print(f"{args.out} is up to date.")
        return 0

    for existing in args.out.glob("*.py"):
        if existing.name not in files:
            existing.unlink()  # drop modules for types no longer in the registry
    _write_formatted(files, args.out)
    print(f"wrote {len(files)} modules to {args.out} (pypsa {registry['source']['pypsa_version']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
