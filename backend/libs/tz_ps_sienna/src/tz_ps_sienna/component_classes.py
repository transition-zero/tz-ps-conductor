"""The runtime pydantic class for each Sienna component type, built from the registry.

Every field is optional, as a write model: what a write of the document needs is checked
when the network is written, not when one value is set.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any, ClassVar, Literal, Self

from pydantic import (
    ConfigDict,
    StrictBool,
    ValidationError,
    ValidationInfo,
    create_model,
    model_validator,
)
from pydantic_core import InitErrorDetails, PydanticCustomError
from tz_ps_models import ComponentModel, ComponentType, ExtendedFloat
from tz_ps_models.parameter import ParameterType, ValueType
from tz_ps_models.values import is_series_value

from tz_ps_sienna.attribute_forms import list_enum_values
from tz_ps_sienna.component_types import (
    FAMILY_BASES,
    SERIES_FAMILY,
    SERIES_INFO,
    SERIES_INFO_FAMILIES,
    SERIES_INFO_FIELDS,
)


class SiennaComponent(ComponentModel):
    # Extras are allowed so that a member of the series families can be held; the validator
    # below refuses every other one.
    model_config = ConfigDict(extra="allow", validate_assignment=True)

    outputs: ClassVar[frozenset[str]] = frozenset()

    @classmethod
    def can_hold_series(cls, name: str) -> bool:
        return super().can_hold_series(name) or _is_series_member(name)

    @classmethod
    def can_hold_attribute(cls, name: str) -> bool:
        return (
            super().can_hold_attribute(name)
            or _is_series_member(name)
            or _find_series_info_type(name) is not None
        )

    @model_validator(mode="after")
    def _validate_extras(self) -> Self:
        extras = self.__pydantic_extra__ or {}
        errors = [
            error
            for name in list(extras)
            # An output a solve wrote is held as an extra; a write of one is refused before.
            if name not in type(self).outputs
            and (error := _find_extra_error(name, extras[name])) is not None
        ]
        if errors:
            # Assignment validates after the write, so a refused value is already held;
            # left there it would reach the wire.
            for error in errors:
                extras.pop(str(error["loc"][0]), None)
            raise ValidationError.from_exception_data(type(self).__name__, errors)
        return self

    @model_validator(mode="before")
    @classmethod
    def _validate_no_outputs(cls, data: Any, info: ValidationInfo) -> Any:
        """Before the base class's own checks, which would refuse an output as an attribute
        that takes no series, without saying that a solve writes it.

        An assignment passes every held value, outputs a solve wrote included, so then only
        the assigned field is checked.
        """
        if not isinstance(data, Mapping):
            return data
        names = data if info.field_name is None else (info.field_name,)
        written = sorted(name for name in names if name in cls.outputs)
        if written:
            raise ValidationError.from_exception_data(
                cls.__name__,
                [
                    InitErrorDetails(
                        type=PydanticCustomError(
                            "output", "is an output, which only a solve writes"
                        ),
                        loc=(name,),
                        input=data[name],
                    )
                    for name in written
                ],
            )
        return data


_SERIES_MEMBER = re.compile(SERIES_FAMILY.pattern)
_SERIES_INFO_MEMBERS = tuple(
    (re.compile(family.pattern), SERIES_INFO_FIELDS[family.name.removeprefix(f"{SERIES_INFO}_")])
    for family in SERIES_INFO_FAMILIES
)
_PYTHON_TYPES = {ValueType.INT: int, ValueType.STRING: str}


def _is_series_member(name: str) -> bool:
    return _SERIES_MEMBER.fullmatch(name) is not None


def _find_series_info_type(name: str) -> ValueType | None:
    return next((held for member, held in _SERIES_INFO_MEMBERS if member.fullmatch(name)), None)


def _find_extra_error(name: str, value: Any) -> InitErrorDetails | None:
    info_type = _find_series_info_type(name)
    if info_type is not None:
        return _find_series_info_error(name, value, info_type)
    if not _is_series_member(name):
        return _build_error("extra_forbidden", "Extra inputs are not permitted", name, value)
    if is_series_value(value):
        return None
    return _build_error("series_only", "holds a series, one value per timestep", name, value)


def _find_series_info_error(name: str, value: Any, info_type: ValueType) -> InitErrorDetails | None:
    expected = _PYTHON_TYPES[info_type]
    # bool is an int to Python, and never an association id.
    if isinstance(value, expected) and not isinstance(value, bool):
        return None
    return _build_error("series_info_type", f"holds one {info_type.value}", name, value)


def _build_error(kind: str, message: str, name: str, value: Any) -> InitErrorDetails:
    return InitErrorDetails(type=PydanticCustomError(kind, message), loc=(name,), input=value)


def build_component_class(
    component_type: ComponentType, registry: Mapping[str, Any]
) -> type[SiennaComponent]:
    schema = registry["modelled_types"][component_type.name]["schema"]
    definitions = registry["definitions"]
    type_literal: Any = Literal[component_type.name]
    fields: dict[str, Any] = {
        "component_type": (type_literal, component_type.name),
        **{
            parameter.name: (
                _build_annotation(
                    parameter, schema["properties"].get(parameter.name, {}), definitions
                )
                | None,
                None,
            )
            for parameter in component_type.parameter_types
            if not parameter.is_output_field and parameter.name not in FAMILY_BASES
        },
    }
    component_class: type[SiennaComponent] = create_model(
        component_type.name, __base__=SiennaComponent, **fields
    )
    component_class.series_fields = component_type.series_fields
    component_class.outputs = frozenset(
        parameter.name for parameter in component_type.parameter_types if parameter.is_output_field
    )
    return component_class


def _build_annotation(
    parameter: ParameterType, body: Mapping[str, Any], definitions: Mapping[str, Any]
) -> Any:
    allowed = list_enum_values(body, definitions)
    if allowed:
        return Literal[allowed]
    match parameter.value_type:
        case ValueType.FLOAT:
            return ExtendedFloat
        case ValueType.INT:
            return int
        case ValueType.BOOL:
            return StrictBool
        case _:
            return str
