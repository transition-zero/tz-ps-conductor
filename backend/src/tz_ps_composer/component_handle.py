from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from contextlib import AbstractContextManager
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
    Accepted,
    CurvePoints,
    Refusal,
    build_written_value,
    is_curve_value,
    is_indexed_series,
    is_series_value,
    normalise_curve,
    normalise_series,
    validate_written_breakpoints,
)

from tz_ps_composer.errors import ComponentNotFoundError
from tz_ps_composer.numeric_attributes import list_boolean_failures, validate_numeric_attributes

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


def build_refusal_error(
    component_type: str, name: str, refusals: Sequence[Refusal]
) -> ValueCountError | ValueShapeError:
    error = build_value_shape_error(component_type, name, [r.failure for r in refusals])
    if all(refusal.wrong_count for refusal in refusals):
        return ValueCountError(str(error), error.failures)
    return error


def _build_undeclared_refusal(component: ComponentModel, attribute: str) -> Refusal:
    return Refusal(
        AttributeFailure(attribute, f"is not an attribute of {component.component_type}")
    )


def _name_item(position: int) -> str:
    return f"item {position}"


def _build_validation_refusal(
    attribute: str, error: ValidationError, name_item: Callable[[int], str] = _name_item
) -> Refusal:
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
                message if position is None else f"{name_item(position)}: {message}"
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
        """A boolean in a numeric attribute is refused."""
        self._validate_component_is_held()
        with self._validate_numeric_attributes(attributes):
            written = self._build_set_values(attributes)
        for attribute, value in written.items():
            self._write(self._held, attribute, value)
        self._network.model.clear_results_including(self._held)
        return self

    def _build_set_values(self, attributes: Mapping[str, object]) -> dict[str, object]:
        dry_run = self._held.model_copy()
        refusals = self._list_read_only_refusals(attributes)
        written: dict[str, object] = {}
        for attribute, value in attributes.items():
            if any(refusal.failure.attribute == attribute for refusal in refusals):
                continue
            outcome = self._build_set_outcome(dry_run, attribute, value)
            if isinstance(outcome, Refusal):
                refusals.append(outcome)
            else:
                written[attribute] = outcome.value
        if refusals:
            raise build_refusal_error(self._held.component_type, self._held.name, refusals)
        return written

    def set_curve(self, **curves: CurvePoints) -> Self:
        """A boolean level in a numeric attribute is refused."""
        self._validate_component_is_held()
        with self._validate_numeric_attributes(curves):
            parameters = self._build_curve_parameters(curves)
        self._set_curve_parameters(parameters)
        return self

    def _build_curve_parameters(self, curves: Mapping[str, object]) -> list[Parameter]:
        dry_run = self._held.model_copy()
        refusals: list[Refusal] = []
        parameters: list[Parameter] = []
        for attribute, curve in curves.items():
            built = self._build_curve_parameter(dry_run, attribute, curve)
            if isinstance(built, Refusal):
                refusals.append(built)
            else:
                parameters.append(built)
        if refusals:
            raise build_refusal_error(self._held.component_type, self._held.name, refusals)
        return parameters

    def _set_curve_parameters(self, parameters: Iterable[Parameter]) -> None:
        for parameter in parameters:
            self._network.set_parameter(self._held, parameter)

    def _validate_numeric_attributes(
        self, attributes: Mapping[str, object]
    ) -> AbstractContextManager[None]:
        component_type, name = self._held.component_type, self._held.name
        refused = list_boolean_failures(self._network.model, component_type, attributes)
        return validate_numeric_attributes(component_type, name, refused, ValueShapeError)

    def _list_read_only_refusals(self, attributes: Iterable[str]) -> list[Refusal]:
        failures = self._network._list_read_only_failures(self._held.component_type, attributes)
        return [Refusal(failure) for failure in failures]

    def clear(self, *attributes: str) -> Self:
        self._validate_component_is_held()
        dry_run = self._held.model_copy()
        refusals = self._list_read_only_refusals(attributes) or [
            refusal
            for attribute in attributes
            if (refusal := self._find_clear_refusal(dry_run, attribute)) is not None
        ]
        if refusals:
            raise build_refusal_error(self._held.component_type, self._held.name, refusals)
        for attribute in attributes:
            self._clear(self._held, attribute)
        self._network.model.clear_results_including(self._held)
        return self

    def find_value(self, attribute: str) -> ExtendedFloat | tuple[ExtendedFloat, ...] | None:
        self._validate_component_is_held()
        return self._held.find_value(attribute)

    def find_curve(self, attribute: str) -> dict[float, float] | None:
        self._validate_component_is_held()
        parameter = self._held.find_parameter(attribute)
        if parameter is None or parameter.value_kind is not ValueKind.CURVE:
            return None
        # A curve refuses a non-finite number, so each value is a plain float. Typed as one
        # so that a curve read here can be written back through set_curve.
        return {x: float(y) for x, y in zip(parameter.x_values, parameter.values, strict=True)}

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

    def _build_set_outcome(
        self, target: ComponentModel, attribute: str, value: object
    ) -> Accepted | Refusal:
        outcome = build_written_value(value, attribute, self._network.timesteps)
        if isinstance(outcome, Refusal) and is_curve_value(value):
            return outcome
        if not type(target).can_hold_attribute(attribute):
            return _build_undeclared_refusal(target, attribute)
        if (is_series_value(value) or is_indexed_series(value)) and not self._can_hold_series(
            attribute
        ):
            return Refusal(AttributeFailure(attribute, "is not series-capable for this component"))
        # A refusal of a list or a Series is returned only once the attribute is known to
        # take a series. Before that, the count or the index would hide the real problem.
        if isinstance(outcome, Refusal):
            return outcome
        try:
            self._write(target, attribute, outcome.value)
        except ValidationError as error:
            return _build_validation_refusal(attribute, error)
        except AttributeCollisionError as error:
            return Refusal(AttributeFailure(attribute, str(error)))
        return outcome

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
            # The curve was sorted above, so a position would name no item the caller
            # wrote; its x value does, whatever order the breakpoints were given in.
            return _build_validation_refusal(
                attribute, error, lambda position: f"x {x_values[position]}"
            )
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


__all__ = ["ComponentHandle", "build_refusal_error", "build_value_shape_error"]
