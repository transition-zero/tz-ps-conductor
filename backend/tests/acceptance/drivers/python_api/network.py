from __future__ import annotations

import math
import warnings
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

import numpy as np
from tz_ps_datawarehouse import VersionConflictError
from tz_ps_models import CustomConstraint
from tz_ps_models.errors import (
    InvalidNetworkValuesError,
    InvalidSnapshotWeightingsError,
    PartYearInvestmentWarning,
)

from tests.acceptance.dsl.templates import BuiltTemplate, build_snapshots, expand_weighting
from tz_ps_composer import Network, Project
from tz_ps_composer.dependencies import discover_frameworks

if TYPE_CHECKING:
    from tz_ps_models import VersionId, VersionInfo

    from tests.acceptance.drivers.interfaces import (
        ListingOrder,
        SeriesKey,
        VersionChoice,
        Weighting,
    )
    from tests.acceptance.dsl.templates import NetworkTemplate
    from tz_ps_composer.version_comparison import VersionComparison, WeightingSummary

_TITLE = "acceptance"


class PythonNetworkDriver:
    def __init__(self) -> None:
        # A notebook discovers the frameworks on its first registry read, which the test
        # process turns off, so a scenario run alone would find no framework.
        discover_frameworks()
        self._project: Project | None = None
        self._name = ""
        self._copy_name: str | None = None
        self._series: dict[SeriesKey, tuple[float, ...]] = {}
        self._versions_before: list[VersionInfo] = []
        self._version_read: VersionId | None = None
        self._refusal: (
            InvalidSnapshotWeightingsError | InvalidNetworkValuesError | VersionConflictError | None
        ) = None
        self._comparison: VersionComparison | None = None
        self._unsaved: Network | None = None
        self._slice_warnings: list[str] = []

    def has_network(
        self,
        project: str,
        network: str,
        framework: str,
        snapshots: Sequence[str],
        components: Sequence[tuple[str, str, dict[str, object]]],
    ) -> None:
        built = Network(network, framework)
        built.timesteps = snapshots
        for component_type, name, attributes in components:
            built.add_component(component_type, name, **attributes)
        self._save_new(project, built)

    def has_network_from_template(
        self, project: str, network: str, template: NetworkTemplate
    ) -> None:
        if not isinstance(template, BuiltTemplate):
            self._save_new(
                project, Network.load_network_file(template.framework, template.path, name=network)
            )
            return
        built = Network(network, template.framework)
        built.timesteps = build_snapshots(template.snapshots, template.spacing_hours)
        for component in template.components:
            built.add_component(component.component_type, component.name, **component.attributes)
        built.snapshot_weightings = template.expand_weightings()
        self._save_new(project, built)

    def has_network_from_before(
        self, project: str, network: str, series: Mapping[SeriesKey, Sequence[float]]
    ) -> None:
        self.has_imported_network(project, network)
        self._series = {key: tuple(values) for key, values in series.items()}

    def has_imported_network(self, project: str, network: str) -> None:
        self._project = Project.get(project)
        self._name = network

    def has_series(
        self, component_type: str, component: str, attribute: str, values: Sequence[float]
    ) -> None:
        network = self._get_project().get_network(self._name)
        network.update_component(component_type, component, set={attribute: list(values)})
        network.save(title=_TITLE)
        self._series[(component_type, component, attribute)] = tuple(values)

    def set_series(
        self, component_type: str, component: str, attribute: str, values: Sequence[float]
    ) -> None:
        self._start_action()
        network = self._get_project().get_network(self._name)
        try:
            network.update_component(component_type, component, set={attribute: list(values)})
            network.save(title=_TITLE)
        except InvalidNetworkValuesError as refusal:
            self._refusal = refusal

    def has_constraint(self, name: str, expression: str) -> None:
        project = self._get_project()
        held = project.get_network_record(self._name).constraints
        project.update_constraints(
            self._name,
            [*held, CustomConstraint(name=name, expression=expression)],
            title=_TITLE,
        )

    def has_weighting(self, name: str, values: Weighting) -> None:
        self._update_weightings({name: expand_weighting(values, self.count_snapshots())})

    def has_all_weightings(self, value: float) -> None:
        self._update_weightings(self._expand_all(value))

    def read(self) -> None:
        self._version_read = self._get_project().get_network(self._name).version

    def has_description_changed(self, description: str) -> None:
        network = self._get_project().get_network(self._name)
        network.description = description
        network.save(title=_TITLE)

    def set_weighting(self, name: str, values: Weighting) -> None:
        self._start_action()
        self._try_update_weightings({name: expand_weighting(values, self.count_snapshots())})

    def set_all_weightings(self, value: float, *, unsaved: bool = False) -> None:
        self._start_action()
        if not unsaved:
            self._try_update_weightings(self._expand_all(value))
            return
        self._unsaved = self._get_project().get_network(self._name)
        self._unsaved.snapshot_weightings = self._expand_all(value)

    def slice(self, keep: Sequence[int]) -> None:
        self._start_action()
        project = self._get_project()
        timesteps = project.get_network_record(self._name).timesteps
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            project.slice_timesteps(
                self._name, [timesteps[position - 1] for position in keep], title=_TITLE
            )
        self._slice_warnings = [
            str(warning.message)
            for warning in caught
            if issubclass(warning.category, PartYearInvestmentWarning)
        ]

    def replace_time_axis(self, snapshots: Sequence[str], weightings: float | None) -> None:
        self._start_action()
        network = self._get_project().get_network(self._name)
        network.timesteps = snapshots
        if weightings is not None:
            network.snapshot_weightings = {
                name: [weightings] * len(snapshots) for name in network.snapshot_weightings
            }
        network.save(title=_TITLE)

    def compare_last_two_versions(self) -> None:
        self._start_action()
        versions = self._get_project().list_versions(self._name)
        self._comparison = self._get_project().compare_versions(
            self._name, versions[-2].version_id, versions[-1].version_id
        )

    def restore_previous_version(self) -> None:
        self._start_action()
        versions = self._get_project().list_versions(self._name)
        self._get_project().restore_version(self._name, versions[-2].version_id)

    def copy(self, to_name: str) -> None:
        self._start_action()
        project = self._get_project()
        project.copy_network(self._name, to_project=project.name, to_name=to_name)
        self._copy_name = to_name

    def save(self) -> None:
        if self._unsaved is None:
            raise AssertionError("expected a network object with unsaved changes, found none")
        self._unsaved.save(title=_TITLE)

    def count_snapshots(self) -> int:
        return len(self._get_project().get_network_record(self._name).timesteps)

    def read_weighting(self, name: str) -> list[float]:
        network = self._get_project().get_network_without_series_values(self._name)
        held = network.snapshot_weightings.get(name)
        if held is None:
            raise AssertionError(f"expected the network to hold the {name} weighting")
        return [float(value) for value in held]

    def confirm_weighting(self, name: str, values: Weighting) -> None:
        self._confirm_weightings(
            self._name, {name: expand_weighting(values, self.count_snapshots())}
        )

    def confirm_all_weightings(self, value: float) -> None:
        self._confirm_weightings(self._name, self._expand_all(value))

    def confirm_copy_weightings(self, value: float) -> None:
        if self._copy_name is None:
            raise AssertionError("expected a copy of the network, found none")
        self._confirm_weightings(self._copy_name, self._expand_all(value))

    def confirm_series_unchanged(self, component_type: str | None, component: str | None) -> None:
        network = self._get_project().get_network(self._name)
        for key, expected in self._series.items():
            held_type, held_name, attribute = key
            if component is not None and (held_type, held_name) != (component_type, component):
                continue
            found = network.find_component(held_type, held_name)
            values = None if found is None else getattr(found, attribute)
            actual = None if values is None else tuple(np.asarray(values, dtype=float).tolist())
            if actual != expected:
                raise AssertionError(f"expected {key} to hold {expected}, found {actual}")

    def confirm_new_version(self) -> None:
        found = len(self._list_versions())
        if found != len(self._versions_before) + 1:
            raise AssertionError(
                f"expected one new version after {len(self._versions_before)}, found {found}"
            )

    def confirm_no_new_version(self) -> None:
        found = len(self._list_versions())
        if found != len(self._versions_before):
            raise AssertionError(
                f"expected {len(self._versions_before)} versions still, found {found}"
            )

    def confirm_previous_version_weightings(self, value: float) -> None:
        versions = self._list_versions()
        network = self._get_project().get_network(self._name, version_id=versions[-2].version_id)
        self._compare_weightings(network, self._expand_all(value))

    def confirm_slice_warned(self, text: str) -> None:
        if text not in self._slice_warnings:
            raise AssertionError(
                f"expected the slice to warn {text!r}, found {self._slice_warnings}"
            )

    def confirm_comparison_changed(
        self, weighting: str, from_summary: str, to_summary: str
    ) -> None:
        compared = {
            entry.name: entry for entry in self._get_comparison().snapshot_weightings.weightings
        }
        entry = compared.get(weighting)
        if entry is None:
            raise AssertionError(
                f"expected the comparison to list {weighting!r}, found {list(compared)}"
            )
        found = (entry.changed, _describe(entry.from_summary), _describe(entry.to_summary))
        if found != (True, from_summary, to_summary):
            raise AssertionError(
                f"expected {weighting!r} changed from {from_summary!r} to {to_summary!r}, "
                f"found changed={found[0]} from {found[1]!r} to {found[2]!r}"
            )

    def confirm_comparison_unchanged(self, weightings: Sequence[str] | None) -> None:
        compared = self._get_comparison().snapshot_weightings.weightings
        if not compared:
            raise AssertionError(
                "expected the comparison to list the snapshot weightings, found none"
            )
        listed = {entry.name: entry for entry in compared}
        for name in listed if weightings is None else weightings:
            entry = listed.get(name)
            if entry is None or entry.changed:
                raise AssertionError(f"expected {name!r} listed unchanged, found {entry}")

    def confirm_refused(self, reason: str) -> None:
        if not isinstance(
            self._refusal, (InvalidSnapshotWeightingsError, InvalidNetworkValuesError)
        ):
            raise AssertionError(f"expected a refusal because {reason}, found {self._refusal!r}")
        messages = [problem.message for problem in self._refusal.problems]
        if reason not in messages:
            raise AssertionError(f"expected a refusal because {reason}, found {messages}")

    def confirm_refused_as_stale(self) -> None:
        if not isinstance(self._refusal, VersionConflictError):
            raise AssertionError(f"expected a version conflict, found {self._refusal!r}")

    def confirm_not_refused(self) -> None:
        if self._refusal is not None:
            raise AssertionError(f"expected no refusal, found {self._refusal!r}")

    def _save_new(self, project: str, network: Network) -> None:
        self._project = Project.get(project)
        self._name = network.name
        self._project.save_network(network, title=_TITLE)

    def _get_project(self) -> Project:
        if self._project is None:
            raise AssertionError("expected a project from the scenario's set-up, found none")
        return self._project

    def _get_comparison(self) -> VersionComparison:
        if self._comparison is None:
            raise AssertionError("expected a comparison of two versions, found none")
        return self._comparison

    def _list_versions(self) -> list[VersionInfo]:
        return self._get_project().list_versions(self._name)

    def _start_action(self) -> None:
        self._versions_before = self._list_versions()

    def _update_weightings(self, weightings: Mapping[str, Sequence[float]]) -> None:
        self._get_project().update_snapshot_weightings(
            self._name, weightings, title=_TITLE, expected_version_id=self._version_read
        )

    def _try_update_weightings(self, weightings: Mapping[str, Sequence[float]]) -> None:
        try:
            self._update_weightings(weightings)
        except (InvalidSnapshotWeightingsError, VersionConflictError) as refusal:
            self._refusal = refusal

    def _expand_all(self, value: float) -> dict[str, list[float]]:
        names = self._get_project().get_network(self._name).snapshot_weightings
        count = self.count_snapshots()
        return {name: expand_weighting(value, count) for name in names}

    def _confirm_weightings(self, name: str, expected: Mapping[str, Sequence[float]]) -> None:
        self._compare_weightings(self._get_project().get_network(name), expected)

    def _compare_weightings(
        self, network: Network, expected: Mapping[str, Sequence[float]]
    ) -> None:
        held = network.snapshot_weightings
        for name, values in expected.items():
            found = held.get(name)
            if found is None or not _match(found, values):
                raise AssertionError(f"expected the {name} weighting {list(values)}, found {found}")

    def copy_as(
        self,
        to_project: str,
        to_name: str,
        version: VersionChoice,
        title: str | None,
        description: str,
    ) -> None:
        raise NotImplementedError

    def has_other_network(self, project: str, network: str, description: str) -> None:
        raise NotImplementedError

    def describe(self, project: str, network: str, description: str) -> None:
        raise NotImplementedError

    def rename(self, new_name: str) -> None:
        raise NotImplementedError

    def delete(self) -> None:
        raise NotImplementedError

    def read_version(self, version: VersionChoice) -> None:
        raise NotImplementedError

    def confirm_refused_as_taken(self) -> None:
        raise NotImplementedError

    def confirm_refused_as_missing_version(self) -> None:
        raise NotImplementedError

    def confirm_version_read_holds(self, component_type: str, name: str, *, held: bool) -> None:
        raise NotImplementedError

    def confirm_version_read_updated_when_saved(self) -> None:
        raise NotImplementedError

    def confirm_series(
        self,
        project: str,
        network: str,
        key: SeriesKey,
        values: Sequence[float] | None,
    ) -> None:
        raise NotImplementedError

    def confirm_not_solved(self, project: str, network: str) -> None:
        raise NotImplementedError

    def confirm_results_readable(self) -> None:
        raise NotImplementedError

    def confirm_first_version(
        self,
        project: str,
        network: str,
        title: str | None,
        description: str | None,
        *,
        copied_from_source: bool,
    ) -> None:
        raise NotImplementedError

    def confirm_later_versions_not_copied(self, project: str, network: str) -> None:
        raise NotImplementedError

    def confirm_only_first_version(self, project: str, network: str) -> None:
        raise NotImplementedError

    def confirm_description(self, project: str, network: str, description: str) -> None:
        raise NotImplementedError

    def confirm_listed(
        self,
        project: str,
        network: str,
        description: str | None,
        counts: Mapping[str, int] | None,
    ) -> None:
        raise NotImplementedError

    def confirm_not_listed(self, project: str, network: str) -> None:
        raise NotImplementedError

    def confirm_counts(self, project: str, network: str, counts: Mapping[str, int]) -> None:
        raise NotImplementedError

    def confirm_rename_kept_versions(self, title: str) -> None:
        raise NotImplementedError

    def confirm_listed_order(
        self, order: ListingOrder, networks: Sequence[tuple[str, str]]
    ) -> None:
        raise NotImplementedError

    def confirm_listed_snapshots(self, project: str, network: str, count: int) -> None:
        raise NotImplementedError

    def confirm_listed_status(self, project: str, network: str, status: str) -> None:
        raise NotImplementedError

    def confirm_listed_unfinished_run(self, project: str, network: str, status: str | None) -> None:
        raise NotImplementedError


def _match(found: Sequence[float], expected: Sequence[float]) -> bool:
    return len(found) == len(expected) and all(
        math.isclose(left, right) for left, right in zip(found, expected, strict=True)
    )


def _describe(summary: WeightingSummary) -> str:
    parts = [
        f"{entry.value:g} on {entry.snapshots} snapshot{'' if entry.snapshots == 1 else 's'}"
        for entry in summary.values
    ]
    if summary.other_snapshots:
        parts.append(f"other values on {summary.other_snapshots} snapshots")
    return ", ".join(parts)
