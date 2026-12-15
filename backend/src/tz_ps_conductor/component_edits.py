"""What a caller asks a project to change about a network's components, and what it answers.

A caller names the change and reads the outcome; which components the network must hold to
check the change, and what the check is, are this package's business.
"""

from __future__ import annotations

from collections.abc import Callable, Collection, Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from enum import StrEnum
from typing import Any, NamedTuple, NoReturn

from tz_ps_datawarehouse import ComponentsChange, PutComponent, SeriesChange
from tz_ps_datawarehouse.errors import VersionConflictError
from tz_ps_models import (
    AttributeFailure,
    ComponentChangeMark,
    ComponentKey,
    ComponentModel,
    CustomConstraint,
    NamedModel,
    NetworkKey,
    ReferenceStrength,
    SeriesIdentity,
    UnresolvedReference,
    ValueKind,
    ValueShapeError,
    VersionId,
    VersionInfo,
    list_negative_capacities,
)
from tz_ps_models.component import NOT_ATTRIBUTES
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
from tz_ps_conductor.numeric_attributes import validate_component_numbers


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
    refused_attributes: tuple[AttributeFailure, ...] = ()
    """What the caller's own transport refuses about these attributes, merged into the
    refusal the framework answers, so one error carries every one. A transport that reads
    JSON puts the numbers JSON cannot carry here."""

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

    version: VersionInfo
    components: tuple[Mapping[str, Any] | None, ...]
    removed: tuple[ComponentKey, ...]
    warnings: tuple[ComponentEditWarning, ...]

    @property
    def version_id(self) -> VersionId:
        return self.version.version_id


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
    run: _ComponentEditRun

    def build_components_change(self) -> ComponentsChange:
        """What a save would write: each put names the attributes whose series a value the
        edits set replaces."""
        return self.run.build_components_change_replacing_series(
            self.network.build_components_change()
        )

    def build_series_change_to_write(self, change: SeriesChange) -> SeriesChange:
        """``change`` less each removal the edits already answered with a value. Called after
        ``build_components_change``."""
        return self.run.build_series_change_to_write(change)


def run_component_edits(
    network: NetworkWithoutSeriesValues,
    edits: Sequence[ComponentEdit],
    constraints: Sequence[CustomConstraint] | None = None,
    *,
    defers_held_series: bool = False,
) -> EditedNetwork:
    """Apply every edit, then replace the constraints, changing nothing in storage.

    Nothing is applied unless every edit applies: an edit that is refused raises before the
    next one is read. With ``defers_held_series``, a value set over an attribute that holds a
    series is checked against the series change the caller writes with it, rather than
    refused here.
    """
    read_version_id = get_read_version_id(network)
    run = _ComponentEditRun(network, defers_held_series=defers_held_series)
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
        warnings=tuple(
            list_edit_warnings(network, run.list_written_components(), run.list_removed())
        ),
        run=run,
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
    prepare_series_change: Callable[[SeriesChange], SeriesChange]
    """What ``Project.write_series`` takes as its ``prepare_change``, which finishes the
    check of every value the edits set over a series the change removes."""
    read_version_id: VersionId
    is_constraints_changed: bool
    components: tuple[Mapping[str, Any] | None, ...]
    removed: tuple[ComponentKey, ...]
    warnings: tuple[ComponentEditWarning, ...]


