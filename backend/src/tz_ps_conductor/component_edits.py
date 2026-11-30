"""What a caller asks a project to change about a network's components, and what it answers.

A caller names the change and reads the outcome; which components the network must hold to
check the change, and what the check is, are this package's business.
"""

from __future__ import annotations

import math
from collections.abc import Collection, Iterator, Mapping, Sequence
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass, field, replace
from enum import StrEnum
from typing import Any, NamedTuple

from tz_ps_datawarehouse import ComponentsChange
from tz_ps_models import (
    AttributeFailure,
    ComponentKey,
    ComponentModel,
    CustomConstraint,
    ReferenceStrength,
    UnresolvedReference,
    ValueKind,
    ValueShapeError,
    VersionId,
    list_negative_capacities,
)
from tz_ps_models.values import CurvePoints, is_curve_value

from tz_ps_conductor.component_handle import build_value_shape_error
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.errors import (
    ComponentEditRefusedError,
    ComponentNotFoundError,
    InvalidComponentAttributesError,
)
from tz_ps_conductor.network import Network
from tz_ps_conductor.network_without_series_values import NetworkWithoutSeriesValues
from tz_ps_conductor.numeric_attributes import list_boolean_failures, validate_numeric_attributes


class ComponentEditKind(StrEnum):
    CREATE = "create"
    UPDATE = "update"
    DELETE = "delete"


@dataclass(frozen=True)
class ComponentEdit:
    """One change a caller asks for, named before any component is read.

    ``component_type`` is the type as the caller spells it: a URL token (``generators``), a
    stored name (``bus``) or the declared name (``Bus``) all name the same type.
    ``attributes`` holds what the caller set and nothing else, so an attribute it names with
    ``None`` is cleared and one it leaves out is carried forward. ``new_name`` renames the
    component, and ``removes_dependents`` deletes what required it along with it.
    """

    kind: ComponentEditKind
    component_type: str
    name: str
    attributes: Mapping[str, Any] = field(default_factory=dict)
    new_name: str | None = None
    removes_dependents: bool = False

    @property
    def is_rename(self) -> bool:
        return self.new_name is not None and self.new_name != self.name


class ComponentEditWarningKind(StrEnum):
    ADVISORY_REFERENCE = "advisory-reference"
    NEGATIVE_CAPACITY = "negative-capacity"


@dataclass(frozen=True)
class ComponentEditWarning:
    """Something a caller should see about what it wrote, which did not refuse the write."""

    kind: ComponentEditWarningKind
    location: str
    message: str


@dataclass(frozen=True)
class ComponentEditOutcome:
    """What a batch of edits changed, and the version that holds it.

    ``components`` holds one entry for each edit, in the order the edits were given, as that
    edit left the component, and ``None`` where the edit deleted one. ``version_id`` is the
    version the edits read when they changed nothing, since nothing is then written.
    """

    version_id: VersionId
    components: tuple[Mapping[str, Any] | None, ...]
    removed: tuple[ComponentKey, ...]
    warnings: tuple[ComponentEditWarning, ...]


@dataclass(frozen=True)
class EditedNetwork:
    """Edits applied to a network held in memory, which nothing has written."""

    network: NetworkWithoutSeriesValues
    read_version_id: VersionId
    is_changed: bool
    is_constraints_changed: bool
    components: tuple[Mapping[str, Any] | None, ...]
    removed: tuple[ComponentKey, ...]
    written_by: Mapping[tuple[str, str], int]
    warnings: tuple[ComponentEditWarning, ...]


def run_component_edits(
    network: NetworkWithoutSeriesValues,
    edits: Sequence[ComponentEdit],
    constraints: Sequence[CustomConstraint] | None = None,
) -> EditedNetwork:
    """Apply every edit, then replace the constraints, changing nothing in storage.

    Nothing is applied unless every edit applies: an edit that is refused raises before the
    next one is read.
    """
    read_version_id = get_read_version_id(network)
    run = _ComponentEditRun(network)
    for index, edit in enumerate(edits):
        with locate_the_edit(index, read_version_id):
            run.run_edit(index, edit)
    run.validate_no_required_referrers()
    is_constraints_changed = _set_constraints(network, constraints)
    return EditedNetwork(
        network,
        read_version_id=read_version_id,
        is_changed=is_constraints_changed or run.has_changed,
        is_constraints_changed=is_constraints_changed,
        components=tuple(run.components),
        removed=tuple(run.removed),
        written_by=dict(run.written_by),
        warnings=list_edit_warnings(network, run.list_written_components(), run.list_removed()),
    )


