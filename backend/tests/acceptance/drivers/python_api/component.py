from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

from tz_ps_datawarehouse import VersionConflictError
from tz_ps_models import ReferenceStrength, UnresolvedReference
from tz_ps_models.errors import InvalidNetworkValuesError

from tests.acceptance.drivers.interfaces import ComponentEdit
from tests.acceptance.drivers.python_api.project import get_project
from tz_ps_composer import (
    ComponentHasReferrersError,
    ComponentNotFoundError,
    DuplicateComponentError,
    InvalidComponentAttributesError,
    Network,
)
from tz_ps_composer.dependencies import discover_frameworks

if TYPE_CHECKING:
    from tz_ps_models import ComponentModel, VersionId

    from tests.acceptance.drivers.interfaces import (
        AttributeRefusal,
        ComponentReference,
        ComponentRefusal,
        EditKind,
        ReferrerKind,
        WriteWarning,
    )

_TITLE = "acceptance"
_ERROR_BY_REFUSAL: Mapping[ComponentRefusal, type[Exception]] = {
    "taken": DuplicateComponentError,
    "stale": VersionConflictError,
    "not held": ComponentNotFoundError,
    "invalid value": InvalidComponentAttributesError,
}
_REFUSALS = (
    ComponentHasReferrersError,
    ComponentNotFoundError,
    DuplicateComponentError,
    InvalidComponentAttributesError,
    InvalidNetworkValuesError,
    VersionConflictError,
)


class PythonComponentDriver:
    def __init__(self) -> None:
        # A notebook discovers the frameworks on its first registry read, which the test
        # process turns off, so a scenario run alone would find no framework.
        discover_frameworks()
        self._changed_in: tuple[str, str] | None = None
        self._versions_before = 0
        self._refusal: Exception | None = None
        self._versions_read: dict[tuple[str, str], VersionId | None] = {}
        self._warnings: list[str] = []

    def has_component(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
    ) -> None:
        held = _get_network(project, network)
        held.add_component(component_type, name, **attributes)
        held.save(title=_TITLE)

    def rename(
        self, project: str, network: str, component_type: str, name: str, new_name: str
    ) -> None:
        self._start_change(project, network)
        held = _get_network(project, network)
        try:
            held.update_component_name(component_type, name, new_name)
            self._save(held, project, network)
        except (DuplicateComponentError, VersionConflictError) as refusal:
            self._refusal = refusal

    def confirm_present(self, project: str, network: str, component_type: str, name: str) -> None:
        _get_component(project, network, component_type, name)

    def confirm_absent(self, project: str, network: str, component_type: str, name: str) -> None:
        found = _get_network(project, network).find_component(component_type, name)
        if found is not None:
            raise AssertionError(f"expected no {component_type} {name!r}, found {found!r}")

    def confirm_refers_to(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attribute: str,
        value: object,
    ) -> None:
        found = getattr(_get_component(project, network, component_type, name), attribute)
        if found != value:
            raise AssertionError(
                f"expected {component_type} {name!r} to name {value!r} in {attribute}, "
                f"found {found!r}"
            )

    def confirm_no_new_version(self) -> None:
        if self._changed_in is None:
            raise AssertionError("expected a rename or an addition, found none")
        found = _count_versions(*self._changed_in)
        if found != self._versions_before:
            raise AssertionError(f"expected {self._versions_before} versions still, found {found}")

    def confirm_refused(self, reason: ComponentRefusal) -> None:
        expected = _ERROR_BY_REFUSAL[reason]
        if not isinstance(self._refusal, expected):
            raise AssertionError(f"expected {expected.__name__}, found {self._refusal!r}")

    def add(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
    ) -> None:
        self._start_change(project, network)
        held = _get_network(project, network)
        held.add_component(component_type, name, **attributes)
        try:
            self._save(held, project, network)
        except (InvalidNetworkValuesError, VersionConflictError) as refusal:
            self._refusal = refusal

    def change(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
        cleared: Sequence[str],
    ) -> None:
        self._start_change(project, network)
        held = _get_network(project, network)
        try:
            held.update_component(component_type, name, set=attributes, clear=cleared)
            self._save(held, project, network)
        except _REFUSALS as refusal:
            self._refusal = refusal

    def confirm_refused_as_unresolved(self, location: str, referred: str) -> None:
        if not isinstance(self._refusal, InvalidNetworkValuesError):
            raise AssertionError(f"expected InvalidNetworkValuesError, found {self._refusal!r}")
        problems = self._refusal.problems
        if not any(
            isinstance(problem, UnresolvedReference)
            and problem.location == location
            and problem.value == referred
            for problem in problems
        ):
            raise AssertionError(
                f"expected a problem at {location} naming {referred!r}, found {problems}"
            )

    def read(self, project: str, network: str) -> None:
        self._versions_read[(project, network)] = _get_network(project, network).version

    def remove(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        *,
        with_dependents: bool = False,
    ) -> None:
        kind: EditKind = "remove with dependents" if with_dependents else "remove"
        self.save_edits(project, network, [ComponentEdit(kind, component_type, name)])

    def save_edits(self, project: str, network: str, edits: Sequence[ComponentEdit]) -> None:
        self._start_change(project, network)
        held = _get_network(project, network)
        removed: list[ComponentModel] = []
        written = {key for key in map(_find_written, edits) if key is not None}
        try:
            for edit in edits:
                removed.extend(_apply(held, edit))
            for edit in edits:
                if (
                    edit.kind == "remove"
                    and held.find_component(edit.component_type, edit.name) is None
                ):
                    held.validate_no_required_referrers(edit.component_type, edit.name)
            self._save(held, project, network)
        except _REFUSALS as refusal:
            self._refusal = refusal
            return
        names = {(component.component_type, component.name) for component in removed}
        self._warnings = [
            unresolved.location
            for unresolved in held.list_unresolved_references()
            if unresolved.strength is ReferenceStrength.ADVISORY
            and (
                (unresolved.component_type, unresolved.name) in written
                or any((target, unresolved.value) in names for target in unresolved.target_types)
            )
        ]

    def confirm_new_version(self) -> None:
        if self._changed_in is None:
            raise AssertionError("expected a write, found none")
        found = _count_versions(*self._changed_in)
        if found != self._versions_before + 1:
            raise AssertionError(
                f"expected one version more than {self._versions_before}, found {found}"
            )

    def confirm_refused_as_needed(self, referrers: Sequence[tuple[str, str]]) -> None:
        if not isinstance(self._refusal, ComponentHasReferrersError):
            raise AssertionError(f"expected ComponentHasReferrersError, found {self._refusal!r}")
        found = sorted(
            {(referrer.component_type, referrer.name) for referrer in self._refusal.referrers}
        )
        if found != sorted(referrers):
            raise AssertionError(f"expected {sorted(referrers)} to need it, found {found}")

    def confirm_warned(self, warnings: Sequence[WriteWarning]) -> None:
        raise NotImplementedError

    def read_referrers(self, project: str, network: str, component_type: str, name: str) -> None:
        raise NotImplementedError

    def confirm_unset(
        self, project: str, network: str, component_type: str, name: str, attribute: str
    ) -> None:
        raise NotImplementedError

    def confirm_refused_at(self, location: str, cause: AttributeRefusal) -> None:
        raise NotImplementedError

    def confirm_referrers(
        self, kind: ReferrerKind, references: Sequence[ComponentReference]
    ) -> None:
        raise NotImplementedError

    def confirm_dependents(self, components: Sequence[tuple[str, str]]) -> None:
        raise NotImplementedError

    def _save(self, held: Network, project: str, network: str) -> None:
        held.save(title=_TITLE, expected_version_id=self._versions_read.get((project, network)))

    def _start_change(self, project: str, network: str) -> None:
        self._changed_in = (project, network)
        self._versions_before = _count_versions(project, network)
        self._refusal = None
        self._warnings = []


