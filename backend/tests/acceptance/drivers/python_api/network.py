from __future__ import annotations

import math
import warnings
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING

import numpy as np
from tz_ps_datawarehouse import (
    NetworkAlreadyExistsError,
    VersionConflictError,
    VersionNotFoundError,
)
from tz_ps_models import (
    RESULTS_RUN_ID,
    ConstraintProblem,
    CopiedFrom,
    CustomConstraint,
    DerivedValue,
    ExpressionMode,
    NetworkOrder,
    NetworkStatus,
    ProblemSeverity,
    VersionId,
)
from tz_ps_models.errors import (
    Inconsistency,
    InvalidConstraintsError,
    InvalidDerivedValuesError,
    InvalidNetworkValuesError,
    InvalidSnapshotWeightingsError,
    PartYearInvestmentWarning,
)

from tests.acceptance.drivers.compared_versions import ComparedVersions, summarise_timesteps
from tests.acceptance.drivers.derived_value_results import (
    CalculatedRow,
    CalculatedValue,
    ReadPreview,
    confirm_preview_holds,
    confirm_preview_matched,
    confirm_preview_snapshots,
    confirm_problem,
    get_preview,
)
from tests.acceptance.drivers.interfaces import (
    ConstraintEntry,
    DerivedValueEntry,
    ExpressionProblem,
    QuantityCount,
)
from tests.acceptance.drivers.python_api.listing import (
    find_network_summary,
    list_network_summaries,
)
from tests.acceptance.drivers.python_api.project import find_library_name, get_project
from tests.acceptance.dsl.templates import BuiltTemplate, build_snapshots, expand_weighting
from tz_ps_conductor import (
    Network,
    NetworkNotSolvedError,
    Project,
    TimestepsHaveSeriesError,
    TimestepsSliceRefusedError,
)
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import discover_frameworks
from tz_ps_conductor.project import run_in_project
from tz_ps_conductor.series_patch import SeriesItem

if TYPE_CHECKING:
    from tz_ps_models import NetworkRecord, VersionInfo
    from tz_ps_models.expressions import Cells

    from tests.acceptance.drivers.interfaces import (
        ComparedChange,
        DerivedValueCells,
        DerivedValueChange,
        ListingOrder,
        PreviewMode,
        SeriesKey,
        SliceRefusal,
        VersionChoice,
        Weighting,
    )
    from tests.acceptance.dsl.templates import NetworkTemplate
    from tz_ps_conductor.version_comparison import VersionComparison, WeightingSummary

_TITLE = "acceptance"
_MISSING_VERSION = "no-such-version"
_ORDERS = {
    "name": NetworkOrder.NAME,
    "last updated first": NetworkOrder.LAST_UPDATED_FIRST,
    "last updated last": NetworkOrder.LAST_UPDATED_LAST,
}

# The words of a series whose length is not the network's count of timesteps.
_MISFIT_LENGTH = "but the network has"

