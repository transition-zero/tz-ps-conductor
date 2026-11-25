from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from typing import TYPE_CHECKING, Any

from tz_ps_datawarehouse import VersionConflictError
from tz_ps_models import (
    ReferenceStrength,
    UnresolvedReference,
    ValueShapeError,
    list_negative_capacities,
)
from tz_ps_models.errors import InvalidNetworkValuesError
from tz_ps_models.values import is_curve_value

from tests.acceptance.drivers.attribute_refusals import confirm_rules_broken, is_attribute_refusal
from tests.acceptance.drivers.interfaces import ComponentEdit
from tests.acceptance.drivers.python_api.project import get_project
from tests.acceptance.drivers.write_warnings import FoundWarning, confirm_warned
from tz_ps_conductor import (
    ComponentHasReferrersError,
    ComponentNotFoundError,
    DuplicateComponentError,
    InvalidComponentAttributesError,
    Network,
)
from tz_ps_conductor.dependencies import discover_frameworks

if TYPE_CHECKING:
    from tz_ps_models import ComponentKey, ComponentModel, Referrer, VersionId

    from tests.acceptance.drivers.interfaces import (
        AttributeRefusal,
        ComponentReference,
        ComponentRefusal,
        Curve,
        EditKind,
        ReferrerKind,
        RuleBroken,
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
    ValueShapeError,
    VersionConflictError,
)

_IDENTITY = frozenset({"name", "component_type"})


