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
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from tz_ps_pypsa.registry.vocabulary import (
    NON_FINITE,
    UNSET,
    Attribute,
    FieldType,
    PortExpansion,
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
        case FieldType.FLOAT | FieldType.STATIC:
            return "ExtendedFloat" if default in NON_FINITE else "float"
        case FieldType.STATIC_OR_SERIES:
            # A static-or-series field holds a scalar or a per-timestep sequence,
            # so the annotation admits both; the network stores an assigned
            # sequence and projects it as a Parameter.
            base = "ExtendedFloat" if default in NON_FINITE else "float"
            return f"{base} | Sequence[ExtendedFloat]"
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
        desc += " A static scalar, or a per-timestep series with one value per timestep."
    if attr.type is FieldType.GEOMETRY:
        desc += " WKT geometry string."
    return desc.strip()


def _literal(value: object) -> str:
    """A Python source literal, double-quoted for strings (ruff-format style)."""
    return json.dumps(value) if isinstance(value, str) else repr(value)


def _wrap_description_chunks(text: str, width: int) -> list[str]:
    """Wrap `text` into json-encoded string chunks for implicit concatenation.

    Each chunk keeps a trailing space except the last, so concatenating the
    emitted string literals reproduces the original text.
    """
    chunks = textwrap.wrap(text, width=width, break_long_words=False, break_on_hyphens=False)
    return [
        json.dumps(chunk + (" " if i < len(chunks) - 1 else "")) for i, chunk in enumerate(chunks)
    ]


def _description_lines(text: str) -> list[str]:
    joined = _wrap_description_chunks(text, _WRAP)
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


def _series_fields(inputs: list[Attribute]) -> list[str]:
    """The input attributes that may carry a per-timestep series, sorted.

    Sorted so the emitted frozenset literal is deterministic (frozenset
    iteration order is not).
    """
    return sorted(a.name for a in inputs if a.type is FieldType.STATIC_OR_SERIES)


def _frozenset_literal(names: list[str]) -> str:
    return "frozenset({" + ", ".join(_literal(name) for name in names) + "})"


def _value_type(attr: Attribute) -> str:
    """The ValueType member for a field. Exhaustive over FieldType, no catch-all."""
    match attr.type:
        case FieldType.INT:
            return "INT"
        case FieldType.BOOLEAN:
            return "BOOL"
        case FieldType.STRING | FieldType.GEOMETRY:
            return "STRING"
        case FieldType.FLOAT | FieldType.STATIC | FieldType.STATIC_OR_SERIES | FieldType.SERIES:
            return "FLOAT"


_IDENTITY_FIELDS = ("name", "component_type")
_SERIES_TYPES = (FieldType.STATIC_OR_SERIES, FieldType.SERIES)


def _parameter_type_spec(attr: Attribute) -> tuple[str, bool]:
    """The framework-level identity of a parameter type: (scalar type, series capability).

    Deliberately excludes input/output status: a name can be an input on one
    component and an output on another (e.g. PyPSA ``control`` — an input control
    strategy on Generator, a solved control type on Bus). Its data type and
    series capability, however, must be consistent across the framework.
    """
    return (_value_type(attr), attr.type in _SERIES_TYPES)


def _display_name(name: str) -> str:
    """Humanize a field name for display, e.g. ``v_nom`` -> ``V Nom``."""
    return name.replace("_", " ").title()


# A ParameterType description nests deeper than a model-field description, so its
# chunks wrap narrower and land at this column. The noqa guard below only fires
# for an indivisible token (e.g. a URL) that overflows even when wrapped.
_PARAM_DESC_INDENT = 20
_PARAM_DESC_WRAP = _WRAP - 8


def _parameter_description_lines(description: str) -> list[str]:
    """Emit a ParameterType ``description=`` argument.

    A short description stays on one line; a longer one wraps across implicitly
    concatenated chunks, as the model-field descriptions do. A single chunk that
    still overflows the line limit - an indivisible token such as a URL - gets a
    targeted ``noqa``; ordinary descriptions get none.
    """
    single = f"description={_literal(description)},"
    if len(single) <= 76:
        return [f"    {single}"]
    body = []
    for chunk in _wrap_description_chunks(description, _PARAM_DESC_WRAP):
        overflow = "  # noqa: E501" if _PARAM_DESC_INDENT + len(chunk) > 100 else ""
        body.append(f"        {chunk}{overflow}")
    return ["    description=(", *body, "    ),"]


def _parameter_type_literal(attr: Attribute) -> str:
    """One ParameterType(...) entry for an attribute of a component type.

    ``is_output_field`` marks a solver output (known to the metamodel but never
    imported); ``supports_series`` marks a series-valued field, whether an input
    static-or-series or a per-timestep output. ``display_name`` and ``description``
    mirror the model field, so these projected ParameterTypes are the framework's
    single source of truth for a component type's parameters.
    """
    supports_series = attr.type in _SERIES_TYPES
    output_field = not attr.is_input
    lines = [
        "ParameterType(",
        f"    name={_literal(attr.name)},",
        "    framework_name=FRAMEWORK_NAME,",
        f"    value_type=ValueType.{_value_type(attr)},",
        f"    display_name={_literal(_display_name(attr.name))},",
    ]
    description = _description(attr)
    if description:
        lines += _parameter_description_lines(description)
    lines += [
        f"    supports_series={supports_series},",
        f"    is_output_field={output_field},",
        ")",
    ]
    return "\n".join(lines)


def _port_expansion_lines(
    stem: str, expansion: PortExpansion, inputs: list[Attribute]
) -> list[str]:
    """The two class variables MultiPortComponentModel asks a subclass to set.

    The behaviour they configure - admitting a declared family and refusing the
    rest - is hand-written in ``tz_ps_pypsa._multiport``, so only the data is
    projected here.
    """
    admitted = expansion.admitted({attr.name for attr in inputs})
    if not admitted:
        # An empty alternation matches the empty string, so "2" would be admitted
        # as a port attribute and then fail looking up an empty family.
        raise ValueError(f"{stem}: port_expansion declares no admissible family")
    bases = {family.name: family.base for family in admitted}
    return [
        "    port_attribute_pattern: ClassVar[re.Pattern[str]] = re.compile(",
        f"        {expansion.alternation_pattern(admitted)!r}",
        "    )",
        f"    port_bases: ClassVar[Mapping[str, str]] = {bases!r}",
        "",
    ]


@dataclass(frozen=True)
class _ModuleImports:
    """What one generated module has to import, before the names are spelled out."""

    is_multi_port: bool
    has_series_field: bool
    uses_extended_float: bool

    @property
    def needs_extended_float(self) -> bool:
        # A static-or-series field is annotated ``... | Sequence[ExtendedFloat]``,
        # so a module with any series field imports both Sequence and ExtendedFloat.
        return self.uses_extended_float or self.has_series_field

    @property
    def declares_class_var(self) -> bool:
        return self.has_series_field or self.is_multi_port


def _import_lines(imports: _ModuleImports) -> list[str]:
    """The module's import block, stdlib then third-party then first-party.

    One line per source module: emitting two makes ruff's isort merge them, and
    the file then no longer matches what the generator produces.
    """
    typing_names = ["ClassVar", "Literal"] if imports.declares_class_var else ["Literal"]
    lines = ["import re"] if imports.is_multi_port else []
    if imports.is_multi_port or imports.has_series_field:
        abstract = ["Mapping"] if imports.is_multi_port else []
        abstract += ["Sequence"] if imports.has_series_field else []
        lines.append(f"from collections.abc import {', '.join(abstract)}")
    lines += [
        f"from typing import {', '.join(typing_names)}",
        "",
        "from pydantic import ConfigDict, Field",
    ]
    # A multi-port module takes its base class from _multiport, so it imports
    # ComponentModel only when it does not.
    exported = ["ExtendedFloat"] if imports.is_multi_port else ["ComponentModel"]
    if not imports.is_multi_port and imports.needs_extended_float:
        exported.append("ExtendedFloat")
    if not imports.is_multi_port or imports.needs_extended_float:
        lines.append(f"from tz_ps_models import {', '.join(exported)}")
    if imports.is_multi_port:
        lines += ["", "from tz_ps_pypsa._multiport import MultiPortComponentModel"]
    return lines


def _model_module(
    stem: str,
    list_name: str,
    attributes: list[Attribute],
    header: str,
    expansion: PortExpansion | None = None,
) -> str:
    """Emit one component type's module."""
    inputs = [a for a in attributes if a.is_input]
    series = _series_fields(inputs)
    imports = _ModuleImports(
        is_multi_port=expansion is not None,
        has_series_field=bool(series),
        uses_extended_float=any(
            _python_type(a, interpret_default(a.default)) == "ExtendedFloat" for a in inputs
        ),
    )
    base_class = "MultiPortComponentModel" if expansion is not None else "ComponentModel"
    lines = [
        header,
        f'"""{stem} component model (input fields only)."""',
        "",
        *_import_lines(imports),
        "",
        "",
        f"class {stem}({base_class}):",
        f'    """{stem} write model; exact validation happens server-side against the registry."""',
        "",
        # A multi-port type allows extras and then refuses the undeclared ones,
        # because extra="forbid" rejects before any validator could admit them.
        '    model_config = ConfigDict(extra="'
        + ("allow" if expansion is not None else "forbid")
        + '", validate_assignment=True)',
        "",
    ]
    if series:
        lines.append(f"    series_fields: ClassVar[frozenset[str]] = {_frozenset_literal(series)}")
        lines.append("")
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
    if expansion is not None:
        lines += _port_expansion_lines(stem, expansion, inputs)
    lines.append("    @classmethod")
    lines.append("    def list_name(cls) -> str:")
    lines.append(f"        return '{list_name}'")
    lines.append("")
    return "\n".join(lines)


def _component_type_literal(
    stem: str, list_name: str, description: str, parameter_types: list[str]
) -> str:
    """Emit one ComponentType(...) entry for the component_types tuple."""
    lines = [
        "ComponentType(",
        f"    name={stem!r},",
        "    framework_name=FRAMEWORK_NAME,",
        f"    list_name={list_name!r},",
        f"    description={description!r},  # noqa: E501",
    ]
    if parameter_types:
        lines.append("    parameter_types=(")
        for literal in parameter_types:
            lines.append(textwrap.indent(literal, "        ") + ",")
        lines.append("    ),")
    lines.append("),")
    return textwrap.indent("\n".join(lines), "    ")


def _init_module(
    stems: dict[str, str],
    header: str,
    descriptions: dict[str, str],
    parameter_types_by_stem: dict[str, list[str]],
) -> str:
    """Emit the models package __init__ with the discriminated union."""
    lines = [
        header,
        '"""Generated component models and their discriminated union."""',
        "from __future__ import annotations",
        "",
        "from typing import Annotated, Any, TypeAlias",
        "",
        "from pydantic import Field, TypeAdapter",
        "from tz_ps_models import ComponentModel, ComponentType",
        "from tz_ps_models.parameter import ParameterType, ValueType",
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

    lines += [
        _component_type_literal(
            stem, stems[stem], descriptions[stem], parameter_types_by_stem[stem]
        )
        for stem in stems
    ]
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
    parameter_types_by_stem: dict[str, list[str]] = {}
    parameter_specs: dict[str, tuple[str, bool]] = {}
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
        expansion = PortExpansion.from_registry(component.get("port_expansion"))
        files[f"{_snake(stem)}.py"] = _model_module(stem, list_name, attributes, header, expansion)
        descriptions[stem] = component["description"]
        parameter_attributes = [a for a in attributes if a.name not in _IDENTITY_FIELDS]
        for attr in parameter_attributes:
            spec = _parameter_type_spec(attr)
            existing = parameter_specs.setdefault(attr.name, spec)
            if existing != spec:
                raise ValueError(
                    f"conflicting ParameterType definition for {attr.name!r} across component "
                    f"types: {existing} != {spec}"
                )
        parameter_types_by_stem[stem] = [_parameter_type_literal(a) for a in parameter_attributes]
    files["__init__.py"] = _init_module(stems, header, descriptions, parameter_types_by_stem)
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
