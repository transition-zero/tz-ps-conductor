from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from tests.acceptance.drivers.interfaces import Curve, HandleEdit, ValueRefusal

_PYTHON_ONLY = "the http driver holds no network object, which only the library hands over"


class HttpNetworkObjectDriver:
    def get_handle(self, project: str, network: str, component_type: str, name: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def update_through_handle(self, edits: Sequence[HandleEdit]) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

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
        raise NotImplementedError(_PYTHON_ONLY)

    def remove(self, project: str, network: str, component_type: str, name: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def find_by_class(self, project: str, network: str, component_type: str, name: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def find_by_foreign_class(self, project: str, network: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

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
        raise NotImplementedError(_PYTHON_ONLY)

    def remove_by_class(
        self, project: str, network: str, component_type: str, name: str, *, if_present: bool
    ) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def remove_by_name(
        self, project: str, network: str, component_type: str, name: str, *, if_present: bool
    ) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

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
        raise NotImplementedError(_PYTHON_ONLY)

    def add_by_keyword(self, project: str, network: str, component_type: str, name: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def build_in_one_chain(
        self,
        project: str,
        network: str,
        snapshots: Sequence[str],
        components: Sequence[tuple[str, str, Mapping[str, object]]],
    ) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def assign_snapshots(self, project: str, network: str, snapshots: Sequence[str]) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_refused_as_call_not_taken(self) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_component_names(self, component_type: str | None, names: Sequence[str]) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_handle_reaches(self, component_type: str, name: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_handle_answered(self) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_handle_reads(self, attribute: str, value: object) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_handle_reads_curve(self, attribute: str, curve: Curve | None) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_handle_lacks(self, attribute: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_handle_answered_curve(self, curve: Curve | None) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_refused_at(self, attributes: Sequence[str], *, names_set_curve: bool) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_refused_as_not_held(self, component_type: str, name: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_refused_as_taken(self, component_type: str, name: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_refused_as_undeclared_type(self) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_holds(self, component_type: str, name: str, attribute: str, value: object) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_absent(self, component_type: str, name: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_results_dropped(self, component_type: str, name: str, attribute: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_found(self, component_type: str, name: str, attribute: str, value: object) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_found_by_class(
        self, component_type: str, name: str, attribute: str | None, value: object
    ) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_answered_network_object(self) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_removed(self, component_type: str, name: str) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_answered_nothing(self) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def set_hourly_snapshots(self, project: str, network: str, first: str, count: int) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_landed(self) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_refused_because(self, refusals: Sequence[ValueRefusal]) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_holds_values(
        self, component_type: str, name: str, attribute: str, values: Sequence[float] | None
    ) -> None:
        raise NotImplementedError(_PYTHON_ONLY)

    def confirm_snapshots(self, labels: Sequence[str]) -> None:
        raise NotImplementedError(_PYTHON_ONLY)
