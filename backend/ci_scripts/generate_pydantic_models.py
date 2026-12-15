"""Generate Pydantic component models from the PyPSA component registry.

One Pydantic model per component type with at least one input field,
emitted as committed source under ``libs/tz_ps_pypsa/src/tz_ps_pypsa/models/``,
plus a generated ``__init__`` exposing a discriminated union.

Rules applied mechanically (see issue #25):

  - ``component_type: Literal["<token>"] = "<token>"`` per model; the
    package ``__init__`` builds ``Component`` discriminated on it
  - registry defaults are documentation (``json_schema_extra``), never
    Pydantic defaults -- optional fields are ``<type> | None = None`` and
    sparse wire bodies come from ``ComponentModel.serialize_write_body``
  - a numeric field is a ``float``, and one that may vary over time is
    ``float | FloatArray``; a non-finite number is a float in memory
  - a field is a required model field only when its registry status is
    required AND it has no default (``Attribute.is_required_input``);
    required-with-default fields (Line.r, Transformer.model) are filled by
    the framework and must stay omittable

Emitted modules are piped through ``ruff format`` so the committed output is
format-stable by construction, and must satisfy ``ruff check`` as written;
``--check`` formats a scratch copy before comparing. The output is committed
and never hand-edited. CI runs with ``--check`` and fails on drift.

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
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from tz_ps_models import (
    ComponentModel,
    FieldReference,
    ParameterGroup,
    ReferenceKind,
    ReferenceStrength,
    build_group_order,
)
from tz_ps_pypsa.registry import allowed_values, attribute_groups, field_names
from tz_ps_pypsa.registry.type_display import DISPLAY_BY_URL_TOKEN
from tz_ps_pypsa.registry.vocabulary import (
    SERIES_CAPABLE_TYPES,
    UNSET,
    Attribute,
    FieldType,
    find_default_rank,
    parse_attributes,
    parse_capacities,
    parse_curve_axes,
    parse_curve_capacities,
    parse_curve_fields,
    parse_default,
    parse_one_sign_curves,
    parse_unit,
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


def _python_type(attr: Attribute) -> str:
    """The annotation for one field. Exhaustive over FieldType, no catch-all."""
    match attr.type:
        case FieldType.FLOAT | FieldType.STATIC:
            return "float"
        case FieldType.STATIC_OR_SERIES | FieldType.STATIC_OR_PIECEWISE_OR_SERIES:
            # A static-or-series field holds a scalar or a per-timestep sequence,
            # so the annotation admits both; the network stores an assigned
            # sequence and projects it as a Parameter.
            return "float | FloatArray"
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
    if attr.type in SERIES_CAPABLE_TYPES:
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


def _field_annotation(attr: Attribute, *, takes_a_curve: bool) -> str:
    annotation = _python_type(attr)
    if takes_a_curve:
        # A mapping of x to y is how a caller writes a curve. It is an input
        # form only: ``ComponentModel`` lifts it into a curve ``Parameter`` and
        # clears the field, because a field holds one sequence and a curve is two.
        annotation += " | CurvePoints"
    if not attr.is_required_input:
        annotation += " | None"
    return annotation


def _field_lines(attr: Attribute, *, takes_a_curve: bool = False) -> list[str]:
    """Emit one model field: annotation plus Field(...) metadata."""
    default = parse_default(attr.default)
    annotation = _field_annotation(attr, takes_a_curve=takes_a_curve)
    required = attr.is_required_input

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
    return sorted(a.name for a in inputs if a.type in SERIES_CAPABLE_TYPES)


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
        case (
            FieldType.FLOAT
            | FieldType.STATIC
            | FieldType.STATIC_OR_SERIES
            | FieldType.STATIC_OR_PIECEWISE_OR_SERIES
            | FieldType.SERIES
        ):
            return "FLOAT"


_IDENTITY_FIELDS = ("name", "component_type")


def _series_support(attr: Attribute) -> str:
    """The SeriesSupport member for a field. Exhaustive over FieldType, no catch-all."""
    match attr.type:
        case FieldType.STATIC_OR_SERIES | FieldType.STATIC_OR_PIECEWISE_OR_SERIES:
            return "OPTIONAL"
        case FieldType.SERIES:
            return "REQUIRED"
        case (
            FieldType.FLOAT
            | FieldType.INT
            | FieldType.BOOLEAN
            | FieldType.STRING
            | FieldType.STATIC
            | FieldType.GEOMETRY
        ):
            return "NONE"


def _display_name(stem: str, name: str) -> str:
    named = field_names.DISPLAY_NAME_OVERRIDES.get((stem, name))
    if named is None:
        named = field_names.DISPLAY_NAMES.get(name)
    return named if named is not None else name.replace("_", " ").title()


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


_BUS = FieldReference(
    kind=ReferenceKind.COMPONENT, component_types=("Bus",), strength=ReferenceStrength.REQUIRED
)

# The registry declares no references, so they are kept here. A key with no component
# type applies to every type declaring the field; a typed key wins over it.
FIELD_REFERENCES: dict[tuple[str | None, str], FieldReference] = {
    (None, "bus"): _BUS,
    (None, "bus0"): _BUS,
    (None, "bus1"): _BUS,
    ("GlobalConstraint", "bus"): _BUS.model_copy(update={"strength": ReferenceStrength.ADVISORY}),
    (None, "carrier"): FieldReference(
        kind=ReferenceKind.COMPONENT,
        component_types=("Carrier",),
        strength=ReferenceStrength.ADVISORY,
    ),
    ("Line", "type"): FieldReference(
        kind=ReferenceKind.COMPONENT,
        component_types=("LineType",),
        strength=ReferenceStrength.REQUIRED,
        also_catalogue=True,
    ),
    ("Transformer", "type"): FieldReference(
        kind=ReferenceKind.COMPONENT,
        component_types=("TransformerType",),
        strength=ReferenceStrength.REQUIRED,
        also_catalogue=True,
    ),
    ("Shape", "idx"): FieldReference(
        kind=ReferenceKind.COMPONENT,
        type_from_field="component",
        strength=ReferenceStrength.ADVISORY,
    ),
    ("GlobalConstraint", "carrier_attribute"): FieldReference(
        kind=ReferenceKind.ATTRIBUTE, component_type="Carrier"
    ),
}

PORT_FAMILY_REFERENCES: dict[tuple[str | None, str], FieldReference] = {(None, "bus"): _BUS}


def _find_reference(
    table: dict[tuple[str | None, str], FieldReference], stem: str, name: str
) -> FieldReference | None:
    return table.get((stem, name), table.get((None, name)))


def find_field_reference(stem: str, field: str) -> FieldReference | None:
    return _find_reference(FIELD_REFERENCES, stem, field)


def find_port_family_reference(stem: str, family: str) -> FieldReference | None:
    return _find_reference(PORT_FAMILY_REFERENCES, stem, family)


def _reference_literal(reference: FieldReference) -> str:
    arguments = [f"kind=ReferenceKind.{reference.kind.name}"]
    if reference.component_types:
        names = ", ".join(_literal(name) for name in reference.component_types)
        arguments.append(f"component_types=({names},)")
    for name in ("type_from_field", "component_type"):
        value = getattr(reference, name)
        if value is not None:
            arguments.append(f"{name}={_literal(value)}")
    if reference.strength is not None:
        arguments.append(f"strength=ReferenceStrength.{reference.strength.name}")
    if reference.also_catalogue:
        arguments.append("also_catalogue=True")
    return f"FieldReference({', '.join(arguments)})"


# The outputs PyPSA solves as a decision variable of the linopy model, or as a linear
# function of one (a link's p1 is minus the efficiency times its p; a line's or
# transformer's p0 is its s and p1 is minus s). Every other output is a result.
_VARIABLE_OUTPUTS: dict[str, frozenset[str]] = {
    "Generator": frozenset({"p"}),
    "Line": frozenset({"p0", "p1"}),
    "Link": frozenset({"p0", "p1"}),
    "StorageUnit": frozenset({"p_dispatch", "p_store", "state_of_charge"}),
    "Store": frozenset({"e", "p"}),
    "Transformer": frozenset({"p0", "p1"}),
}


def _find_kind(stem: str, attr: Attribute, declared: frozenset[str]) -> str:
    """A capacity paired with an ``_extendable`` switch is a variable even where a
    component fixes it."""
    if attr.is_input:
        return "VARIABLE" if f"{attr.name}_extendable" in declared else "INPUT"
    return "VARIABLE" if attr.name in _VARIABLE_OUTPUTS.get(stem, ()) else "RESULT"


def _parameter_type_literal(
    attr: Attribute,
    display_name: str,
    kind: str,
    curve: str | None = None,
    references: str | None = None,
    default_rank: int | None = None,
    group: ParameterGroup | None = None,
    paired_input: str | None = None,
    allowed: tuple[str, ...] | None = None,
) -> str:
    """One ParameterType(...) entry for an attribute of a component type.

    ``is_output_field`` marks a solver output (known to the metamodel but never
    imported); ``series_support`` carries PyPSA's own three-way distinction, so a
    field PyPSA types as `static or series` stays permitted to hold either.
    ``description`` mirrors the model field, so these projected ParameterTypes are the
    framework's single source of truth for a component type's parameters.

    ``series_support`` is emitted only when it is not the field default, which keeps
    it off the three quarters of entries that refuse a series.
    """
    support = _series_support(attr)
    output_field = not attr.is_input
    lines = [
        "ParameterType(",
        f"    name={_literal(attr.name)},",
        "    framework_name=FRAMEWORK_NAME,",
        f"    value_type=ValueType.{_value_type(attr)},",
        f"    display_name={_literal(display_name)},",
    ]
    description = _description(attr)
    if description:
        lines += _parameter_description_lines(description)
    if support != "NONE":
        lines.append(f"    series_support=SeriesSupport.{support},")
    lines.append(f"    is_output_field={output_field},")
    lines.append(f"    kind=AttributeKind.{kind},")
    unit = parse_unit(attr.unit)
    if unit is not None:
        lines.append(f"    unit={_literal(unit)},")
    default = parse_default(attr.default)
    if default is not UNSET:
        lines.append(f"    default={_literal(default)},")
    lines.append(f"    required={attr.is_required_input},")
    if curve is not None:
        lines.append(f"    curve={curve},")
    if references is not None:
        lines.append(f"    references={references},")
    if default_rank is not None:
        lines.append(f"    default_rank={default_rank},")
    if group is not None:
        lines.append(f"    group=ParameterGroup.{group.name},")
    if paired_input is not None:
        lines.append(f"    paired_input={_literal(paired_input)},")
    if allowed is not None:
        choices = "".join(f"SolveOptionChoice(value={_literal(value)})," for value in allowed)
        lines.append(f"    allowed_values=({choices}),")
    lines.append(")")
    return "\n".join(lines)


def _group_attributes(
    stem: str, attributes: list[Attribute]
) -> list[tuple[Attribute, ParameterGroup, str | None]]:
    """Each attribute with its group and paired input, in the order a client lists them.

    An output takes the group of the first of its paired inputs that the type declares, and
    follows it. Within a group the inputs keep registry order, and an output with no paired
    input comes last. Raises on an attribute that has no group.
    """
    declared_inputs = {a.name for a in attributes if a.is_input}
    rows: list[tuple[Attribute, ParameterGroup, str | None]] = []
    for attr in attributes:
        paired = None
        if not attr.is_input:
            candidates = attribute_groups.PAIRED_INPUTS.get(attr.name, ())
            paired = next((name for name in candidates if name in declared_inputs), None)
        source = paired or attr.name
        group = attribute_groups.GROUP_OVERRIDES.get(
            (stem, source), attribute_groups.GROUP_BY_NAME.get(source)
        )
        if group is None:
            raise ValueError(
                f"{stem}.{attr.name}: no attribute group; add {source!r} to "
                "tz_ps_pypsa/registry/attribute_groups.py."
            )
        rows.append((attr, group, paired))

    return build_group_order(
        rows,
        name=lambda r: r[0].name,
        is_input=lambda r: r[0].is_input,
        group=lambda r: r[1],
        paired_input=lambda r: r[2],
    )


def _curve_support_literals(
    component: dict[str, Any], attributes: list[Attribute]
) -> dict[str, str]:
    """A ``CurveSupport(...)`` per field that takes a curve, naming ``scaled_by`` and
    ``one_sign`` only where the registry states them."""
    capable = parse_curve_fields(component, attributes)
    scaled_by = parse_curve_capacities(component, capable)
    one_sign = parse_one_sign_curves(component, capable)
    literals: dict[str, str] = {}
    for field, axis in parse_curve_axes(component, capable).items():
        arguments = [f"x={_literal(axis)}"]
        if field in scaled_by:
            arguments.append(f"scaled_by={_literal(scaled_by[field])}")
        if field in one_sign:
            arguments.append("one_sign=True")
        literals[field] = f"CurveSupport({', '.join(arguments)})"
    return literals


def _field_reference_literal(stem: str, attr: Attribute) -> str | None:
    reference = find_field_reference(stem, attr.name) if attr.is_input else None
    return None if reference is None else _reference_literal(reference)


# Ends every port name pattern, the validator's and each PortFamily.pattern, so the two
# admit the same names. Not $: Python's $ also matches before a final newline, and a
# client reads PortFamily.pattern as ECMAScript, where this anchor means the same.
_END_OF_NAME = r"(?![\s\S])"

_PORT_VALIDATOR = '''    _PORT_ATTRIBUTE: ClassVar[re.Pattern[str]] = re.compile({pattern!r})
    _PORT_BASE: ClassVar[dict[str, str]] = {bases!r}
    _PORT_ADAPTER: ClassVar[dict[str, TypeAdapter[Any]]] = {{}}

    @classmethod
    def _build_port_adapter(cls, family: str) -> TypeAdapter[Any]:
        # Built once per family: validate_assignment re-runs the check on every
        # write, and building a TypeAdapter compiles a core schema each time.
        if family not in cls._PORT_ADAPTER:
            base = cls.model_fields[cls._PORT_BASE[family]]
            assert base.annotation is not None
            cls._PORT_ADAPTER[family] = TypeAdapter(base.annotation)
        return cls._PORT_ADAPTER[family]

    @classmethod
    def can_hold_series(cls, name: str) -> bool:
        """A port attribute is series-capable exactly when its base is.

        PyPSA expands the coefficient into the dynamic attributes, so a
        time-varying efficiency2 is as valid as a time-varying efficiency - and
        no fixed set can name it, since the family is unbounded.
        """
        if super().can_hold_series(name):
            return True
        match = cls._PORT_ATTRIBUTE.match(name)
        return match is not None and super().can_hold_series(cls._PORT_BASE[match.group("family")])

    @classmethod
    def can_hold_attribute(cls, name: str) -> bool:
        return super().can_hold_attribute(name) or cls._PORT_ATTRIBUTE.match(name) is not None

    @classmethod
    def _normalise_curve_base(cls, name: str) -> str:
        """PyPSA folds a suffixed name onto the attribute it expands from to find
        that curve's rules, so efficiency2 is governed by efficiency wherever
        efficiency is. The family is unbounded, so no fixed set can name it.
        """
        match = cls._PORT_ATTRIBUTE.match(name)
        if match is None:
            return name
        return cls._PORT_BASE[match.group("family")]

    def _validate_each_port_attribute(self) -> None:
        extras = self.__pydantic_extra__
        if not extras:
            return
        admitted: dict[str, str] = {{}}
        stray: list[str] = []
        for name in extras:
            match = self._PORT_ATTRIBUTE.match(name)
            if match is None:
                stray.append(name)
            else:
                admitted[name] = match.group("family")
        if stray:
            # validate_assignment re-runs this after the write, so a refused
            # value is already on the model. Left there it reaches the wire, and
            # every later assignment fails again on the same stale name.
            refused = {{name: extras[name] for name in sorted(stray)}}
            for name in stray:
                del extras[name]
            self._raise_attribute_errors(
                [
                    InitErrorDetails(
                        type=PydanticCustomError(
                            "extra_forbidden", "Extra inputs are not permitted"
                        ),
                        loc=(name,),
                        input=value,
                    )
                    for name, value in refused.items()
                ]
            )
        for name, family in admitted.items():
            try:
                extras[name] = self._build_port_adapter(family).validate_python(extras[name])
            except ValidationError as invalid:
                # A standalone adapter reports its own location, so without this
                # the caller is told the value is wrong and never which field.
                refused_value = extras[name]
                del extras[name]
                self._raise_attribute_errors(
                    [
                        InitErrorDetails(
                            type=PydanticCustomError(
                                "port_attribute_type",
                                "expands {{base}} and must match it: {{reason}}",
                                {{
                                    "base": self._PORT_BASE[family],
                                    "reason": invalid.errors()[0]["msg"],
                                }},
                            ),
                            loc=(name,),
                            input=refused_value,
                        )
                    ]
                )

    @model_validator(mode="after")
    def _validate_port_attributes(self) -> "{stem}":
        """PyPSA grows these per network instance, so they cannot be fields.

        A matched attribute is coerced against the field it expands, so a port
        bus is a name and a port coefficient a number, as their bases are.
        """
        self._validate_each_port_attribute()
        return self

    def model_copy(
        self, *, update: Mapping[str, Any] | None = None, deep: bool = False
    ) -> "{stem}":
        """Pydantic applies no validation to ``update``, and extras are allowed
        here, so an undeclared name would otherwise reach the wire and fail only
        when something later tried to load it back.
        """
        # Annotated because the base returns Any: it cannot name the subclass it
        # is copying, and mypy refuses to return an Any from a concrete type.
        copied: {stem} = super().model_copy(update=update, deep=deep)
        copied._validate_each_port_attribute()
        return copied
'''


_INHERITED_FIELD_ANNOTATIONS: dict[str, str] = {"unmapped": "dict[str, MetadataValue]"}


def _validate_inherited_fields(stem: str, emitted: set[str]) -> None:
    base_fields = set(ComponentModel.model_fields)
    unnamed = sorted(base_fields - emitted)
    if unnamed:
        raise ValueError(
            f"{stem}: ComponentModel field(s) {unnamed} are missing from the constructor "
            "stub, so they would lose their type; name them in _INHERITED_FIELD_ANNOTATIONS."
        )
    stale = sorted(set(_INHERITED_FIELD_ANNOTATIONS) - base_fields)
    if stale:
        raise ValueError(
            f"{stem}: _INHERITED_FIELD_ANNOTATIONS names {stale}, which ComponentModel "
            "does not declare, so the stub would accept a keyword pydantic refuses."
        )


def _init_stub_lines(stem: str, inputs: list[Attribute], curve_fields: list[str]) -> list[str]:
    """A constructor signature for mypy, so it accepts ports beyond the declared fields.

    It must stay under ``TYPE_CHECKING``: a real ``__init__`` makes pydantic treat the
    class as having a custom constructor, which changes how it builds instances.
    """
    discriminator = f'component_type: Literal["{stem}"] = ...'
    parameters: dict[str, str] = {}
    for attr in inputs:
        annotation = _field_annotation(attr, takes_a_curve=attr.name in curve_fields)
        default = "" if attr.is_required_input else " = ..."
        parameters[attr.name] = f"{attr.name}: {annotation}{default}"
        if attr.name == "name":
            parameters["component_type"] = discriminator
    parameters.setdefault("component_type", discriminator)
    for name, annotation in _INHERITED_FIELD_ANNOTATIONS.items():
        parameters[name] = f"{name}: {annotation} = ..."
    _validate_inherited_fields(stem, set(parameters))
    return [
        "    if TYPE_CHECKING:",
        "",
        "        def __init__(",
        "            self,",
        "            *,",
        *(f"            {parameter}," for parameter in parameters.values()),
        "            **kwargs: Any,",
        "        ) -> None: ...",
        "",
    ]


def _port_expansion_lines(
    stem: str, expansion: dict[str, Any], inputs: list[Attribute]
) -> list[str]:
    """The validator that admits a declared port family and refuses the rest.

    ``extra="forbid"`` rejects before any model validator runs, so a validator
    cannot admit anything - the direction has to invert. Extras are allowed and
    this refuses the ones the declaration does not cover, raising pydantic's own
    ``extra_forbidden`` code so a genuine typo looks no different to a caller.
    """
    declared = {attr.name for attr in inputs}
    admitted = [
        family for family in expansion["families"] if family["input"] and family["base"] in declared
    ]
    if not admitted:
        # An empty alternation matches the empty string, so "2" would be admitted
        # as a port attribute and then fail looking up an empty family.
        raise ValueError(f"{stem}: port_expansion declares no admissible family")
    bases = {family["name"]: family["base"] for family in admitted}
    # Longest first only matters if one family name is another plus digits -
    # `bus` beside `bus1` would make `bus12` ambiguous. The pattern is anchored,
    # so ordinary prefixes resolve by backtracking either way.
    names = "|".join(re.escape(name) for name in sorted(bases, key=len, reverse=True))
    pattern = f"^(?P<family>{names}){expansion['port_pattern']}{_END_OF_NAME}"
    body = _PORT_VALIDATOR.format(pattern=pattern, bases=bases, stem=stem)
    return body.split("\n")


def _model_module(
    stem: str,
    list_name: str,
    attributes: list[Attribute],
    header: str,
    expansion: dict[str, Any] | None = None,
    curves: list[str] | None = None,
    scaled_by: dict[str, str] | None = None,
    one_sign: frozenset[str] | None = None,
    capacities: frozenset[str] | None = None,
) -> str:
    """Emit one component type's module."""
    inputs = [a for a in attributes if a.is_input]
    series = _series_fields(inputs)
    curve_fields = sorted(curves or ())
    types_import = "from tz_ps_models import ComponentModel" + (", FloatArray" if series else "")
    typing_import = "from typing import ClassVar, Literal"
    lines = [
        header,
        f'"""{stem} component model (input fields only)."""',
        "",
    ]
    if expansion is not None:
        lines.append("import re")
        typing_import = "from typing import TYPE_CHECKING, Any, ClassVar, Literal"
    # One import line: emitting two makes ruff's isort merge them, and the file
    # then no longer matches what the generator produces.
    abstract = [
        name for name, needed in (("Mapping", expansion is not None or bool(scaled_by)),) if needed
    ]
    if abstract:
        lines.append(f"from collections.abc import {', '.join(abstract)}")
    lines += [
        typing_import,
        "",
        "from pydantic import ConfigDict, Field"
        + (", TypeAdapter, ValidationError, model_validator" if expansion is not None else ""),
    ]
    if expansion is not None:
        lines.append("from pydantic_core import InitErrorDetails, PydanticCustomError")
    lines.append(types_import)
    values_imports = (["CurvePoints"] if curve_fields else []) + (
        ["MetadataValue"] if expansion is not None else []
    )
    if values_imports:
        lines.append(f"from tz_ps_models.values import {', '.join(values_imports)}")
    lines += [
        "",
        "",
        f"class {stem}(ComponentModel):",
        f'    """{stem} write model; exact validation happens server-side against the registry."""',
        "",
        # A multi-port type allows extras and then refuses the undeclared ones,
        # because extra="forbid" rejects before any validator could admit them.
        '    model_config = ConfigDict(extra="'
        + ("allow" if expansion is not None else "forbid")
        + '", validate_assignment=True)',
        "",
    ]
    lines.append(f"    url_token: ClassVar[str] = {list_name!r}")
    lines.append("")
    if series:
        lines.append(f"    series_fields: ClassVar[frozenset[str]] = {_frozenset_literal(series)}")
        lines.append("")
    if curve_fields:
        lines.append(
            f"    curve_fields: ClassVar[frozenset[str]] = {_frozenset_literal(curve_fields)}"
        )
        lines.append("")
    if scaled_by:
        literal = repr(dict(sorted(scaled_by.items())))
        lines.append(f"    curve_scaled_by: ClassVar[Mapping[str, str]] = {literal}")
        lines.append("")
        lines.append("    has_curve_reach_rule: ClassVar[bool] = True")
        lines.append("")
        switches = {
            capacity: f"{capacity}_extendable" for capacity in sorted(set(scaled_by.values()))
        }
        missing = set(switches.values()) - {attr.name for attr in inputs}
        if missing:
            raise ValueError(f"{stem}: no input named {sorted(missing)} frees a curve's capacity")
        lines.append(f"    curve_capacity_switches: ClassVar[Mapping[str, str]] = {switches!r}")
        lines.append("")
    if one_sign:
        lines.append(
            f"    curve_one_sign: ClassVar[frozenset[str]] = {_frozenset_literal(sorted(one_sign))}"
        )
        lines.append("")
    if capacities:
        lines.append(
            f"    capacities: ClassVar[frozenset[str]] = {_frozenset_literal(sorted(capacities))}"
        )
        lines.append("")
    discriminator = f'    component_type: Literal["{stem}"] = "{stem}"'
    emitted_discriminator = False
    for attr in inputs:
        lines += _field_lines(attr, takes_a_curve=attr.name in curve_fields)
        if attr.name == "name":  # discriminator sits right after name
            lines.append(discriminator)
            emitted_discriminator = True
    if not emitted_discriminator:  # a type without a name input still needs its Literal
        lines.append(discriminator)
    lines.append("")
    if expansion is not None:
        lines += _init_stub_lines(stem, inputs, curve_fields)
        lines += _port_expansion_lines(stem, expansion, inputs)
    return "\n".join(lines)


