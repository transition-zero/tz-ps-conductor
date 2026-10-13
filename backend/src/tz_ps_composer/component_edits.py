"""Additions, changes and removals of components, applied to a network in memory as one
edit: all of them or none.

A caller saves the network itself. The edits read and write no URL token and no HTTP
schema, so a script and the HTTP API apply the same rules.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field

from tz_ps_models import AttributeFailure, ComponentModel, ValueShapeError
from tz_ps_models.parameter import ValueKind
from tz_ps_models.values import is_curve_value, is_indexed_series, is_series_value

from tz_ps_composer.component_handle import ComponentHandle, build_value_shape_error
from tz_ps_composer.errors import (
    ComponentEditRefusedError,
    ComponentNotFoundError,
    InvalidComponentAttributesError,
)
from tz_ps_composer.network import Network
from tz_ps_composer.numeric_attributes import (
    list_boolean_failures,
    sort_failures_by_attribute,
    validate_numeric_attributes,
)


@dataclass(frozen=True)
class ComponentAddition:
    """``refused`` holds failures the caller found in ``attributes`` before the call; they
    are reported with the model's own."""

    component_type: str
    name: str
    attributes: Mapping[str, object] = field(default_factory=dict)
    refused: tuple[AttributeFailure, ...] = ()


@dataclass(frozen=True)
class ComponentChange:
    """A ``name`` in ``set`` renames the component. ``refused`` holds failures the caller
    found in ``set`` before the call; they are reported with the model's own."""

    component_type: str
    name: str
    set: Mapping[str, object] = field(default_factory=dict)
    clear: Collection[str] = ()
    refused: tuple[AttributeFailure, ...] = ()


@dataclass(frozen=True)
class ComponentRemoval:
    """With ``cascade``, every component that requires this one, directly or through
    another, is removed with it."""

    component_type: str
    name: str
    cascade: bool = False


ComponentEdit = ComponentAddition | ComponentChange | ComponentRemoval


@dataclass(frozen=True)
class ComponentEditsOutcome:
    components: tuple[ComponentModel | None, ...]
    """One for each edit: the component as that edit left it, or None for a removal."""

    removed: tuple[ComponentModel, ...]
    """Every component a removal took out, each cascade after the component it named."""

    written_by: Mapping[tuple[str, str], int]
    """The index of the last edit that wrote each component the network still holds."""

    has_changed: bool
    """Against the end state, so edits that undo each other change nothing."""


def edit_components(network: Network, edits: Iterable[ComponentEdit]) -> ComponentEditsOutcome:
    """Apply ``edits`` in order, each to the network the one before it left, and check the
    required references once, against the end state.

    Raises ``ComponentEditRefusedError`` for the first edit that is refused, and changes
    nothing. ``edits`` is read one at a time, so an error that reading the next edit
    raises comes after every refusal of the edits before it. Never saves.
    """
    trial = _ComponentEdits(Network._build_around(network.model.build_copy()))
    trial.apply(edits)
    applied = _ComponentEdits(network)
    applied.apply(trial.edits)
    return applied.build_outcome()


class _ComponentEdits:
    def __init__(self, network: Network) -> None:
        self._network = network
        self._loaded = _index_components(network)
        self.edits: list[ComponentEdit] = []
        self._components: list[ComponentModel | None] = []
        self._removed: list[ComponentModel] = []
        self._removals: list[tuple[int, str, str]] = []
        self._written_by: dict[tuple[str, str], int] = {}

    def apply(self, edits: Iterable[ComponentEdit]) -> None:
        for index, edit in enumerate(edits):
            self.edits.append(edit)
            with _locate_edit(index):
                self._apply_edit(index, edit)
        self._validate_no_required_referrers()

    def build_outcome(self) -> ComponentEditsOutcome:
        return ComponentEditsOutcome(
            components=tuple(self._components),
            removed=tuple(self._removed),
            written_by=dict(self._written_by),
            has_changed=_index_components(self._network) != self._loaded,
        )

    def _apply_edit(self, index: int, edit: ComponentEdit) -> None:
        if isinstance(edit, ComponentRemoval):
            self._remove(index, edit)
            self._components.append(None)
            return
        component = self._add(edit) if isinstance(edit, ComponentAddition) else self._update(edit)
        self._written_by[(component.component_type, component.name)] = index
        # A copy, because a later rename rewrites each reference to it in place.
        self._components.append(component.model_copy())

    def _add(self, edit: ComponentAddition) -> ComponentModel:
        validate_no_series(edit.attributes, f"{edit.component_type} {edit.name!r}")
        refused = self._list_numeric_failures(edit.component_type, edit.attributes, edit.refused)
        with validate_numeric_attributes(edit.component_type, edit.name, refused):
            return _add_component_and_curves(
                self._network, edit.component_type, edit.name, edit.attributes
            )

    def _update(self, edit: ComponentChange) -> ComponentModel:
        held = get_component(self._network, edit.component_type, edit.name)
        validate_no_series(edit.set, f"{edit.component_type} {edit.name!r}")
        validate_no_held_series_named(held, [*edit.set, *edit.clear])
        refused = self._list_numeric_failures(edit.component_type, edit.set, edit.refused)
        with validate_numeric_attributes(edit.component_type, held.name, refused):
            update = self._network._build_update(
                held.component_type, held.name, edit.set, edit.clear
            )
        return self._network._set_updated_component(update)

    def _remove(self, index: int, edit: ComponentRemoval) -> None:
        held = get_component(self._network, edit.component_type, edit.name)
        if edit.cascade:
            removed = self._network.remove_component_and_dependents(held.component_type, held.name)
        else:
            removed = [self._network.remove_component(held.component_type, held.name)]
        for component in removed:
            self._written_by.pop((component.component_type, component.name), None)
            self._removals.append((index, component.component_type, component.name))
            self._removed.append(component)

    def _list_numeric_failures(
        self,
        component_type: str,
        attributes: Mapping[str, object],
        refused: Iterable[AttributeFailure],
    ) -> list[AttributeFailure]:
        booleans = list_boolean_failures(self._network.model, component_type, attributes)
        return sort_failures_by_attribute([*booleans, *refused], attributes)

    def _validate_no_required_referrers(self) -> None:
        """Against the end state, so a bus removed with what requires it passes."""
        for index, component_type, name in self._removals:
            if self._network.find_component(component_type, name) is None:
                with _locate_edit(index):
                    self._network.validate_no_required_referrers(component_type, name)


