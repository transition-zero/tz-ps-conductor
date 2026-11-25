from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any

import numpy as np
import pandas as pd
from tz_ps_models import ComponentModel, NetworkStatus, ValueCountError, ValueShapeError
from tz_ps_pypsa import models

from tests.acceptance.drivers.interfaces import GivenSeries
from tests.acceptance.drivers.python_api.project import get_project
from tz_ps_conductor import (
    ComponentNotFoundError,
    DuplicateComponentError,
    InvalidComponentAttributesError,
)
from tz_ps_conductor.dependencies import discover_frameworks

if TYPE_CHECKING:
    from tests.acceptance.drivers.interfaces import Curve, HandleEdit, ValueRefusal
    from tz_ps_conductor import Network
    from tz_ps_conductor.component_handle import ComponentHandle

_EDITS_ANSWERING_THE_HANDLE = ("set", "set curve", "clear")
_REFUSALS = (
    ComponentNotFoundError,
    DuplicateComponentError,
    InvalidComponentAttributesError,
    ValueCountError,
    ValueShapeError,
)
# A call given arguments the method does not take, such as a component given both as an
# object and by keyword, is refused with TypeError before it changes the network object.
_ADD_REFUSALS = (*_REFUSALS, TypeError)
# The words each cause of a refused value puts in its failure's message.
_MESSAGE_BY_CAUSE = {
    "index": "has an index label",
    "no snapshots": "timesteps set first",
    "not one series": "is not a one-dimensional series",
    "not snapshots": "not a timestep",
    "not series-capable": "series-capable",
    "unknown": "is not an attribute",
    "curve": "set_curve",
    "not a number": "valid number",
}
# A refusal for what a value is, not for its length or index, names neither.
_SHAPE_CAUSES = ("not series-capable", "unknown", "framework")


_FOREIGN_TYPE = "Technology"


class _ForeignComponent(ComponentModel):
    component_type: str = _FOREIGN_TYPE