def _port_family_literal(stem: str, family: dict[str, Any], expansion: dict[str, Any]) -> str:
    name, first = family["name"], expansion["min_port"]
    pattern = f"^{re.escape(name)}{expansion['port_pattern']}{_END_OF_NAME}"
    arguments = [
        f"name={_literal(name)}",
        f"base={_literal(family['base'])}",
        f"input={family['input']}",
        f"pattern={pattern!r}",
        f"members={json.dumps(f'{name}{first}, {name}{first + 1}, …', ensure_ascii=False)}",
    ]
    reference = find_port_family_reference(stem, family["name"]) if family["input"] else None
    if reference is not None:
        arguments.append(f"references={_reference_literal(reference)}")
    return f"        PortFamily({', '.join(arguments)}),"


def _display_literal(stem: str, list_name: str) -> str:
    display = DISPLAY_BY_URL_TOKEN.get(list_name)
    if display is None:
        raise ValueError(
            f"{stem}: no display for {list_name!r}; add it to tz_ps_pypsa/registry/type_display.py."
        )
    parent = "" if display.parent is None else f", parent={display.parent!r}"
    return (
        "ComponentTypeDisplay("
        f"glyph=TypeGlyph.{display.glyph.name}, "
        f"rank={display.rank}, "
        f"visibility=TypeVisibility.{display.visibility.name}, "
        f"section=ComponentTypeSection(slug=TypeSection.{display.section.slug.name}, "
        f"rank={display.section.rank}){parent})"
    )


