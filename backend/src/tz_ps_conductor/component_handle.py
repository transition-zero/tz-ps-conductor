from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from contextlib import AbstractContextManager
from numbers import Real
from typing import TYPE_CHECKING, Any, Generic, Self, TypeVar

from pydantic import ValidationError
from tz_ps_models import (
    AttributeFailure,
    ComponentModel,
    FloatArray,
    Parameter,
    ValueShapeError,
    get_series_fields,
)
from tz_ps_models.attribute_names import build_member_name
from tz_ps_models.dimensions import find_coordinates_problem, find_declared_member_name
from tz_ps_models.effective_values import find_effective_value, validate_coordinates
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
    validate_written_breakpoints,
)

from tz_ps_conductor.errors import ComponentNotFoundError
from tz_ps_conductor.numeric_attributes import list_boolean_failures, validate_numeric_attributes

if TYPE_CHECKING:
    from tz_ps_conductor.network import Network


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
        refusals: list[Refusal] = []
        written: dict[str, object] = {}
        for attribute, value in attributes.items():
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

    def set_member(self, attribute: str, value: object, **coordinates: str) -> Self:
        """Write the value ``attribute`` takes at one label of each dimension named, as
        ``set_member("marginal_cost", 100.0, scenario="high")``. The attribute's own value
        stays, and holds for every label with no member.

        ``value`` is a number or a series, checked as ``set`` checks it for ``attribute``.
        Raises ValueShapeError, changing nothing, for a value ``set`` would refuse, for no
        label, and for a dimension or a label the network does not hold."""
        self._validate_component_is_held()
        with self._validate_numeric_attributes({attribute: value}):
            name, written = self._build_member(attribute, value, coordinates)
        if is_series_value(written):
            parameter = Parameter(attribute=name, values=written)
        else:
            parameter = Parameter(
                attribute=name, value_kind=ValueKind.CONSTANT, values=(float(written),)
            )
        # The component checks a series against the names its class declares, and a member
        # name is none of them. ``_build_member`` has checked the value against the attribute.
        self._held.set_parameter(parameter, check_capability=False)
        self._network.model.clear_results_including(self._held)
        return self

    def clear_member(self, attribute: str, **coordinates: str) -> Self:
        """Remove the member ``set_member`` writes for the same attribute and labels,
        constant or series, as ``clear_member("marginal_cost", scenario="high")``. The
        attribute's own value stays. A member the component does not hold is no fault, as
        an attribute with no value is none to ``clear``.

        Raises ValueShapeError, changing nothing, for an attribute the component does not
        declare, for no label, and for a dimension or a label the network does not hold."""
        self._validate_component_is_held()
        if not type(self._held).can_hold_attribute(attribute):
            refusal = _build_undeclared_refusal(self._held, attribute)
            raise build_refusal_error(self._held.component_type, self._held.name, [refusal])
        problem = self._find_coordinates_refusal(coordinates)
        if problem is not None:
            raise self._build_member_error(attribute, coordinates, problem)
        return self.clear(build_member_name(attribute, coordinates))

    def _build_member(
        self, attribute: str, value: object, coordinates: Mapping[str, str]
    ) -> tuple[str, Any]:
        outcome = self._build_set_outcome(self._held.model_copy(), attribute, value)
        if isinstance(outcome, Refusal):
            raise build_refusal_error(self._held.component_type, self._held.name, [outcome])
        name = build_member_name(attribute, coordinates)
        problem = self._find_member_refusal(outcome.value, coordinates)
        if problem is not None:
            raise self._build_member_error(attribute, coordinates, problem)
        return name, outcome.value

    def _build_member_error(
        self, attribute: str, coordinates: Mapping[str, str], problem: str
    ) -> ValueShapeError:
        named = build_member_name(attribute, coordinates) if coordinates else attribute
        failure = AttributeFailure(named, problem)
        return build_value_shape_error(self._held.component_type, self._held.name, [failure])

    def _find_member_refusal(self, value: object, coordinates: Mapping[str, str]) -> str | None:
        is_number = isinstance(value, Real) and not isinstance(value, bool)
        if coordinates and not is_series_value(value) and not is_number:
            return "takes a number or a series for a label"
        return self._find_coordinates_refusal(coordinates)

    def _find_coordinates_refusal(self, coordinates: Mapping[str, str]) -> str | None:
        if not coordinates:
            return "needs a label, as scenario='high'"
        model = self._network.model
        declared = {dimension_type.name for dimension_type in model.dimension_types}
        undeclared = ", ".join(repr(name) for name in coordinates if name not in declared)
        if undeclared:
            framework = self._network.framework.name
            return f"names {undeclared}, and a {framework} network takes no such dimension"
        return find_coordinates_problem(coordinates.items(), model.dimensions)

    def _validate_numeric_attributes(
        self, attributes: Mapping[str, object]
    ) -> AbstractContextManager[None]:
        component_type, name = self._held.component_type, self._held.name
        refused = list_boolean_failures(self._network.model, component_type, attributes)
        return validate_numeric_attributes(component_type, name, refused, ValueShapeError)

    def clear(self, *attributes: str) -> Self:
        self._validate_component_is_held()
        dry_run = self._held.model_copy()
        refusals = [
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

    def find_value(self, attribute: str, **coordinates: str) -> float | FloatArray | None:
        """The value ``attribute`` takes at one label of each dimension named, as
        ``find_value("marginal_cost", scenario="high")``: the member the component holds
        for those labels, else the attribute's own value.

        Raises UnknownDimensionError or UnknownLabelError for a dimension or a label the
        network does not hold, and LabelRequiredError where only members hold a value and
        a dimension they name is left out, as every result of a network that holds a
        dimension is."""
        self._validate_component_is_held()
        dimensions = self._network.model.dimensions
        if not coordinates and not dimensions:
            return self._held.find_value(attribute)
        validate_coordinates(coordinates, dimensions)
        return find_effective_value(
            self._held, attribute, coordinates, [dimension.name for dimension in dimensions]
        )

    def find_curve(self, attribute: str) -> dict[float, float] | None:
        self._validate_component_is_held()
        parameter = self._held.find_parameter(attribute)
        if parameter is None or parameter.value_kind is not ValueKind.CURVE:
            return None
        return dict(zip(parameter.x_values.tolist(), parameter.values.tolist(), strict=True))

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
            self._store(target, Parameter(attribute=attribute, values=value))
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
        if self._is_member_of_an_attribute(target, attribute):
            target.remove_parameter(attribute)
            return None
        if not type(target).can_hold_attribute(attribute):
            return _build_undeclared_refusal(target, attribute)
        try:
            self._clear(target, attribute)
        except ValidationError as error:
            return _build_validation_refusal(attribute, error)
        return None

    def _is_member_of_an_attribute(self, target: ComponentModel, attribute: str) -> bool:
        member = find_declared_member_name(attribute, self._network.model.dimension_types)
        return member is not None and type(target).can_hold_attribute(member.family)

    @staticmethod
    def _clear(target: ComponentModel, attribute: str) -> None:
        if target.find_parameter(attribute) is not None:
            target.remove_parameter(attribute)
        elif getattr(target, attribute, None) is not None:
            setattr(target, attribute, None)


__all__ = ["ComponentHandle", "build_refusal_error", "build_value_shape_error"]
