from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from tests.acceptance.drivers.interfaces import SeriesKey, Weighting
    from tests.acceptance.dsl.templates import NetworkTemplate

_NOT_YET = "the http driver does not reach snapshot weightings yet"


class HttpNetworkDriver:
    def __init__(self, base_url: str) -> None:
        self.base_url = base_url

    def has_network(
        self,
        project: str,
        network: str,
        framework: str,
        snapshots: Sequence[str],
        components: Sequence[tuple[str, str, dict[str, object]]],
    ) -> None:
        raise NotImplementedError(_NOT_YET)

    def has_network_from_template(
        self, project: str, network: str, template: NetworkTemplate
    ) -> None:
        raise NotImplementedError(_NOT_YET)

    def has_network_from_before(
        self, project: str, network: str, series: Mapping[SeriesKey, Sequence[float]]
    ) -> None:
        raise NotImplementedError(_NOT_YET)

    def has_series(
        self, component_type: str, component: str, attribute: str, values: Sequence[float]
    ) -> None:
        raise NotImplementedError(_NOT_YET)

    def has_weighting(self, name: str, values: Weighting) -> None:
        raise NotImplementedError(_NOT_YET)

    def has_all_weightings(self, value: float) -> None:
        raise NotImplementedError(_NOT_YET)

    def read(self) -> None:
        raise NotImplementedError(_NOT_YET)

    def has_description_changed(self, description: str) -> None:
        raise NotImplementedError(_NOT_YET)

    def set_weighting(self, name: str, values: Weighting) -> None:
        raise NotImplementedError(_NOT_YET)

    def set_all_weightings(self, value: float, *, unsaved: bool = False) -> None:
        raise NotImplementedError(_NOT_YET)

    def slice(self, keep: Sequence[int]) -> None:
        raise NotImplementedError(_NOT_YET)

    def replace_time_axis(self, snapshots: Sequence[str], weightings: float | None) -> None:
        raise NotImplementedError(_NOT_YET)

    def compare_last_two_versions(self) -> None:
        raise NotImplementedError(_NOT_YET)

    def restore_previous_version(self) -> None:
        raise NotImplementedError(_NOT_YET)

    def copy(self, to_name: str) -> None:
        raise NotImplementedError(_NOT_YET)

    def save(self) -> None:
        raise NotImplementedError(_NOT_YET)

    def confirm_weighting(self, name: str, values: Weighting) -> None:
        raise NotImplementedError(_NOT_YET)

    def confirm_all_weightings(self, value: float) -> None:
        raise NotImplementedError(_NOT_YET)

    def confirm_copy_weightings(self, value: float) -> None:
        raise NotImplementedError(_NOT_YET)

    def confirm_series_unchanged(self, component_type: str | None, component: str | None) -> None:
        raise NotImplementedError(_NOT_YET)

    def confirm_new_version(self) -> None:
        raise NotImplementedError(_NOT_YET)

    def confirm_no_new_version(self) -> None:
        raise NotImplementedError(_NOT_YET)

    def confirm_previous_version_weightings(self, value: float) -> None:
        raise NotImplementedError(_NOT_YET)

    def confirm_slice_warned(self, text: str) -> None:
        raise NotImplementedError(_NOT_YET)

    def confirm_comparison_changed(
        self, weighting: str, from_summary: str, to_summary: str
    ) -> None:
        raise NotImplementedError(_NOT_YET)

    def confirm_comparison_unchanged(self, weightings: Sequence[str] | None) -> None:
        raise NotImplementedError(_NOT_YET)

    def confirm_refused(self, reason: str) -> None:
        raise NotImplementedError(_NOT_YET)

    def confirm_refused_as_stale(self) -> None:
        raise NotImplementedError(_NOT_YET)

    def confirm_not_refused(self) -> None:
        raise NotImplementedError(_NOT_YET)
