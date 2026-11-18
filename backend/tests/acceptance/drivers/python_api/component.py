from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

from tz_ps_models import UnresolvedReference
from tz_ps_models.errors import InvalidNetworkValuesError

from tests.acceptance.drivers.python_api.project import get_project
from tz_ps_composer import DuplicateComponentError, Network
from tz_ps_composer.dependencies import discover_frameworks

if TYPE_CHECKING:
    from tz_ps_models import ComponentModel

    from tests.acceptance.drivers.interfaces import ComponentEdit, ComponentRefusal

_TITLE = "acceptance"
_ERROR_BY_REFUSAL: Mapping[ComponentRefusal, type[Exception]] = {
    "taken": DuplicateComponentError,
}


class PythonComponentDriver:
    def __init__(self) -> None:
        # A notebook discovers the frameworks on its first registry read, which the test
        # process turns off, so a scenario run alone would find no framework.
        discover_frameworks()
        self._changed_in: tuple[str, str] | None = None
        self._versions_before = 0
        self._refusal: Exception | None = None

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
        except DuplicateComponentError as refusal:
            self._refusal = refusal
            return
        held.save(title=_TITLE)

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
            held.save(title=_TITLE)
        except InvalidNetworkValuesError as refusal:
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
        held = _get_network(project, network)
        held.update_component(component_type, name, set=attributes, clear=cleared)
        held.save(title=_TITLE)

    def remove(
        self,
        project: str,
        network: str,
        component_type: str,
        name: str,
        *,
        with_dependents: bool = False,
    ) -> None:
        held = _get_network(project, network)
        held.remove_component(component_type, name)
        held.save(title=_TITLE)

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
        raise NotImplementedError

    def save_edits(self, project: str, network: str, edits: Sequence[ComponentEdit]) -> None:
        raise NotImplementedError

    def confirm_new_version(self) -> None:
        raise NotImplementedError

    def confirm_refused_as_needed(self, referrers: Sequence[tuple[str, str]]) -> None:
        raise NotImplementedError

    def confirm_warned(self, locations: Sequence[str]) -> None:
        raise NotImplementedError

    def _start_change(self, project: str, network: str) -> None:
        self._changed_in = (project, network)
        self._versions_before = _count_versions(project, network)
        self._refusal = None


def _get_network(project: str, network: str) -> Network:
    return get_project(project).get_network(network)


def _get_component(project: str, network: str, component_type: str, name: str) -> ComponentModel:
    found = _get_network(project, network).find_component(component_type, name)
    if found is None:
        raise AssertionError(f"expected the network to hold {component_type} {name!r}")
    return found


def _count_versions(project: str, network: str) -> int:
    return len(get_project(project).list_versions(network))