def _component_type_literal(
    stem: str,
    list_name: str,
    description: str,
    parameter_types: list[str],
    expansion: dict[str, Any] | None,
) -> str:
    """Emit one ComponentType(...) entry for the component_types tuple."""
    lines = [
        "ComponentType(",
        f"    name={stem!r},",
        "    framework_name=FRAMEWORK_NAME,",
        f"    url_token={list_name!r},",
        f"    description={description!r},  # noqa: E501",
        f"    display={_display_literal(stem, list_name)},",
    ]
    if expansion is not None:
        lines.append("    port_families=(")
        lines += [_port_family_literal(stem, family, expansion) for family in expansion["families"]]
        lines.append("    ),")
    if parameter_types:
        lines.append("    parameter_types=(")
        for literal in parameter_types:
            lines.append(textwrap.indent(literal, "        ") + ",")
        lines.append("    ),")
    lines.append("),")
    return textwrap.indent("\n".join(lines), "    ")


_OPTIONAL_PARAMETER_IMPORTS = {
    "CurveSupport": "CurveSupport(",
    "FieldReference": "FieldReference(",
    "ReferenceKind": "ReferenceKind.",
    "ReferenceStrength": "ReferenceStrength.",
}


def _parameter_import_line(emitted: str) -> str:
    """Imports only what ``emitted`` uses: ruff refuses an unused import, and the
    output must pass ``ruff check`` as written."""
    used = {name for name, marker in _OPTIONAL_PARAMETER_IMPORTS.items() if marker in emitted}
    names = sorted(used | {"ParameterGroup", "ParameterType", "SeriesSupport", "ValueType"})
    return f"from tz_ps_models.parameter import {', '.join(names)}"