class PythonComponentDriver:
    def __init__(self) -> None:
        # A notebook discovers the frameworks on its first registry read, which the test
        # process turns off, so a scenario run alone would find no framework.
        discover_frameworks()
        self._changed_in: tuple[str, str] | None = None
        self._versions_before = 0
        self._refusal: Exception | None = None
        self._versions_read: dict[tuple[str, str], VersionId | None] = {}
        self._warnings: list[FoundWarning] = []
        self._edit_refused: ComponentEdit | None = None
        self._referrers: list[Referrer] = []
        self._dependents: list[ComponentKey] = []
        self._refused_network: Network | None = None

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

    def has_values(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        values: Mapping[str, object],
    ) -> None:
        held = _get_network(project, network)
        _set_values(held, component_type, name, values)
        held.save(title=_TITLE)

    def confirm_curve(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attribute: str,
        curve: Curve | None,
    ) -> None:
        held = _get_network(project, network).get_component_handle(component_type, name)
        found = held.find_curve(attribute)
        listed = None if found is None else list(found.items())
        if listed != (None if curve is None else list(curve)):
            raise AssertionError(
                f"expected {component_type} {name!r} to hold the {attribute} curve {curve}, "
                f"found {listed}"
            )

    def confirm_no_single_value(
        self, project: str, network: str, component_type: str, name: str, attribute: str
    ) -> None:
        found = getattr(_get_component(project, network, component_type, name), attribute)
        if found is not None:
            raise AssertionError(
                f"expected {component_type} {name!r} to hold no single {attribute}, found {found!r}"
            )

    def rename(
        self, project: str, network: str, component_type: str, name: str, new_name: str
    ) -> None:
        self._start_change(project, network)
        held = _get_network(project, network)
        try:
            held.update_component_name(component_type, name, new_name)
            self._save(held, project, network)
        except _REFUSALS as refusal:
            self._refusal = refusal
            # A stale save refuses after the rename is already applied to the held network,
            # so only a refused name leaves it comparable with the stored one.
            if isinstance(refusal, DuplicateComponentError):
                self._refused_network = held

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
        # The driver never saves a refused rename, so the version count alone cannot fail;
        # the network the modeller holds must be unchanged too.
        refused = self._refused_network
        if refused is not None and refused != _get_network(*self._changed_in):
            raise AssertionError("expected the refused rename to leave the network unchanged")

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
        self.save_edits(project, network, [ComponentEdit("add", component_type, name, attributes)])

    def change(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Mapping[str, object],
        cleared: Sequence[str],
    ) -> None:
        edit = ComponentEdit("change", component_type, name, attributes, cleared)
        self.save_edits(project, network, [edit])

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
        loaded = {
            (component.component_type, component.name): component for component in held.components
        }
        removed: list[ComponentModel] = []
        written_keys = [key for key in map(_find_written, edits) if key is not None]
        try:
            for edit in edits:
                self._edit_refused = edit
                removed.extend(_apply(held, edit))
            self._edit_refused = None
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
        written = _list_written(held, loaded, written_keys)
        self._warnings = [
            *_list_reference_warnings(held, loaded, written, removed),
            *(
                FoundWarning("below zero", negative.location, negative.message)
                for component in written
                for negative in list_negative_capacities(component)
            ),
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
        if self._refusal is not None:
            raise AssertionError(f"expected the write to land, found {self._refusal!r}")
        confirm_warned(warnings, self._warnings)

    def read_referrers(self, project: str, network: str, component_type: str, name: str) -> None:
        held = _get_network(project, network)
        self._referrers = held.list_referrers(component_type, name)
        self._dependents = held.list_dependents(component_type, name)

    def confirm_holds_only(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        attributes: Sequence[str],
    ) -> None:
        held = _get_component(project, network, component_type, name).serialize_write_body()
        found = sorted(set(held) - _IDENTITY)
        if found != sorted(attributes):
            raise AssertionError(
                f"expected {component_type} {name!r} to hold only {sorted(attributes)}, "
                f"found {found}"
            )

    def confirm_unset(
        self, project: str, network: str, component_type: str, name: str, attribute: str
    ) -> None:
        written = _get_component(project, network, component_type, name).serialize_write_body()
        if attribute in written:
            raise AssertionError(
                f"expected {component_type} {name!r} to hold no {attribute}, "
                f"found {written[attribute]!r}"
            )

    def confirm_refused_at(self, location: str, cause: AttributeRefusal) -> None:
        refusal, edit = self._refusal, self._edit_refused
        if not isinstance(refusal, InvalidComponentAttributesError | ValueShapeError) or (
            edit is None
        ):
            raise AssertionError(f"expected an attribute refusal, found {refusal!r}")
        found = [
            (f"{edit.component_type}.{edit.name}.{failure.attribute}", failure.message)
            for failure in refusal.failures
        ]
        if len(found) != 1 or not is_attribute_refusal(location, cause, *found[0]):
            raise AssertionError(f"expected one refusal at {location} for {cause}, found {found}")

    def confirm_refused_for_rules(self, problems: Sequence[RuleBroken]) -> None:
        refusal, edit = self._refusal, self._edit_refused
        if isinstance(refusal, InvalidNetworkValuesError):
            found = [(problem.location, problem.message) for problem in refusal.problems]
        elif isinstance(refusal, InvalidComponentAttributesError) and edit is not None:
            found = [
                (f"{edit.component_type}.{edit.name}.{failure.attribute}", failure.message)
                for failure in refusal.failures
            ]
        else:
            raise AssertionError(f"expected a refusal naming {list(problems)}, found {refusal!r}")
        confirm_rules_broken(problems, found)

    def confirm_referrers(
        self, kind: ReferrerKind, references: Sequence[ComponentReference]
    ) -> None:
        strength = ReferenceStrength.REQUIRED if kind == "needs" else ReferenceStrength.ADVISORY
        found = sorted(
            (referrer.component_type, referrer.name, referrer.attribute)
            for referrer in self._referrers
            if referrer.strength is strength
        )
        if found != sorted(references):
            raise AssertionError(f"expected {sorted(references)} to refer by {kind}, found {found}")

    def confirm_dependents(self, components: Sequence[tuple[str, str]]) -> None:
        found = sorted((dependent.component_type, dependent.name) for dependent in self._dependents)
        if found != sorted(components):
            raise AssertionError(f"expected a removal to take {sorted(components)}, found {found}")

    def _save(self, held: Network, project: str, network: str) -> None:
        held.save(title=_TITLE, expected_version_id=self._versions_read.get((project, network)))

    def _start_change(self, project: str, network: str) -> None:
        self._changed_in = (project, network)
        self._versions_before = _count_versions(project, network)
        self._refusal = None
        self._warnings = []
        self._refused_network = None


def _apply(network: Network, edit: ComponentEdit) -> list[ComponentModel]:
    """The components the edit removed."""
    if edit.kind == "add":
        constants = {
            attribute: value
            for attribute, value in edit.attributes.items()
            if not is_curve_value(value)
        }
        network.add_component(edit.component_type, edit.name, **constants)
        _set_values(network, edit.component_type, edit.name, edit.attributes)
    elif edit.kind == "change":
        network.update_component(
            edit.component_type, edit.name, set=edit.attributes, clear=edit.cleared
        )
    elif edit.kind == "rename":
        network.update_component_name(edit.component_type, edit.name, str(edit.attributes["name"]))
    elif edit.kind == "remove":
        return [network.remove_component(edit.component_type, edit.name)]
    else:
        return network.remove_component_and_dependents(edit.component_type, edit.name)
    return []


def _set_values(
    network: Network, component_type: str, name: str, values: Mapping[str, object]
) -> None:
    """A notebook sets a curve through the component's handle; the network's own writes
    refuse one."""
    curves: dict[str, Any] = {
        attribute: value for attribute, value in values.items() if is_curve_value(value)
    }
    others = {attribute: value for attribute, value in values.items() if attribute not in curves}
    if others:
        network.update_component(component_type, name, set=others)
    if curves:
        network.get_component_handle(component_type, name).set_curve(**curves)


def _find_written(edit: ComponentEdit) -> tuple[str, str] | None:
    """As the batch route counts it: an added or renamed component, or one given a value
    that is not a series, or one with a value cleared."""
    if edit.kind == "rename":
        return edit.component_type, str(edit.attributes["name"])
    if edit.kind == "add" or (
        edit.kind == "change"
        and (
            bool(edit.cleared)
            or any(not isinstance(value, list) for value in edit.attributes.values())
        )
    ):
        return edit.component_type, edit.name
    return None


def _list_written(
    network: Network,
    loaded: Mapping[tuple[str, str], ComponentModel],
    written: Iterable[tuple[str, str]],
) -> list[ComponentModel]:
    """As the edits leave them: one they added and then removed, or left as loaded, is not
    among them."""
    held = (network.find_component(*key) for key in dict.fromkeys(written))
    return [
        component
        for component in held
        if component is not None
        and component != loaded.get((component.component_type, component.name))
    ]


def _list_reference_warnings(
    network: Network,
    loaded: Mapping[tuple[str, str], ComponentModel],
    written: Sequence[ComponentModel],
    removed: Sequence[ComponentModel],
) -> list[FoundWarning]:
    """Only the references that name nothing because of the edits: those a written component
    holds, and those that name a component the network held before and the edits removed."""
    held = {(component.component_type, component.name) for component in written}
    gone = {
        (component.component_type.lower(), component.name)
        for component in removed
        if (component.component_type, component.name) in loaded
    }
    return [
        FoundWarning("names nothing", unresolved.location, unresolved.message)
        for unresolved in network.list_unresolved_references()
        if unresolved.strength is ReferenceStrength.ADVISORY
        and (
            (unresolved.component_type, unresolved.name) in held
            or any((target.lower(), unresolved.value) in gone for target in unresolved.target_types)
        )
    ]


def _get_network(project: str, network: str) -> Network:
    return get_project(project).get_network(network)


def _get_component(project: str, network: str, component_type: str, name: str) -> ComponentModel:
    found = _get_network(project, network).find_component(component_type, name)
    if found is None:
        raise AssertionError(f"expected the network to hold {component_type} {name!r}")
    return found


def _count_versions(project: str, network: str) -> int:
    return len(get_project(project).list_versions(network))