class _ComponentEditRun:
    """Applies edits to a network held in memory, which nothing saves until every edit has
    applied.

    One that ``defers_held_series`` takes a value for an attribute holding a series, for
    ``build_series_change_to_write`` to check against the series change sent with it.
    """

    def __init__(self, network: Network, *, defers_held_series: bool = False) -> None:
        self._network = network
        self._defers_held_series = defers_held_series
        self._values_set = _ValuesSetByComponent()
        self._put_keys: set[tuple[str, str]] = set()
        self._spellings = ComponentTypeSpellings.build_for_framework(network.framework_name)
        self._names = _ComponentsByName(network)
        self._read_version_id = get_read_version_id(network)
        self._deleted: list[tuple[int, str, str]] = []
        self._removed: list[ComponentModel] = []
        self._removed_keys: set[tuple[str, str]] = set()
        self.components: list[Mapping[str, Any] | None] = []
        self.removed: list[ComponentKey] = []
        self.written_by: dict[tuple[str, str], int] = {}
        self._marks_as_read: dict[tuple[str, str], ComponentChangeMark | None] = {}

    @property
    def has_changed(self) -> bool:
        """Whether the network now holds anything other than what the edits read.

        Read from the components the edits touched, so a batch of one edit does not walk the
        network. Each such component either moved, arrived or went, and the mark it was read
        with says which. Edits that undo each other move nothing, so they answer False.

        A rename moves every reference to the component, on components no edit named, so
        ``_update`` reads the mark of each of those before it renames.
        """
        return any(self._has_moved(key) for key in self._marks_as_read)

    def _has_moved(self, key: tuple[str, str]) -> bool:
        held = self._network.find_component(*key)
        mark = None if held is None else held.build_change_mark()
        return mark != self._marks_as_read[key]

    def _set_the_mark_as_read(
        self, component_type: str, name: str, held: ComponentModel | None
    ) -> None:
        """The mark the component under this name was read with, which the first edit to
        touch the name records and no later edit replaces."""
        self._marks_as_read.setdefault(
            (component_type, name), None if held is None else held.build_change_mark()
        )

    def _set_the_marks_of_what_names(self, component_type: str, name: str) -> None:
        """The mark of every component that names this one, read before a rename moves each
        of those references, so a batch that renames and renames back answers no change."""
        for referrer in self._network.list_referrers(component_type, name):
            self._set_the_mark_as_read(
                referrer.component_type,
                referrer.name,
                self._network.find_component(referrer.component_type, referrer.name),
            )

    def run_edit(self, index: int, edit: ComponentEdit) -> None:
        declared = self._build_declared_edit(edit)
        if declared.kind is ComponentEditKind.DELETE:
            self._delete(index, declared)
            self.components.append(None)
            return
        if declared.kind is ComponentEditKind.CREATE:
            component = self._create(index, declared)
        else:
            component = self._update(index, declared)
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
        """As the edits leave them: one written and then deleted, or left as it was read, is
        not among them."""
        held = (self._network.find_component(*key) for key in self.written_by)
        return [
            component
            for component in held
            if component is not None and self._has_moved((component.component_type, component.name))
        ]

    def list_removed(self) -> list[ComponentModel]:
        """Only those the network held before the edits."""
        return [
            component
            for component in self._removed
            if self._marks_as_read.get((component.component_type, component.name)) is not None
        ]

    def build_components_change_replacing_series(
        self, change: ComponentsChange
    ) -> ComponentsChange:
        """``change`` with each put naming the attributes it holds a value the edits set for,
        in place of any series the series change removes under its name."""
        replaced: dict[tuple[str, str], set[str]] = {}
        for named in self._values_set.list_every_value_set():
            if (identity := named.identity) is not None:
                key = (identity.component_type, identity.component_name)
                replaced.setdefault(key, set()).add(identity.attribute)
        self._put_keys = {
            (put.component.component_type, put.component.name) for put in change.put_components
        }
        return replace(
            change,
            put_components=tuple(
                _build_put_replacing_series(
                    put, replaced.get((put.component.component_type, put.component.name), set())
                )
                for put in change.put_components
            ),
        )

    def build_series_change_to_write(self, change: SeriesChange) -> SeriesChange:
        """``change`` less each removal whose component no put rewrites, and which holds the
        value the edits set for it, so a request sent again changes nothing. Refuses a value
        set over a held series the change does not remove. Called after
        ``build_components_change_replacing_series``."""
        self._validate_held_series_removed(change.removed_series)
        kept = frozenset(
            identity
            for identity in change.removed_series
            if not self._holds_the_value_set(identity)
        )
        if kept != change.removed_series:
            self._validate_still_at_read_version()
        return replace(change, removed_series=kept)

    def _validate_still_at_read_version(self) -> None:
        """A removal is dropped on what the edits read, so a version another writer has
        landed since may hold the series again."""
        current = VersionId(
            self._network.project.get_network_record(self._network.name).version.version_id
        )
        if current != self._read_version_id:
            key = NetworkKey(project=self._network.project_name, name=self._network.name)
            raise VersionConflictError(key, self._read_version_id, current)

    def _holds_the_value_set(self, identity: SeriesIdentity) -> bool:
        key = (identity.component_type, identity.component_name)
        if key in self._put_keys:
            return False
        identities = {named.identity for named in self._values_set.list_values_set_of(*key)}
        if identity not in identities:
            return False
        held = self._network.find_component(*key)
        return held is not None and identity.attribute in held.list_held_attributes()

    def _validate_held_series_removed(self, removed: Collection[SeriesIdentity]) -> None:
        kept: dict[int, list[_ValueSet]] = {}
        for named in self._values_set.list_every_value_set():
            if named.is_deferred and named.identity is not None and named.identity not in removed:
                kept.setdefault(named.index, []).append(named)
        for index, edit_named in sorted(kept.items()):
            with locate_the_edit(index, self._read_version_id):
                _validate_no_held_series_named(
                    edit_named[0].component_type,
                    edit_named[0].named_as,
                    [named.attribute for named in edit_named],
                    _HELD_SERIES_REMEDY_IN_A_FORM,
                )

    def _create(self, index: int, edit: ComponentEdit) -> ComponentModel:
        _validate_no_identity_among_the_attributes(edit, held_name=None)
        if edit.is_rename:
            _raise_an_identity_refusal(
                edit, "name", "a create takes its name from the component it creates"
            )
        self._set_the_mark_as_read(
            edit.component_type,
            edit.name,
            self._network.find_component(edit.component_type, edit.name),
        )
        with validate_component_numbers(
            self._network.model,
            edit.component_type,
            edit.name,
            edit.attributes,
            refused=edit.refused_attributes,
        ):
            created = _add_component_from_values(
                self._network, edit.component_type, edit.name, dict(edit.attributes)
            )
        self._names.add_the_name(created.component_key)
        self._values_set.append_every_value_set(
            _ValueSet(index, created.component_type, created.name, created.name, attribute)
            for attribute in edit.attributes
        )
        return created

    def _update(self, index: int, edit: ComponentEdit) -> ComponentModel:
        held = self._names.get_component(edit.component_type, edit.name)
        _validate_no_identity_among_the_attributes(edit, held_name=held.name)
        component_type, held_name = held.component_type, held.name
        if edit.new_name is not None and edit.new_name != held_name:
            self._set_the_marks_of_what_names(component_type, held_name)
        self._set_the_mark_as_read(component_type, held_name, held)
        if edit.new_name is not None:
            # A rename leaves the name it was read under holding nothing, which is a change
            # of its own: the name the edit gives may be one the batch has already freed.
            self._set_the_mark_as_read(
                component_type,
                edit.new_name,
                self._network.find_component(component_type, edit.new_name),
            )
        named = _list_held_series_named(held, edit.attributes)
        if not self._defers_held_series:
            _validate_no_held_series_named(component_type, held_name, named)
        changed, cleared = _build_patch(edit, held)
        with validate_component_numbers(
            self._network.model,
            edit.component_type,
            held_name,
            edit.attributes,
            refused=edit.refused_attributes,
        ):
            updated = self._network.update_component(
                component_type, held_name, set=changed, clear=cleared
            )
        if updated.name != held_name:
            self._names.set_the_component_name(component_type, held_name, updated.name)
        self._values_set.set_the_component_name(component_type, held_name, updated.name)
        set_here = dict.fromkeys(
            [*named, *(attribute for attribute in changed if attribute != "name")]
        )
        self._values_set.append_every_value_set(
            _ValueSet(
                index,
                component_type,
                held_name,
                updated.name,
                attribute,
                is_deferred=attribute in named,
            )
            for attribute in set_here
        )
        return updated

    def _is_removed(self, component_type: str, component_name: str) -> bool:
        """Whether an earlier edit's cascade in the batch took the component out."""
        return (_normalise_component_type(component_type), component_name) in self._removed_keys

    def _delete(self, index: int, edit: ComponentEdit) -> None:
        if edit.removes_dependents and self._is_removed(edit.component_type, edit.name):
            return
        held = self._names.get_component(edit.component_type, edit.name)
        if edit.removes_dependents:
            removed = self._network.remove_component_and_dependents(held.component_type, held.name)
        else:
            removed = [self._network.remove_component(held.component_type, held.name)]
        self._removed.extend(removed)
        self._removed_keys.update(
            (_normalise_component_type(component.component_type), component.name)
            for component in removed
        )
        for component in removed:
            self._names.remove_the_name(component.component_key)
            self._set_the_mark_as_read(component.component_type, component.name, component)
            self._values_set.set_the_component_name(component.component_type, component.name, None)
            self.written_by.pop((component.component_type, component.name), None)
            self._deleted.append((index, component.component_type, component.name))
            self.removed.append(
                ComponentKey(component_type=component.component_type, name=component.name)
            )