def _init_module(
    stems: dict[str, str],
    header: str,
    descriptions: dict[str, str],
    parameter_types_by_stem: dict[str, list[str]],
    expansions: dict[str, dict[str, Any] | None],
) -> str:
    """Emit the models package __init__ with the discriminated union."""
    component_types = [
        _component_type_literal(
            stem,
            stems[stem],
            descriptions[stem],
            parameter_types_by_stem[stem],
            expansions[stem],
        )
        for stem in stems
    ]
    emitted = "\n".join(component_types)
    lines = [
        header,
        '"""Generated component models and their discriminated union."""',
        "from __future__ import annotations",
        "",
        "from typing import Annotated, Any, TypeAlias",
        "",
        "from pydantic import Field, TypeAdapter",
        "from tz_ps_models import ComponentModel, ComponentType, ComponentTypeDisplay"
        + ", ComponentTypeSection"
        + (", PortFamily" if "PortFamily(" in emitted else "")
        + ", TypeGlyph, TypeSection, TypeVisibility",
        "from tz_ps_models.expressions import AttributeKind",
        _parameter_import_line(emitted),
        *(
            ["from tz_ps_models.solve_options import SolveOptionChoice"]
            if "SolveOptionChoice(" in emitted
            else []
        ),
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
        "def parse_component(metadata: dict[str, Any]) -> ComponentModel:",
        "    return _COMPONENT_ADAPTER.validate_python(metadata)",
        "",
        "component_types = (",
    ]

    lines += component_types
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


