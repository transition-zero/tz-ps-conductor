"""The runtime pydantic class for each Calliope component type.

Built from the registry rather than generated, so a bracketed attribute cannot be a field:
each class allows extras and refuses any that is not a member of a declared family,
coerced as its family's base field is.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from functools import cache
from typing import Any, ClassVar, Literal, Self

from pydantic import (
    ConfigDict,
    StrictBool,
    TypeAdapter,
    ValidationError,
    create_model,
    model_validator,
)
from pydantic_core import InitErrorDetails, PydanticCustomError
from tz_ps_models import ComponentModel, ComponentType, ExtendedFloat, PortFamily
from tz_ps_models.parameter import ParameterType, SeriesSupport, ValueType
from tz_ps_models.values import is_series_value

from tz_ps_calliope.attribute_names import (
    AttributeName,
    AttributeNameError,
    parse_attribute_name,
)
from tz_ps_calliope.component_types import UNNAMEABLE_DIMENSIONS
from tz_ps_calliope.registry import Registry


class CalliopeComponent(ComponentModel):
    model_config = ConfigDict(extra="allow", validate_assignment=True)

    families: ClassVar[Mapping[str, PortFamily]] = {}
    """Every family the type declares, input and output, by name."""

    unnameable_dimensions: ClassVar[frozenset[str]] = frozenset()

    @classmethod
    def can_hold_series(cls, name: str) -> bool:
        if super().can_hold_series(name):
            return True
        family = cls._find_input_family(name)
        return family is not None and super().can_hold_series(family.base)

    @classmethod
    def can_hold_attribute(cls, name: str) -> bool:
        return super().can_hold_attribute(name) or cls._find_input_family(name) is not None

    @classmethod
    def _find_input_family(cls, name: str) -> PortFamily | None:
        try:
            parsed = parse_attribute_name(name)
        except AttributeNameError:
            return None
        family = cls.families.get(parsed.family) if parsed.is_bracketed else None
        return family if family is not None and family.input else None

    @model_validator(mode="after")
    def _validate_bracketed_attributes(self) -> Self:
        self._validate_each_attribute_name()
        return self

    def model_copy(self, *, update: Mapping[str, Any] | None = None, deep: bool = False) -> Any:
        """Pydantic checks no ``update``, so a refused name would otherwise reach the
        wire and fail only when the network is loaded back."""
        copied: CalliopeComponent = super().model_copy(update=update, deep=deep)
        copied._validate_each_attribute_name()
        return copied

    def _validate_each_attribute_name(self) -> None:
        errors = [*self._list_extra_errors(), *self._list_unmapped_errors()]
        if errors:
            raise ValidationError.from_exception_data(type(self).__name__, errors)

    def _list_extra_errors(self) -> list[InitErrorDetails]:
        extras = self.__pydantic_extra__
        if not extras:
            return []
        errors: list[InitErrorDetails] = []
        for name in list(extras):
            error = self._validate_extra(extras, name)
            if error is not None:
                # validate_assignment re-runs this after the write, so a refused value is
                # already held; left there it reaches the wire.
                del extras[name]
                errors.append(error)
        return errors

    def _validate_extra(self, extras: dict[str, Any], name: str) -> InitErrorDetails | None:
        value = extras[name]
        try:
            parsed = parse_attribute_name(name)
        except AttributeNameError as error:
            return _build_error(name, value, _describe_grammar_error(error))
        if not parsed.is_bracketed:
            return _build_forbidden_error(name, value)
        reason = self._find_family_refusal(parsed) or self._find_naming_refusal(parsed)
        if reason is not None:
            return _build_error(name, value, reason)
        return self._coerce_member(extras, name, parsed.family)

    def _find_family_refusal(self, parsed: AttributeName) -> str | None:
        family = type(self).families.get(parsed.family)
        if family is None:
            return f"names no declared family: {parsed.family!r}"
        if not family.input:
            return f"is a member of the output {parsed.family!r}, which only a solve writes"
        return None

    def _find_naming_refusal(self, parsed: AttributeName) -> str | None:
        unnameable = sorted(parsed.dimension_names & type(self).unnameable_dimensions)
        if unnameable:
            return f'"{unnameable[0]}" may not be named on {self.component_type}'
        if not parsed.is_canonical:
            return f'use the canonical spelling "{parsed.spell()}"'
        return None

    def _coerce_member(
        self, extras: dict[str, Any], name: str, family: str
    ) -> InitErrorDetails | None:
        value = extras[name]
        if is_series_value(value):
            # The base class checks a series against can_hold_series and normalises it.
            return None
        try:
            extras[name] = _build_member_adapter(type(self), family).validate_python(value)
        except ValidationError as invalid:
            reason = invalid.errors()[0]["msg"]
            return _build_error(name, value, f"must hold what {family} holds: {reason}")
        return None

    def _list_unmapped_errors(self) -> list[InitErrorDetails]:
        errors: list[InitErrorDetails] = []
        for key in list(self.unmapped):
            reason = self._find_unmapped_refusal(key)
            if reason is not None:
                errors.append(_build_error(key, self.unmapped.pop(key), reason, ("unmapped", key)))
        return errors

    def _find_unmapped_refusal(self, key: str) -> str | None:
        try:
            parsed = parse_attribute_name(key)
        except AttributeNameError as error:
            return _describe_grammar_error(error)
        return self._find_naming_refusal(parsed)


def _describe_grammar_error(error: AttributeNameError) -> str:
    return f"does not follow the label grammar family[dimension=label,...]: {error}"


def _build_error(
    name: str, value: Any, reason: str, location: tuple[str, ...] | None = None
) -> InitErrorDetails:
    return InitErrorDetails(
        type=PydanticCustomError("attribute_name", "{reason}", {"reason": reason}),
        loc=location or (name,),
        input=value,
    )


def _build_forbidden_error(name: str, value: Any) -> InitErrorDetails:
    return InitErrorDetails(
        type=PydanticCustomError("extra_forbidden", "Extra inputs are not permitted"),
        loc=(name,),
        input=value,
    )


# Built once per family: validate_assignment re-runs the check on every write, and
# building a TypeAdapter compiles a core schema each time.
@cache
def _build_member_adapter(
    component_class: type[CalliopeComponent], family: str
) -> TypeAdapter[Any]:
    annotation = component_class.model_fields[family].annotation
    if annotation is None:
        raise ValueError(f"family {family!r} of {component_class.__name__} has no annotation")
    return TypeAdapter(annotation)


def build_component_class(
    component_type: ComponentType, registry: Registry
) -> type[CalliopeComponent]:
    type_literal: Any = Literal[component_type.name]
    fields: dict[str, Any] = {
        "component_type": (type_literal, component_type.name),
        **{
            parameter.name: _build_field(parameter, registry)
            for parameter in component_type.parameter_types
            if not parameter.is_output_field
        },
    }
    component_class: type[CalliopeComponent] = create_model(
        component_type.name,
        __base__=CalliopeComponent,
        **fields,
    )
    component_class.series_fields = component_type.series_fields
    component_class.families = {family.name: family for family in component_type.port_families}
    component_class.unnameable_dimensions = UNNAMEABLE_DIMENSIONS[component_type.name]
    return component_class


def _build_field(parameter: ParameterType, registry: Registry) -> tuple[Any, Any]:
    annotation = _build_annotation(parameter, registry)
    if parameter.required:
        return (annotation, ...)
    return (annotation | None, None)


def _build_annotation(parameter: ParameterType, registry: Registry) -> Any:
    entry = registry.entries.get(parameter.name)
    if entry is not None and entry.one_of:
        return Literal[entry.one_of]
    match parameter.value_type:
        case ValueType.FLOAT if parameter.series_support is SeriesSupport.OPTIONAL:
            return ExtendedFloat | Sequence[ExtendedFloat]
        case ValueType.FLOAT:
            return ExtendedFloat
        case ValueType.BOOL:
            return StrictBool
        case ValueType.INT:
            return int
        case _:
            return str
