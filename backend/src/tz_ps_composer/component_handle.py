from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING, Generic, Self, TypeVar

from pydantic import ValidationError
from tz_ps_models import (
    AttributeFailure,
    ComponentModel,
    ExtendedFloat,
    Parameter,
    ValueShapeError,
    get_series_fields,
)
from tz_ps_models.errors import AttributeCollisionError, ValueCountError
from tz_ps_models.parameter import ValueKind
from tz_ps_models.values import (
    CurvePoints,
    Refusal,
    is_curve_value,
    is_series_value,
    normalise_curve,
    normalise_series,
    normalise_written_value,
    validate_written_breakpoints,
)

from tz_ps_composer.errors import ComponentNotFoundError

if TYPE_CHECKING:
    from tz_ps_composer.network import Network


_ComponentT_co = TypeVar("_ComponentT_co", bound=ComponentModel, covariant=True)


def build_value_shape_error(
    component_type: str, name: str, failures: Sequence[AttributeFailure]
) -> ValueShapeError:
    return ValueShapeError(
        f"invalid attributes for {component_type} {name!r}: "
        + ", ".join(f"{failure.attribute} - {failure.message}" for failure in failures),
        tuple(failures),
    )


def raise_refusals(component_type: str, name: str, refusals: Sequence[Refusal]) -> None:
    if not refusals:
        return
    error = build_value_shape_error(component_type, name, [r.failure for r in refusals])
    if all(refusal.wrong_count for refusal in refusals):
        raise ValueCountError(str(error))
    raise error


def _build_undeclared_refusal(component: ComponentModel, attribute: str) -> Refusal:
    return Refusal(
        AttributeFailure(attribute, f"is not an attribute of {component.component_type}")
    )


def _build_validation_refusal(attribute: str, error: ValidationError) -> Refusal:
    # A union reports each of its alternatives against the same item, so one is kept.
    messages: dict[tuple[object, int | None], str] = {}
    for detail in error.errors():
        location = detail["loc"]
        position = next((part for part in location if isinstance(part, int)), None)
        messages.setdefault((location[:1], position), detail["msg"])
    return Refusal(
        AttributeFailure(
            attribute,
            "; ".join(
                message if position is None else f"item {position}: {message}"
                for (_, position), message in messages.items()
            ),
        )
    )


