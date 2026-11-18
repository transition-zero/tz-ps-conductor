from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

import numpy as np
from tz_ps_datawarehouse import (
    NetworkAlreadyExistsError,
    VersionConflictError,
    VersionNotFoundError,
)
from tz_ps_models import CopiedFrom, CustomConstraint, NetworkOrder, NetworkStatus, VersionId
from tz_ps_models.errors import (
    InvalidNetworkValuesError,
    InvalidSnapshotWeightingsError,
)

from tests.acceptance.drivers.python_api.listing import (
    find_network_summary,
    list_network_summaries,
)
from tests.acceptance.drivers.python_api.project import find_library_name, get_project
from tests.acceptance.dsl.templates import BuiltTemplate, build_snapshots, expand_weighting
from tz_ps_composer import Network, Project
from tz_ps_composer.dependencies import discover_frameworks
from tz_ps_composer.project import run_in_project

if TYPE_CHECKING:
    from tz_ps_models import NetworkRecord, VersionInfo

    from tests.acceptance.drivers.interfaces import (
        ComparedChange,
        ListingOrder,
        SeriesKey,
        VersionChoice,
        Weighting,
    )
    from tests.acceptance.dsl.templates import NetworkTemplate
    from tz_ps_composer.version_comparison import VersionComparison, WeightingSummary

