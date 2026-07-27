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


def _model_class_for(component_type: ComponentType) -> type[ComponentModel]:
    model_cls = getattr(models, component_type.name, None)
    if not (isinstance(model_cls, type) and issubclass(model_cls, ComponentModel)):
        raise ValueError(f"No generated model for component type {component_type.name!r}")
    return model_cls


def parameters_for_component_type(component_type: ComponentType) -> list[ParameterType]:
    """All ParameterTypes for a component type.

    Prefer the ParameterTypes carried on the ComponentType: they are projected
    from the pinned registry at codegen and know each attribute's
    series-capability (`supports_series`) and whether it is a solver output
    (`is_output_field`). Fall back to deriving one per non-identity model field
    only for a ComponentType that carries none, where capability is unknown.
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