def build_default_title(edits: Sequence[ComponentEdit], *, changes_constraints: bool) -> str:
    """The title a version takes when its caller names none."""
    if not edits:
        return "replace constraints"
    components = f"edit {len(edits)} component{'' if len(edits) == 1 else 's'}"
    if not changes_constraints:
        return components
    return f"{components} and replace constraints"


class ComponentsToEdit(NamedTuple):
    """What a batch writes, when it writes components of one type and nothing else.

    ``component_type`` is the type as the caller spelled it.
    """

    component_type: str
    names: frozenset[str]


def find_components_to_edit(
    edits: Sequence[ComponentEdit], constraints: Sequence[CustomConstraint] | None
) -> ComponentsToEdit | None:
    """The components a batch of updates to one type names, or None for every other batch.

    A create, a delete and a rename each reach components the batch does not name. A batch
    that replaces the constraints needs every component too, because a constraint reads
    them.
    """
    if constraints is not None or not edits:
        return None
    types = {edit.component_type for edit in edits}
    if len(types) != 1:
        return None
    if any(edit.kind is not ComponentEditKind.UPDATE or edit.is_rename for edit in edits):
        return None
    return ComponentsToEdit(types.pop(), frozenset(edit.name for edit in edits))


def get_read_version_id(network: Network) -> VersionId:
    version_id = network.version
    assert version_id is not None  # read from storage, so it was read at a version
    return VersionId(version_id)


def _set_constraints(network: Network, constraints: Sequence[CustomConstraint] | None) -> bool:
    if constraints is None:
        return False
    held = network.constraints
    network.constraints = list(constraints)
    return network.constraints != held


@dataclass(frozen=True)
class ComponentEditsToWrite:
    """Edits applied and checked, for a caller that writes them with a series change.

    ``change`` is what a save would write. The rest answers the same questions
    ``ComponentEditOutcome`` answers, for the response that caller builds after its write.
    """

    change: ComponentsChange
    read_version_id: VersionId
    is_constraints_changed: bool
    components: tuple[Mapping[str, Any] | None, ...]
    removed: tuple[ComponentKey, ...]
    warnings: tuple[ComponentEditWarning, ...]


class _ComponentEditRun:
    """Applies edits to a network held in memory, which nothing saves until every edit has
    applied."""

    def __init__(self, network: Network) -> None:
        self._network = network
        self._spellings = ComponentTypeSpellings.build_for_framework(network.framework_name)
        self._read_version_id = get_read_version_id(network)
        self._deleted: list[tuple[int, str, str]] = []
        self._removed: list[ComponentModel] = []
        self.components: list[Mapping[str, Any] | None] = []
        self.removed: list[ComponentKey] = []
        self.written_by: dict[tuple[str, str], int] = {}
        self._loaded = _build_components_by_key(network)

    @property
    def has_changed(self) -> bool:
        """Against the end state, so edits that undo each other change nothing."""
        return _build_components_by_key(self._network) != self._loaded

    def run_edit(self, index: int, edit: ComponentEdit) -> None:
        declared = self._build_declared_edit(edit)
        if declared.kind is ComponentEditKind.DELETE:
            self._delete(index, declared)
            self.components.append(None)
            return
        if declared.kind is ComponentEditKind.CREATE:
            component = self._create(declared)
        else:
            component = self._update(declared)
        self.written_by[(component.component_type, component.name)] = index
        self.components.append(component.serialize_write_body())

    def _build_declared_edit(self, edit: ComponentEdit) -> ComponentEdit:
        """The same edit, naming the type as its framework declares it."""
        found = self._spellings.get_component_type_by_any_spelling(edit.component_type)
        return replace(edit, component_type=found.name)

    def validate_no_required_referrers(self) -> None:
        """Against the end state, so a bus deleted with what requires it passes."""
        for index, component_type, component_name in self._deleted:
            if self._network.find_component(component_type, component_name) is None:
                with locate_the_edit(index, self._read_version_id):
                    self._network.validate_no_required_referrers(component_type, component_name)

    def list_written_components(self) -> list[ComponentModel]:
        """As the edits leave them: one written and then deleted, or left as loaded, is not
        among them."""
        held = (self._network.find_component(*key) for key in self.written_by)
        return [
            component
            for component in held
            if component is not None
            and component != self._loaded.get((component.component_type, component.name))
        ]

    def list_removed(self) -> list[ComponentModel]:
        """Only those the network held before the edits."""
        return [
            component
            for component in self._removed
            if (component.component_type, component.name) in self._loaded
        ]

    def _create(self, edit: ComponentEdit) -> ComponentModel:
        if edit.new_name is not None and edit.new_name != edit.name:
            failure = AttributeFailure("name", "a create takes its name from the edit")
            raise InvalidComponentAttributesError(
                f"invalid attributes for {edit.component_type} {edit.name!r}: name", (failure,)
            )
        with _validate_numeric_attributes(self._network, edit, edit.name):
            return _add_component_from_values(
                self._network, edit.component_type, edit.name, dict(edit.attributes)
            )

    def _update(self, edit: ComponentEdit) -> ComponentModel:
        held = get_component(self._network, edit.component_type, edit.name)
        _validate_no_held_series_named(held, edit.attributes)
        changed, cleared = _build_patch(edit, held)
        with _validate_numeric_attributes(self._network, edit, held.name):
            return self._network.update_component(
                held.component_type, held.name, set=changed, clear=cleared
            )

    def _delete(self, index: int, edit: ComponentEdit) -> None:
        held = get_component(self._network, edit.component_type, edit.name)
        if edit.removes_dependents:
            removed = self._network.remove_component_and_dependents(held.component_type, held.name)
        else:
            removed = [self._network.remove_component(held.component_type, held.name)]
        self._removed.extend(removed)
        for component in removed:
            self.written_by.pop((component.component_type, component.name), None)
            self._deleted.append((index, component.component_type, component.name))
            self.removed.append(
                ComponentKey(component_type=component.component_type, name=component.name)
            )