def _apply(network: Network, edit: ComponentEdit) -> list[ComponentModel]:
    """The components the edit removed."""
    if edit.kind == "add":
        network.add_component(edit.component_type, edit.name, **edit.attributes)
    elif edit.kind == "change":
        network.update_component(edit.component_type, edit.name, set=edit.attributes)
    elif edit.kind == "rename":
        network.update_component_name(edit.component_type, edit.name, str(edit.attributes["name"]))
    elif edit.kind == "remove":
        return [network.remove_component(edit.component_type, edit.name)]
    else:
        return network.remove_component_and_dependents(edit.component_type, edit.name)
    return []


def _find_written(edit: ComponentEdit) -> tuple[str, str] | None:
    """As the batch route counts it: an added or renamed component, or one given a value
    that is not a series."""
    if edit.kind == "rename":
        return edit.component_type, str(edit.attributes["name"])
    if edit.kind == "add" or (
        edit.kind == "change"
        and any(not isinstance(value, list) for value in edit.attributes.values())
    ):
        return edit.component_type, edit.name
    return None


def _get_network(project: str, network: str) -> Network:
    return get_project(project).get_network(network)


def _get_component(project: str, network: str, component_type: str, name: str) -> ComponentModel:
    found = _get_network(project, network).find_component(component_type, name)
    if found is None:
        raise AssertionError(f"expected the network to hold {component_type} {name!r}")
    return found


def _count_versions(project: str, network: str) -> int:
    return len(get_project(project).list_versions(network))