class PythonNetworkObjectDriver:
    def __init__(self) -> None:
        # A notebook discovers the frameworks on its first registry read, which the test
        # process turns off, so a scenario run alone would find no framework.
        discover_frameworks()
        self._held: Network | None = None
        self._handle: ComponentHandle[ComponentModel] | None = None
        self._answers: list[object] = []
        self._refusals: list[Exception] = []
        self._held_before: ComponentModel | None = None
        self._target: tuple[str, str] | None = None
        self._handle_target: tuple[str, str] | None = None

    def get_handle(self, project: str, network: str, component_type: str, name: str) -> None:
        self._start_call()
        self._target = self._handle_target = (component_type, name)
        try:
            self._handle = self._get_network(project, network).get_component_handle(
                component_type, name
            )
        except ComponentNotFoundError as refusal:
            self._refusals.append(refusal)

    def update_through_handle(self, edits: Sequence[HandleEdit]) -> None:
        self._start_call()
        target = self._get_handle()
        self._target = self._handle_target
        try:
            for edit in edits:
                answer = _call(target, edit)
                self._answers.append(answer)
                if edit.kind in _EDITS_ANSWERING_THE_HANDLE:
                    target = answer
        except _REFUSALS as refusal:
            self._refusals.append(refusal)

    def add(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
        *,
        replace: bool = False,
    ) -> None:
        self._start_call()
        self._target = (component_type, name)
        held = self._get_network(project, network)
        given = {attribute: _build_given(value) for attribute, value in attributes.items()}
        try:
            if replace:
                self._answers.append(held.add_or_replace_component(component_type, name, **given))
            else:
                self._answers.append(held.add_component(component_type, name, **given))
        except _ADD_REFUSALS as refusal:
            self._refusals.append(refusal)

    def remove(self, project: str, network: str, component_type: str, name: str) -> None:
        self._get_network(project, network).remove_component(component_type, name)

    def find_by_class(self, project: str, network: str, component_type: str, name: str) -> None:
        self._start_call()
        held = self._get_network(project, network)
        self._answers.append(held.find_component(_get_class(component_type), name))

    def find_by_foreign_class(self, project: str, network: str) -> None:
        self._start_call()
        held = self._get_network(project, network)
        # The framework refuses a type it does not declare with a plain ValueError.
        try:
            self._answers.append(held.find_component(_ForeignComponent, "t1"))
        except ValueError as refusal:
            self._refusals.append(refusal)
        try:
            self._answers.append(held.list_components(_ForeignComponent))
        except ValueError as refusal:
            self._refusals.append(refusal)

    def add_by_class(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
        *,
        replace: bool = False,
    ) -> None:
        self._start_call()
        self._target = (component_type, name)
        held = self._get_network(project, network)
        component = _build_component(component_type, name, attributes)
        try:
            if replace:
                self._answers.append(held.add_or_replace_component(component))
            else:
                self._answers.append(held.add_component(component))
        except _REFUSALS as refusal:
            self._refusals.append(refusal)

    def add_by_class_with_values_beside(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        values: Mapping[str, object],
        *,
        replace: bool,
    ) -> None:
        self._start_call()
        held = self._get_network(project, network)
        component = _build_component(component_type, name, {})
        add = held.add_or_replace_component if replace else held.add_component
        try:
            self._answers.append(add(component, **values))
        except _ADD_REFUSALS as refusal:
            self._refusals.append(refusal)

    def add_by_keyword(self, project: str, network: str, component_type: str, name: str) -> None:
        self._start_call()
        held = self._get_network(project, network)
        try:
            self._answers.append(
                held.add_component(component_type=component_type, name=name)  # type: ignore[call-overload]
            )
        except _ADD_REFUSALS as refusal:
            self._refusals.append(refusal)

    def build_in_one_chain(
        self,
        project: str,
        network: str,
        snapshots: Sequence[str],
        components: Sequence[tuple[str, str, Mapping[str, object]]],
    ) -> None:
        self._start_call()
        answer = self._get_network(project, network).set_timesteps(snapshots)
        for component_type, name, attributes in components:
            answer = answer.add_component(component_type, name, **attributes)
        self._answers.append(answer)

    def assign_snapshots(self, project: str, network: str, snapshots: Sequence[str]) -> None:
        self._start_call()
        self._get_network(project, network).timesteps = tuple(snapshots)

    def remove_by_name(
        self, project: str, network: str, component_type: str, name: str, *, if_present: bool
    ) -> None:
        self._start_call()
        held = self._get_network(project, network)
        self._held_before = held.find_component(component_type, name)
        try:
            if if_present:
                self._answers.append(held.remove_component_if_present(component_type, name))
            else:
                self._answers.append(held.remove_component(component_type, name))
        except ComponentNotFoundError as refusal:
            self._refusals.append(refusal)

    def remove_by_class(
        self, project: str, network: str, component_type: str, name: str, *, if_present: bool
    ) -> None:
        self._start_call()
        held = self._get_network(project, network)
        self._held_before = held.find_component(component_type, name)
        component = _build_component(component_type, name, {})
        if if_present:
            self._answers.append(held.remove_component_if_present(component))
        else:
            self._answers.append(held.remove_component(component))

    def confirm_handle_reaches(self, component_type: str, name: str) -> None:
        self._confirm_landed()
        held = self._get_held().find_component(component_type, name)
        found = self._get_handle().component
        if held is None or found is not held:
            raise AssertionError(
                f"expected the handle to reach {component_type} {name!r} of the network "
                f"object, {held!r}, found {found!r}"
            )

    def confirm_handle_answered(self) -> None:
        self._confirm_landed()
        handle = self._get_handle()
        found = [answer for answer in self._answers if answer is not handle]
        if not self._answers or found:
            raise AssertionError(f"expected each edit to answer {handle!r}, found {self._answers}")

    def confirm_handle_reads(self, attribute: str, value: object) -> None:
        handle = self._get_handle()
        found = _normalise(handle.find_value(attribute))
        field = getattr(handle.component, attribute, None)
        if value is None:
            matches = found is None and field is None
        elif isinstance(value, str | bool):
            matches = field == value
        elif isinstance(value, list):
            matches = found == value
        else:
            matches = found == value and field == value
        if not matches:
            raise AssertionError(
                f"expected the handle to read {value!r} for {attribute}, found {found!r} and "
                f"{field!r} in the field"
            )

    def confirm_handle_reads_curve(self, attribute: str, curve: Curve | None) -> None:
        found = _list_breakpoints(self._get_handle().find_curve(attribute))
        if found != (None if curve is None else list(curve)):
            raise AssertionError(f"expected the {attribute} curve {curve}, found {found}")

    def confirm_handle_lacks(self, attribute: str) -> None:
        component = self._get_handle().component
        found = component.model_dump().get(attribute, getattr(component, attribute, None))
        if attribute in component.model_dump() or found is not None:
            raise AssertionError(f"expected no attribute {attribute}, found {found!r}")

    def confirm_handle_answered_curve(self, curve: Curve | None) -> None:
        self._confirm_landed()
        found = _list_breakpoints(self._get_last_answer())
        if found != (None if curve is None else list(curve)):
            raise AssertionError(f"expected the read to answer the curve {curve}, found {found}")

    def confirm_refused_at(self, attributes: Sequence[str], *, names_set_curve: bool) -> None:
        refusal = self._get_refusal()
        if not isinstance(refusal, ValueShapeError):
            raise AssertionError(f"expected ValueShapeError, found {refusal!r}")
        found = sorted(failure.attribute for failure in refusal.failures)
        if found != sorted(attributes):
            raise AssertionError(f"expected refusals at {sorted(attributes)}, found {found}")
        if names_set_curve and "set_curve" not in str(refusal):
            raise AssertionError(f"expected the refusal to name set_curve, found {refusal}")

    def confirm_refused_as_not_held(self, component_type: str, name: str) -> None:
        refusal = self._get_refusal()
        if not isinstance(refusal, ComponentNotFoundError) or repr(name) not in str(refusal):
            raise AssertionError(
                f"expected ComponentNotFoundError naming {component_type} {name!r}, "
                f"found {refusal!r}"
            )

    def confirm_refused_as_taken(self, component_type: str, name: str) -> None:
        refusal = self._get_refusal()
        if not isinstance(refusal, DuplicateComponentError) or name not in str(refusal):
            raise AssertionError(
                f"expected DuplicateComponentError naming {component_type} {name!r}, "
                f"found {refusal!r}"
            )

    def confirm_refused_as_undeclared_type(self) -> None:
        refused = [
            refusal
            for refusal in self._refusals
            if f"Invalid component type {_FOREIGN_TYPE}" in str(refusal)
        ]
        if len(refused) != 2 or self._answers:
            raise AssertionError(
                f"expected the find and the list each refused, found {self._refusals} and "
                f"the answers {self._answers}"
            )

    def confirm_refused_as_call_not_taken(self) -> None:
        refusal = self._get_refusal()
        if type(refusal) is not TypeError:
            raise AssertionError(f"expected TypeError, found {refusal!r}")

    def confirm_component_names(self, component_type: str | None, names: Sequence[str]) -> None:
        held = self._get_held()
        listed = held.components if component_type is None else held.list_components(component_type)
        found = sorted(component.name for component in listed)
        if found != sorted(names):
            raise AssertionError(
                f"expected the network object to hold {sorted(names)} of "
                f"{component_type or 'every type'}, found {found}"
            )

    def confirm_holds(self, component_type: str, name: str, attribute: str, value: object) -> None:
        found = getattr(self._get_component(component_type, name), attribute)
        if found != value:
            raise AssertionError(
                f"expected {component_type} {name!r} to hold {value!r} in {attribute}, "
                f"found {found!r}"
            )

    def confirm_absent(self, component_type: str, name: str) -> None:
        found = self._get_held().find_component(component_type, name)
        if found is not None:
            raise AssertionError(f"expected no {component_type} {name!r}, found {found!r}")

    def confirm_results_dropped(self, component_type: str, name: str, attribute: str) -> None:
        self._confirm_landed()
        status = self._get_held().model.status
        found = self._get_component(component_type, name).find_value(attribute)
        if status is not NetworkStatus.NOT_RUN or found is not None:
            raise AssertionError(
                f"expected the network object not run and no {attribute}, found {status} and "
                f"{found!r}"
            )

    def confirm_found(self, component_type: str, name: str, attribute: str, value: object) -> None:
        _confirm_of_class(self._get_last_answer(), component_type, name, attribute, value)

    def confirm_found_by_class(
        self, component_type: str, name: str, attribute: str | None, value: object
    ) -> None:
        found = self._get_held().find_component(_get_class(component_type), name)
        _confirm_of_class(found, component_type, name, attribute, value)

    def confirm_answered_network_object(self) -> None:
        self._confirm_landed()
        found = self._get_last_answer()
        if found is not self._get_held():
            raise AssertionError(f"expected the network object, found {found!r}")

    def confirm_removed(self, component_type: str, name: str) -> None:
        found = self._get_last_answer()
        if self._held_before is None or found is not self._held_before:
            raise AssertionError(
                f"expected {component_type} {name!r} as the network object held it, "
                f"{self._held_before!r}, found {found!r}"
            )

    def confirm_answered_nothing(self) -> None:
        self._confirm_landed()
        found = self._get_last_answer()
        if found is not None:
            raise AssertionError(f"expected nothing, found {found!r}")

    def set_hourly_snapshots(self, project: str, network: str, first: str, count: int) -> None:
        self._start_call()
        self._answers.append(
            self._get_network(project, network).set_timesteps(
                pd.date_range(first, periods=count, freq="h")
            )
        )

    def confirm_landed(self) -> None:
        self._confirm_landed()

    def confirm_refused_because(self, refusals: Sequence[ValueRefusal]) -> None:
        refusal = self._get_refusal()
        expected = _find_refusal_class(refusals)
        if type(refusal) is not expected:
            raise AssertionError(f"expected {expected.__name__}, found {refusal!r}")
        _confirm_failures(refusal, refusals)
        self._confirm_names_target(refusal)
        if any(expected_refusal.cause in _SHAPE_CAUSES for expected_refusal in refusals):
            for word in ("timestep", "index"):
                if word in str(refusal):
                    raise AssertionError(f"expected the refusal not to name the {word}: {refusal}")

    def confirm_holds_values(
        self, component_type: str, name: str, attribute: str, values: Sequence[float] | None
    ) -> None:
        found = _normalise(self._get_component(component_type, name).find_value(attribute))
        expected = None if values is None else list(values)
        if found != expected:
            raise AssertionError(
                f"expected {component_type} {name!r} to hold {expected!r} in {attribute}, "
                f"found {found!r}"
            )

    def confirm_snapshots(self, labels: Sequence[str]) -> None:
        found = list(self._get_held().timesteps)
        if found != list(labels):
            raise AssertionError(f"expected the snapshots {list(labels)}, found {found}")

    def _get_network(self, project: str, network: str) -> Network:
        if self._held is None:
            self._held = get_project(project).get_network(network)
        return self._held

    def _get_held(self) -> Network:
        if self._held is None:
            raise AssertionError("expected a network object, found none")
        return self._held

    def _get_handle(self) -> ComponentHandle[ComponentModel]:
        if self._handle is None:
            raise AssertionError(f"expected a handle, found none: {self._refusals}")
        return self._handle

    def _get_component(self, component_type: str, name: str) -> ComponentModel:
        found = self._get_held().find_component(component_type, name)
        if found is None:
            raise AssertionError(f"expected the network object to hold {component_type} {name!r}")
        return found

    def _get_refusal(self) -> Exception:
        if len(self._refusals) != 1:
            raise AssertionError(f"expected one refusal, found {self._refusals}")
        return self._refusals[0]

    def _get_last_answer(self) -> object:
        if not self._answers:
            raise AssertionError(f"expected an answer, found none: {self._refusals}")
        return self._answers[-1]

    def _confirm_landed(self) -> None:
        if self._refusals:
            raise AssertionError(f"expected the call to land, found {self._refusals}")

    def _confirm_names_target(self, refusal: Exception) -> None:
        if self._target is None:
            raise AssertionError("no call named a component")
        for word in self._target:
            if word not in str(refusal):
                raise AssertionError(f"expected the refusal to name {word!r}: {refusal}")

    def _start_call(self) -> None:
        self._answers = []
        self._refusals = []