class _ValuesSetByComponent:
    """Every value the edits set, in the order they set them, and by the component each one
    now names.

    The order is what a refusal is reported in. The index is what keeps a run of n edits
    from scanning every value the earlier edits set, which costs the square of the batch
    size.
    """

    def __init__(self) -> None:
        self._every: list[_ValueSet] = []
        self._by_component: dict[tuple[str, str], list[_ValueSet]] = {}

    def append_every_value_set(self, values_set: Iterable[_ValueSet]) -> None:
        """The sequence is this run's own list and not a stored one, so nothing can be
        absent, and a second value set for one attribute is kept: the order is what a
        refusal is reported in."""
        for value_set in values_set:
            self._every.append(value_set)
            if value_set.component_name is not None:
                key = (value_set.component_type, value_set.component_name)
                self._by_component.setdefault(key, []).append(value_set)

    def list_every_value_set(self) -> list[_ValueSet]:
        return list(self._every)

    def list_values_set_of(self, component_type: str, component_name: str) -> list[_ValueSet]:
        return list(self._by_component.get((component_type, component_name), ()))

    def set_the_component_name(
        self, component_type: str, component_name: str, new_name: str | None
    ) -> None:
        """The name every value set of this component now follows, or None once an edit
        deletes it, when the value and the series go with it."""
        if new_name == component_name:
            return
        moved = self._by_component.pop((component_type, component_name), [])
        for value_set in moved:
            value_set.component_name = new_name
        if new_name is None or not moved:
            return
        self._by_component.setdefault((component_type, new_name), []).extend(moved)