def build(
    registry: dict[str, Any], *, allowed: Mapping[tuple[str, str], tuple[str, ...]]
) -> dict[str, str]:
    """Return {relative filename: content} for every generated module.

    ``allowed`` holds each input's allowed values, keyed by component type and attribute.
    """
    header = _header(registry["source"], registry["content_hash"])
    files: dict[str, str] = {}
    stems: dict[str, str] = {}
    descriptions: dict[str, str] = {}
    parameter_types_by_stem: dict[str, list[str]] = {}
    expansions: dict[str, dict[str, Any] | None] = {}
    parameter_specs: dict[str, str] = {}
    inputs: set[tuple[str, str]] = set()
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
        expansions[stem] = component.get("port_expansion")
        capable = parse_curve_fields(component, attributes)
        files[f"{_snake(stem)}.py"] = _model_module(
            stem,
            list_name,
            attributes,
            header,
            expansions[stem],
            sorted(capable),
            parse_curve_capacities(component, capable),
            parse_one_sign_curves(component, capable),
            parse_capacities(component, attributes),
        )
        descriptions[stem] = component["description"]
        parameter_attributes = [a for a in attributes if a.name not in _IDENTITY_FIELDS]
        for attr in parameter_attributes:
            # The value type is all that must mean the same thing on every component
            # type. Status and series capability legitimately differ between them,
            # and each ComponentType carries its own.
            spec = _value_type(attr)
            existing = parameter_specs.setdefault(attr.name, spec)
            if existing != spec:
                raise ValueError(
                    f"conflicting value type for {attr.name!r} across component "
                    f"types: {existing} != {spec}"
                )
        curves = _curve_support_literals(component, attributes)
        declared = frozenset(a.name for a in attributes)
        parameter_types_by_stem[stem] = [
            _parameter_type_literal(
                a,
                _display_name(stem, a.name),
                _find_kind(stem, a, declared),
                curves.get(a.name),
                _field_reference_literal(stem, a),
                find_default_rank(stem, a),
                group,
                paired_input,
                allowed.get((stem, a.name)),
            )
            for a, group, paired_input in _group_attributes(stem, parameter_attributes)
        ]
        inputs |= {(stem, a.name) for a in parameter_attributes if a.is_input}
    unused = sorted(set(allowed) - inputs)
    if unused:
        raise ValueError(
            f"allowed values name inputs the registry does not declare: {unused}; "
            "PyPSA may have renamed them."
        )
    files["__init__.py"] = _init_module(
        stems, header, descriptions, parameter_types_by_stem, expansions
    )
    return files


def _write_formatted(files: dict[str, str], out: Path) -> None:
    """Write the generated modules and normalise them with ruff format.

    Format only. `ruff check --fix` would have to run in the scratch directory the
    drift check builds, where `tz_ps_pypsa` is not first-party and isort regroups
    the imports, so every comparison would fail. The emitted source has to satisfy
    `ruff check` as written instead.
    """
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
    files = build(registry, allowed=allowed_values.ALLOWED_VALUES)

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