def _call(handle: ComponentHandle[ComponentModel], edit: HandleEdit) -> Any:
    values: dict[str, Any] = {
        attribute: _build_given(value) for attribute, value in edit.values.items()
    }
    if edit.kind == "set":
        return handle.set(**values)
    if edit.kind == "set curve":
        return handle.set_curve(**values)
    if edit.kind == "clear":
        return handle.clear(*edit.attributes)
    if edit.kind == "read value":
        return handle.find_value(*edit.attributes)
    if edit.kind == "read curve":
        return handle.find_curve(*edit.attributes)
    return handle.component


def _get_class(component_type: str) -> type[ComponentModel]:
    found: type[ComponentModel] = getattr(models, component_type)
    return found


def _build_component(
    component_type: str, name: str, attributes: Mapping[str, object]
) -> ComponentModel:
    built: ComponentModel = getattr(models, component_type)(name=name, **attributes)
    return built


def _normalise(value: object) -> object:
    if isinstance(value, np.ndarray):
        return [float(item) for item in value]
    return value


def _list_breakpoints(curve: object) -> list[tuple[float, float]] | None:
    if curve is None:
        return None
    if not isinstance(curve, Mapping):
        raise AssertionError(f"expected a curve, found {curve!r}")
    return [(float(output), float(value)) for output, value in curve.items()]