@contextmanager
def locate_the_edit(index: int, read_version_id: VersionId) -> Iterator[None]:
    """Names the edit that a refusal belongs to, so a caller can report it against the edit
    it sent."""
    try:
        yield
    except ValueError as cause:
        raise ComponentEditRefusedError(
            cause, edit_index=index, read_version_id=read_version_id
        ) from cause


@contextmanager
def locate_the_edits(
    read_version_id: VersionId, written_by: Mapping[tuple[str, str], int]
) -> Iterator[None]:
    """For a refusal that belongs to the network rather than to one edit: ``written_by``
    names the edit that wrote each component."""
    try:
        yield
    except ValueError as cause:
        raise ComponentEditRefusedError(
            cause, written_by=dict(written_by), read_version_id=read_version_id
        ) from cause


def list_edit_warnings(
    network: Network, written: Sequence[ComponentModel], removed: Sequence[ComponentModel]
) -> tuple[ComponentEditWarning, ...]:
    return (
        *_list_reference_warnings(network, written, removed),
        *_list_capacity_warnings(written),
    )


def _list_reference_warnings(
    network: Network, written: Sequence[ComponentModel], removed: Sequence[ComponentModel]
) -> Iterator[ComponentEditWarning]:
    """Only the advisory references of the components the write touched, and those that name
    a component it removed."""
    held = {(component.component_type, component.name) for component in written}
    gone = {(component.component_type.strip().lower(), component.name) for component in removed}
    # A write that removed nothing can only have left its own components' references
    # dangling, so it reads those and not the whole network's.
    read = None if removed else written
    return (
        ComponentEditWarning(
            ComponentEditWarningKind.ADVISORY_REFERENCE, unresolved.location, unresolved.message
        )
        for unresolved in network.list_unresolved_references(read)
        if unresolved.strength is ReferenceStrength.ADVISORY
        and (
            (unresolved.component_type, unresolved.name) in held
            or _has_a_removed_target(unresolved, gone)
        )
    )


def _has_a_removed_target(
    unresolved: UnresolvedReference, gone: Collection[tuple[str, str]]
) -> bool:
    return any(
        (target.strip().lower(), unresolved.value) in gone for target in unresolved.target_types
    )


def _list_capacity_warnings(
    components: Sequence[ComponentModel],
) -> Iterator[ComponentEditWarning]:
    return (
        ComponentEditWarning(
            ComponentEditWarningKind.NEGATIVE_CAPACITY, negative.location, negative.message
        )
        for component in components
        for negative in list_negative_capacities(component)
    )


