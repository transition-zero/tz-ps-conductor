"""Derives ParameterType lists from the generated per-component models.

Hand-written (unlike tz_ps_pypsa.models) -- reflects whatever fields the
generated models currently expose rather than re-deriving from the registry.
Since generate_pydantic_models.py only projects input attributes onto those
models today, every ParameterType produced here is an input field.
"""

from __future__ import annotations

from typing import Any, get_args

from tz_ps_models.component import ComponentModel, ComponentType
from tz_ps_models.parameter import ParameterType, ValueType

import tz_ps_pypsa.models as models
from tz_ps_pypsa._constants import FRAMEWORK_NAME

_IDENTITY_FIELDS = ("name", "component_type")

_VALUE_TYPE_BY_TYPE: dict[type, ValueType] = {
    bool: ValueType.BOOL,
    int: ValueType.INT,
    float: ValueType.FLOAT,
    str: ValueType.STRING,
}
"""Ordering matters: bool must be checked before int, since bool is an int
subclass and would otherwise never match (see tz_ps_models/types.py)."""


def _value_type_for(annotation: Any) -> ValueType:
    """Map a model field's annotation to a ValueType, unwrapping `X | None`.

    `ExtendedFloat | None` flattens at runtime to `(float, Literal[...],
    NoneType)`; the Literal sentinel isn't a `type` instance so it's dropped,
    leaving `float`.
    """
    candidates = {arg for arg in get_args(annotation) if isinstance(arg, type)}
    if not candidates and isinstance(annotation, type):
        candidates = {annotation}
    for py_type, value_type in _VALUE_TYPE_BY_TYPE.items():
        if py_type in candidates:
            return value_type
    raise ValueError(f"Cannot map annotation {annotation!r} to a ValueType")


def _display_name_for(field_name: str) -> str:
    return field_name.replace("_", " ").title()


def model_class_or_none(component_type: ComponentType) -> type[ComponentModel] | None:
    """The generated model class for a component type, or None if there is none."""
    model_cls = getattr(models, component_type.name, None)
    if isinstance(model_cls, type) and issubclass(model_cls, ComponentModel):
        return model_cls
    return None


def _model_class_for(component_type: ComponentType) -> type[ComponentModel]:
    model_cls = model_class_or_none(component_type)
    if model_cls is None:
        raise ValueError(f"No generated model for component type {component_type.name!r}")
    return model_cls


def parameters_for_component_type(component_type: ComponentType) -> list[ParameterType]:
    """All ParameterTypes for a component type.

    If the ComponentType already carries its ParameterTypes, return those: they
    are built from the pinned registry at codegen, so they know which attributes
    can vary over time (`supports_series`) and which are solver outputs
    (`is_output_field`). Only when it carries none — a framework without codegen —
    fall back to reflecting one ParameterType off each non-identity model field;
    that path has no capability information, so both flags default to False.

    Impact: the answer is only as complete as the ComponentType you pass in. A
    registry-sourced one is complete. A hand-built or lossily-deserialized PyPSA
    ComponentType that arrives without its parameter_types takes the fallback and
    silently reports every attribute as non-series and non-output.
    """
    if component_type.framework_name.strip().lower() != FRAMEWORK_NAME.strip().lower():
        raise ValueError(f"Invalid component type for {FRAMEWORK_NAME} framework")
    if component_type.parameter_types:
        # Copy so callers cannot mutate the framework's canonical ParameterTypes
        # (NamedModel permits attribute assignment; the reflection path below
        # likewise returns freshly built instances).
        return [pt.model_copy() for pt in component_type.parameter_types]
    model_cls = _model_class_for(component_type)
    return [
        ParameterType(
            name=field_name,
            framework_name=FRAMEWORK_NAME,
            value_type=_value_type_for(field.annotation),
            display_name=_display_name_for(field_name),
            description=field.description or "",
            is_output_field=False,
        )
        for field_name, field in model_cls.model_fields.items()
        if field_name not in _IDENTITY_FIELDS
    ]