def _confirm_of_class(
    found: object, component_type: str, name: str, attribute: str | None, value: object
) -> None:
    expected = _get_class(component_type)
    if not isinstance(found, expected) or found.name != name:
        raise AssertionError(f"expected {component_type} {name!r} as a {expected}, found {found!r}")
    if attribute is not None and getattr(found, attribute) != value:
        raise AssertionError(
            f"expected {component_type} {name!r} to hold {value!r} in {attribute}, "
            f"found {getattr(found, attribute)!r}"
        )


def _build_given(value: object) -> object:
    if not isinstance(value, GivenSeries):
        return value
    index = _build_index(value)
    if value.is_table:
        return pd.DataFrame({"value": list(value.values)}, index=index)
    return pd.Series(list(value.values), index=index)


def _build_index(given: GivenSeries) -> pd.Index | list[str] | None:
    count = len(given.values)
    if given.index == "hours":
        return pd.date_range(given.labels[0], periods=count, freq="h")
    if given.index == "pairs":
        return pd.MultiIndex.from_tuples([("a", position + 1) for position in range(count)])
    if given.index == "labels":
        return list(given.labels)
    return None


def _find_refusal_class(refusals: Sequence[ValueRefusal]) -> type[Exception]:
    if any(refusal.cause == "framework" for refusal in refusals):
        return InvalidComponentAttributesError
    if all(refusal.cause == "count" for refusal in refusals):
        return ValueCountError
    return ValueShapeError