_TITLE = "acceptance"
_MISSING_VERSION = "no-such-version"
_ORDERS = {"name": NetworkOrder.NAME, "last updated first": NetworkOrder.LAST_UPDATED_FIRST}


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
        self._refusal: Exception | None = None
        self._comparison: VersionComparison | None = None
        self._unsaved: Network | None = None
        self._slice_warnings: list[str] = []
        self._copied_from: CopiedFrom | None = None
        self._read: NetworkRecord | None = None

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
        self._project = get_project(project)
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

    def slice(self, keep: Sequence[str]) -> None:
        raise NotImplementedError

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

    def remove_series(self, component_type: str, component: str, attribute: str) -> None:
        raise NotImplementedError

    def note_version(self) -> None:
        raise NotImplementedError

    def compare(self, from_version: VersionChoice, to_version: VersionChoice) -> None:
        raise NotImplementedError

    def save_previous_version_again(self) -> None:
        raise NotImplementedError

    def restore(self, version: VersionChoice) -> None:
        raise NotImplementedError

    def confirm_slice_refused(self, reason: str) -> None:
        raise NotImplementedError

    def confirm_refused_as_misfit_series(self) -> None:
        raise NotImplementedError

    def confirm_refused_as_holding_series(self, key: SeriesKey) -> None:
        raise NotImplementedError

    def confirm_timesteps(self, snapshots: Sequence[str]) -> None:
        raise NotImplementedError

    def confirm_series_cut(self, kept: Sequence[int]) -> None:
        raise NotImplementedError

    def confirm_not_run(self) -> None:
        raise NotImplementedError

    def confirm_results_unreadable(self, version: VersionChoice | None) -> None:
        raise NotImplementedError

    def confirm_results_cover(
        self, version: VersionChoice | None, snapshots: Sequence[str] | None
    ) -> None:
        raise NotImplementedError

    def confirm_results_from(self, version: VersionChoice) -> None:
        raise NotImplementedError

    def confirm_restored_from(self, version: VersionChoice) -> None:
        raise NotImplementedError

    def confirm_component_compared(
        self, component_type: str, name: str, change: ComparedChange
    ) -> None:
        raise NotImplementedError

    def confirm_component_changed(
        self, component_type: str, name: str, fields: Sequence[tuple[str, object, object]]
    ) -> None:
        raise NotImplementedError

    def confirm_comparison_counts(self, added: int, removed: int, changed: int) -> None:
        raise NotImplementedError

    def confirm_series_compared(self, key: SeriesKey, change: ComparedChange, length: int) -> None:
        raise NotImplementedError

    def confirm_series_changed(self, key: SeriesKey, before: int, after: int) -> None:
        raise NotImplementedError

    def confirm_timesteps_compared(
        self, before: tuple[int, str, str], after: tuple[int, str, str]
    ) -> None:
        raise NotImplementedError

    def confirm_description_compared(self, before: str, after: str) -> None:
        raise NotImplementedError

    def confirm_no_difference(self) -> None:
        raise NotImplementedError

    def _save_new(self, project: str, network: Network) -> None:
        self._project = get_project(project)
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
        self._refusal = None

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

    def copy(
        self,
        to_project: str | None,
        to_name: str,
        version: VersionChoice,
        title: str | None,
        description: str,
    ) -> None:
        self._start_action()
        source = self._choose_version(version)
        project = self._get_project()
        try:
            project.copy_network(
                self._name,
                to_project=project.name if to_project is None else find_library_name(to_project),
                to_name=to_name,
                version_id=source,
                title=title,
                description=description,
            )
        except (NetworkAlreadyExistsError, VersionNotFoundError) as refusal:
            self._refusal = refusal
            return
        self._copied_from = CopiedFrom(project=project.name, network=self._name, version_id=source)
        self._copy_name = to_name

    def has_other_network(
        self, project: str, network: str, framework: str, description: str
    ) -> None:
        built = Network(network, framework)
        built.description = description

        # Through run_in_project, as the API's route is: a warehouse deletes the unassigned
        # project while it holds no network, so a write there must create it first.
        def save(holder: Project) -> Project:
            holder.save_network(built, title=_TITLE)
            return holder

        holder = run_in_project(Project.build_default_factory(), find_library_name(project), save)
        if self._project is None:
            self._project, self._name = holder, network

    def describe(self, project: str, network: str, description: str) -> None:
        self._start_action()
        is_held = (find_library_name(project), network) == (self._get_project().name, self._name)
        holder = get_project(project)
        built = holder.get_network(network)
        built.description = description
        try:
            holder.save_network(
                built,
                title=_TITLE,
                expected_version_id=self._version_read if is_held else None,
            )
        except VersionConflictError as refusal:
            self._refusal = refusal

    def rename(self, new_name: str) -> None:
        self._start_action()
        try:
            self._get_project().rename_network(
                self._name, new_name, expected_version_id=self._version_read
            )
        except (NetworkAlreadyExistsError, VersionConflictError) as refusal:
            self._refusal = refusal
            return
        self._name = new_name

    def delete(self) -> None:
        self._start_action()
        self._get_project().delete_network(self._name)

    def read_version(self, version: VersionChoice) -> None:
        self._start_action()
        try:
            self._read = self._get_project().get_network_record(
                self._name, version_id=self._choose_version(version)
            )
        except VersionNotFoundError as refusal:
            self._refusal = refusal

    def confirm_refused_as_taken(self) -> None:
        if not isinstance(self._refusal, NetworkAlreadyExistsError):
            raise AssertionError(f"expected the name refused as taken, found {self._refusal!r}")

    def confirm_refused_as_missing_version(self) -> None:
        if not isinstance(self._refusal, VersionNotFoundError):
            raise AssertionError(f"expected no such version, found {self._refusal!r}")

    def confirm_version_read_holds(self, component_type: str, name: str, *, held: bool) -> None:
        network = self._get_project().get_network(
            self._name, version_id=self._get_read().version.version_id
        )
        if (network.find_component(component_type, name) is not None) != held:
            names = [component.name for component in network.list_components(component_type)]
            raise AssertionError(
                f"expected the version read {'' if held else 'not '}to hold {component_type} "
                f"{name!r}, found {names}"
            )

    def confirm_version_read_updated_when_saved(self) -> None:
        read = self._get_read().version
        (saved,) = [
            version for version in self._list_versions() if version.version_id == read.version_id
        ]
        if read.created_at != saved.created_at:
            raise AssertionError(
                f"expected the version read last updated when it was saved, at "
                f"{saved.created_at}, found {read.created_at}"
            )

    def confirm_series(
        self,
        project: str,
        network: str,
        key: SeriesKey,
        values: Sequence[float] | None,
    ) -> None:
        component_type, component, attribute = key
        found = get_project(project).get_network(network).find_component(component_type, component)
        held = None if found is None else getattr(found, attribute)
        series = None if held is None or np.ndim(held) == 0 else np.asarray(held, dtype=float)
        if values is None:
            if series is not None:
                raise AssertionError(f"expected {network!r} to hold no series {key}, found {held}")
            return
        if series is None or not _match(series.tolist(), values):
            raise AssertionError(
                f"expected {network!r} to hold {key} as {list(values)}, found {held}"
            )

    def confirm_not_solved(self, project: str, network: str) -> None:
        holder = get_project(project)
        found = (
            holder.get_network_record(network).version.status,
            holder.list_versions(network, solved=True),
        )
        if found != (NetworkStatus.NOT_RUN, []):
            raise AssertionError(
                f"expected {network!r} not run and holding no solved version, found {found}"
            )

    def confirm_results_readable(self) -> None:
        self._get_project().get_results(self._name)

    def confirm_first_version(
        self,
        project: str,
        network: str,
        title: str | None,
        description: str | None,
        *,
        copied_from_source: bool,
    ) -> None:
        first = get_project(project).list_versions(network)[0]
        if title is not None and first.title != title:
            raise AssertionError(f"expected the first version titled {title!r}, found {first}")
        if description is not None and first.description != description:
            raise AssertionError(
                f"expected the first version described as {description!r}, found {first}"
            )
        if copied_from_source:
            expected = self._get_copied_from()
            if first.copied_from != expected:
                raise AssertionError(
                    f"expected the first version copied from {expected}, found {first}"
                )

    def confirm_later_versions_not_copied(self, project: str, network: str) -> None:
        later = get_project(project).list_versions(network)[1:]
        if not later or any(version.copied_from is not None for version in later):
            raise AssertionError(
                f"expected later versions of {network!r}, none copied, found {later}"
            )

    def confirm_no_version_copied(self, project: str, network: str) -> None:
        held = get_project(project).list_versions(network)
        if any(version.copied_from is not None for version in held):
            raise AssertionError(f"expected no version of {network!r} copied, found {held}")

    def confirm_only_first_version(self, project: str, network: str) -> None:
        held = get_project(project).list_versions(network)
        if len(held) != 1:
            raise AssertionError(f"expected {network!r} to hold one version, found {held}")

    def confirm_description(self, project: str, network: str, description: str) -> None:
        found = get_project(project).get_network_record(network).description
        if found != description:
            raise AssertionError(
                f"expected {network!r} described as {description!r}, found {found!r}"
            )

    def confirm_listed(
        self,
        project: str,
        network: str,
        description: str | None,
        counts: Mapping[str, int] | None,
    ) -> None:
        listed = _list_project_networks(project).get(network)
        if listed is None:
            raise AssertionError(f"expected {project!r} to list {network!r}")
        if description is not None and listed.description != description:
            raise AssertionError(
                f"expected {network!r} listed as described {description!r}, found {listed}"
            )
        if counts is not None:
            _compare_counts(network, listed.component_counts, counts)

    def confirm_not_listed(self, project: str, network: str) -> None:
        listed = _list_project_networks(project)
        if network in listed:
            raise AssertionError(
                f"expected {project!r} not to list {network!r}, found {list(listed)}"
            )

    def confirm_counts(self, project: str, network: str, counts: Mapping[str, int]) -> None:
        _compare_counts(
            network, get_project(project).get_network_record(network).component_counts, counts
        )

    def confirm_rename_kept_versions(self, title: str) -> None:
        held = self._list_versions()
        kept = [version.version_id for version in held[:-1]]
        before = [version.version_id for version in self._versions_before]
        if kept != before or held[-1].title != title:
            raise AssertionError(
                f"expected the versions {before} and one more titled {title!r}, found {held}"
            )

    def confirm_listed_order(
        self, order: ListingOrder, networks: Sequence[tuple[str, str]]
    ) -> None:
        expected = [(find_library_name(project), network) for project, network in networks]
        projects = {project for project, _ in expected}
        listed = [
            (summary.key.project, summary.key.name)
            for summary in list_network_summaries(_ORDERS[order])
            if summary.key.project in projects
        ]
        if listed != expected:
            raise AssertionError(f"expected the networks listed as {expected}, found {listed}")

    def confirm_listed_snapshots(self, project: str, network: str, count: int) -> None:
        found = find_network_summary(project, network).snapshot_count
        if found != count:
            raise AssertionError(
                f"expected {network!r} listed with {count} snapshots, found {found}"
            )

    def confirm_listed_status(self, project: str, network: str, status: str) -> None:
        found = find_network_summary(project, network).status
        if found != status:
            raise AssertionError(f"expected {network!r} listed as {status!r}, found {found!r}")

    def confirm_listed_unfinished_run(self, project: str, network: str, status: str | None) -> None:
        raise NotImplementedError("the library's network summary holds no unfinished run")

    def _choose_version(self, version: VersionChoice) -> VersionId:
        if version == "missing":
            return VersionId(_MISSING_VERSION)
        if version == "read":
            if self._version_read is None:
                raise AssertionError("expected the network read, found no read")
            return self._version_read
        held = [held.version_id for held in self._list_versions()]
        if version == "first":
            return held[0]
        if version == "before last change":
            return held[-2]
        return held[-1]

    def _get_read(self) -> NetworkRecord:
        if self._read is None:
            raise AssertionError("expected a version read, found none")
        return self._read

    def _get_copied_from(self) -> CopiedFrom:
        if self._copied_from is None:
            raise AssertionError("expected a copy of the network, found none")
        return self._copied_from


def _list_project_networks(project: str) -> dict[str, NetworkRecord]:
    return {record.key.name: record for record in get_project(project).list_network_records()}


def _compare_counts(network: str, found: Mapping[str, int], counts: Mapping[str, int]) -> None:
    if dict(found) != dict(counts):
        raise AssertionError(f"expected {network!r} to count {dict(counts)}, found {found}")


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