_SLICE_REASONS: Mapping[SliceRefusal, str] = {
    "not on the axis": "'{label}' is not a timestep of this network",
    "out of order": "'{label}' comes before the label kept ahead of it on the network's axis",
    "repeated": "'{label}' is kept twice",
    "empty": "a slice keeps at least one timestep",
}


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
        self._noted: VersionId | None = None
        self._preview: ReadPreview | None = None
        self._check: dict[str, list[ExpressionProblem]] | None = None
        self._counted: dict[str, list[QuantityCount]] | None = None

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
        self._start_action()
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            try:
                self._get_project().slice_timesteps(
                    self._name, keep, title=_TITLE, expected_version_id=self._version_read
                )
            except (TimestepsSliceRefusedError, VersionConflictError) as refusal:
                self._refusal = refusal
        self._slice_warnings = [
            str(warning.message)
            for warning in caught
            if issubclass(warning.category, PartYearInvestmentWarning)
        ]

    def replace_time_axis(self, snapshots: Sequence[str], weightings: float | None) -> None:
        self._start_action()
        project = self._get_project()
        held = project.get_network_without_series_values(self._name).snapshot_weightings
        try:
            project.update_timesteps(
                self._name,
                snapshots,
                title=_TITLE,
                expected_version_id=self._version_read,
                snapshot_weightings=None
                if weightings is None
                else {name: [weightings] * len(snapshots) for name in held},
            )
        except (
            TimestepsHaveSeriesError,
            VersionConflictError,
            InvalidSnapshotWeightingsError,
        ) as refusal:
            self._refusal = refusal

    def remove_series(self, component_type: str, component: str, attribute: str) -> None:
        project = self._get_project()
        url_token = (
            ComponentTypeSpellings.build_for_framework(
                project.get_network_record(self._name).framework_name
            )
            .get_declared_type(component_type)
            .url_token
        )
        project.delete_series_item(
            self._name, SeriesItem(url_token, attribute, component), title=_TITLE
        )

    def note_version(self) -> None:
        self._noted = self._choose_version("current")

    def has_derived_values(self, derived_values: Sequence[DerivedValueEntry]) -> None:
        self._update_derived_values(derived_values, None)

    def set_derived_values(
        self, derived_values: Sequence[DerivedValueEntry], title: str | None = None
    ) -> None:
        self._start_action()
        try:
            self._update_derived_values(derived_values, title)
        except (InvalidDerivedValuesError, VersionConflictError, ValueError) as refusal:
            self._refusal = refusal

    def check_derived_values(self, derived_values: Sequence[DerivedValueEntry]) -> None:
        self._start_action()
        problems = self._get_project().list_derived_value_problems(
            self._name, _build_derived_values(derived_values)
        )
        self._check = {entry.name: [] for entry in derived_values}
        for problem in problems:
            self._check.setdefault(problem.name, []).append(describe_problem(problem))

    def preview(self, reference: str, mode: PreviewMode, limit: int) -> None:
        self._start_action()
        preview = self._get_project().read_reference_preview(
            self._name, reference, mode=ExpressionMode(mode), limit=limit
        )
        self._preview = ReadPreview(
            matched=preview.matched,
            components=tuple(name for _, name in preview.components),
            snapshots=tuple(preview.record.timesteps[: preview.timestep_count]),
            value=describe_calculated(reference, "", preview.cells, preview.problem),
        )

    def confirm_preview_matched(self, count: int, names: Sequence[str]) -> None:
        confirm_preview_matched(get_preview(self._preview), count, names)

    def confirm_preview_holds(self, cells: DerivedValueCells | None) -> None:
        confirm_preview_holds(get_preview(self._preview), cells)

    def confirm_preview_snapshots(self, snapshots: Sequence[str]) -> None:
        confirm_preview_snapshots(get_preview(self._preview), snapshots)

    def confirm_preview_refused(self, problem: ExpressionProblem) -> None:
        confirm_problem(get_preview(self._preview).value, problem)

    def confirm_derived_values(self, derived_values: Sequence[DerivedValueEntry]) -> None:
        held = self._get_project().get_network_record(self._name).derived_values
        found = [
            DerivedValueEntry(value.name, value.expression, value.unit, value.description)
            for value in held
        ]
        if found != list(derived_values):
            raise AssertionError(
                f"expected the derived values {list(derived_values)}, found {found}"
            )

    def confirm_current_version_titled(self, title: str) -> None:
        found = self._list_versions()[-1].title
        if found != title:
            raise AssertionError(f"expected the current version titled {title!r}, found {found!r}")

    def confirm_derived_value_refused(self, name: str, problem: ExpressionProblem) -> None:
        if not isinstance(self._refusal, InvalidDerivedValuesError):
            raise AssertionError(
                f"expected derived value {name!r} refused, found {self._refusal!r}"
            )
        found = [describe_problem(held) for held in self._refusal.problems if held.name == name]
        expected = (True, problem.severity, problem.position, problem.end)
        if [
            (held.message.startswith(problem.message), held.severity, held.position, held.end)
            for held in found
        ] != [expected]:
            raise AssertionError(
                f"expected derived value {name!r} refused with {problem}, found {found}"
            )

    def confirm_derived_values_refused_as_repeated(self, name: str) -> None:
        refusal = self._refusal
        message = str(refusal).casefold()
        if (
            not isinstance(refusal, ValueError)
            or "derived value names are not unique" not in message
            or name.casefold() not in message
        ):
            raise AssertionError(
                f"expected a refusal naming the repeated name {name!r}, found {refusal!r}"
            )

    def confirm_check_found(self, name: str, problems: Sequence[ExpressionProblem]) -> None:
        if self._check is None:
            raise AssertionError("expected a check, found none")
        found = self._check.get(name)
        if found != list(problems):
            raise AssertionError(
                f"expected the check to find {list(problems)} for {name!r}, found {found}"
            )

    def confirm_derived_value_compared(self, name: str, change: DerivedValueChange) -> None:
        self._get_compared().confirm_derived_value(name, change)

    def confirm_derived_value_changed(
        self, name: str, fields: Sequence[tuple[str, object, object]]
    ) -> None:
        self._get_compared().confirm_derived_value_changed(name, fields)

    def has_constraints(self, constraints: Sequence[ConstraintEntry]) -> None:
        self._update_constraints(constraints, None)

    def set_constraints(
        self, constraints: Sequence[ConstraintEntry], title: str | None = None
    ) -> None:
        self._start_action()
        try:
            self._update_constraints(constraints, title)
        except (InvalidConstraintsError, VersionConflictError, ValueError) as refusal:
            self._refusal = refusal

    def make_with_constraints(
        self, project: str, network: str, framework: str, constraints: Sequence[ConstraintEntry]
    ) -> None:
        self._project = get_project(project)
        self._name = network
        self._refusal = None
        try:
            built = Network(network, framework)
            built.constraints = _build_constraints(constraints)
            # A save checks only the weightings, so a modeller checks the network first,
            # as the route that makes one does.
            built.validate()
            self._project.save_network(built, title=_TITLE)
        except (InvalidConstraintsError, ValueError) as refusal:
            self._refusal = refusal

    def confirm_constraints(
        self, constraints: Sequence[ConstraintEntry], version: VersionChoice | None
    ) -> None:
        version_id = None if version is None else self._choose_version(version)
        held = self._get_project().get_network(self._name, version_id=version_id).constraints
        found = [
            ConstraintEntry(constraint.name, constraint.expression, constraint.description)
            for constraint in held
        ]
        if found != list(constraints):
            raise AssertionError(f"expected the constraints {list(constraints)}, found {found}")

    def confirm_constraint_refused(self, name: str, problem: ExpressionProblem) -> None:
        if not isinstance(self._refusal, InvalidConstraintsError):
            raise AssertionError(f"expected constraint {name!r} refused, found {self._refusal!r}")
        found = [describe_problem(held) for held in self._refusal.problems if held.name == name]
        expected = (True, problem.severity, problem.position, problem.end)
        if [
            (held.message.startswith(problem.message), held.severity, held.position, held.end)
            for held in found
        ] != [expected]:
            raise AssertionError(
                f"expected constraint {name!r} refused with {problem}, found {found}"
            )

    def confirm_constraints_refused_as_repeated(self, name: str) -> None:
        refusal = self._refusal
        message = str(refusal).casefold()
        if (
            not isinstance(refusal, ValueError)
            or "constraint names are not unique" not in message
            or name.casefold() not in message
        ):
            raise AssertionError(
                f"expected a refusal naming the repeated name {name!r}, found {refusal!r}"
            )

    def check_constraints(self, constraints: Sequence[ConstraintEntry]) -> None:
        self._start_action()
        checked = self._get_project().check_constraints(self._name, _build_constraints(constraints))
        self._check = {entry.name: [] for entry in constraints}
        for problem in checked.problems:
            self._check.setdefault(problem.name, []).append(describe_problem(problem))
        self._counted = {entry.name: [] for entry in constraints}
        for count in checked.quantities:
            self._counted.setdefault(count.name, []).append(
                QuantityCount(count.quantity, count.position, count.variables, count.constants)
            )

    def confirm_check_counted(self, name: str, counts: Sequence[QuantityCount]) -> None:
        if self._counted is None:
            raise AssertionError("expected a check of constraints, found none")
        found = self._counted.get(name)
        if found != list(counts):
            raise AssertionError(
                f"expected the check to count {list(counts)} for {name!r}, found {found}"
            )

    def confirm_constraint_compared(self, name: str, change: DerivedValueChange) -> None:
        self._get_compared().confirm_constraint(name, change)

    def confirm_constraint_changed(
        self, name: str, fields: Sequence[tuple[str, object, object]]
    ) -> None:
        self._get_compared().confirm_constraint_changed(name, fields)

    def _update_constraints(
        self, constraints: Sequence[ConstraintEntry], title: str | None
    ) -> None:
        self._get_project().update_constraints(
            self._name,
            _build_constraints(constraints),
            title=_TITLE if title is None else title,
            expected_version_id=self._version_read,
        )

    def _update_derived_values(
        self, derived_values: Sequence[DerivedValueEntry], title: str | None
    ) -> None:
        self._get_project().update_derived_values(
            self._name,
            _build_derived_values(derived_values),
            title=_TITLE if title is None else title,
            expected_version_id=self._version_read,
        )

    def compare(self, from_version: VersionChoice, to_version: VersionChoice) -> None:
        self._start_action()
        self._comparison = None
        try:
            self._comparison = self._get_project().compare_versions(
                self._name, self._choose_version(from_version), self._choose_version(to_version)
            )
        except VersionNotFoundError as refusal:
            self._refusal = refusal

    def save_previous_version_again(self) -> None:
        project = self._get_project()
        parent = project.get_network_record(self._name).version.parent_version_id
        if parent is None:
            raise AssertionError("expected the current version to have a parent, found none")
        project.get_network(self._name, version_id=parent).save(title=_TITLE)

    def restore(self, version: VersionChoice) -> None:
        self._start_action()
        try:
            self._get_project().restore_version(
                self._name,
                self._choose_version(version),
                expected_version_id=self._version_read,
            )
        except (VersionNotFoundError, VersionConflictError) as refusal:
            self._refusal = refusal

    def save(self) -> None:
        if self._unsaved is None:
            raise AssertionError("expected a network object with unsaved changes, found none")
        self._unsaved.save(title=_TITLE)

    def count_snapshots(self) -> int:
        return len(self._get_project().get_network_record(self._name).timesteps)

    def read_timesteps(self) -> list[str]:
        return list(self._get_project().get_network_record(self._name).timesteps)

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

    def confirm_slice_refused(self, refusal: SliceRefusal, label: str) -> None:
        if not isinstance(self._refusal, TimestepsSliceRefusedError):
            raise AssertionError(f"expected the slice refused, found {self._refusal!r}")
        reason = _SLICE_REASONS[refusal].format(label=label)
        reasons = [refused.reason for refused in self._refusal.refused]
        if reason not in reasons:
            raise AssertionError(f"expected the slice refused because {reason}, found {reasons}")

    def confirm_refused_as_misfit_series(self) -> None:
        problems = (
            self._refusal.problems if isinstance(self._refusal, InvalidNetworkValuesError) else ()
        )
        if not any(
            isinstance(problem, Inconsistency) and _MISFIT_LENGTH in problem.message
            for problem in problems
        ):
            raise AssertionError(
                f"expected the series refused as not fitting the snapshots, found {self._refusal!r}"
            )

    def confirm_refused_as_holding_series(self, key: SeriesKey) -> None:
        if not isinstance(self._refusal, TimestepsHaveSeriesError):
            raise AssertionError(f"expected a refusal for held series, found {self._refusal!r}")
        named = [identity.identifier for identity in self._refusal.series]
        if ".".join(key) not in named:
            raise AssertionError(f"expected the refusal to name the series {key}, found {named}")

    def confirm_timesteps(self, snapshots: Sequence[str]) -> None:
        found = list(self._get_project().get_network_record(self._name).timesteps)
        if found != list(snapshots):
            raise AssertionError(f"expected the snapshots {list(snapshots)}, found {found}")

    def confirm_series_cut(self, kept: Sequence[int]) -> None:
        network = self._get_project().get_network(self._name)
        for key, written in self._series.items():
            component_type, component, attribute = key
            found = network.find_component(component_type, component)
            held = None if found is None else getattr(found, attribute)
            expected = [written[index] for index in kept]
            if held is None or not _match(np.asarray(held, dtype=float).tolist(), expected):
                raise AssertionError(f"expected {key} cut to {expected}, found {held}")

    def confirm_not_run(self) -> None:
        found = self._get_project().get_network_record(self._name).version.status
        if found is not NetworkStatus.NOT_RUN:
            raise AssertionError(f"expected the network not run, found {found}")

    def confirm_results_name_no_run(self) -> None:
        found = self._get_project().get_network_record(self._name).metadata.get(RESULTS_RUN_ID)
        if found is not None:
            raise AssertionError(f"expected the network to name no run, found {found!r}")

    def confirm_results_unreadable(self, version: VersionChoice | None) -> None:
        try:
            results = self._read_results(version)
        except NetworkNotSolvedError:
            return
        raise AssertionError(f"expected no results, found those of {results.version_info}")

    def confirm_results_cover(
        self, version: VersionChoice | None, snapshots: Sequence[str] | None
    ) -> None:
        found = list(self._read_results(version).timesteps)
        if snapshots is not None and found != list(snapshots):
            raise AssertionError(f"expected results over {list(snapshots)}, found {found}")

    def confirm_results_from(self, version: VersionChoice) -> None:
        info = self._read_results(None).version_info
        expected = self._choose_version(version)
        if info is None or info.version_id != expected:
            raise AssertionError(f"expected the results of version {expected}, found {info}")

    def confirm_restored_from(self, version: VersionChoice) -> None:
        current = self._get_project().get_network_record(self._name).version
        expected = self._choose_version(version)
        if current.restored_from != expected:
            raise AssertionError(
                f"expected the current version restored from {expected}, found {current}"
            )

    def confirm_component_compared(
        self, component_type: str, name: str, change: ComparedChange
    ) -> None:
        self._get_compared().confirm_component(component_type, name, change)

    def confirm_component_changed(
        self, component_type: str, name: str, fields: Sequence[tuple[str, object, object]]
    ) -> None:
        self._get_compared().confirm_changed(component_type, name, fields)

    def confirm_comparison_counts(self, added: int, removed: int, changed: int) -> None:
        self._get_compared().confirm_counts(added, removed, changed)

    def confirm_series_compared(self, key: SeriesKey, change: ComparedChange, length: int) -> None:
        self._get_compared().confirm_series(key, change, length)

    def confirm_series_changed(self, key: SeriesKey, before: int, after: int) -> None:
        self._get_compared().confirm_series_changed(key, before, after)

    def confirm_timesteps_compared(
        self, before: tuple[int, str, str], after: tuple[int, str, str]
    ) -> None:
        self._get_compared().confirm_timesteps(before, after)

    def confirm_description_compared(self, before: str, after: str) -> None:
        self._get_compared().confirm_description(before, after)

    def confirm_no_difference(self) -> None:
        self._get_compared().confirm_no_difference()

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

    def _get_compared(self) -> ComparedVersions:
        comparison = self._get_comparison()
        spellings = ComponentTypeSpellings.build_for_framework(comparison.to_record.framework_name)

        def type_of(token: str) -> str:
            return spellings.get_component_type_by_url_token(token).name

        def series_key(item: SeriesItem) -> SeriesKey:
            return (type_of(item.url_token), item.component_name, item.attribute)

        components = comparison.components
        series = comparison.series
        constraints = comparison.constraints
        derived_values = comparison.derived_values
        return ComparedVersions(
            added=frozenset(
                (type_of(token), component.name)
                for token, compared in components.items()
                for component in compared.added
            ),
            removed=frozenset(
                (type_of(token), component.name)
                for token, compared in components.items()
                for component in compared.removed
            ),
            changed={
                (type_of(token), component.name): tuple(
                    (field.field, field.from_value, field.to_value) for field in component.fields
                )
                for token, compared in components.items()
                for component in compared.changed
            },
            series_added={series_key(added.item): added.length for added in series.added},
            series_removed={series_key(gone.item): gone.length for gone in series.removed},
            series_changed={
                series_key(changed.item): (changed.from_length, changed.to_length)
                for changed in series.changed
            },
            timesteps_changed=comparison.has_changed_timesteps,
            timesteps=(
                summarise_timesteps(comparison.from_record.timesteps),
                summarise_timesteps(comparison.to_record.timesteps),
            ),
            description_changed=comparison.has_changed_description,
            description=(comparison.from_record.description, comparison.to_record.description),
            constraints_added=frozenset(held.name for held in constraints.added),
            constraints_removed=frozenset(held.name for held in constraints.removed),
            constraints_changed={
                held.name: tuple(
                    (field.field, field.from_value, field.to_value) for field in held.fields
                )
                for held in constraints.changed
            },
            derived_values_added=frozenset(held.name for held in derived_values.added),
            derived_values_removed=frozenset(held.name for held in derived_values.removed),
            derived_values_changed={
                held.name: tuple(
                    (field.field, field.from_value, field.to_value) for field in held.fields
                )
                for held in derived_values.changed
            },
            counts=(
                sum(len(compared.added) for compared in components.values()),
                sum(len(compared.removed) for compared in components.values()),
                sum(len(compared.changed) for compared in components.values()),
            ),
        )

    def _read_results(self, version: VersionChoice | None) -> Network:
        """As the API reads them: a version holds results only once a solve succeeded."""
        project = self._get_project()
        if version is None:
            return project.get_results(self._name)
        network = project.get_network(self._name, version_id=self._choose_version(version))
        info = network.version_info
        if info is None or info.status is not NetworkStatus.SUCCEEDED:
            raise NetworkNotSolvedError(project.name, self._name, str(info))
        return network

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
        record = holder.get_network_record(network)
        found = (
            record.version.status,
            record.metadata,
            holder.list_versions(network, solved=True),
            holder.has_results(network),
        )
        if found != (NetworkStatus.NOT_RUN, {}, [], False):
            raise AssertionError(
                f"expected {network!r} not run, with no result metadata, no solved version and "
                f"no results to read, found {found}"
            )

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

    def confirm_network_timesteps(
        self, project: str, network: str, snapshots: Sequence[str]
    ) -> None:
        found = list(get_project(project).get_network_record(network).timesteps)
        if found != list(snapshots):
            raise AssertionError(
                f"expected {network!r} to hold the snapshots {list(snapshots)}, found {found}"
            )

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
        if version == "noted":
            if self._noted is None:
                raise AssertionError("expected a version noted, found none")
            return self._noted
        if version == "current":
            return self._get_project().get_network_record(self._name).version.version_id
        if version == "run":
            solved = self._get_project().list_versions(self._name, solved=True)
            if not solved:
                raise AssertionError("expected a version a run saved, found none")
            return solved[-1].version_id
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