@dataclass
class _ValueSet:
    """A value the edits set, by a create or an update; one an update sets over a held series
    ``is_deferred`` until the series change is checked.

    ``component_name`` follows the component through every later rename, so a component
    given its old name cannot answer for it, and is None once an edit deletes it, when the
    value and the series go with it. ``named_as`` is the name the edit addressed.
    """

    index: int
    component_type: str
    named_as: str
    component_name: str | None
    attribute: str
    is_deferred: bool = False

    @property
    def identity(self) -> SeriesIdentity | None:
        if self.component_name is None:
            return None
        return SeriesIdentity(self.component_type, self.component_name, self.attribute)


def _build_put_replacing_series(put: PutComponent, attributes: Collection[str]) -> PutComponent:
    held = put.component.list_held_attributes()
    return replace(
        put, replaced_series=frozenset(attribute for attribute in attributes if attribute in held)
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
) -> list[ComponentEditWarning]:
    return [
        *_iterate_reference_warnings(network, written, removed),
        *_iterate_capacity_warnings(written),
    ]


def _iterate_reference_warnings(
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


def _iterate_capacity_warnings(
    components: Sequence[ComponentModel],
) -> Iterator[ComponentEditWarning]:
    return (
        ComponentEditWarning(
            ComponentEditWarningKind.NEGATIVE_CAPACITY, negative.location, negative.message
        )
        for component in components
        for negative in list_negative_capacities(component)
    )


class _ComponentsByName:
    """Each type's component keys by name, built from one listing of that type and read by
    name after.

    A run of n edits would otherwise scan the network n times, which costs the square of
    the batch size.

    A name answers every key the listing held under it, in the listing's order, and the
    network answers which of them it still holds, so a name no key is left under is
    refused. A delete takes its key out, because a create under that name again is the
    last of its type and a listing would answer the key that stayed first.
    """

    def __init__(self, network: Network) -> None:
        self._network = network
        self._keys_by_type: dict[str, dict[str, list[ComponentKey]]] = {}

    def get_component(self, component_type: str, component_name: str) -> ComponentModel:
        for key in self._read_keys_of(component_type).get(component_name, ()):
            held = self._network.find_component(key.component_type, key.name)
            if held is not None:
                return held
        raise ComponentNotFoundError(
            f"network {self._network.name!r} holds no {component_type} {component_name!r}"
        )

    def add_the_name(self, component_key: ComponentKey) -> None:
        """A created component is the last of its type, so a listing made now would answer
        it last under its name.

        It refuses no duplicate, which its row of the verb table asks of a stored
        container: the model refuses a duplicate key before this call. It does nothing
        where the index holds no listing of the type yet.
        """
        keys = self._keys_by_type.get(_normalise_component_type(component_key.component_type))
        if keys is not None:
            keys.setdefault(component_key.name, []).append(component_key)

    def remove_the_name(self, component_key: ComponentKey) -> None:
        keys = self._keys_by_type.get(_normalise_component_type(component_key.component_type))
        if keys is not None and component_key.name in keys:
            keys[component_key.name] = [
                key for key in keys[component_key.name] if key != component_key
            ]

    def set_the_component_name(self, component_type: str, held_name: str, new_name: str) -> None:
        """A renamed component keeps its place among its type, so the key moves to the new
        name only while that place cannot be in doubt: one key under the name it held, and
        none under the name it takes. Any other rename reads the type again."""
        keys = self._keys_by_type.get(_normalise_component_type(component_type))
        if keys is None:
            return
        held = keys.get(held_name) or []
        if len(held) != 1 or keys.get(new_name):
            self.clear_the_names_of(component_type)
            return
        keys.pop(held_name)
        keys[new_name] = [ComponentKey(name=new_name, component_type=held[0].component_type)]

    def clear_the_names_of(self, component_type: str) -> None:
        self._keys_by_type.pop(_normalise_component_type(component_type), None)

    def _read_keys_of(self, component_type: str) -> Mapping[str, list[ComponentKey]]:
        normalised = _normalise_component_type(component_type)
        keys = self._keys_by_type.get(normalised)
        if keys is None:
            keys = {}
            for component in self._network.list_components(component_type):
                keys.setdefault(component.name, []).append(component.component_key)
            self._keys_by_type[normalised] = keys
        return keys


def _normalise_component_type(component_type: str) -> str:
    """One index for every casing of a type, because a listing of either answers both."""
    return NamedModel.normalise_name(component_type, "component type")


def _validate_no_identity_among_the_attributes(
    edit: ComponentEdit, *, held_name: str | None
) -> None:
    """A component's identity is the edit's own, never one of its attributes.

    A name among them would reach ``Network.update_component`` as a change of identity,
    which leaves the run holding a component it never read, and every other reserved name
    reaches ``Network.add_component``, which refuses it with a bare ``TypeError``.

    ``held_name`` is the name the component holds. A name equal to it says nothing, so it
    passes and the patch drops it, and a name sent as ``None`` passes too: clearing a name
    is what the model refuses, beside every other refusal of the same write. A create holds
    no name yet, so it passes none and every name among its attributes is refused.
    """
    for attribute in NOT_ATTRIBUTES:
        if attribute not in edit.attributes:
            continue
        if attribute == "name" and held_name is not None:
            sent = edit.attributes[attribute]
            if sent is None or sent == held_name:
                continue
        _raise_an_identity_refusal(
            edit, attribute, f"a component's {attribute} is not one of its attributes"
        )


def _raise_an_identity_refusal(edit: ComponentEdit, attribute: str, remedy: str) -> NoReturn:
    failure = AttributeFailure(attribute, remedy)
    raise InvalidComponentAttributesError(
        f"invalid attributes for {edit.component_type} {edit.name!r}: {attribute}", (failure,)
    )


def _build_patch(edit: ComponentEdit, held: ComponentModel) -> tuple[dict[str, Any], list[str]]:
    """A ``new_name`` other than the held one is passed on as a change, which renames."""
    # A name equal to the held one says nothing; one sent as ``None`` is a cleared name,
    # which the model refuses beside every other refusal of the same write.
    named = {
        attribute: value
        for attribute, value in edit.attributes.items()
        if attribute != "name" or value is None
    }
    if edit.new_name is not None and edit.new_name != held.name:
        named["name"] = edit.new_name
    changed = {attribute: value for attribute, value in named.items() if value is not None}
    cleared = [attribute for attribute, value in named.items() if value is None]
    return changed, cleared


def _list_held_series_named(held: ComponentModel, attributes: Mapping[str, Any]) -> list[str]:
    return [
        attribute
        for attribute in attributes
        if (parameter := held.find_parameter(attribute)) is not None
        and parameter.value_kind is ValueKind.SERIES
    ]


_HELD_SERIES_REMEDY = "change or remove it by writing the network's series"

_HELD_SERIES_REMEDY_IN_A_FORM = "remove the series in the same request or leave out the value"


def _validate_no_held_series_named(
    component_type: str,
    component_name: str,
    attributes: Sequence[str],
    remedy: str = _HELD_SERIES_REMEDY,
) -> None:
    """``attributes`` are those a caller names that hold a series. A component body never
    shows a series, so a caller naming one cannot know it would replace or clear it, unless
    the same request removes that series."""
    if not attributes:
        return
    raise InvalidComponentAttributesError(
        f"invalid attributes for {component_type} {component_name!r}: "
        + ", ".join(attributes)
        + " hold a series",
        tuple(AttributeFailure(attribute, f"holds a series; {remedy}") for attribute in attributes),
    )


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