class ComponentHandle(Generic[_ComponentT_co]):
    def __init__(self, network: Network, component: _ComponentT_co) -> None:
        self._network = network
        self._held = component

    @property
    def component(self) -> _ComponentT_co:
        self._validate_component_is_held()
        return self._held

    def set(self, **attributes: object) -> Self:
        self._validate_component_is_held()
        dry_run = self._held.model_copy()
        refusals: list[Refusal] = []
        written: dict[str, object] = {}
        for attribute, value in attributes.items():
            prepared = self._prepare_set(dry_run, attribute, value)
            if isinstance(prepared, Refusal):
                refusals.append(prepared)
            else:
                written[attribute] = prepared
        raise_refusals(self._held.component_type, self._held.name, refusals)
        for attribute, value in written.items():
            self._write(self._held, attribute, value)
        self._network.model.clear_results_including(self._held)
        return self

    def set_curve(self, **curves: CurvePoints) -> Self:
        self._validate_component_is_held()
        dry_run = self._held.model_copy()
        refusals: list[Refusal] = []
        parameters: list[Parameter] = []
        for attribute, curve in curves.items():
            built = self._build_curve_parameter(dry_run, attribute, curve)
            if isinstance(built, Refusal):
                refusals.append(built)
            else:
                parameters.append(built)
        raise_refusals(self._held.component_type, self._held.name, refusals)
        for parameter in parameters:
            self._network.set_parameter(self._held, parameter)
        return self

    def clear(self, *attributes: str) -> Self:
        self._validate_component_is_held()
        dry_run = self._held.model_copy()
        refusals = [
            refusal
            for attribute in attributes
            if (refusal := self._find_clear_refusal(dry_run, attribute)) is not None
        ]
        raise_refusals(self._held.component_type, self._held.name, refusals)
        for attribute in attributes:
            self._clear(self._held, attribute)
        self._network.model.clear_results_including(self._held)
        return self

    def find_value(self, attribute: str) -> ExtendedFloat | tuple[ExtendedFloat, ...] | None:
        self._validate_component_is_held()
        return self._held.find_value(attribute)

    def find_curve(self, attribute: str) -> dict[float, ExtendedFloat] | None:
        self._validate_component_is_held()
        parameter = self._held.find_parameter(attribute)
        if parameter is None or parameter.value_kind is not ValueKind.CURVE:
            return None
        return dict(zip(parameter.x_values, parameter.values, strict=True))

    def _validate_component_is_held(self) -> None:
        found = self._network.find_component(self._held.component_type, self._held.name)
        if found is not self._held:
            raise ComponentNotFoundError(
                f"{self._held.name!r} of type {self._held.component_type!r} is no longer in "
                f"{self._network.name!r}, so this handle edits nothing the network holds."
            )

    def _can_hold_series(self, attribute: str) -> bool:
        resolved = get_series_fields(self._held, self._network.framework_name)
        return attribute in resolved or type(self._held).can_hold_series(attribute)

    def _prepare_set(
        self, target: ComponentModel, attribute: str, value: object
    ) -> object | Refusal:
        normalised = normalise_written_value(
            value, target.component_type, target.name, attribute, self._network.timesteps
        )
        # A wrong count waits until the attribute is known to take a series, or a
        # list on an undeclared or scalar attribute is reported for its length.
        if isinstance(normalised, Refusal) and not normalised.wrong_count:
            return normalised
        if not type(target).can_hold_attribute(attribute):
            return _build_undeclared_refusal(target, attribute)
        written = value if isinstance(normalised, Refusal) else normalised
        if is_series_value(written) and not self._can_hold_series(attribute):
            return Refusal(AttributeFailure(attribute, "is not series-capable for this component"))
        if isinstance(normalised, Refusal):
            return normalised
        try:
            self._write(target, attribute, normalised)
        except ValidationError as error:
            return _build_validation_refusal(attribute, error)
        except AttributeCollisionError as error:
            return Refusal(AttributeFailure(attribute, str(error)))
        return normalised

    def _write(self, target: ComponentModel, attribute: str, value: object) -> None:
        held = target.find_parameter(attribute)
        if held is not None and held.value_kind is ValueKind.CURVE:
            target.remove_parameter(attribute)
        if is_series_value(value):
            self._store(target, Parameter(attribute=attribute, values=normalise_series(value)))
        else:
            setattr(target, attribute, value)

    def _store(self, target: ComponentModel, parameter: Parameter) -> None:
        if target is self._held:
            self._network.set_parameter(target, parameter)
        else:
            target.set_parameter(
                parameter, capable=get_series_fields(target, self._network.framework_name)
            )

    def _build_curve_parameter(
        self, dry_run: ComponentModel, attribute: str, curve: object
    ) -> Parameter | Refusal:
        if not type(dry_run).can_hold_attribute(attribute):
            return _build_undeclared_refusal(dry_run, attribute)
        if not type(dry_run).can_hold_curve(attribute):
            return Refusal(AttributeFailure(attribute, "takes no curve"))
        if not is_curve_value(curve):
            return Refusal(AttributeFailure(attribute, "takes a curve as a mapping of breakpoints"))
        try:
            validate_written_breakpoints(attribute, curve)
        except ValueError as error:
            return Refusal(AttributeFailure(attribute, str(error)))
        x_values, values = normalise_curve(curve, attribute)
        try:
            parameter = Parameter(
                attribute=attribute, value_kind=ValueKind.CURVE, x_values=x_values, values=values
            )
        except ValidationError as error:
            return _build_validation_refusal(attribute, error)
        dry_run.set_parameter(parameter)
        return parameter

    def _find_clear_refusal(self, target: ComponentModel, attribute: str) -> Refusal | None:
        if not type(target).can_hold_attribute(attribute):
            return _build_undeclared_refusal(target, attribute)
        try:
            self._clear(target, attribute)
        except ValidationError as error:
            return _build_validation_refusal(attribute, error)
        return None

    @staticmethod
    def _clear(target: ComponentModel, attribute: str) -> None:
        if target.find_parameter(attribute) is not None:
            target.remove_parameter(attribute)
        elif getattr(target, attribute, None) is not None:
            setattr(target, attribute, None)


__all__ = ["ComponentHandle", "build_value_shape_error", "raise_refusals"]
