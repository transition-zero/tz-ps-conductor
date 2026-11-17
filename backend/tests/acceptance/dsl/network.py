from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING

from tests.acceptance.drivers.interfaces import NetworkDriver, Weighting
from tests.acceptance.dsl.project import parse_spacing_hours
from tests.acceptance.dsl.templates import build_snapshots
from tests.acceptance.support.alias import optional

if TYPE_CHECKING:
    from tests.acceptance.dsl.root import Dsl

_COPY = "copy"
_SERIES_ATTRIBUTE = "p_set"
_SERIES_COMPONENT = "load"
_COMPONENT_TYPES = {"load": "Load"}
_STALE = "the network changed since it was read"
_DESCRIPTION_BY_ANOTHER = "changed by another modeller"
_GLOBAL = ("Global", "global")
_TIMESTEP_WEIGHTS = "timestep_weights"


class NetworkDsl:
    def __init__(self, root: Dsl) -> None:
        self._root = root
        self._snapshots = 0
        self._constraint_names: list[str] = []

    @property
    def _driver(self) -> NetworkDriver:
        return self._root.drivers.network

    def hold_snapshots(self, count: int) -> None:
        self._snapshots = count

    def has_series(
        self, component: str, attribute: str | None = None, component_type: str | None = None
    ) -> None:
        self._driver.has_series(
            _COMPONENT_TYPES[optional(component_type, default=_SERIES_COMPONENT)],
            component,
            optional(attribute, default=_SERIES_ATTRIBUTE),
            [10.0 * (index + 1) for index in range(self._snapshots)],
        )

    def has_demand(self, load: str, values: Sequence[float]) -> None:
        self._driver.has_series(_COMPONENT_TYPES["load"], load, _SERIES_ATTRIBUTE, values)

    def has_constraint(self, name: str, expression: str) -> None:
        self._driver.has_constraint(name, expression)
        self._constraint_names.append(name)

    def list_constraint_names(self) -> list[str]:
        return list(self._constraint_names)

    def set_alternating_timestep_weights(self, first: float, second: float) -> None:
        self._driver.set_series(
            *_GLOBAL,
            _TIMESTEP_WEIGHTS,
            [first if index % 2 == 0 else second for index in range(self.count_snapshots())],
        )

    def count_snapshots(self) -> int:
        return self._driver.count_snapshots()

    def read_weighting(self, name: str) -> list[float]:
        return self._driver.read_weighting(name)

    def has_weighting(self, name: str, values: Weighting) -> None:
        self._driver.has_weighting(name, values)

    def has_all_weightings(self, value: float) -> None:
        self._driver.has_all_weightings(value)

    def read(self) -> None:
        self._driver.read()

    def has_description_changed_by_another(self) -> None:
        self._driver.has_description_changed(_DESCRIPTION_BY_ANOTHER)

    def set_weighting(self, name: str, values: Weighting) -> None:
        self._driver.set_weighting(name, values)

    def set_all_weightings(self, value: float, *, unsaved: bool = False) -> None:
        self._driver.set_all_weightings(value, unsaved=unsaved)

    def slice(self, keep: Sequence[int]) -> None:
        self._driver.slice(keep)

    def replace_time_axis(
        self, snapshots: int, spacing: str, weightings: float | None = None
    ) -> None:
        self._driver.replace_time_axis(
            build_snapshots(snapshots, parse_spacing_hours(spacing)), weightings
        )
        self._snapshots = snapshots

    def compare_last_two_versions(self) -> None:
        self._driver.compare_last_two_versions()

    def restore_previous_version(self) -> None:
        self._driver.restore_previous_version()

    def copy(self) -> None:
        self._driver.copy(_COPY)

    def save(self) -> None:
        self._driver.save()

    def confirm_weighting(self, name: str, values: Weighting) -> None:
        self._driver.confirm_weighting(name, values)

    def confirm_all_weightings(self, value: float) -> None:
        self._driver.confirm_all_weightings(value)

    def confirm_copy_weightings(self, value: float) -> None:
        self._driver.confirm_copy_weightings(value)

    def confirm_series_unchanged(
        self, component: str | None = None, component_type: str | None = None
    ) -> None:
        held_type = None
        if component is not None:
            held_type = _COMPONENT_TYPES[optional(component_type, default=_SERIES_COMPONENT)]
        self._driver.confirm_series_unchanged(held_type, component)

    def confirm_new_version(self) -> None:
        self._driver.confirm_new_version()

    def confirm_no_new_version(self) -> None:
        self._driver.confirm_no_new_version()

    def confirm_previous_version_weightings(self, value: float) -> None:
        self._driver.confirm_previous_version_weightings(value)

    def confirm_slice_saved(self) -> None:
        self._driver.confirm_new_version()

    def confirm_slice_warned(self, text: str) -> None:
        self._driver.confirm_slice_warned(text)

    def confirm_comparison_changed(
        self, weighting: str, from_summary: str, to_summary: str
    ) -> None:
        self._driver.confirm_comparison_changed(weighting, from_summary, to_summary)

    def confirm_comparison_unchanged(self, weightings: Sequence[str] | None = None) -> None:
        self._driver.confirm_comparison_unchanged(weightings)

    def confirm_refused(self, reason: str) -> None:
        if reason == _STALE:
            self._driver.confirm_refused_as_stale()
            return
        self._driver.confirm_refused(reason)

    def confirm_not_refused(self) -> None:
        self._driver.confirm_not_refused()

    def copy_as(
        self,
        name: str,
        project: str | None,
        version: str,
        title: str | None,
        description: str | None,
    ) -> None:
        raise NotImplementedError

    def describe(
        self,
        description: str,
        network: str | None = None,
        project: str | None = None,
        *,
        later: bool = False,
    ) -> None:
        raise NotImplementedError

    def rename(self, new_name: str) -> None:
        raise NotImplementedError

    def delete(self) -> None:
        raise NotImplementedError

    def read_version(self, version: str) -> None:
        raise NotImplementedError

    def confirm_version_read_holds(self, component_type: str, name: str, *, held: bool) -> None:
        raise NotImplementedError

    def confirm_version_read_refused(self) -> None:
        raise NotImplementedError

    def confirm_version_read_updated_when_saved(self) -> None:
        raise NotImplementedError

    def confirm_copy_refused(self, reason: str) -> None:
        raise NotImplementedError

    def confirm_rename_refused(self, reason: str) -> None:
        raise NotImplementedError

    def confirm_demand(
        self, load: str, network: str, project: str | None, values: Sequence[float] | None
    ) -> None:
        raise NotImplementedError

    def confirm_not_solved(self, network: str, project: str | None) -> None:
        raise NotImplementedError

    def confirm_results_readable(self) -> None:
        raise NotImplementedError

    def confirm_first_version_titled(self, network: str, project: str | None, title: str) -> None:
        raise NotImplementedError

    def confirm_first_version_described(
        self, network: str, project: str | None, description: str
    ) -> None:
        raise NotImplementedError

    def confirm_first_version_copied(self, network: str, project: str | None) -> None:
        raise NotImplementedError

    def confirm_later_versions_not_copied(self, network: str, project: str | None) -> None:
        raise NotImplementedError

    def confirm_only_first_version(self, network: str, project: str | None) -> None:
        raise NotImplementedError

    def confirm_description(self, network: str, project: str | None, description: str) -> None:
        raise NotImplementedError

    def confirm_listed(self, network: str, description: str | None, counts: str | None) -> None:
        raise NotImplementedError

    def confirm_not_listed(self, network: str) -> None:
        raise NotImplementedError

    def confirm_counts(self, network: str, counts: str) -> None:
        raise NotImplementedError

    def confirm_rename_kept_versions(self, network: str, title: str) -> None:
        raise NotImplementedError

    def confirm_listed_order(self, order: str, networks: Sequence[tuple[str | None, str]]) -> None:
        raise NotImplementedError

    def confirm_listed_snapshots(self, network: str, count: int) -> None:
        raise NotImplementedError

    def confirm_listed_status(self, network: str, status: str) -> None:
        raise NotImplementedError

    def confirm_listed_unfinished_run(self, network: str, status: str | None) -> None:
        raise NotImplementedError