def _confirm_failures(refusal: Exception, refusals: Sequence[ValueRefusal]) -> None:
    found = getattr(refusal, "failures", ())
    expected_attributes = sorted(expected.attribute for expected in refusals)
    if sorted(failure.attribute for failure in found) != expected_attributes:
        raise AssertionError(f"expected refusals at {expected_attributes}, found {refusal!r}")
    failures = {failure.attribute: failure.message for failure in found}
    for expected in refusals:
        if expected.cause == "framework":
            continue
        words = _build_refusal_words(expected)
        if words not in failures[expected.attribute]:
            raise AssertionError(
                f"expected the {expected.attribute} refused for {words!r}, found "
                f"{failures[expected.attribute]!r}"
            )


def _build_refusal_words(refusal: ValueRefusal) -> str:
    if refusal.counts is not None:
        values, snapshots = refusal.counts
        return f"{_build_count(values, 'value')} for {_build_count(snapshots, 'timestep')}"
    if refusal.label is not None:
        label, position, snapshot = refusal.label
        return f"{label!r} at position {position}, where the network's timestep is {snapshot!r}"
    return _MESSAGE_BY_CAUSE[refusal.cause]


def _build_count(number: int, noun: str) -> str:
    return f"{number} {noun}" if number == 1 else f"{number} {noun}s"