@contextmanager
def _locate_edit(index: int) -> Iterator[None]:
    try:
        yield
    except ValueError as cause:
        raise ComponentEditRefusedError(index, cause) from cause


def _index_components(network: Network) -> dict[tuple[str, str], ComponentModel]:
    return {
        (component.component_type, component.name): component for component in network.components
    }


def _add_component_and_curves(
    network: Network, component_type: str, name: str, attributes: Mapping[str, object]
) -> ComponentModel:
    curves = {k: v for k, v in attributes.items() if is_curve_value(v)}
    scalars = {k: v for k, v in attributes.items() if k not in curves}
    try:
        network.model.add_or_replace(network._build_new_component(component_type, name, scalars))
    except InvalidComponentAttributesError as refusal:
        failures = (
            *refusal.failures,
            *_find_curve_failures(network, component_type, name, scalars, curves, refusal),
        )
        raise build_value_shape_error(component_type, name, failures) from refusal
    handle = network.get_component_handle(component_type, name)
    if curves:
        _set_curves(handle, curves)
    return handle.component


def _find_curve_failures(
    network: Network,
    component_type: str,
    name: str,
    scalars: dict[str, object],
    curves: Mapping[str, object],
    scalar_refusal: InvalidComponentAttributesError,
) -> tuple[AttributeFailure, ...]:
    # A curve is written to a built component, and the scalar refusal means none was built,
    # so the curves are checked on a scratch network holding the scalars that were accepted.
    # When a refused scalar was required the scratch build fails too, and the curves are
    # left unchecked.
    refused = {failure.attribute.split(".")[0] for failure in scalar_refusal.failures}
    accepted = {k: v for k, v in scalars.items() if k not in refused}
    scratch = Network(name=network.name, framework=network.framework_name)
    try:
        scratch.model.add_or_replace(scratch._build_new_component(component_type, name, accepted))
        _set_curves(scratch.get_component_handle(component_type, name), curves)
    except InvalidComponentAttributesError:
        return ()
    except ValueShapeError as curve_refusal:
        return curve_refusal.failures
    return ()


def _set_curves(handle: ComponentHandle[ComponentModel], curves: Mapping[str, object]) -> None:
    """Without the boolean check, which the edit makes once for every attribute."""
    handle._set_curve_parameters(handle._build_curve_parameters(curves))


def get_component(network: Network, component_type: str, name: str) -> ComponentModel:
    """Matched among the type's components rather than by key, so a component stored
    under another casing of the type is found, as the listing finds it."""
    for component in network.list_components(component_type):
        if component.name == name:
            return component
    raise ComponentNotFoundError(f"network {network.name!r} holds no {component_type} {name!r}")


def validate_no_series(attributes: Mapping[str, object], described: str) -> None:
    failures = tuple(
        AttributeFailure(
            attribute, "a series is not sent in a component body; PATCH the network's series"
        )
        for attribute, value in attributes.items()
        if is_series_value(value) or is_indexed_series(value)
    )
    if failures:
        raise InvalidComponentAttributesError(
            f"invalid attributes for {described}: "
            + ", ".join(failure.attribute for failure in failures)
            + " hold a series",
            failures,
        )


def validate_no_held_series_named(held: ComponentModel, attributes: Iterable[str]) -> None:
    """A component body never shows a series, so a caller naming an attribute that holds
    one cannot know it would replace or clear it."""
    failures = tuple(
        AttributeFailure(
            attribute, "holds a series; change or remove it with PATCH on the network's series"
        )
        for attribute in attributes
        if (parameter := held.find_parameter(attribute)) is not None
        and parameter.value_kind is ValueKind.SERIES
    )
    if failures:
        raise InvalidComponentAttributesError(
            f"invalid attributes for {held.component_type} {held.name!r}: "
            + ", ".join(failure.attribute for failure in failures)
            + " hold a series",
            failures,
        )


__all__ = [
    "ComponentAddition",
    "ComponentChange",
    "ComponentEdit",
    "ComponentEditsOutcome",
    "ComponentRemoval",
    "edit_components",
    "get_component",
    "validate_no_held_series_named",
    "validate_no_series",
]
