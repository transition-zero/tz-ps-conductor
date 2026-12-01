"""A network read without its series' values, whose save writes only what an edit changed."""

from __future__ import annotations

import itertools
from collections.abc import Collection, Iterable, Iterator, Mapping
from contextlib import contextmanager
from typing import Any, NamedTuple

import numpy as np
from tz_ps_datawarehouse import (
    ComponentsChange,
    CorruptRecordError,
    NetworkNotFoundError,
    ProjectNotFoundError,
    PutComponent,
)
from tz_ps_datawarehouse.errors import VersionConflictError, VersionNotFoundError
from tz_ps_models import (
    ComponentChangeMark,
    ComponentKey,
    ComponentModel,
    CustomConstraint,
    DerivedValue,
    FloatArray,
    HeldSeries,
    NetworkDocument,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    Parameter,
    SeriesIdentity,
    UnresolvedReference,
    VersionId,
    VersionInfo,
    parse_network_without_series,
)
from tz_ps_models.parameter import ReferenceStrength, ValueKind
from tz_ps_models.references import normalise_type_name

from tz_ps_conductor.errors import ComponentsNotReadError, SeriesValuesNotReadError
from tz_ps_conductor.network import Network


class SeriesStandIns:
    """For each series a network did not read, a read-only array of the series' length that
    takes no memory. An edit moves a stand-in as it moves any series, so the stand-ins a
    component holds at a save name the stored series it keeps."""

    def __init__(self) -> None:
        self._held: dict[int, tuple[FloatArray, SeriesIdentity]] = {}
        self._numbers = itertools.count(1)

    def build_stand_in(self, held: HeldSeries) -> FloatArray:
        """Each stand-in repeats a number of its own, which is no value of its series: two
        stand-ins of one length must not compare equal, or an edit that moves one would
        read as no change."""
        stand_in = np.broadcast_to(np.float64(next(self._numbers)), (held.length,))
        self._held[id(stand_in)] = (stand_in, held.identity)
        return stand_in

    def find_source(self, values: object) -> SeriesIdentity | None:
        held = self._held.get(id(values))
        if held is None or held[0] is not values:
            return None
        return held[1]

    def set_sources(self, model: NetworkModel) -> None:
        """After a save, each stand-in a component holds names that component's series, and
        a stand-in no component holds is forgotten."""
        held: dict[int, tuple[FloatArray, SeriesIdentity]] = {}
        for component in model.components:
            for parameter in component.parameters:
                if self.find_source(parameter.values) is not None:
                    identity = SeriesIdentity(
                        component.component_type, component.name, parameter.attribute
                    )
                    held[id(parameter.values)] = (parameter.values, identity)
        self._held = held


class _DocumentFields(NamedTuple):
    """What a save of components cannot change."""

    name: str
    framework_name: str
    timesteps: tuple[str, ...]
    derived_values: tuple[DerivedValue, ...]

    @classmethod
    def read(cls, network: Network) -> _DocumentFields:
        return cls(network.name, network.framework_name, network.timesteps, network.derived_values)


class _Results(NamedTuple):
    status: NetworkStatus
    metadata: dict[str, Any]

    @classmethod
    def read(cls, model: NetworkModel) -> _Results:
        return cls(model.status, dict(model.metadata))

    @property
    def is_empty(self) -> bool:
        return self.status is NetworkStatus.NOT_RUN and not self.metadata


class _ComponentMarks(NamedTuple):
    """What a save compares a component against, in place of a copy of it: its mark as the
    version holds it, and its mark with its outputs dropped."""

    as_held: ComponentChangeMark
    without_outputs: ComponentChangeMark


class _HeldComponents(NamedTuple):
    """Every component the network holds now, with the mark of each and the keys of those
    an edit changed."""

    by_key: dict[ComponentKey, ComponentModel]
    marks: dict[ComponentKey, ComponentChangeMark]
    changed: list[ComponentKey]