def _build_derived_values(derived_values: Sequence[DerivedValueEntry]) -> list[DerivedValue]:
    return [
        DerivedValue(
            name=entry.name,
            expression=entry.expression,
            unit=entry.unit,
            description=entry.description,
        )
        for entry in derived_values
    ]


def _build_constraints(constraints: Sequence[ConstraintEntry]) -> list[CustomConstraint]:
    return [
        CustomConstraint(
            name=entry.name, expression=entry.expression, description=entry.description
        )
        for entry in constraints
    ]


def describe_problem(problem: ConstraintProblem) -> ExpressionProblem:
    return ExpressionProblem(
        "error" if problem.severity is ProblemSeverity.ERROR else "warning",
        problem.message,
        -1 if problem.position is None else problem.position,
        -1 if problem.end is None else problem.end,
    )


def _list_project_networks(project: str) -> dict[str, NetworkRecord]:
    return {record.key.name: record for record in get_project(project).list_network_records()}


def _compare_counts(network: str, found: Mapping[str, int], counts: Mapping[str, int]) -> None:
    if dict(found) != dict(counts):
        raise AssertionError(f"expected {network!r} to count {dict(counts)}, found {found}")


def _match(found: Sequence[float], expected: Sequence[float]) -> bool:
    return len(found) == len(expected) and all(
        (math.isnan(left) and math.isnan(right)) or math.isclose(left, right)
        for left, right in zip(found, expected, strict=True)
    )


