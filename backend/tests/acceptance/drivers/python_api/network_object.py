from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from tests.acceptance.drivers.interfaces import Curve, HandleEdit


class PythonNetworkObjectDriver:
    def get_handle(self, project: str, network: str, component_type: str, name: str) -> None:
        raise NotImplementedError

    def update_through_handle(self, edits: Sequence[HandleEdit]) -> None:
        raise NotImplementedError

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
        raise NotImplementedError

    def remove(self, project: str, network: str, component_type: str, name: str) -> None:
        raise NotImplementedError

    def find_by_class(self, project: str, network: str, component_type: str, name: str) -> None:
        raise NotImplementedError

    def find_by_foreign_class(self, project: str, network: str) -> None:
        raise NotImplementedError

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
        raise NotImplementedError

    def remove_by_class(
        self, project: str, network: str, component_type: str, name: str, *, if_present: bool
    ) -> None:
        raise NotImplementedError

    def confirm_handle_reaches(self, component_type: str, name: str) -> None:
        raise NotImplementedError

    def confirm_handle_answered(self) -> None:
        raise NotImplementedError

    def confirm_handle_reads(self, attribute: str, value: object) -> None:
        raise NotImplementedError

    def confirm_handle_reads_curve(self, attribute: str, curve: Curve | None) -> None:
        raise NotImplementedError

    def confirm_handle_lacks(self, attribute: str) -> None:
        raise NotImplementedError

    def confirm_handle_answered_curve(self, curve: Curve | None) -> None:
        raise NotImplementedError

    def confirm_refused_at(self, attributes: Sequence[str], *, names_set_curve: bool) -> None:
        raise NotImplementedError

    def confirm_refused_as_not_held(self, component_type: str, name: str) -> None:
        raise NotImplementedError

    def confirm_refused_as_taken(self, component_type: str, name: str) -> None:
        raise NotImplementedError

    def confirm_refused_as_undeclared_type(self) -> None:
        raise NotImplementedError

    def confirm_holds(self, component_type: str, name: str, attribute: str, value: object) -> None:
        raise NotImplementedError

    def confirm_absent(self, component_type: str, name: str) -> None:
        raise NotImplementedError

    def confirm_results_dropped(self, component_type: str, name: str, attribute: str) -> None:
        raise NotImplementedError

    def confirm_found(self, component_type: str, name: str, attribute: str, value: object) -> None:
        raise NotImplementedError

    def confirm_found_by_class(
        self, component_type: str, name: str, attribute: str | None, value: object
    ) -> None:
        raise NotImplementedError

    def confirm_answered_network_object(self) -> None:
        raise NotImplementedError

    def confirm_removed(self, component_type: str, name: str) -> None:
        raise NotImplementedError

    def confirm_answered_nothing(self) -> None:
        raise NotImplementedError