class NetworkWithoutSeriesValues(Network):
    """A network read without its series' values. Each input series is a stand-in of its
    length, so an edit, a check and a solve treat the network as one that holds its series.
    A save writes what the edits changed as a ``ComponentsChange``, so no series value is read
    or written. A call that needs a series value raises SeriesValuesNotReadError, and so does
    a save that changes the time axis, the framework, the derived values or the name."""

    _stand_ins: SeriesStandIns
    _saved_marks: dict[ComponentKey, _ComponentMarks]
    """The mark of each component as the version read or last saved holds it, never a copy
    of the component."""
    _saved_fields: _DocumentFields
    _saved_description: str
    _saved_constraints: tuple[CustomConstraint, ...]
    _saved_results: _Results

    _holds_every_component: bool
    """False for a network read with a selection, whose check asks storage about the
    components it does not hold."""
    _held_targets: dict[tuple[str, str], bool]
    """Whether the version holds each component a reference of this network names, asked of
    storage once for each."""

    @property
    def holds_rules_over_every_component(self) -> bool:
        """Whether this network's own checks read components a selection does not hold: a
        constraint or a derived value steps to whatever components its expression names."""
        return bool(self.constraints or self._model.derived_values)

    @classmethod
    def build_from_document(cls, stored: NetworkDocument) -> NetworkWithoutSeriesValues:
        """The record's key wins over the names the document holds, as a full load's
        does. Raises CorruptRecordError for a series of a component the document lacks."""
        return cls._build_from_stored(stored, holds_every_component=True)

    @classmethod
    def build_from_selected_document(cls, stored: NetworkDocument) -> NetworkWithoutSeriesValues:
        """One selection's components alone, for a caller that edits those and no other.

        Its save writes what it changed, as a whole network's does. Its check asks storage
        which references of the version name nothing, because the rule that a write is
        refused while any component holds a required reference that names nothing covers
        every component the version holds.
        """
        return cls._build_from_stored(stored, holds_every_component=False)

    @classmethod
    def _build_from_stored(
        cls, stored: NetworkDocument, *, holds_every_component: bool
    ) -> NetworkWithoutSeriesValues:
        model = parse_network_without_series(stored.document)
        model.project_name, model.name = stored.record.key
        network = cls._build_around(model)
        network._holds_every_component = holds_every_component
        network._held_targets = {}
        network._stand_ins = SeriesStandIns()
        network._add_stand_ins(stored.series)
        network._set_saved_version(stored.record.version)
        return network

    def _find_unresolved_references(self) -> list[UnresolvedReference] | None:
        """Every reference of the version that names nothing, less the components this
        network holds, plus the references those hold now.

        A component this network holds is about to change, so what the version stores about
        it is stale: its own references are walked here instead, against the components the
        version holds. That is what keeps a write that fixes a dangling reference from being
        refused by the state it is fixing.
        """
        if self._holds_every_component:
            return None
        read = self._version_info
        assert read is not None
        held = {
            _build_match(component.component_type, component.name)
            for component in self._model.components
        }
        owner = self._get_the_project_this_network_was_read_through()
        with self._locate_a_replaced_version():
            stored = owner.list_unresolved_references(
                self.name,
                version_id=read.version_id,
                strength=ReferenceStrength.REQUIRED,
            )
        return [
            *(
                unresolved
                for unresolved in stored
                if _build_match(unresolved.component_type, unresolved.name) not in held
            ),
            *self._list_unresolved_references_held(),
        ]

    def _read_held_targets(self, named: set[ComponentKey]) -> set[tuple[str, str]]:
        """Which of ``named`` the version holds, asked of storage once for each key.

        The answers are kept, so a warning read after a save asks storage nothing: it would
        otherwise read the version it just wrote, which an unversioned backend may already
        have replaced. A component the version holds stays held, because a save of
        components writes no component this network did not read.
        """
        read = self._version_info
        assert read is not None
        unknown = [
            key
            for key in named
            if _build_match(key.component_type, key.name) not in self._held_targets
        ]
        if unknown:
            owner = self._get_the_project_this_network_was_read_through()
            with self._locate_a_replaced_version():
                answered = owner.list_held_component_keys(
                    self.name, unknown, version_id=read.version_id
                )
            found = {_build_match(key.component_type, key.name) for key in answered}
            for key in unknown:
                match = _build_match(key.component_type, key.name)
                self._held_targets[match] = match in found
        return {match for match, holds in self._held_targets.items() if holds}

    def list_unresolved_references(
        self, components: Collection[ComponentModel] | None = None
    ) -> list[UnresolvedReference]:
        """As ``Network.list_unresolved_references``, except that a network holding part of
        its components resolves each reference against the components the version holds as
        well as those it holds itself."""
        if self._holds_every_component:
            return super().list_unresolved_references(components)
        return self._list_unresolved_references_held(components)

    def _list_unresolved_references_held(
        self, components: Collection[ComponentModel] | None = None
    ) -> list[UnresolvedReference]:
        """The references of the components this network holds, resolved against the
        components the version holds as well as these."""
        walked = self._model.list_unresolved_references(components)
        if not walked:
            return []
        read = self._version_info
        assert read is not None
        # A type a caller wrote may be blank, as a Shape's `component` field can be: no
        # component holds a blank type, so the reference stays unresolved and storage is not
        # asked, where a selection of a blank type would raise.
        named = {
            ComponentKey(name=unresolved.value, component_type=target)
            for unresolved in walked
            for target in unresolved.target_types
            if target.strip()
        }
        resolved = self._read_held_targets(named)
        return [
            unresolved
            for unresolved in walked
            if not any(
                _build_match(target, unresolved.value) in resolved
                for target in unresolved.target_types
            )
        ]

    def _add_stand_ins(self, series: Iterable[HeldSeries]) -> None:
        for held in series:
            identity = held.identity
            component = self._model.find_component(
                ComponentKey(name=identity.component_name, component_type=identity.component_type)
            )
            if component is None:
                raise CorruptRecordError(f"{self.project_name}/{self.name}")
            stand_in = self._stand_ins.build_stand_in(held)
            component.set_parameter(
                Parameter.model_construct(attribute=identity.attribute, values=stand_in),
                check_capability=False,
            )

    def _set_saved_version(
        self, info: VersionInfo, *, marks: Mapping[ComponentKey, ComponentChangeMark] | None = None
    ) -> None:
        """No digest: one would read every stand-in as numbers. ``marks`` is the mark of each
        component a save has just written, which saves a second pass over them."""
        self._version_info = info
        self._saved_digest = ""
        self._saved_fields = _DocumentFields.read(self)
        self._saved_description = self.description
        self._saved_constraints = self.constraints
        self._saved_results = _Results.read(self._model)
        self._saved_marks = self._build_saved_marks(self._build_marks() if marks is None else marks)
        self._stand_ins.set_sources(self._model)

    def _build_marks(self) -> dict[ComponentKey, ComponentChangeMark]:
        return {
            component.component_key: component.build_change_mark()
            for component in self._model.components
        }

    def _build_saved_marks(
        self, held: Mapping[ComponentKey, ComponentChangeMark]
    ) -> dict[ComponentKey, _ComponentMarks]:
        """A component needs a second mark only when the version holds a result: an edit
        drops every output, and the version holds none to drop otherwise."""
        if self._saved_results.is_empty:
            return {key: _ComponentMarks(mark, mark) for key, mark in held.items()}
        return {
            component.component_key: _ComponentMarks(
                held[component.component_key],
                self._build_without_outputs(component).build_change_mark(),
            )
            for component in self._model.components
        }

    def save(
        self, *, title: str, description: str = "", expected_version_id: VersionId | None = None
    ) -> VersionInfo:
        """Writes what the edits changed onto the version this network read or last saved.
        A save that changes nothing writes nothing, and answers that version: a change of
        components drops the outputs, which the version holds."""
        self.validate()
        change, marks = self._build_change_and_marks()
        read = self._version_info
        assert read is not None
        if not self._holds_changes(change):
            return read
        with self._locate_a_deleted_project():
            info = self._get_the_project_this_network_was_read_through().update_components(
                self.name,
                change,
                title=title,
                description=description,
                parent_version_id=read.version_id,
                expected_version_id=expected_version_id,
            )
        # The write changes no component held here, so what the change was built from is
        # what the new version holds.
        self._set_saved_version(info, marks=marks)
        return info

    def build_components_change(self) -> ComponentsChange:
        """What a save would write onto the version this network read or last saved, for
        ``Project.write_series`` to write with a series change. Checks the network as a save
        does."""
        self.validate()
        return self._build_change_and_marks()[0]

    def list_series_sources(self) -> dict[SeriesIdentity, SeriesIdentity]:
        """Each input series this network holds of the version it read or last saved, under
        its identity now, by the identity that version stores it under. A series of a
        component created since is not among them."""
        return {
            SeriesIdentity(component.component_type, component.name, parameter.attribute): source
            for component in self._model.components
            for parameter in component.parameters
            if (source := self._stand_ins.find_source(parameter.values)) is not None
        }

    def model_dump(self) -> dict[str, Any]:
        raise SeriesValuesNotReadError(f"network {self.name!r} holds no series value to dump")

    def build_frame(self, component_type: str | type[ComponentModel]) -> Any:
        raise SeriesValuesNotReadError(f"network {self.name!r} holds no series value to frame")

    def _has_unsaved_edits(self) -> bool:
        return self._holds_changes(self._build_change_and_marks()[0])

    def _holds_changes(self, change: ComponentsChange) -> bool:
        return (
            bool(change.removed_components or change.put_components)
            or change.network_description is not None
            or change.constraints is not None
            or _Results.read(self._model) != self._saved_results
        )

    def _save_before_solving(self) -> None:
        self.save(title="save before solving")

    def _build_change_and_marks(
        self,
    ) -> tuple[ComponentsChange, dict[ComponentKey, ComponentChangeMark]]:
        """The change a save would write, and the mark of every component it read to build
        it."""
        held = self._build_held_components()
        return self._build_change(held), held.marks

    def _build_held_components(self) -> _HeldComponents:
        by_key = {component.component_key: component for component in self._model.components}
        marks = self._build_marks()
        changed = [key for key, mark in marks.items() if not self._is_unchanged(key, mark)]
        return _HeldComponents(by_key, marks, changed)

    def _build_change(self, held: _HeldComponents) -> ComponentsChange:
        self._validate_document_unchanged()
        removed = frozenset(self._saved_marks.keys() - held.by_key.keys())
        self._validate_the_components_were_read(removed, frozenset(held.by_key.keys()))
        return ComponentsChange(
            removed_components=removed,
            put_components=tuple(
                self._build_put_component(held.by_key[key]) for key in held.changed
            ),
            network_description=None
            if self.description == self._saved_description
            else self.description,
            constraints=None if self.constraints == self._saved_constraints else self.constraints,
        )

    @contextmanager
    def _locate_a_deleted_project(self) -> Iterator[None]:
        """A write through the project this network was read with asks no second time
        whether that project is there, so one deleted meanwhile answers that the network is
        gone. The project is what a caller lost."""
        from tz_ps_conductor.project import Project  # local import: it imports this module.

        try:
            yield
        except NetworkNotFoundError:
            factory = self._projects or Project.build_default_factory()
            if factory.has_project(self.project_name):
                raise
            raise ProjectNotFoundError(self.project_name) from None

    @contextmanager
    def _locate_a_replaced_version(self) -> Iterator[None]:
        """A backend that keeps one version refuses a read of the version this network read
        once another write replaces it. That is a conflict, not a missing network: a caller
        retries a conflict and gives up on a read that answers nothing. A read through the
        project this network holds names that project when it is the project that is gone."""
        read = self._version_info
        assert read is not None
        try:
            with self._locate_a_deleted_project():
                yield
        except VersionNotFoundError:
            with self._locate_a_deleted_project():
                record = self._get_the_project_this_network_was_read_through().get_network_record(
                    self.name
                )
            raise VersionConflictError(
                NetworkKey(project=self.project_name, name=self.name),
                VersionId(read.version_id),
                VersionId(record.version.version_id),
            ) from None

    def _validate_the_components_were_read(
        self, removed: frozenset[ComponentKey], held: frozenset[ComponentKey]
    ) -> None:
        """A network holding part of its components saves a change to those it read, and no
        other.

        It cannot say which of the components it did not read required one it removes, and a
        component it adds may be one the version already holds, which a put replaces along
        with the series that component keeps. A create and a delete read the whole network.
        """
        if self._holds_every_component:
            return
        added = held - self._saved_marks.keys()
        if not removed and not added:
            return
        named = ", ".join(f"{key.component_type} {key.name!r}" for key in sorted(removed | added))
        raise ComponentsNotReadError(
            f"network {self.name!r} read only some of its components, so a save cannot add "
            f"or remove one: {named}"
        )

    def _validate_document_unchanged(self) -> None:
        changed = [
            field
            for field, saved, held in zip(
                _DocumentFields._fields, self._saved_fields, _DocumentFields.read(self), strict=True
            )
            if saved != held
        ]
        if changed:
            raise SeriesValuesNotReadError(
                f"network {self.name!r} was read without its series' values, so a save cannot "
                f"change its {', '.join(changed)}"
            )

    def _is_unchanged(self, key: ComponentKey, mark: ComponentChangeMark) -> bool:
        """An edit drops every output in place, and the warehouse drops them from the version
        too, so a component that lost only its outputs is unchanged."""
        saved = self._saved_marks.get(key)
        if saved is None:
            return False
        if mark == saved.as_held:
            return True
        return self._has_cleared_results() and mark == saved.without_outputs

    def _has_cleared_results(self) -> bool:
        return _Results.read(self._model).is_empty

    def _build_without_outputs(self, component: ComponentModel) -> ComponentModel:
        without = _copy_component(component)
        declared = self._model.find_component_type(component.component_type)
        if declared is not None:
            without.drop_outputs(declared)
        return without

    def _build_put_component(self, component: ComponentModel) -> PutComponent:
        """The component less its stand-ins, with the series they name."""
        stripped = component.model_copy()
        kept: set[SeriesIdentity] = set()
        for parameter in component.parameters:
            if parameter.value_kind is not ValueKind.SERIES:
                continue
            source = self._stand_ins.find_source(parameter.values)
            if source is None or source.attribute != parameter.attribute:
                raise SeriesValuesNotReadError(
                    f"{component.component_type} {component.name!r} holds a series "
                    f"{parameter.attribute!r} that network {self.name!r} did not read"
                )
            kept.add(source)
            stripped.remove_parameter(parameter.attribute)
        return PutComponent(stripped, frozenset(kept))


def _copy_component(component: ComponentModel) -> ComponentModel:
    """A copy that shares no mapping with ``component``, and shares its series' arrays, which
    nothing writes to."""
    copied: ComponentModel = component.model_copy(update={"unmapped": dict(component.unmapped)})
    return copied


def _build_match(component_type: str, name: str) -> tuple[str, str]:
    """A component's identity as a match: its type lowercased, as every reference match
    reads it, and its name as it stands. A stored component names its type in whatever case
    it was written with, and a rule names it as the framework declares it."""
    return normalise_type_name(component_type), name