def _describe(summary: WeightingSummary) -> str:
    parts = [
        f"{entry.value:g} on {entry.snapshots} snapshot{'' if entry.snapshots == 1 else 's'}"
        for entry in summary.values
    ]
    if summary.other_snapshots:
        parts.append(f"other values on {summary.other_snapshots} snapshots")
    return ", ".join(parts)


def describe_calculated(
    name: str, unit: str, cells: Cells | None, problem: ConstraintProblem | None
) -> CalculatedValue:
    return CalculatedValue(
        name=name,
        unit=unit,
        dimensions=() if cells is None else _list_dimensions(cells),
        rows=None if cells is None else _list_rows(cells),
        problem=None if problem is None else describe_problem(problem),
    )


def _list_dimensions(cells: Cells) -> tuple[str, ...]:
    return (
        *(("components",) if cells.components is not None else ()),
        *(("time",) if cells.has_time else ()),
    )


def _list_rows(cells: Cells) -> tuple[CalculatedRow, ...]:
    names = cells.components if cells.components is not None else (None,)
    totals = cells.calculate_totals()
    return tuple(
        CalculatedRow(
            component=name,
            total=totals[index],
            values=tuple(
                float(value) if is_held else None
                for value, is_held in zip(
                    cells.values[index].tolist(), cells.is_held[index].tolist(), strict=True
                )
            )
            if cells.has_time
            else None,
        )
        for index, name in enumerate(names)
    )