def get_component(network: Network, component_type: str, component_name: str) -> ComponentModel:
    """Matched among the type's components rather than by key, so a component stored under
    another casing of the type is found, as the listing finds it."""
    for component in network.list_components(component_type):
        if component.name == component_name:
            return component
    raise ComponentNotFoundError(
        f"network {network.name!r} holds no {component_type} {component_name!r}"
    )


def _build_components_by_key(network: Network) -> dict[tuple[str, str], ComponentModel]:
    return {
        (component.component_type, component.name): component for component in network.components
    }


def _build_patch(edit: ComponentEdit, held: ComponentModel) -> tuple[dict[str, Any], list[str]]:
    """A ``new_name`` other than the held one is passed on as a change, which renames."""
    named = dict(edit.attributes)
    if edit.new_name is not None and edit.new_name != held.name:
        named["name"] = edit.new_name
    changed = {attribute: value for attribute, value in named.items() if value is not None}
    cleared = [attribute for attribute, value in named.items() if value is None]
    return changed, cleared


def _validate_no_held_series_named(held: ComponentModel, attributes: Mapping[str, Any]) -> None:
    """A component body never shows a series, so a caller naming an attribute that holds one
    cannot know it would replace or clear it."""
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


def _validate_numeric_attributes(
    network: Network, edit: ComponentEdit, name: str
) -> AbstractContextManager[None]:
    """Wraps the model's build of the same attributes, so one error carries every refusal:
    the model's first, in its order, then these, in the caller's order. An attribute the
    model refuses keeps the model's entry alone."""
    # The conductor refuses a boolean too, but a refused build of the values never reaches a
    # curve's breakpoints, so every attribute is checked here.
    booleans = {
        failure.attribute: failure
        for failure in list_boolean_failures(network.model, edit.component_type, edit.attributes)
    }
    refused = [
        failure
        for attribute, value in edit.attributes.items()
        if (failure := booleans.get(attribute) or _find_non_finite_failure(attribute, value))
    ]
    return validate_numeric_attributes(edit.component_type, name, refused)


def _find_non_finite_failure(attribute: str, value: object) -> AttributeFailure | None:
    """A JSON body can carry a raw ``NaN`` or ``Infinity`` token, which the models read as
    unset or unbounded; a caller sends those as the strings ``"NaN"``, ``"Infinity"`` and
    ``"-Infinity"``. A non-finite value in a curve is left to the model, which refuses it."""
    if isinstance(value, float) and not math.isfinite(value):
        return AttributeFailure(
            attribute, "a number is finite; NaN and the infinities are sent as strings"
        )
    return None


def _add_component_from_values(
    network: Network, component_type: str, name: str, attributes: dict[str, Any]
) -> ComponentModel:
    curves = {k: v for k, v in attributes.items() if is_curve_value(v)}
    scalars = {k: v for k, v in attributes.items() if k not in curves}
    try:
        network.add_component(component_type, name, **scalars)
    except InvalidComponentAttributesError as refusal:
        failures = (
            *refusal.failures,
            *_find_curve_failures(network, component_type, name, scalars, curves, refusal),
        )
        raise build_value_shape_error(component_type, name, failures) from refusal
    handle = network.get_component_handle(component_type, name)
    if curves:
        handle.set_curve(**curves)
    return handle.component


def _find_curve_failures(
    network: Network,
    component_type: str,
    name: str,
    scalars: dict[str, Any],
    curves: dict[str, CurvePoints],
    scalar_refusal: InvalidComponentAttributesError,
) -> tuple[AttributeFailure, ...]:
    # A curve is written to a built component, and the scalar refusal means none was built,
    # so the curves are checked on a scratch network holding the scalars that were accepted.
    # When a refused scalar was required the scratch build fails too, and the curves are
    # left unchecked.
    refused = {failure.attribute.split(".")[0] for failure in scalar_refusal.failures}
    scratch = Network(name=network.name, framework=network.framework_name)
    try:
        scratch.add_component(
            component_type, name, **{k: v for k, v in scalars.items() if k not in refused}
        )
        scratch.get_component_handle(component_type, name).set_curve(**curves)
    except InvalidComponentAttributesError:
        return ()
    except ValueShapeError as curve_refusal:
        return curve_refusal.failures
    return ()
