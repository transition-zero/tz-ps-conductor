"""``Project.create``/``get``/``list_projects`` use the shared warehouse
and staging space. A caller with its own goes through
``Project.build_factory(warehouse, staging_space, parsed_networks, planned_reads,
read_limits)``."""

from __future__ import annotations

import logging
import warnings
from collections.abc import Callable, Collection, Iterable, Iterator, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass, field, replace
from datetime import datetime
from pathlib import Path
from uuid import uuid4

from tz_ps_datawarehouse import (
    AggregateCells,
    ComponentsChange,
    ConstraintsChange,
    DerivedValuesChange,
    ExpressionAggregate,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectAlreadyExistsError,
    ProjectNotFoundError,
    ReadCells,
    SeriesChange,
    SeriesChangeRefusedError,
    SnapshotWeightingsChange,
    StepSave,
    TimestepsChange,
    VersionConflictError,
    VersionNotFoundError,
    Warehouse,
    build_held_aggregate_reader,
)
from tz_ps_expression_sql import AggregatePlan
from tz_ps_expressions import VersionValues, build_version_values
from tz_ps_models import (
    WHOLE_AXIS,
    AuthoringStep,
    ColumnSelection,
    ComponentKey,
    ComponentSelection,
    ConstraintCheck,
    ConstraintProblem,
    CopiedFrom,
    CustomConstraint,
    DerivedValue,
    DerivedValueResults,
    DivisionByZeroError,
    ExpressionMode,
    ExtendedFloat,
    FloatArray,
    GroupedValues,
    InvalidConstraintsError,
    InvalidDimensionsError,
    NetworkDimension,
    NetworkDocument,
    NetworkExport,
    NetworkKey,
    NetworkModel,
    NetworkNoSeries,
    NetworkOrder,
    NetworkRecord,
    NetworkStatus,
    NetworkSummaryPage,
    NetworkVersion,
    PartYearInvestment,
    PartYearInvestmentWarning,
    ProblemSeverity,
    ProjectModel,
    ProjectRecord,
    ReferencePreview,
    RunValueKind,
    RunValuesQuery,
    RunValueTable,
    SeriesAggregate,
    SeriesAggregates,
    SeriesIdentity,
    SeriesIndex,
    SeriesSelection,
    TimestepGaps,
    TimestepGapsWarning,
    TimestepWindow,
    TypeColumns,
    UnresolvedReference,
    UnscaledInvestment,
    UnscaledInvestmentWarning,
    ValueQuery,
    VersionId,
    VersionInfo,
    find_gaps,
    parse_network_no_series,
)
from tz_ps_models.effective_values import find_member_family, validate_result_labels
from tz_ps_models.errors import LabelRequiredError
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_models.parameter import ReferenceStrength
from tz_ps_models.query_answers import (
    build_answer_key,
    is_storable_answer,
    parse_stored_grouped_values,
    serialize_grouped_values_for_storage,
)
from tz_ps_models.series_table import SeriesItem, SeriesValueDifference
from tz_ps_models.snapshot_weightings import (
    VersionSnapshotWeightings,
    build_full_snapshot_weightings,
    build_kept_snapshot_weightings,
    list_declared_weighting_names,
)
from tz_ps_models.values import find_unmatched_timestep

from tz_ps_conductor.component_columns import (
    ColumnsRequest,
    ComponentColumns,
    build_aggregate_attributes,
    build_column_selection,
    build_component_columns,
    has_an_output_attribute,
    list_constants,
    validate_labels,
    validate_request,
)
from tz_ps_conductor.component_edits import (
    ComponentEdit,
    ComponentEditOutcome,
    ComponentEditsToWrite,
    EditedNetwork,
    build_default_title,
    find_components_to_edit,
    locate_the_edits,
    run_component_edits,
)
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import (
    build_network_exports,
    get_dimension_limits,
    get_export_executor,
    get_parsed_networks,
    get_planned_reads,
    get_read_limits,
    get_series_staging_space,
    get_warehouse,
)
from tz_ps_conductor.derived_value_results import (
    build_derived_value_results,
    build_reference_preview,
    build_stored_version_values,
    find_unlabelled_dimension,
    read_version_series,
)
from tz_ps_conductor.dimension_edits import (
    DimensionsCheck,
    DimensionsEdit,
    build_dimensions,
    list_grown_label_counts,
    list_members,
    list_removal_problems,
    list_removed_labels,
)
from tz_ps_conductor.dimension_limits import DimensionLimits
from tz_ps_conductor.errors import (
    ComponentNotFoundError,
    DerivedValuesNotSupportedError,
    InvalidFormulaError,
    InvalidLabelRemovalError,
    NetworkNotSolvedError,
    ProjectMismatchError,
    SeriesNotFoundError,
    SeriesTimestepsMismatchError,
    SeriesValuesNotReadError,
    TimestepsHaveSeriesError,
    TooManyLabelsError,
)
from tz_ps_conductor.expression_checks import (
    build_constraint_check,
    list_constraint_problems,
    list_derived_value_problems,
    validate_constraints,
    validate_derived_values,
)
from tz_ps_conductor.network import Network
from tz_ps_conductor.network_without_series_values import NetworkWithoutSeriesValues
from tz_ps_conductor.parsed_networks import ParsedNetworks
from tz_ps_conductor.planned_reads import PlannedReads
from tz_ps_conductor.read_limits import ReadLimits
from tz_ps_conductor.series_csv import WideSeriesCsv
from tz_ps_conductor.series_patch import (
    SeriesChangeStaging,
    SeriesPatch,
    SeriesSource,
    SeriesStagingSpace,
    SeriesWriteSummary,
    build_series_change,
)
from tz_ps_conductor.series_read import (
    NetworkSeriesRead,
    build_label_index,
    build_selection,
    list_names_to_read,
    list_result_types,
    read_series_value_differences,
    validate_series_labels,
)
from tz_ps_conductor.timestep_slices import build_kept_indices
from tz_ps_conductor.value_queries import (
    PlannedRead,
    PlannedValues,
    find_formula_unit,
    read_grouped_values,
    read_value_plan,
)
from tz_ps_conductor.version_comparison import VersionComparison, build_version_comparison
from tz_ps_conductor.views import NetworkViews, copy_views

logger = logging.getLogger(__name__)


class Project:
    _name: str
    _record: ProjectRecord | None
    _projects: ProjectFactory
    _warehouse: Warehouse

    def __init__(
        self, name: str, projects: ProjectFactory, record: ProjectRecord | None = None
    ) -> None:
        """Internal - use Project.create(), Project.get() or Project.list_projects().
        Without ``record``, the record is read when first asked for, because the read counts
        the project's networks."""
        self._name = name
        self._record = record
        self._projects = projects
        self._warehouse = projects.warehouse

    @classmethod
    def build_factory(
        cls,
        warehouse: Warehouse,
        staging_space: SeriesStagingSpace,
        parsed_networks: ParsedNetworks | None = None,
        planned_reads: PlannedReads[PlannedRead] | None = None,
        read_limits: ReadLimits | None = None,
        dimension_limits: DimensionLimits | None = None,
    ) -> ProjectFactory:
        held = ParsedNetworks() if parsed_networks is None else parsed_networks
        planned = PlannedReads[PlannedRead]() if planned_reads is None else planned_reads
        limits = ReadLimits() if read_limits is None else read_limits
        labels = DimensionLimits() if dimension_limits is None else dimension_limits
        return ProjectFactory(warehouse, staging_space, held, planned, limits, labels)

    @classmethod
    def build_default_factory(cls) -> ProjectFactory:
        return ProjectFactory(
            get_warehouse(),
            get_series_staging_space(),
            get_parsed_networks(),
            get_planned_reads(),
            get_read_limits(),
            get_dimension_limits(),
        )

    @classmethod
    def create(cls, name: str, description: str = "") -> Project:
        return cls.build_default_factory().create(name, description)

    @classmethod
    def get(cls, name: str) -> Project:
        return cls.build_default_factory().get(name)

    @classmethod
    def list_projects(cls) -> list[Project]:
        return cls.build_default_factory().list_projects()

    @property
    def record(self) -> ProjectRecord:
        if self._record is None:
            self._record = self._warehouse.projects.get(self._name)
        return self._record

    @property
    def keeps_history(self) -> bool:
        return self._warehouse.networks.keeps_history

    @property
    def has_unique_version_ids(self) -> bool:
        return self._warehouse.networks.has_unique_version_ids

    @property
    def name(self) -> str:
        return self._name

    @property
    def description(self) -> str:
        return self.record.project.description

    @property
    def created_at(self) -> datetime:
        return self.record.created_at

    @property
    def updated_at(self) -> datetime:
        return self.record.updated_at

    def update_description(self, text: str) -> None:
        """Raises ProjectNotFoundError if the project no longer exists."""
        self._record = self._warehouse.projects.update(
            ProjectModel(name=self.name, description=text)
        )

    def rename(self, new: str, *, description: str | None = None) -> None:
        """``description=None`` keeps the description. Raises ProjectNotFoundError if the
        project is gone, ProjectAlreadyExistsError if ``new`` is taken."""
        self._record = self._warehouse.projects.rename(self.name, new, description=description)
        self._name = self._record.project.name

    def delete(self, *, cascade: bool = False) -> None:
        """``cascade`` deletes every network filed under it first; without it, raises
        ProjectHasNetworksError if any are (``delete_network`` removes one). Runs that
        solved those networks keep their records, and their results are no longer
        readable."""
        self._warehouse.projects.delete(self.name, cascade=cascade)

    def rename_network(
        self, name: str, new_name: str, *, expected_version_id: VersionId | None = None
    ) -> NetworkRecord:
        """Within this project; every version and its results go with it, and runs follow
        it. Raises NetworkAlreadyExistsError when ``new_name`` is taken, and
        NetworkRenameNotSupportedError on a warehouse that cannot rename a network."""
        return self._warehouse.networks.rename(
            NetworkKey(project=self.name, name=name),
            new_name,
            expected_version_id=expected_version_id,
        )

    def delete_network(
        self,
        name: str,
        *,
        expected_version_id: VersionId | None = None,
        expected_import_id: str | None = None,
    ) -> int:
        """Deletes every version. Runs that solved it keep their records, and their
        results are no longer readable. Refused with VersionConflictError when the current
        version is not ``expected_version_id``, or was not written by
        ``expected_import_id``."""
        return self._warehouse.networks.delete(
            NetworkKey(project=self.name, name=name),
            expected_version_id=expected_version_id,
            expected_import_id=expected_import_id,
        )

    def delete_network_version(self, name: str, version_id: VersionId) -> None:
        """Refused with LastVersionError for the only version, which ``delete_network``
        removes instead, with CurrentVersionCannotBeDeletedError for the current one, and
        with VersionHasDerivedVersionsError while another version derives from it. A
        NON_VERSIONED backend keeps one version, so it refuses that one as the last."""
        self._warehouse.networks.delete_version(
            NetworkKey(project=self.name, name=name), version_id
        )

    def get_network_record(
        self, name: str, *, version_id: VersionId | None = None
    ) -> NetworkRecord:
        """One of this project's networks as stored, without loading its components."""
        return self._warehouse.networks.get_record(
            NetworkKey(project=self.name, name=name), version_id=version_id
        )

    def read_snapshot_weightings(
        self, name: str, *, version_id: VersionId | None = None
    ) -> VersionSnapshotWeightings:
        """Every weighting the network's framework declares, each with one value for each
        snapshot, read without building a component of the version. Raises what
        ``get_network_record`` raises."""
        record = self.get_network_record(name, version_id=version_id)
        held = self._warehouse.networks.read_snapshot_weightings(
            record.key, version_id=record.version.version_id
        )
        declared = list_declared_weighting_names(record.framework_name, held)
        full = build_full_snapshot_weightings(held, declared, len(record.timesteps))
        return VersionSnapshotWeightings(record.version.version_id, full)

    def get_views(self, name: str) -> NetworkViews:
        """The views of one of this project's networks, which belong to the network
        and to none of its versions: a write to them saves no version and changes no
        result. Raises NetworkNotFoundError."""
        return NetworkViews(self._warehouse.views, self.get_network_record(name).key)

    def has_network(self, name: str) -> bool:
        return self._warehouse.networks.exists(NetworkKey(project=self.name, name=name))

    def list_network_records(self) -> list[NetworkRecord]:
        return self._warehouse.projects.list_network_records(self.name)

    def list_networks(self) -> list[Network]:
        return list(self.iterate_networks())

    def iterate_networks(self) -> Iterator[Network]:
        """Each network is loaded whole, series included, as it is yielded;
        ``list_network_records`` is the listing that loads none."""
        for record in self.list_network_records():
            yield self._build_network(self._warehouse.networks.get_version(record.key))

    def list_versions(
        self,
        name: str,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]:
        """This network's versions, oldest first, narrowed by whichever filters are
        given. Metadata only, so it stays cheap on a network with a year of results."""
        return self._warehouse.networks.list_versions(
            NetworkKey(project=self.name, name=name),
            solved=solved,
            status=status,
            run_id=run_id,
            parent_version_id=parent_version_id,
        )

    def compare_versions(
        self, name: str, from_version_id: VersionId, to_version_id: VersionId
    ) -> VersionComparison:
        """Any two versions of the network, whichever derives from which. Neither is
        loaded as a model, and no series' values are read."""
        key = NetworkKey(project=self.name, name=name)
        before = self._warehouse.networks.get_document(key, version_id=from_version_id)
        after = self._warehouse.networks.get_document(key, version_id=to_version_id)
        return build_version_comparison(before, after)

    def read_series_value_differences(
        self,
        comparison: VersionComparison,
        *,
        url_tokens: Collection[str] = (),
        attributes: Collection[str] = (),
        component_names: Collection[str] = (),
    ) -> tuple[SeriesValueDifference, ...]:
        """Each input series the two versions ``comparison`` compared both hold whose
        values differ, by timestep index, which ``compare_versions`` does not read.
        ``url_tokens``, ``attributes`` and ``component_names`` narrow it as they narrow
        ``read_series``: the read stages every series they keep, of both versions. On
        PostgreSQL a network deleted and created again under its name reuses its version
        ids, so a read of another network than the one compared raises
        VersionNotFoundError. A url token only one version's framework declares names no
        series both hold. Raises SeriesTimestepsMismatchError when the versions hold
        different timesteps, and what ``read_series`` raises."""
        if comparison.has_changed_timesteps:
            raise SeriesTimestepsMismatchError("the two versions hold different timesteps")
        records = (comparison.from_record, comparison.to_record)
        kept = _list_tokens_both_or_neither_declare(url_tokens, records)
        if url_tokens and not kept:
            return ()
        reads: list[NetworkSeriesRead] = []
        try:
            for record in records:
                read = self.read_series(
                    record.key.name,
                    version_id=record.version.version_id,
                    url_tokens=kept,
                    attributes=attributes,
                    component_names=component_names,
                )
                reads.append(read)
                _validate_same_network(record, read.record)
        except BaseException:
            for read in reads:
                read.discard()
            raise
        before, after = reads
        return read_series_value_differences(before, after)

    def restore_version(
        self,
        name: str,
        version_id: VersionId,
        *,
        title: str | None = None,
        description: str = "",
        expected_version_id: VersionId | None = None,
    ) -> VersionInfo:
        """A new version on top of the current one, holding ``version_id``'s content with
        its results dropped, so the network reports ``not_run``, and marked as restored
        from it. ``title`` defaults to ``Restore v<number>: <title>``. Every number of the
        version is read and written again.

        Restoring the current version writes nothing and answers it, whatever
        ``expected_version_id`` says.

        Raises VersionNotFoundError for an id the network does not hold, and
        VersionConflictError when the current version is not ``expected_version_id``.
        """
        key = NetworkKey(project=self.name, name=name)
        current = self._warehouse.networks.get_record(key).version
        if version_id == current.version_id:
            return current
        restored = self._warehouse.networks.get_version(key, version_id=version_id)
        restored.network.clear_results()
        return self._warehouse.networks.update(
            key,
            restored.network,
            title or _build_restore_title(restored.version),
            description=description,
            # The current version, not the restored one: a save onto the version read
            # would branch off it, numbered beside the versions that followed it.
            parent_version_id=VersionId.LATEST,
            expected_version_id=expected_version_id,
            restored_from=restored.version.version_id,
        )

    def get_network(self, name: str, *, version_id: VersionId | None = None) -> Network:
        key = NetworkKey(project=self.name, name=name)
        return self._build_network(self._warehouse.networks.get_version(key, version_id=version_id))

    def get_network_without_series_values(
        self, name: str, *, version_id: VersionId | None = None
    ) -> NetworkWithoutSeriesValues:
        """One of this project's networks, read from its stored document, for a caller that
        edits or solves its components and reads none of their series' values. Raises what
        ``get_network`` raises."""
        key = NetworkKey(project=self.name, name=name)
        network = NetworkWithoutSeriesValues.build_from_document(
            self._warehouse.networks.get_document(key, version_id=version_id)
        )
        network._set_projects(self._projects)
        return network

    def update_components(
        self,
        name: str,
        change: ComponentsChange,
        *,
        title: str,
        description: str = "",
        parent_version_id: VersionId,
        expected_version_id: VersionId | None = None,
    ) -> VersionInfo:
        """Write ``change``, built against ``parent_version_id``, as a new version of one of
        this project's networks. No series value is read or written. Raises what
        ``NetworkWarehouse.update`` raises for a ``ComponentsChange``."""
        return self._warehouse.networks.update(
            NetworkKey(project=self.name, name=name),
            change,
            title,
            description=description,
            parent_version_id=parent_version_id,
            expected_version_id=expected_version_id,
        )

    def get_network_no_series(
        self,
        name: str,
        *,
        version_id: VersionId | None = None,
        components: ComponentSelection | None = None,
    ) -> NetworkNoSeries:
        """One of this project's networks, read from its stored document without a series'
        number, for a caller that answers its components and none of their series. With
        ``components``, it holds only the selection's components, as
        ``NetworkWarehouse.get_document`` reads them. Raises what ``get_network`` raises."""
        key = NetworkKey(project=self.name, name=name)
        return parse_network_no_series(
            self._warehouse.networks.get_document(key, version_id=version_id, components=components)
        )

    def update_components_from_edits(
        self,
        name: str,
        edits: Sequence[ComponentEdit],
        *,
        title: str | None = None,
        description: str = "",
        constraints: Sequence[CustomConstraint] | None = None,
        expected_version_id: VersionId | None = None,
    ) -> ComponentEditOutcome:
        """Apply every edit to one of this project's networks, and save them as one version.

        Nothing is written unless every edit applies. ``constraints`` replaces the network's
        custom constraints, and an empty sequence removes every one; ``None`` leaves them as
        they are. Edits that change nothing write nothing and answer the version they read,
        whatever ``expected_version_id`` names.

        ``title`` names the version, and the edits name it themselves when it is None.

        Raises ComponentEditRefusedError for a refusal, which carries the refusal itself and
        the edit it belongs to, and what ``get_network`` raises for the read.
        """
        applied = self._run_component_edits(name, edits, constraints)
        if not applied.is_changed:
            info = applied.network.version_info
            assert info is not None
            return self._build_edit_outcome(applied, info)
        with locate_the_edits(applied.read_version_id, applied.written_by):
            self._validate_the_read_version_is_current(
                name, applied, constraints, expected_version_id
            )
            info = applied.network.save(
                title=title
                or build_default_title(edits, changes_constraints=applied.is_constraints_changed),
                description=description,
                expected_version_id=self._build_edits_guard(
                    applied, constraints, expected_version_id
                ),
            )
        return self._build_edit_outcome(applied, info)

    def _build_edits_guard(
        self,
        applied: EditedNetwork,
        constraints: Sequence[CustomConstraint] | None,
        expected_version_id: VersionId | None,
    ) -> VersionId | None:
        """A write that replaces the constraints lands on the version they were checked
        against, as ``update_constraints`` does, so a save landing meanwhile is a conflict
        rather than a lost change."""
        if constraints is None:
            return expected_version_id
        return applied.read_version_id

    def _validate_the_read_version_is_current(
        self,
        name: str,
        applied: EditedNetwork,
        constraints: Sequence[CustomConstraint] | None,
        expected_version_id: VersionId | None,
    ) -> None:
        """A write that replaces the constraints writes only onto the version it read, so a
        caller expecting another version is refused. The network is checked first, so a
        refusal of its content is answered ahead of the conflict."""
        if constraints is None or expected_version_id is None:
            return
        if expected_version_id == applied.read_version_id:
            return
        applied.network.validate()
        current = VersionId(self.get_network_record(name).version.version_id)
        raise VersionConflictError(
            NetworkKey(project=self.name, name=name), expected_version_id, current
        )

    def build_draft_network(
        self,
        name: str,
        edits: Sequence[ComponentEdit],
        *,
        version_id: VersionId | None = None,
    ) -> NetworkWithoutSeriesValues:
        """One of this project's networks with ``edits`` applied, saved nowhere, for a caller
        that reads what an editor holds rather than what storage holds.

        Checked as a save checks it, but for the custom constraints: a draft carries none,
        and the batch that saves it sends the ones the editor holds.
        """
        network = self.get_network_without_series_values(name, version_id=version_id)
        applied = run_component_edits(network, edits)
        if applied.is_changed:
            with locate_the_edits(applied.read_version_id, applied.written_by):
                network.validate(constraints=False)
        return network

    def build_components_change_from_edits(
        self,
        name: str,
        edits: Sequence[ComponentEdit],
        *,
        constraints: Sequence[CustomConstraint] | None = None,
        defers_held_series: bool = False,
    ) -> ComponentEditsToWrite:
        """Apply every edit and check them as a save does, for a caller that writes them with
        a series change through ``write_series``. Writes nothing itself.

        With ``defers_held_series``, a value set over an attribute that holds a series is
        checked against that series change rather than refused, and
        ``prepare_series_change`` is what ``write_series`` must be given to finish the check.
        """
        # The series change names components the edits do not, and the version's own series
        # decide what it writes, so this read holds every component.
        applied = self._run_component_edits(
            name,
            edits,
            constraints,
            defers_held_series=defers_held_series,
            reads_every_component=True,
        )
        with locate_the_edits(applied.read_version_id, applied.written_by):
            change = applied.build_components_change()
        return ComponentEditsToWrite(
            change=change,
            prepare_series_change=applied.build_series_change_to_write,
            read_version_id=applied.read_version_id,
            is_constraints_changed=applied.is_constraints_changed,
            components=applied.components,
            removed=applied.removed,
            warnings=applied.warnings,
        )

    def _run_component_edits(
        self,
        name: str,
        edits: Sequence[ComponentEdit],
        constraints: Sequence[CustomConstraint] | None,
        *,
        defers_held_series: bool = False,
        reads_every_component: bool = False,
    ) -> EditedNetwork:
        network = (
            self.get_network_without_series_values(name)
            if reads_every_component
            else self._get_network_to_edit(name, edits, constraints)
        )
        return run_component_edits(
            network, edits, constraints, defers_held_series=defers_held_series
        )

    def _get_network_to_edit(
        self,
        name: str,
        edits: Sequence[ComponentEdit],
        constraints: Sequence[CustomConstraint] | None,
    ) -> NetworkWithoutSeriesValues:
        """The components the edits name, where reading those refuses everything the whole
        network refuses, and every component otherwise.

        A batch of updates to one type changes no other component, so the read holds only
        those, and the warehouse answers whether any component of the version holds a
        required reference that names nothing. Every other batch takes the whole network: a
        create is refused against every component's values, a delete reads what required the
        component, and a rename moves every reference to it. So do a batch that sends
        constraints, a framework whose own rules read the whole model, and a version holding
        a constraint or a derived value, whose expression reads whatever components it steps
        to.
        """
        wanted = find_components_to_edit(edits, constraints)
        if wanted is None:
            return self.get_network_without_series_values(name)
        record = self.get_network_record(name)
        if get_framework_or_fallback(record.framework_name).has_whole_network_rules:
            return self.get_network_without_series_values(name)
        if record.constraints or record.derived_values:
            return self.get_network_without_series_values(name)
        spellings = ComponentTypeSpellings.find_for_framework(record.framework_name)
        found = (
            None
            if spellings is None
            else spellings.find_component_type_by_any_spelling(wanted.component_type)
        )
        if found is None:
            # The whole-network path refuses the edit that named a type no framework declares.
            return self.get_network_without_series_values(name)
        network = self.get_components_to_edit(name, found.name, wanted.names)
        if network.framework_name != record.framework_name:
            return self.get_network_without_series_values(name)
        if network.holds_rules_over_every_component:
            # A version written between the record read and this one. The record check above
            # saves this read for a version that already held such a rule.
            return self.get_network_without_series_values(name)
        return network

    def get_components_to_edit(
        self,
        name: str,
        component_type: str,
        names: Collection[str],
        *,
        version_id: VersionId | None = None,
    ) -> NetworkWithoutSeriesValues:
        """One of this project's networks holding only the named components of one type, for
        a caller that edits those and no other.

        A save writes what it changed, and its check asks storage about the components it
        does not hold, so a write is still refused while any component of the version holds
        a required reference that names nothing. Which read a batch of edits needs is
        ``update_components_from_edits``'s own business, and a caller that reads this itself
        takes that on: a version holding a custom constraint or a derived value needs every
        component, because such an expression steps to whatever components it names, and a
        save of this network would be refused for one it does not hold. Raises what
        ``get_network`` raises.
        """
        key = NetworkKey(project=self.name, name=name)
        document = self._warehouse.networks.get_document(
            key,
            version_id=version_id,
            components=ComponentSelection(component_type, names=frozenset(names)),
        )
        network = NetworkWithoutSeriesValues.build_from_selected_document(document)
        network._set_projects(self._projects)
        return network

    def _build_edit_outcome(
        self, applied: EditedNetwork, version: VersionInfo
    ) -> ComponentEditOutcome:
        return ComponentEditOutcome(
            version=version,
            components=applied.components,
            removed=applied.removed,
            warnings=applied.warnings,
        )

    def list_unresolved_references(
        self,
        name: str,
        *,
        version_id: VersionId | None = None,
        strength: ReferenceStrength | None = None,
    ) -> list[UnresolvedReference]:
        """Every reference of one stored version that names no component it holds, read from
        storage rather than from a parsed network. Raises what ``get_network`` raises."""
        return self._warehouse.networks.list_unresolved_references(
            NetworkKey(project=self.name, name=name),
            version_id=version_id,
            strength=strength,
        )

    def list_held_component_keys(
        self,
        name: str,
        keys: Collection[ComponentKey],
        *,
        version_id: VersionId | None = None,
    ) -> list[ComponentKey]:
        """Which of ``keys`` one stored version holds, read without parsing its components,
        for a caller resolving the references of a component it is about to write. One read,
        whatever the keys name."""
        return self._warehouse.networks.list_held_component_keys(
            NetworkKey(project=self.name, name=name), keys, version_id=version_id
        )

    def read_component_columns(
        self, name: str, request: ColumnsRequest, *, version_id: VersionId | None = None
    ) -> ComponentColumns:
        """The attributes ``request`` names, of each component type it names, as one column
        each, at ``version_id`` or the current version, with the aggregates it asks for over
        the series among those attributes.

        The stored document is parsed once for every type, so a caller that draws a whole
        network pays for one parse of it. Asking for an aggregate opens the version a second
        time, where the warehouse keeps the values. An attribute held as a series answers
        ``"Series"`` for each component, and one held as a curve ``"Curve"``, because a
        column carries neither; a series' aggregate is answered beside the columns.

        With ``request.coordinates``, each column answers what its attribute holds at
        those labels, and ``members`` names the components whose value is a member.

        Raises what ``get_network`` raises,
        UnknownComponentTypeError for a type the framework does not declare,
        UnknownAttributeError for an attribute a type neither declares nor grows as a port,
        and what ``validate_labels`` raises.
        """
        key = NetworkKey(project=self.name, name=name)
        record = self._warehouse.networks.get_record(key, version_id=version_id)
        spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
        validate_request(request, spellings)
        validate_labels(request, spellings, record.dimensions)
        at = record.version.version_id
        document = self._warehouse.networks.get_document(
            key, version_id=at, components=ColumnSelection(build_column_selection(request))
        )
        # Only a request naming an output reads the second index, so a read of inputs alone
        # still makes one document read and at most one aggregate read.
        outputs = (
            tuple(
                series.identity
                for series in self._warehouse.networks.get_output_series_index(
                    key, version_id=at
                ).series
            )
            if has_an_output_attribute(request, spellings)
            else ()
        )
        aggregates = self._read_column_aggregates(key, request, spellings, at, document, outputs)
        return build_component_columns(
            request, spellings, document, aggregates, output_series=outputs
        )

    def _read_column_aggregates(
        self,
        key: NetworkKey,
        request: ColumnsRequest,
        spellings: ComponentTypeSpellings,
        version_id: VersionId,
        document: NetworkDocument,
        outputs: Sequence[SeriesIdentity],
    ) -> dict[SeriesIdentity, dict[SeriesAggregate, float | None]]:
        """Narrowed to the types and the attributes the columns read, which ``document``
        answers, so a port family's members narrow it as the named attributes do. The two
        narrow as separate sets, so the scan still covers each named attribute on each named
        type, and ``build_component_columns`` drops what no column answers."""
        if not request.aggregates:
            return {}
        read = self._warehouse.networks.read_series_aggregates(
            key,
            request.aggregates,
            version_id=version_id,
            selection=build_selection(
                spellings,
                [
                    spellings.get_declared_type(columns.component_type).url_token
                    for columns in request.types
                ],
                sorted(
                    {
                        *build_aggregate_attributes(request, document),
                        *(identity.attribute for identity in outputs),
                    }
                ),
                (),
                includes_results=bool(outputs),
            ),
        )
        return dict(read.aggregates)

    def read_series_aggregates(
        self,
        name: str,
        aggregates: Sequence[SeriesAggregate],
        *,
        version_id: VersionId | None = None,
        url_tokens: Collection[str] = (),
        attributes: Collection[str] = (),
        component_names: Collection[str] = (),
    ) -> SeriesAggregates:
        """Each of ``aggregates`` over every input series of one of this project's networks,
        at ``version_id`` or the current version, keyed as ``read_series`` keys them.

        ``url_tokens``, ``attributes`` and ``component_names`` narrow the read as they narrow
        ``read_series``. The aggregates are worked out where the warehouse keeps the values,
        so no series is copied and no value becomes a Python object. Raises what
        ``read_series`` raises.
        """
        key = NetworkKey(project=self.name, name=name)
        record = self._warehouse.networks.get_record(key, version_id=version_id)
        spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
        selection = build_selection(spellings, url_tokens, attributes, component_names)
        return self._warehouse.networks.read_series_aggregates(
            key, aggregates, version_id=record.version.version_id, selection=selection
        )

    def get_results_no_series(
        self, name: str, *, version_id: VersionId | None = None
    ) -> NetworkNoSeries:
        """As ``get_results``, or the version named, without a series' number. Raises
        what ``get_results`` raises, except that a version named is not checked for
        results: its status says whether it holds any."""
        if version_id is None:
            version_id = self._find_results_info(
                name, run_id=None, parent_version_id=None
            ).version_id
        return self.get_network_no_series(name, version_id=version_id)

    def get_results_record(self, name: str) -> NetworkRecord:
        """The record of the version ``get_results`` answers, with no component loaded.
        Raises what ``get_results`` raises."""
        found = self._find_results_info(name, run_id=None, parent_version_id=None)
        return self.get_network_record(name, version_id=found.version_id)

    def copy_network(
        self,
        name: str,
        *,
        to_project: str,
        to_name: str,
        version_id: VersionId | None = None,
        title: str | None = None,
        description: str = "",
        network_description: str | None = None,
    ) -> VersionInfo:
        """``version_id`` None copies the current version. The copy holds no results, its
        first version names the source as ``copied_from``, and ``title`` defaults to
        ``Copy of <name> v<n>``. ``network_description`` None keeps the source's. The copy
        takes the views the source has saved, whichever version is copied. Raises
        ProjectNotFoundError for ``to_project`` other than the empty name, which is
        created, and NetworkAlreadyExistsError for ``to_name`` there."""
        stored = self._warehouse.networks.get_version(
            NetworkKey(project=self.name, name=name), version_id=version_id
        )
        copy = stored.network
        copy.clear_results()
        copy.name = to_name
        if network_description is not None:
            copy.description = network_description
        copy.project_name = to_project
        info = run_in_project(
            self._projects,
            to_project,
            lambda _: self._warehouse.networks.add(
                copy,
                title or f"Copy of {name} v{stored.version.version_number}",
                description=description,
                copied_from=CopiedFrom(
                    project=self.name, network=name, version_id=stored.version.version_id
                ),
            ),
        )
        copy_views(
            self._warehouse.views, NetworkKey(project=self.name, name=name), copy.network_key
        )
        return info

    def _build_network(self, stored: NetworkVersion) -> Network:
        network = Network.parse_model(stored.network)
        network.project_name = self.name
        network._set_saved_version(stored.version)
        # So network.save() writes back through the warehouse it was loaded from.
        network._set_projects(self._projects)
        return network

    def get_results(
        self,
        name: str,
        *,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> Network:
        """The solved network: the most recent version holding a successful solve's
        outputs, not the current version, which may be an input a person edited since.

        Holding the outputs is the test, not having been written by a run. A person who
        loads a solved version and saves it unedited keeps its ``SUCCEEDED`` status and
        its numbers, and that copy answers here — it holds the same results. Narrowing
        on authorship instead would also answer nothing on a NON_VERSIONED backend,
        which stores no authoring run. Ask ``list_versions(name, solved=True)`` when the
        question really is which versions a run wrote.

        ``run_id`` and ``parent_version_id`` narrow the search. There is no status to
        choose, because results are what a successful solve produced: a version that
        went another way is found with ``list_versions(name, status=...)``, and one
        version in particular with ``get_network(name, version_id=...)``.

        Unnarrowed, the search answers nothing once the time axis has changed since that
        solve, as a slice changes it, or once a restore lies between that solve and the
        current version: those results are not for the network as it now stands. They
        stay readable with ``get_network(name, version_id=...)``.

        Raises NetworkNotSolvedError when nothing answers.
        """
        key = NetworkKey(project=self.name, name=name)
        found = self._find_results_info(name, run_id=run_id, parent_version_id=parent_version_id)
        return self._build_network(
            self._warehouse.networks.get_version(key, version_id=found.version_id)
        )

    def read_run_values(
        self, name: str, query: RunValuesQuery, *, version_id: VersionId | None = None
    ) -> RunValueTable:
        """The run values the version holds, as ``query`` keeps and groups them. Raises
        RunValuesNotKeptError where the warehouse keeps none, and what
        ``validate_result_labels`` raises for a read of measures: a network that holds a
        dimension holds each measure once for each label."""
        key = NetworkKey(project=self.name, name=name)
        if query.kind is RunValueKind.MEASURE:
            record = self._warehouse.networks.get_record(key, version_id=version_id)
            validate_result_labels(query.coordinates, record.dimensions)
        return self._warehouse.networks.read_run_values(key, query, version_id=version_id)

    def calculate_derived_values(
        self,
        name: str,
        *,
        version_id: VersionId | None = None,
        derived_values: Sequence[DerivedValue] | None = None,
        coordinates: Mapping[str, str] | None = None,
    ) -> DerivedValueResults:
        """``derived_values``, by default the version's own, worked out from the results
        of ``version_id``, by default the version ``get_results`` answers. Only the series
        and measures each expression names are read.

        ``coordinates`` names the label of each dimension the version holds, and every
        derived value is worked out at those labels: an input reads the value it takes
        there, and a result and a measure read what the solve wrote for them.

        A derived value the version cannot resolve, such as one naming an attribute its
        framework lacks, answers its problem instead of cells. Raises
        NetworkNotSolvedError for a version that holds no successful solve, what
        ``validate_result_labels`` raises, and what ``get_network`` raises.
        """
        if version_id is None:
            version_id = self._find_results_info(
                name, run_id=None, parent_version_id=None
            ).version_id
        key = NetworkKey(project=self.name, name=name)
        stored = self._warehouse.networks.get_document(key, version_id=version_id)
        record = stored.record
        if record.version.status is not NetworkStatus.SUCCEEDED:
            raise NetworkNotSolvedError(self.name, name, record.version.status.value)
        validate_result_labels(coordinates or {}, record.dimensions)
        values = self._build_version_values(stored)
        if values is not None:
            values = values.build_at_labels(coordinates or {})
        held = record.derived_values if derived_values is None else tuple(derived_values)
        return DerivedValueResults(
            record,
            build_derived_value_results(
                held,
                record.framework_name,
                values,
                self._build_aggregate_reader(record),
                self._projects.read_limits,
            ),
        )

    def _build_aggregate_reader(self, record: NetworkRecord) -> ReadCells:
        return lambda plan: self._read_aggregate_of(record, plan).cells

    def _read_aggregate_of(self, record: NetworkRecord, plan: AggregatePlan) -> ExpressionAggregate:
        """``record`` is the document the caller read, so the values and the formula come
        from one version whatever a save does meanwhile. On PostgreSQL a network deleted and
        created again under its name reuses its version ids, so ``created_at`` tells the two
        networks apart."""
        version_id = record.version.version_id
        try:
            found = self._warehouse.networks.read_expression_aggregate(
                record.key, plan, version_id=version_id
            )
        except DivisionByZeroError:
            # The warehouse refuses a zero divisor before it answers the record it read.
            read = self._warehouse.networks.get_record(record.key, version_id=version_id)
            _validate_same_network(record, read)
            raise
        _validate_same_network(record, found.record)
        return found

    def read_grouped_values(
        self, name: str, query: ValueQuery, *, version_id: VersionId | None = None
    ) -> GroupedValues:
        """``query.expression`` worked out on ``version_id``, by default the current version,
        then grouped and reduced over time as ``query`` says: ``read_value_plan``, then
        ``read_planned_values``. Raises what both raise."""
        return self.read_planned_values(self.read_value_plan(name, query, version_id=version_id))

    def read_value_plan(
        self, name: str, query: ValueQuery, *, version_id: VersionId | None = None
    ) -> PlannedValues:
        """How storage answers ``query`` on ``version_id``, by default the current version,
        and the bytes the read holds while it runs. A formula of inputs alone answers on any
        version.

        Storage works every formula out. A request for one number whose formula states its
        own reduction compiles to one aggregate. A request that asks for no time axis, no
        window and no limit compiles to one row for each group, because the statement
        reduces over time itself. Every other formula compiles to one row for each group and
        timestep, which this process holds as one number for each. A count of a filter reads
        no formula, only the filter's keys.

        The plan refuses a read larger than the factory's ``ReadLimits`` allow, and an
        answer of more numbers than ``grouped_values`` allows.

        Raises InvalidFormulaError for a formula the language refuses,
        NetworkNotSolvedError for one reading a result the version does not hold,
        InvalidValueQueryError for a query the network refuses, LabelRequiredError for a
        formula that reads a result or a measure of a network that holds a dimension and
        names no label of it, where the version holds the result and the formula has no
        other problem, QueryTooLargeError,
        RunValuesNotKeptError, DerivedValuesNotSupportedError, and what ``get_network``
        raises."""
        key = NetworkKey(project=self.name, name=name)
        # Read before the document, because the plan reads the version's measures as it
        # compiles: a measures write after this makes the answer's own write refuse.
        revision = self._warehouse.networks.read_run_values_revision(key, version_id=version_id)
        stored = self._warehouse.networks.get_document(key, version_id=version_id)
        values = self._build_version_values(stored)
        if values is None:
            raise DerivedValuesNotSupportedError(stored.record.framework_name)
        try:
            planned = read_value_plan(
                stored, values, query, self._projects.planned_reads, self._projects.read_limits
            )
        except InvalidFormulaError as refusal:
            dimension = find_unlabelled_dimension(
                query.expressions or (query.expression,), values, refusal.problems[0].message
            )
            if dimension is None:
                raise
            raise LabelRequiredError(None, dimension) from None
        return planned._replace(run_values_revision=revision)

    def read_planned_values(self, planned: PlannedValues) -> GroupedValues:
        """Reads the version the plan was made on, whatever a save does meanwhile. Raises
        InvalidFormulaError for a division by zero and QueryTooLargeError for a statement
        DuckDB cannot fit."""
        return read_grouped_values(
            planned, lambda plan: self._read_aggregate_of(planned.record, plan)
        )

    def find_stored_values(self, planned: PlannedValues) -> GroupedValues | None:
        """The answer stored on the planned version under the plan's query and the run
        values the plan read, or None where the version holds none, or holds one in a form
        this process cannot read. Raises what ``get_network`` raises."""
        held = self._warehouse.networks.find_query_answer(
            planned.record.key,
            build_answer_key(planned.record, planned.query, planned.run_values_revision),
            version_id=planned.record.version.version_id,
        )
        return None if held is None else parse_stored_grouped_values(held)

    def write_stored_values(self, planned: PlannedValues, grouped: GroupedValues) -> None:
        """Stores ``grouped`` on the planned version under the plan's query and the run
        values the plan read, where it holds no more numbers than
        ``MAX_STORED_ANSWER_NUMBERS``. A storage failure is logged and not raised: a lost
        answer costs the next reader its read and nothing else.

        ``expected_run_values`` saves a pointless write: no reader of the moved values would
        find the key this answer goes under."""
        if not is_storable_answer(grouped):
            return
        try:
            self._warehouse.networks.write_query_answers(
                planned.record.key,
                {
                    build_answer_key(planned.record, planned.query, planned.run_values_revision): (
                        serialize_grouped_values_for_storage(grouped)
                    )
                },
                version_id=planned.record.version.version_id,
                expected_run_values=planned.run_values_revision,
            )
        except Exception:
            logger.warning("the answer of a value query was not stored", exc_info=True)

    def read_reference_preview(
        self,
        name: str,
        reference: str,
        *,
        mode: ExpressionMode,
        limit: int,
        draft: NetworkWithoutSeriesValues | None = None,
    ) -> ReferencePreview:
        """The components the first reference in ``reference`` matches on this network,
        and the first ``limit`` of its components' values over the first ``limit``
        timesteps, as ``mode`` reads them: a constraint reads an input's values only, and
        a derived value also an output's, from the version ``get_results`` answers where
        there is one. A reference the mode refuses answers its problem. Raises what
        ``get_network`` raises.

        ``draft``, this network read without its series' values and edited since, is read
        in place of a stored version: its components, the series of the version it was read
        at that it still holds, and no result."""
        if draft is not None:
            return self._read_draft_reference_preview(
                name, draft, reference, mode=mode, limit=limit
            )
        version_id = None
        if mode is ExpressionMode.DERIVED and self.has_results(name):
            version_id = self._find_results_info(
                name, run_id=None, parent_version_id=None
            ).version_id
        key = NetworkKey(project=self.name, name=name)
        stored = self._warehouse.networks.get_document(key, version_id=version_id)
        record = stored.record
        matched, components, cells, problem = build_reference_preview(
            reference,
            mode,
            self._build_version_values(stored),
            record.framework_name,
            limit,
            self._build_aggregate_reader(record),
            self._projects.read_limits,
        )
        return ReferencePreview(
            record, matched, components, min(limit, len(record.timesteps)), cells, problem
        )

    def _read_draft_reference_preview(
        self,
        name: str,
        draft: NetworkWithoutSeriesValues,
        reference: str,
        *,
        mode: ExpressionMode,
        limit: int,
    ) -> ReferencePreview:
        assert draft.version is not None  # read from storage, so it was read at a version
        record = self.get_network_record(name, version_id=VersionId(draft.version))
        sources = draft.list_series_sources()

        def read_series(selection: SeriesSelection) -> dict[SeriesIdentity, FloatArray]:
            wanted = {
                held: source for held, source in sources.items() if selection.is_selected(held)
            }
            if not wanted:
                return {}
            read = self._read_result_series(
                record,
                SeriesSelection(
                    component_types=frozenset(source.component_type for source in wanted.values()),
                    attributes=frozenset(source.attribute for source in wanted.values()),
                    component_names=frozenset(source.component_name for source in wanted.values()),
                ),
            )
            return {held: read[source] for held, source in wanted.items() if source in read}

        values = build_version_values(
            draft.model.serialize_with_series_lengths(),
            read_series,
            lambda query: self.read_run_values(name, query, version_id=record.version.version_id),
            is_solved=False,
        )

        def read_aggregate(plan: AggregatePlan) -> AggregateCells:
            assert values is not None, "a preview with no values answers before it reads a plan"
            return self._projects.build_held_aggregate_reader(values)(plan)

        matched, components, cells, problem = build_reference_preview(
            reference,
            mode,
            values,
            record.framework_name,
            limit,
            read_aggregate,
            self._projects.read_limits,
        )
        return ReferencePreview(
            record, matched, components, min(limit, len(record.timesteps)), cells, problem
        )

    def _build_version_values(self, stored: NetworkDocument) -> VersionValues | None:
        return build_stored_version_values(
            self._warehouse.networks,
            self._projects.staging_space,
            stored,
            self._projects.parsed_networks.read_model(stored),
        )

    def _read_result_series(
        self, record: NetworkRecord, selection: SeriesSelection
    ) -> dict[SeriesIdentity, FloatArray]:
        return read_version_series(
            self._warehouse.networks, self._projects.staging_space, record, selection
        )

    def has_results(
        self,
        name: str,
        *,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> bool:
        """Whether ``get_results`` would answer. Never raises for a network that is
        absent, and answered from version metadata alone, so a caller reporting status
        does not pay for the network's numbers."""
        try:
            self._find_results_info(name, run_id=run_id, parent_version_id=parent_version_id)
        except (NetworkNotSolvedError, NetworkNotFoundError):
            return False
        return True

    def _find_results_info(
        self, name: str, *, run_id: str | None, parent_version_id: VersionId | None
    ) -> VersionInfo:
        found = self.list_versions(
            name,
            status=NetworkStatus.SUCCEEDED,
            run_id=run_id,
            parent_version_id=parent_version_id,
        )
        if not found:
            # The newest version, not the current one: a solve that did not succeed
            # authors a version without advancing current, and its status is what says
            # why there are no results to report.
            newest = self.list_versions(name)[-1]
            raise NetworkNotSolvedError(self.name, name, newest.status.value)
        if run_id is None and parent_version_id is None:
            self._validate_results_still_current(name, found[-1])
        return found[-1]

    def _validate_results_still_current(self, name: str, solved: VersionInfo) -> None:
        current = self.get_network_record(name)
        if current.version.version_id == solved.version_id:
            return
        if self.get_network_record(name, version_id=solved.version_id).timesteps != (
            current.timesteps
        ) or self._has_restore_since(name, current.version.version_id, solved.version_id):
            raise NetworkNotSolvedError(self.name, name, current.version.status.value)

    def _has_restore_since(self, name: str, current_id: VersionId, solved_id: VersionId) -> bool:
        """Walks back from the current version to the nearest version the solve derives
        from: the solve itself when current descends from it, else where their branches
        meet. A restore on that walk stands between the two; one the solve built on, at
        or below the meeting point, does not."""
        versions = {version.version_id: version for version in self.list_versions(name)}
        solved_line = set(_iterate_ancestry(versions, solved_id))
        for version_id in _iterate_ancestry(versions, current_id):
            if version_id in solved_line:
                return False
            if versions[version_id].restored_from is not None:
                return True
        return False

    def write_series(
        self,
        name: str,
        content: Iterable[bytes] | SeriesPatch | Sequence[SeriesSource],
        *,
        title: str,
        item: SeriesItem | None = None,
        description: str = "",
        staging_id: str | None = None,
        expected_version_id: VersionId | None = None,
        base_version_id: VersionId | None = None,
        components_change: ComponentsChange | None = None,
        prepare_change: Callable[[SeriesChange], SeriesChange] | None = None,
    ) -> SeriesWriteSummary:
        """Change the per-timestep series of one of this project's networks.

        ``content`` is either the bytes of the JSON body, in as many chunks as the caller
        has, or a ``SeriesPatch`` mapping already in memory. A stream keeps every number
        out of Python, because DuckDB is what reads it; a mapping cannot, because its
        numbers are Python floats before this call. ``content`` may also be a list of
        ``SeriesSource``s, such as ``InlineSeriesPatch``, written as one change, so a
        series two of them name is refused.

        A series ``content`` does not name is carried forward. ``None`` or an empty
        sequence against a name removes that series. No ``NetworkModel`` is built on
        either side. A series equal to the one held is unchanged, as
        ``NetworkWarehouse.write_series`` compares them, and a write that changes nothing
        makes no version.

        Given ``item``, ``content`` is the bytes of that one series' ``{"values": [...]}``,
        which replace the series whole, and an absent component raises
        ComponentNotFoundError rather than refusing the series.

        ``components_change``, as ``NetworkWithoutSeriesValues.build_components_change``
        builds it, is written with the series as one version, and ``content`` then names each
        component by its name after it.

        ``prepare_change`` is given the series change once ``content`` is staged, and answers
        the change to write; it may refuse it by raising before the warehouse writes
        anything.

        ``staging_id`` is the key segment of the staged objects, so an object a killed
        process leaves behind names the caller that wrote it. It defaults to a fresh id.

        ``base_version_id`` is the version the caller read and checked: when the network is
        no longer at it, VersionConflictError is raised before ``content`` is read.

        Raises NetworkNotFoundError when the network is absent, VersionConflictError
        when another writer moved the network on first or the current version is not
        ``expected_version_id``, MalformedSeriesChangeError when
        the content is not a series patch or names no series, and
        SeriesChangeRefusedError when the content holds a series this network cannot
        take, and ComponentsChangeRefusedError when ``components_change`` does not fit the
        current version.
        """
        key = NetworkKey(project=self.name, name=name)
        record = self._warehouse.networks.get_record(key)
        current = record.version.version_id
        if base_version_id is not None and current != base_version_id:
            raise VersionConflictError(key, base_version_id, current)
        staging = self._build_staging(record.framework_name, staging_id)
        try:
            change = build_series_change(key, staging, content, item)
            if prepare_change is not None:
                change = prepare_change(change)
            written = self._warehouse.networks.write_series(
                key,
                change,
                title,
                components_change=components_change,
                description=description,
                expected_version_id=expected_version_id,
            )
            return SeriesWriteSummary.build_from_result(written, staging.spellings)
        except SeriesChangeRefusedError:
            if item is not None:
                self._validate_component_held(name, item)
            raise
        finally:
            # The staged objects are the wire of this one call, so they never outlive it.
            staging.discard()

    def read_series(
        self,
        name: str,
        *,
        version_id: VersionId | None = None,
        url_tokens: Collection[str] = (),
        attributes: Collection[str] = (),
        component_names: Collection[str] = (),
        offset: int = 0,
        limit: int | None = None,
        staging_id: str | None = None,
        coordinates: Mapping[str, str] | None = None,
    ) -> NetworkSeriesRead:
        """The input series of one of this project's networks, at ``version_id`` or the
        current version, keyed as ``write_series`` takes them.

        ``url_tokens``, ``attributes`` and ``component_names`` each narrow the read to the
        series naming one of theirs, and an empty one narrows nothing. ``offset`` and
        ``limit`` take a window of the time axis by index, as a slice of ``timesteps``
        would, and every series is cut to it.

        ``coordinates`` holds the key of one label for each dimension named. The read then
        answers, under each attribute's own name, the series the attribute holds at those
        labels: a member where the component holds one, else the attribute's own series,
        and none where it holds a constant there. With none, it answers what is stored
        under each name, a member under the name that holds its label.

        The series are staged before this answers, so an absent network or version
        raises here: NetworkNotFoundError, VersionNotFoundError, or
        UnknownComponentTypeError for a url token the framework does not declare. Raises
        UnknownDimensionError or UnknownLabelError for a coordinate the network does not
        hold.
        """
        key = NetworkKey(project=self.name, name=name)
        record = self._warehouse.networks.get_record(key, version_id=version_id)
        return self._read_series_through_staging(
            key,
            record,
            version_id,
            url_tokens=url_tokens,
            attributes=attributes,
            component_names=component_names,
            window=_build_timestep_window(record, offset, limit),
            staging_id=staging_id,
            coordinates=coordinates,
        )

    def read_series_csv(
        self,
        name: str,
        *,
        url_token: str,
        attribute: str,
        component_names: Sequence[str],
        version_id: VersionId,
        staging_id: str | None = None,
        coordinates: Mapping[str, str] | None = None,
    ) -> WideSeriesCsv:
        """One attribute's series across ``component_names`` as a wide CSV, a column for
        each name in the order given, empty where the name holds no series, read at
        ``coordinates`` as ``read_series`` reads. Raises what ``read_series`` raises."""
        read = self.read_series(
            name,
            version_id=version_id,
            url_tokens=(url_token,),
            attributes=(attribute,),
            component_names=component_names,
            staging_id=staging_id,
            coordinates=coordinates,
        )
        return _build_wide_series_csv(
            read, url_token, attribute, component_names, keeps_empty_columns=True
        )

    def read_output_series(
        self,
        name: str,
        *,
        version_id: VersionId | None = None,
        url_tokens: Collection[str] = (),
        attributes: Collection[str] = (),
        component_names: Collection[str] = (),
        offset: int = 0,
        limit: int | None = None,
        staging_id: str | None = None,
        coordinates: Mapping[str, str] | None = None,
    ) -> NetworkSeriesRead:
        """``read_series`` for the output series a solve wrote, at ``version_id`` or the
        current version. A non-finite value is read as it is stored. Raises what
        ``read_series`` raises, and NetworkNotSolvedError when that version holds no
        successful solve's results.

        A network that holds a dimension holds each result once for each label and never
        on its own. Raises LabelRequiredError for one of ``attributes`` that a component
        type this read answers declares as a result, while neither ``coordinates`` nor a
        bracket of that name gives a label of each dimension. Any other name is read as it
        is stored, and answers no series where none is stored under it."""
        key = NetworkKey(project=self.name, name=name)
        record = self._warehouse.networks.get_record(key, version_id=version_id)
        self._validate_solved(record)
        return self._read_series_through_staging(
            key,
            record,
            record.version.version_id,
            url_tokens=url_tokens,
            attributes=attributes,
            component_names=component_names,
            window=_build_timestep_window(record, offset, limit),
            staging_id=staging_id,
            are_outputs=True,
            coordinates=coordinates,
        )

    def read_output_series_csv(
        self,
        name: str,
        *,
        url_token: str,
        attribute: str,
        component_names: Sequence[str],
        version_id: VersionId,
        staging_id: str | None = None,
        coordinates: Mapping[str, str] | None = None,
    ) -> WideSeriesCsv:
        """``read_series_csv`` of the output series, with no column for a name that holds
        none. Raises what ``read_output_series`` raises."""
        read = self.read_output_series(
            name,
            version_id=version_id,
            url_tokens=(url_token,),
            attributes=(attribute,),
            component_names=component_names,
            staging_id=staging_id,
            coordinates=coordinates,
        )
        return _build_wide_series_csv(
            read, url_token, attribute, component_names, keeps_empty_columns=False
        )

    def read_output_series_item(
        self,
        name: str,
        item: SeriesItem,
        *,
        version_id: VersionId | None = None,
        offset: int = 0,
        limit: int | None = None,
        staging_id: str | None = None,
        coordinates: Mapping[str, str] | None = None,
    ) -> NetworkSeriesRead:
        """One output series, read as ``read_output_series`` reads it. Raises what that
        raises, and ComponentNotFoundError or SeriesNotFoundError when the version holds no
        such series. Neither check loads the network's series."""
        key = NetworkKey(project=self.name, name=name)
        record = self._warehouse.networks.get_record(key, version_id=version_id)
        self._validate_solved(record)
        try:
            read = self._read_series_through_staging(
                key,
                record,
                record.version.version_id,
                url_tokens=(item.url_token,),
                attributes=(item.attribute,),
                component_names=(item.component_name,),
                window=_build_timestep_window(record, offset, limit),
                staging_id=staging_id,
                are_outputs=True,
                coordinates=coordinates,
            )
        except LabelRequiredError:
            # A network with no dimension reports a component it does not hold before a
            # series it does not hold, and this refusal stands where that series would.
            self._validate_component_in_document(name, item, record)
            raise
        return self._validate_the_output_item_was_staged(read, name, item, coordinates)

    def _validate_the_output_item_was_staged(
        self,
        read: NetworkSeriesRead,
        name: str,
        item: SeriesItem,
        coordinates: Mapping[str, str] | None,
    ) -> NetworkSeriesRead:
        try:
            if not read.has_series:
                self._validate_the_output_item_is_held(name, item, read.version_id, coordinates)
        except BaseException:
            read.discard()
            raise
        return read

    def _validate_the_output_item_is_held(
        self,
        name: str,
        item: SeriesItem,
        version_id: VersionId,
        coordinates: Mapping[str, str] | None,
    ) -> None:
        index = self.get_output_series_index(
            name,
            version_id=version_id,
            url_tokens=(item.url_token,),
            attributes=(item.attribute,),
            component_names=(item.component_name,),
            coordinates=coordinates,
        )
        if not index.series:
            self._validate_component_in_document(name, item, index.record)
            raise SeriesNotFoundError(
                f"network {name!r} holds no {item.attribute} output for {item.url_token} "
                f"{item.component_name!r}"
            )

    def get_output_series_index(
        self,
        name: str,
        *,
        version_id: VersionId | None = None,
        url_tokens: Collection[str] = (),
        attributes: Collection[str] = (),
        component_names: Collection[str] = (),
        coordinates: Mapping[str, str] | None = None,
    ) -> SeriesIndex:
        """``get_series_index`` for the output series a solve wrote. Raises what that
        raises, NetworkNotSolvedError when the version holds no successful solve's
        results, and LabelRequiredError as ``read_output_series`` does."""
        index = self._warehouse.networks.get_output_series_index(
            NetworkKey(project=self.name, name=name), version_id=version_id
        )
        self._validate_solved(index.record)
        return self._build_index_to_answer(
            index, url_tokens, attributes, component_names, coordinates, are_outputs=True
        )

    def read_single_value_outputs(
        self, index: SeriesIndex, *, coordinates: Mapping[str, str] | None = None
    ) -> dict[str, dict[str, dict[str, float]]]:
        """Each output series of one value, as its value, keyed url token, attribute,
        component name, with any that is not a finite number left out.

        ``index`` is the version's output series index, as ``get_output_series_index``
        answers it, narrowed however the caller narrowed it: the series it lists that hold
        one value are the series this reads. ``coordinates`` is what that index was read
        with, because an index read by label names a member by its attribute alone.
        """
        return self._read_single_value_outputs(
            index, NetworkSeriesRead.read_finite_single_values, coordinates
        )

    def read_single_value_outputs_as_stored(
        self, index: SeriesIndex, *, coordinates: Mapping[str, str] | None = None
    ) -> dict[str, dict[str, dict[str, ExtendedFloat]]]:
        """``read_single_value_outputs``, with a value that is not a finite number kept, as
        its ``ExtendedFloat`` spelling."""
        return self._read_single_value_outputs(
            index, NetworkSeriesRead.read_single_values, coordinates
        )

    def _read_single_value_outputs[Value](
        self,
        index: SeriesIndex,
        read_values: Callable[[NetworkSeriesRead], Mapping[str, Mapping[str, Mapping[str, Value]]]],
        coordinates: Mapping[str, str] | None,
    ) -> dict[str, dict[str, dict[str, Value]]]:
        spellings = ComponentTypeSpellings.build_for_framework(index.record.framework_name)
        wanted = _build_single_value_keys(index, spellings)
        if not wanted:
            return {}
        read = self._read_series_through_staging(
            index.record.key,
            index.record,
            index.record.version.version_id,
            url_tokens=sorted({token for token, _, _ in wanted}),
            attributes=sorted({attribute for _, attribute, _ in wanted}),
            component_names=sorted({component for _, _, component in wanted}),
            # A public read clips its window to the axis, where a scalar output holds its
            # one value whatever the axis holds.
            window=WHOLE_AXIS,
            staging_id=None,
            are_outputs=True,
            coordinates=coordinates,
        )
        return _build_wanted_single_values(read_values(read), wanted)

    def _validate_solved(self, record: NetworkRecord) -> None:
        status = record.version.status
        if status is not NetworkStatus.SUCCEEDED:
            raise NetworkNotSolvedError(self.name, record.key.name, status.value)

    def _validate_component_in_document(
        self, name: str, item: SeriesItem, record: NetworkRecord
    ) -> None:
        declared = ComponentTypeSpellings.build_for_framework(
            record.framework_name
        ).get_component_type_by_url_token(item.url_token)
        page = self.get_network_no_series(
            name,
            version_id=record.version.version_id,
            components=ComponentSelection(declared.name, name_prefix=item.component_name),
        )
        if not any(body["name"] == item.component_name for body in page.bodies):
            raise ComponentNotFoundError(
                f"network {name!r} holds no {declared.name} {item.component_name!r}"
            )

    def read_series_item(
        self,
        name: str,
        item: SeriesItem,
        *,
        version_id: VersionId | None = None,
        offset: int = 0,
        limit: int | None = None,
        staging_id: str | None = None,
        coordinates: Mapping[str, str] | None = None,
    ) -> NetworkSeriesRead:
        """One series, read as ``read_series`` reads it. Raises what that raises, and
        ComponentNotFoundError or SeriesNotFoundError when the version holds no such
        series, as it holds none where the attribute holds a constant at ``coordinates``."""
        key = NetworkKey(project=self.name, name=name)
        record = self._warehouse.networks.get_record(key, version_id=version_id)
        read = self._read_series_through_staging(
            key,
            record,
            record.version.version_id,
            url_tokens=(item.url_token,),
            attributes=(item.attribute,),
            component_names=(item.component_name,),
            window=_build_timestep_window(record, offset, limit),
            staging_id=staging_id,
            coordinates=coordinates,
        )
        return self._validate_the_item_was_staged(read, name, item, coordinates)

    def _validate_the_item_was_staged(
        self,
        read: NetworkSeriesRead,
        name: str,
        item: SeriesItem,
        coordinates: Mapping[str, str] | None,
    ) -> NetworkSeriesRead:
        try:
            if not read.has_series:
                self._get_item_index(name, item, read.version_id, coordinates)
        except BaseException:
            read.discard()
            raise
        return read

    def _read_series_through_staging(
        self,
        key: NetworkKey,
        record: NetworkRecord,
        version_id: VersionId | None,
        *,
        url_tokens: Collection[str],
        attributes: Collection[str],
        component_names: Collection[str],
        window: TimestepWindow,
        staging_id: str | None,
        are_outputs: bool = False,
        coordinates: Mapping[str, str] | None = None,
    ) -> NetworkSeriesRead:
        coordinates = coordinates or {}
        spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
        validate_series_labels(
            attributes,
            coordinates,
            record.dimensions,
            list_result_types(spellings, url_tokens) if are_outputs else (),
        )
        staging = self._build_staging(record.framework_name, staging_id)
        networks = self._warehouse.networks
        write = networks.write_output_series if are_outputs else networks.write_input_series
        stored: dict[SeriesIdentity, str] | None = None
        try:
            selection = build_selection(
                staging.spellings,
                url_tokens,
                list_names_to_read(attributes, coordinates),
                component_names,
                window=window,
            )
            index = write(key, staging.staged_parquet, version_id=version_id, selection=selection)
            if coordinates:
                index, stored = self._build_label_index(index, coordinates, are_outputs)
        except BaseException:
            staging.discard()
            raise
        return NetworkSeriesRead(index, staging, window, stored)

    def _build_index_to_answer(
        self,
        index: SeriesIndex,
        url_tokens: Collection[str],
        attributes: Collection[str],
        component_names: Collection[str],
        coordinates: Mapping[str, str] | None,
        *,
        are_outputs: bool,
    ) -> SeriesIndex:
        coordinates = coordinates or {}
        spellings = ComponentTypeSpellings.find_for_framework(index.record.framework_name)
        validate_series_labels(
            attributes,
            coordinates,
            index.record.dimensions,
            list_result_types(spellings, url_tokens) if are_outputs else (),
        )
        narrowed = _build_narrowed_index(
            index, url_tokens, list_names_to_read(attributes, coordinates), component_names
        )
        if not coordinates:
            return narrowed
        return self._build_label_index(narrowed, coordinates, are_outputs)[0]

    def _build_label_index(
        self, index: SeriesIndex, coordinates: Mapping[str, str], are_outputs: bool
    ) -> tuple[SeriesIndex, dict[SeriesIdentity, str]]:
        constants = () if are_outputs else self._read_constants_beside(index, coordinates)
        return build_label_index(index, coordinates, constants)

    def _read_constants_beside(
        self, index: SeriesIndex, coordinates: Mapping[str, str]
    ) -> list[SeriesIdentity]:
        """Each constant a member can hold at ``coordinates`` in place of a series of
        ``index`` that is no member. A solve writes no constant where it writes a series,
        so a read of outputs needs none."""
        dimensions = [dimension.name for dimension in index.record.dimensions]
        plain = {
            held.identity
            for held in index.series
            if find_member_family(held.identity.attribute, dimensions) is None
        }
        if not plain:
            return []
        names = frozenset(
            list_names_to_read({identity.attribute for identity in plain}, coordinates)
        )
        selected = ColumnSelection(
            tuple(
                TypeColumns(component_type, names)
                for component_type in sorted({identity.component_type for identity in plain})
            )
        )
        document = self._warehouse.networks.get_document(
            index.record.key, version_id=index.record.version.version_id, components=selected
        )
        return list_constants(document)

    def delete_series_item(
        self,
        name: str,
        item: SeriesItem,
        *,
        title: str,
        description: str = "",
        staging_id: str | None = None,
        expected_version_id: VersionId | None = None,
    ) -> VersionInfo:
        """Leaves the attribute unset, never back at a static value. Raises
        ComponentNotFoundError or SeriesNotFoundError when the current version holds no
        such series, and otherwise what ``write_series`` raises."""
        self._get_item_index(name, item, None)
        removal: SeriesPatch = {item.url_token: {item.attribute: {item.component_name: None}}}
        return self.write_series(
            name,
            removal,
            title=title,
            description=description,
            staging_id=staging_id,
            expected_version_id=expected_version_id,
        ).version

    def _get_item_index(
        self,
        name: str,
        item: SeriesItem,
        version_id: VersionId | None,
        coordinates: Mapping[str, str] | None = None,
    ) -> SeriesIndex:
        """Read off the document, so a held series costs no number; only an absent one
        loads the network, to say whether its component is absent too."""
        index = self.get_series_index(
            name,
            version_id=version_id,
            url_tokens=(item.url_token,),
            attributes=(item.attribute,),
            component_names=(item.component_name,),
            coordinates=coordinates,
        )
        if index.series:
            return index
        self._validate_component_held(name, item, index.record.version.version_id)
        raise SeriesNotFoundError(
            f"network {name!r} holds no {item.attribute} series for {item.url_token} "
            f"{item.component_name!r}"
        )

    def _validate_component_held(
        self, name: str, item: SeriesItem, version_id: VersionId | None = None
    ) -> None:
        network = self.get_network(name, version_id=version_id)
        declared = ComponentTypeSpellings.build_for_framework(
            network.framework_name
        ).get_component_type_by_url_token(item.url_token)
        if not any(
            component.name == item.component_name
            for component in network.list_components(declared.name)
        ):
            raise ComponentNotFoundError(
                f"network {name!r} holds no {declared.name} {item.component_name!r}"
            )

    def get_series_index(
        self,
        name: str,
        *,
        version_id: VersionId | None = None,
        url_tokens: Collection[str] = (),
        attributes: Collection[str] = (),
        component_names: Collection[str] = (),
        coordinates: Mapping[str, str] | None = None,
    ) -> SeriesIndex:
        """Read from the stored document without touching a number. It narrows as
        ``read_series`` does, reads at ``coordinates`` as it does, and raises what it
        raises, but keeps a series whose component type the framework no longer declares,
        which ``read_series`` leaves out."""
        index = self._warehouse.networks.get_series_index(
            NetworkKey(project=self.name, name=name), version_id=version_id
        )
        return self._build_index_to_answer(
            index, url_tokens, attributes, component_names, coordinates, are_outputs=False
        )

    def update_timesteps(
        self,
        name: str,
        timesteps: Sequence[str],
        *,
        title: str,
        description: str = "",
        expected_version_id: VersionId | None = None,
        snapshot_weightings: Mapping[str, Sequence[float]] | None = None,
    ) -> VersionInfo:
        """Replace the time axis of one of this project's networks, as the
        ``Network.timesteps`` setter does, dropping the results. Labels that name the
        timesteps already held, by ``find_unmatched_timestep``, write nothing and answer the
        current version.

        A new axis weighs each snapshot 1, unless ``snapshot_weightings`` names other
        values, which are set as the ``Network.snapshot_weightings`` setter sets them.
        With the axis already held, ``snapshot_weightings`` is written as
        ``update_snapshot_weightings`` writes it.

        Whether a series is in the way is read off the document, so a refusal loads no
        number. A stale ``expected_version_id`` raises VersionConflictError before that
        check, so a client re-reads before it is told about series it may not see.
        Raises TimestepsHaveSeriesError while the network holds an input series,
        InvalidSnapshotWeightingsError, or InvalidConstraintsError for a constraint the new
        axis breaks, before anything is written, and otherwise what ``save_network`` raises.
        """
        index = self.get_series_index(name)
        current = index.record.version.version_id
        held = index.record.timesteps
        if len(timesteps) == len(held) and find_unmatched_timestep(timesteps, held) is None:
            if snapshot_weightings is None:
                return index.record.version
            return self.update_snapshot_weightings(
                name,
                snapshot_weightings,
                title=title,
                description=description,
                expected_version_id=expected_version_id,
            )
        if expected_version_id is not None and expected_version_id != current:
            raise VersionConflictError(index.record.key, expected_version_id, current)
        if index.series:
            raise TimestepsHaveSeriesError(tuple(held.identity for held in index.series))
        # Not pinned to ``current``: a warehouse that keeps one version answers a pinned
        # read of a replaced version as a version it never held, not as a conflict.
        network = self.get_network(name)
        read = network.version_info
        if read is not None and read.version_id != current:
            raise VersionConflictError(index.record.key, current, read.version_id)
        network.timesteps = timesteps
        if snapshot_weightings is not None:
            network.snapshot_weightings = snapshot_weightings
        validate_constraints(network.model)
        # Guarded on the version the series check read, so a series written since
        # refuses the save rather than being dropped by it.
        return self.save_network(
            network, title=title, description=description, expected_version_id=current
        )

    def update_constraints(
        self,
        name: str,
        constraints: Sequence[CustomConstraint],
        *,
        title: str,
        description: str = "",
        expected_version_id: VersionId | None = None,
    ) -> VersionInfo:
        """Replace the custom constraints of one of this project's networks, as the
        ``Network.constraints`` setter does, dropping the results. The list already held
        writes nothing and answers the current version.

        No series is read or written again: the check reads the stored document, and the
        new version carries the series. A stale ``expected_version_id`` raises
        VersionConflictError before the constraints are checked. Raises ValueError for a
        name held twice, and InvalidConstraintsError or ConstraintsNotSupportedError, before
        anything is written. The write is guarded on the version checked, so a change
        landing in between raises VersionConflictError.
        """
        key = NetworkKey(project=self.name, name=name)
        stored = self._warehouse.networks.get_document(key)
        current = stored.record.version.version_id
        if tuple(constraints) == stored.record.constraints:
            return stored.record.version
        if expected_version_id is not None and expected_version_id != current:
            raise VersionConflictError(stored.record.key, expected_version_id, current)
        model = _build_model_for_check(stored).model_copy(update={"constraints": constraints})
        validate_constraints(model)
        return self._warehouse.networks.update(
            key,
            ConstraintsChange(model.constraints),
            title,
            description=description,
            expected_version_id=current,
        )

    def update_derived_values(
        self,
        name: str,
        derived_values: Sequence[DerivedValue],
        *,
        title: str,
        description: str = "",
        expected_version_id: VersionId | None = None,
    ) -> VersionInfo:
        """Replace the derived values of one of this project's networks, keeping its
        results: the new version reports the same outputs, run values and status, so
        ``get_results`` answers it. The list already held writes nothing and answers the
        current version.

        A stale ``expected_version_id`` raises VersionConflictError before the derived
        values are checked. Raises ValueError for a name held twice, and
        InvalidDerivedValuesError, before anything is written. The write is guarded on the
        version checked, as ``update_constraints``'s is.
        """
        key = NetworkKey(project=self.name, name=name)
        stored = self._warehouse.networks.get_document(key)
        current = stored.record.version.version_id
        if tuple(derived_values) == stored.record.derived_values:
            return stored.record.version
        if expected_version_id is not None and expected_version_id != current:
            raise VersionConflictError(stored.record.key, expected_version_id, current)
        model = _build_model_for_check(stored).model_copy(update={"derived_values": derived_values})
        validate_derived_values(model)
        return self._warehouse.networks.update(
            key,
            DerivedValuesChange(model.derived_values),
            title,
            description=description,
            expected_version_id=current,
        )

    def update_snapshot_weightings(
        self,
        name: str,
        weightings: Mapping[str, Sequence[float]],
        *,
        title: str,
        description: str = "",
        expected_version_id: VersionId | None = None,
    ) -> VersionInfo:
        """Replace the snapshot weightings of one of this project's networks, as the
        ``Network.snapshot_weightings`` setter does, dropping the results. The weightings
        already held write nothing and answer the current version, even to a stale
        ``expected_version_id``.

        No series is read or written again, as for ``update_constraints``. A stale
        ``expected_version_id`` raises VersionConflictError before the weightings are
        checked. Raises InvalidSnapshotWeightingsError before anything is written. The
        write is guarded on the version checked, as ``update_constraints``'s is.
        """
        key = NetworkKey(project=self.name, name=name)
        stored = self._warehouse.networks.get_document(key)
        current = stored.record.version.version_id
        checked = _build_model_for_check(stored)
        if checked.holds_snapshot_weightings(weightings):
            return stored.record.version
        if expected_version_id is not None and expected_version_id != current:
            raise VersionConflictError(stored.record.key, expected_version_id, current)
        checked.set_snapshot_weightings(weightings)
        return self._warehouse.networks.update(
            key,
            SnapshotWeightingsChange(checked.snapshot_weightings),
            title,
            description=description,
            expected_version_id=current,
        )

    def update_dimensions(
        self,
        name: str,
        dimensions: Iterable[NetworkDimension],
        *,
        title: str,
        description: str = "",
        expected_version_id: VersionId | None = None,
    ) -> VersionInfo:
        """Replace the dimensions of one of this project's networks, as the
        ``Network.dimensions`` setter does, dropping the results. The dimensions already
        held write nothing and answer the current version, even to a stale
        ``expected_version_id``.

        A stale ``expected_version_id`` raises VersionConflictError before the dimensions
        are checked. Raises InvalidDimensionsError before anything is written, and
        InvalidNetworkValuesError while a component holds a member of a label the new
        dimensions leave out.
        """
        network = self.get_network(name)
        current = network.version_info
        assert current is not None
        held = tuple(dimensions)
        if held == network.dimensions:
            return current
        if expected_version_id is not None and expected_version_id != current.version_id:
            raise VersionConflictError(
                NetworkKey(project=self.name, name=name), expected_version_id, current.version_id
            )
        network.dimensions = held
        network.validate()
        return self.save_network(
            network, title=title, description=description, expected_version_id=current.version_id
        )

    def update_dimensions_from_edit(
        self,
        name: str,
        edit: DimensionsEdit,
        *,
        title: str,
        description: str = "",
        expected_version_id: VersionId | None = None,
    ) -> VersionInfo:
        """Replace the dimensions of one of this project's networks with those ``edit``
        asks for, as ``update_dimensions`` does, and remove each member of a label the
        edit names as removed, in the same version. A label sent with no key takes one
        made from its name. The dimensions already held write nothing and answer the
        current version, even to a stale ``expected_version_id``.

        A stale ``expected_version_id`` raises VersionConflictError before the edit is
        checked. Raises TooManyLabelsError, before any key is made, for a dimension the
        edit grows past the label limit. Raises InvalidLabelRemovalError for a label the
        network holds that the edit leaves out without naming it, and for one it names and
        also sends; then what ``update_dimensions`` raises. Nothing is written when it raises.
        """
        network = self.get_network(name)
        current = network.version_info
        assert current is not None
        refused = list_removal_problems(network.dimensions, edit)
        # A label with no key is new, so only an edit that gives every key can leave the
        # dimensions as they are, and building that one makes no key.
        if (
            not refused
            and edit.has_every_key
            and build_dimensions(network.dimensions, edit) == network.dimensions
        ):
            return current
        if expected_version_id is not None and expected_version_id != current.version_id:
            raise VersionConflictError(
                NetworkKey(project=self.name, name=name), expected_version_id, current.version_id
            )
        over_limit = self._projects.dimension_limits.list_label_count_problems(
            list_grown_label_counts(network.dimensions, edit)
        )
        if over_limit:
            raise TooManyLabelsError(over_limit)
        dimensions = build_dimensions(network.dimensions, edit)
        if refused:
            raise InvalidLabelRemovalError(refused)
        for component, member, _ in list_members(network.model, edit.removed_labels):
            component.remove_parameter(member)
        network.dimensions = dimensions
        network.validate()
        return self.save_network(
            network, title=title, description=description, expected_version_id=current.version_id
        )

    def build_dimensions_check(self, name: str, edit: DimensionsEdit) -> DimensionsCheck:
        """Check ``edit`` against the current version of one of this project's networks, and
        write nothing: what ``update_dimensions_from_edit`` would refuse about the
        dimensions, and how many members it would remove with each label. No series is
        read, and no other value of the network is checked. For a dimension the edit
        grows past the label limit it makes no key, and reports the limit and the
        removals alone."""
        stored = self._warehouse.networks.get_document(NetworkKey(project=self.name, name=name))
        model = _build_model_for_check(stored)
        held = model.dimensions
        # Counted before the check below sets the edit's dimensions on the model.
        removed = list_removed_labels(model, edit)
        limits = self._projects.dimension_limits
        problems = limits.list_label_count_problems(list_grown_label_counts(held, edit))
        if not problems:
            dimensions = build_dimensions(held, edit)
            if dimensions != held:
                for check in (model.set_dimensions, limits.validate_label_counts):
                    try:
                        check(dimensions)
                    except InvalidDimensionsError as refused:
                        problems.extend(refused.problems)
        return DimensionsCheck(
            version_id=stored.record.version.version_id,
            problems=tuple(problems),
            removal_problems=tuple(list_removal_problems(held, edit)),
            removed_labels=tuple(removed),
        )

    def check_constraints(
        self, name: str, constraints: Sequence[CustomConstraint]
    ) -> ConstraintCheck:
        """Check ``constraints`` against the current version of one of this project's
        networks, as a save would, warnings included, and write nothing. No series is read.
        Raises ConstraintsNotSupportedError for a framework that takes none."""
        stored = self._warehouse.networks.get_document(NetworkKey(project=self.name, name=name))
        return build_constraint_check(_build_model_for_check(stored), constraints)

    def list_checked_derived_values(
        self, name: str, derived_values: Sequence[DerivedValue]
    ) -> list[tuple[list[ConstraintProblem], str | None]]:
        """For each of ``derived_values``, in the order given: its problems against the
        current version of one of this project's networks, as a save would find them,
        warnings included, and the unit a values query of its expression answers; None
        where it holds an error or none can be worked out. Nothing is written and no series
        is read."""
        stored = self._warehouse.networks.get_document(NetworkKey(project=self.name, name=name))
        problems = list_derived_value_problems(_build_model_for_check(stored), derived_values)
        values = self._build_version_values(stored)
        framework = stored.record.framework_name
        checked: list[tuple[list[ConstraintProblem], str | None]] = []
        for index, held in enumerate(derived_values):
            own = [problem for problem in problems if problem.index == index]
            has_error = any(problem.severity is ProblemSeverity.ERROR for problem in own)
            unit = (
                None
                if values is None or has_error
                else find_formula_unit(held.expression, values, framework)
            )
            checked.append((own, unit))
        return checked

    def slice_timesteps(
        self,
        name: str,
        keep: Sequence[str],
        *,
        title: str,
        description: str = "",
        expected_version_id: VersionId | None = None,
    ) -> TimestepsSliceSummary:
        """Keep only the timesteps labelled ``keep`` of one of this project's networks, in
        axis order, cutting every series to them in one new version that holds no results.
        Keeping every label writes nothing and answers the current version, with the
        warning it holds.

        No stored number becomes a Python object. A stale ``expected_version_id`` raises
        VersionConflictError before the labels are checked, so a client re-reads before it
        is told about an axis it may not see. The write is guarded on the version whose
        axis the labels were checked against, so a change landing in between raises
        VersionConflictError rather than cutting the wrong positions.

        Raises TimestepsSliceRefusedError, before anything is written, for a label not on
        the axis, a repeated or out-of-order label, or an empty ``keep``, and
        InvalidConstraintsError for a constraint the sliced axis breaks. A constraint's
        warnings on the sliced axis, such as a calendar period it cuts, are answered as
        ``constraint_warnings``. Warns
        PartYearInvestmentWarning when ``NetworkModel.find_part_year_investment`` finds one
        in the sliced network, UnscaledInvestmentWarning when
        ``NetworkModel.find_unscaled_investment`` finds one there, and TimestepGapsWarning
        when ``keep`` leaves a gap. Each is worked out from the parent before the write,
        reading no series, and answered in the summary.
        """
        record = self.get_network_record(name)
        current = record.version.version_id
        if keep and tuple(keep) == record.timesteps:
            held, _, held_warnings = self._build_slice_warnings(
                record, range(len(record.timesteps)), refuses_errors=False
            )
            if held is not None:
                warnings.warn(held.message, PartYearInvestmentWarning, stacklevel=2)
            return TimestepsSliceSummary(
                record.version, part_year_investment=held, constraint_warnings=held_warnings
            )
        if expected_version_id is not None and expected_version_id != current:
            raise VersionConflictError(record.key, expected_version_id, current)
        kept = build_kept_indices(record.timesteps, keep)
        found, unscaled, constraint_warnings = self._build_slice_warnings(
            record, kept, refuses_errors=True
        )
        gaps = find_gaps(kept)
        # Before the write, so a warning filter that raises one writes nothing rather than
        # failing after the version is saved.
        if found is not None:
            warnings.warn(found.message, PartYearInvestmentWarning, stacklevel=2)
        if unscaled is not None:
            warnings.warn(unscaled.message, UnscaledInvestmentWarning, stacklevel=2)
        if gaps is not None:
            warnings.warn(gaps.message, TimestepGapsWarning, stacklevel=2)
        sliced = self._warehouse.networks.update(
            NetworkKey(project=self.name, name=name),
            TimestepsChange(kept),
            title,
            description=description,
            expected_version_id=current,
        )
        return TimestepsSliceSummary(
            sliced,
            part_year_investment=found,
            unscaled_investment=unscaled,
            gaps=gaps,
            constraint_warnings=constraint_warnings,
        )

    def _build_slice_warnings(
        self, record: NetworkRecord, kept: Sequence[int], *, refuses_errors: bool
    ) -> tuple[PartYearInvestment | None, UnscaledInvestment | None, tuple[ConstraintProblem, ...]]:
        """What the sliced network holds that a solve may not expect, from one read of the
        stored document, and none where nothing needs it. Raises InvalidConstraintsError
        where ``refuses_errors`` and the sliced network breaks a constraint."""
        framework = get_framework_or_fallback(record.framework_name)
        reads_investment = (
            framework.money_weighting_name is not None
            and framework.part_year_cost_attribute is not None
        )
        reads_unscaled = framework.unscaled_cost_attribute is not None
        if not reads_investment and not reads_unscaled and not record.constraints:
            return None, None, ()
        parent, sliced = self._build_sliced_models(record, kept)
        problems = list_constraint_problems(sliced, sliced.constraints)
        errors = [found for found in problems if found.severity is ProblemSeverity.ERROR]
        if errors and refuses_errors:
            raise InvalidConstraintsError(errors)
        return (
            sliced.find_part_year_investment() if reads_investment else None,
            sliced.find_unscaled_investment(parent.calculate_money_hours())
            if reads_unscaled
            else None,
            tuple(found for found in problems if found.severity is ProblemSeverity.WARNING),
        )

    def _build_sliced_models(
        self, record: NetworkRecord, kept: Sequence[int]
    ) -> tuple[NetworkModel, NetworkModel]:
        """The stored network, then that network cut to ``kept``."""
        stored = self._warehouse.networks.get_document(
            record.key, version_id=record.version.version_id
        )
        parent = _build_model_for_check(stored)
        sliced: NetworkModel = parent.model_copy(
            update={
                "timesteps": [record.timesteps[index] for index in kept],
                "snapshot_weightings": build_kept_snapshot_weightings(
                    parent.snapshot_weightings, kept
                ),
            }
        )
        return parent, sliced

    def _build_staging(self, framework_name: str, staging_id: str | None) -> SeriesChangeStaging:
        return self._projects.staging_space.build_staging(
            staging_id or str(uuid4()), ComponentTypeSpellings.build_for_framework(framework_name)
        )

    def save_network_version(self, network: Network, *, title: str) -> VersionInfo:
        """Save as a further version of whatever is already filed under this name."""
        return self._write_the_saved_version(
            network, title=title, parent_version_id=self._find_filed_version(network)
        )

    def _find_filed_version(self, network: Network) -> VersionId | None:
        if network.version is not None:
            return network.version
        key = NetworkKey(project=self.name, name=network.name)
        if not self._warehouse.networks.exists(key):
            return None
        return self._warehouse.networks.get_record(key).version.version_id

    def save_network(
        self,
        network: Network,
        *,
        title: str,
        description: str = "",
        expected_version_id: VersionId | None = None,
    ) -> VersionInfo:
        """Given ``expected_version_id``, a save of a stored network lands only while that
        version is still its current one, and raises VersionConflictError otherwise. A
        network never saved is created, as without it. Raises
        InvalidSnapshotWeightingsError, writing nothing, for a weighting whose count is not
        the snapshot count."""
        return self._write_the_saved_version(
            network,
            title=title,
            description=description,
            parent_version_id=network.version,
            expected_version_id=expected_version_id,
        )

    def save_step_version(
        self,
        network: Network,
        name: str,
        *,
        parent_version_id: VersionId,
        title: str,
        authored_by: AuthoringStep,
    ) -> VersionInfo:
        """The rule of a run's save: the version becomes current only while
        ``parent_version_id`` is still current, and it never raises VersionConflictError. A
        replay of ``authored_by`` answers the version it saved."""
        network.validate()
        try:
            self._validate_changed_label_counts(network, name, parent_version_id)
        except InvalidDimensionsError:
            if not self._holds_version_authored_by(name, authored_by):
                raise
        return self._warehouse.networks.update(
            NetworkKey(project=self.name, name=name),
            StepSave(network.model, authored_by),
            title,
            parent_version_id=parent_version_id,
        )

    def save_network_as(
        self, network: Network, name: str, *, title: str, authored_by: AuthoringStep
    ) -> VersionInfo:
        """Leaves ``network`` as it was. A replay of ``authored_by`` answers the version it
        saved; any other holder of ``name`` raises NetworkAlreadyExistsError."""
        network.validate()
        try:
            self._projects.dimension_limits.validate_label_counts(network.dimensions)
        except InvalidDimensionsError:
            # A name already held takes no write: the add below answers a replay with the
            # version it saved, and raises for any other holder.
            if not self._warehouse.networks.exists(NetworkKey(project=self.name, name=name)):
                raise
        copied = network.model.model_copy()
        copied.project_name = self.name
        copied.name = name
        try:
            return self._warehouse.networks.add(copied, title, authoring_step=authored_by)
        except NetworkAlreadyExistsError:
            first = self.list_versions(name)[0]
            if first.authoring_step != authored_by:
                raise
            return first

    def import_network(
        self,
        name: str,
        path: Path,
        *,
        file_format: str,
        title: str,
        description: str = "",
        import_id: str,
        file_name: str | None = None,
    ) -> VersionInfo:
        """Saves the file as version 1 of a new network called ``name``, whatever name the
        file itself holds, naming ``import_id`` as the version's ``authoring_import_id``.
        Only a format that can import over HTTP reads it, whatever the file extension."""
        network = Network.load_uploaded_network_file(
            file_format, path, name=name, file_name=file_name
        )
        return self.add_imported_network(
            network, title=title, description=description, import_id=import_id
        )

    def add_imported_network(
        self, network: Network, *, title: str, description: str = "", import_id: str
    ) -> VersionInfo:
        """Saves a network read from a file as version 1, naming ``import_id`` as the
        version's ``authoring_import_id``."""
        network.project_name = self.name
        return self._warehouse.networks.add(
            network.model, title, description=description, authoring_import_id=import_id
        )

    def export_network(
        self, name: str, *, file_format: str, version_id: VersionId | None = None
    ) -> NetworkExport:
        """Submits a durable export of one version, the current one when ``version_id`` is
        None, through the shared runtime, and answers it at once. Refuses what
        ``NetworkExports.submit`` refuses."""
        exports = build_network_exports(get_export_executor())
        return exports.submit(self.name, name, file_format=file_format, version_id=version_id)

    def _write_the_saved_version(
        self,
        network: Network,
        *,
        title: str,
        description: str = "",
        parent_version_id: VersionId | None,
        expected_version_id: VersionId | None = None,
    ) -> VersionInfo:
        if isinstance(network, NetworkWithoutSeriesValues):
            # A whole save of it would write each stand-in over its stored series.
            raise SeriesValuesNotReadError(
                f"network {network.name!r} was read without its series' values, so only its "
                "own save can write it"
            )
        network.model.validate_snapshot_weightings()
        network.model.validate_dimensions()
        network.model.validate_members()
        self._validate_changed_label_counts(network, network.name, parent_version_id)
        if network.project_name not in ("", self.name):
            raise ProjectMismatchError(
                f"network belongs to project {network.project_name!r}, not {self.name!r}"
            )

        was_unassigned = network.project_name == ""
        if was_unassigned:
            network.project_name = self.name

        try:
            info = self._write(
                network,
                title=title,
                description=description,
                parent_version_id=parent_version_id,
                expected_version_id=expected_version_id,
            )
        except Exception:
            if was_unassigned:
                network.project_name = ""
            raise

        network._set_saved_version(info)
        network._set_projects(self._projects)
        return info

    def _validate_changed_label_counts(
        self, network: Network, name: str, parent_version_id: VersionId | None
    ) -> None:
        """The limit refuses a change of the dimensions only: a network stored above a
        limit lowered since must still save an edit that leaves its dimensions alone."""
        limits = self._projects.dimension_limits
        try:
            limits.validate_label_counts(network.dimensions)
        except InvalidDimensionsError:
            if not self._holds_dimensions(network, name, parent_version_id):
                raise

    def _holds_version_authored_by(self, name: str, authored_by: AuthoringStep) -> bool:
        if not self._warehouse.networks.exists(NetworkKey(project=self.name, name=name)):
            return False
        return any(version.authoring_step == authored_by for version in self.list_versions(name))

    def _holds_dimensions(self, network: Network, name: str, version_id: VersionId | None) -> bool:
        key = NetworkKey(project=self.name, name=name)
        if version_id is None or not self._warehouse.networks.exists(key):
            return False
        stored = self._warehouse.networks.get_document(key, version_id=version_id).document
        held = tuple(
            NetworkDimension.model_validate(each) for each in stored.get("dimensions") or ()
        )
        return held == network.dimensions

    def _write(
        self,
        network: Network,
        *,
        title: str,
        description: str,
        parent_version_id: VersionId | None,
        expected_version_id: VersionId | None,
    ) -> VersionInfo:
        if parent_version_id is None:
            return self._warehouse.networks.add(network.model, title, description=description)
        return self._warehouse.networks.update(
            network.model.network_key,
            network.model,
            title,
            description=description,
            parent_version_id=parent_version_id,
            expected_version_id=expected_version_id,
        )


def _build_model_for_check(stored: NetworkDocument) -> NetworkModel:
    """Each held series is a stand-in that holds no value, so a check sees which inputs a
    component sets without reading a series."""
    return NetworkWithoutSeriesValues.build_from_document(stored).model


def _build_narrowed_index(
    index: SeriesIndex,
    url_tokens: Collection[str],
    attributes: Collection[str],
    component_names: Collection[str],
) -> SeriesIndex:
    spellings = ComponentTypeSpellings.build_for_framework(index.record.framework_name)
    selection = build_selection(spellings, url_tokens, attributes, component_names)
    if selection is None:
        return index
    return replace(
        index,
        series=tuple(held for held in index.series if selection.is_selected(held.identity)),
    )


_SeriesKey = tuple[str, str, str]
"""The url token, the attribute and the component name of one series."""


def _build_single_value_keys(
    index: SeriesIndex, spellings: ComponentTypeSpellings
) -> set[_SeriesKey]:
    """Each series of ``index`` that holds one value, by the key a read answers it under. A
    series whose component type the framework no longer declares has no url token to be
    keyed by, so it is left out, as a series read leaves it out.

    A key two stored spellings of one type both hold is left out unless both hold one
    value: the read answers the declared spelling alone, and the window would take its
    first value as though the series held nothing else.

    A blank component type names no type, and the lookup refuses one, so it is left out
    here as ``_build_staged_rows`` leaves it out of a series read.
    """
    held_lengths: dict[_SeriesKey, set[int]] = {}
    for held in index.series:
        if not held.identity.component_type.strip():
            continue
        declared = spellings.find_declared_type(held.identity.component_type)
        if declared is None:
            continue
        keyed = (declared.url_token, held.identity.attribute, held.identity.component_name)
        held_lengths.setdefault(keyed, set()).add(held.length)
    return {keyed for keyed, lengths in held_lengths.items() if lengths == {1}}


def _build_wanted_single_values[Value](
    answered: Mapping[str, Mapping[str, Mapping[str, Value]]], wanted: set[_SeriesKey]
) -> dict[str, dict[str, dict[str, Value]]]:
    """One staging write names every url token, attribute and component name at once, so
    the window's first value of a longer series reaches ``answered`` too; ``wanted`` is the
    set of series the index named as holding one value."""
    kept: dict[str, dict[str, dict[str, Value]]] = {}
    for token, by_attribute in answered.items():
        for attribute, by_component in by_attribute.items():
            found = {
                component: value
                for component, value in by_component.items()
                if (token, attribute, component) in wanted
            }
            if found:
                kept.setdefault(token, {})[attribute] = found
    return kept


def _build_timestep_window(record: NetworkRecord, offset: int, limit: int | None) -> TimestepWindow:
    """What ``timesteps[offset : offset + limit]`` resolves to, against the axis ``record``
    holds. Every public read takes a window of the axis, whether or not it narrows one, so
    a read that names no bounds answers the values of the axis and no more."""
    stop = None if limit is None else offset + limit
    start, resolved, _ = slice(offset, stop).indices(len(record.timesteps))
    return TimestepWindow(start, max(start, resolved))


def _build_wide_series_csv(
    read: NetworkSeriesRead,
    url_token: str,
    attribute: str,
    component_names: Sequence[str],
    *,
    keeps_empty_columns: bool,
) -> WideSeriesCsv:
    parameter = read.staging.spellings.get_component_type_by_url_token(
        url_token
    ).find_parameter_type(attribute)
    return WideSeriesCsv(
        read,
        tuple(component_names),
        None if parameter is None else parameter.unit,
        keeps_empty_columns=keeps_empty_columns,
    )


def _iterate_ancestry(
    versions: dict[VersionId, VersionInfo], version_id: VersionId | None
) -> Iterator[VersionId]:
    while version_id is not None and version_id in versions:
        yield version_id
        version_id = versions[version_id].parent_version_id


def _build_restore_title(restored: VersionInfo) -> str:
    restoring = f"Restore v{restored.version_number}"
    return f"{restoring}: {restored.title}" if restored.title else restoring


def run_in_project[T](projects: ProjectFactory, name: str, call: Callable[[Project], T]) -> T:
    """Creates the empty name first, since an opening of the warehouse deletes it while it
    holds no network, and once more when another process's opening deletes it before
    ``call`` writes there. ``call`` must write nothing when it raises ProjectNotFoundError."""
    _create_the_project_if_unassigned(projects, name)
    try:
        return call(projects.get(name))
    except ProjectNotFoundError:
        if name != "":
            raise
    _create_the_project_if_unassigned(projects, name)
    return call(projects.get(name))


def _create_the_project_if_unassigned(projects: ProjectFactory, name: str) -> None:
    if name == "" and not projects.has_project(name):
        with suppress(ProjectAlreadyExistsError):
            projects.create(name)


@dataclass(frozen=True)
class TimestepsSliceSummary:
    version: VersionInfo
    part_year_investment: PartYearInvestment | None
    unscaled_investment: UnscaledInvestment | None = None
    gaps: TimestepGaps | None = None
    constraint_warnings: tuple[ConstraintProblem, ...] = ()


@dataclass(frozen=True)
class ProjectFactory:
    """Builds Projects against one warehouse and one staging space, so no method has to
    resolve either."""

    warehouse: Warehouse
    staging_space: SeriesStagingSpace
    parsed_networks: ParsedNetworks = field(default_factory=ParsedNetworks)
    planned_reads: PlannedReads[PlannedRead] = field(default_factory=PlannedReads)
    read_limits: ReadLimits = field(default_factory=ReadLimits)
    dimension_limits: DimensionLimits = field(default_factory=DimensionLimits)

    def has_project(self, name: str) -> bool:
        return self.warehouse.projects.exists(name)

    def build_held_aggregate_reader(self, values: VersionValues) -> ReadCells:
        return build_held_aggregate_reader(values, self.staging_space.limits)

    def create(self, name: str, description: str = "") -> Project:
        record = self.warehouse.projects.create(ProjectModel(name=name, description=description))
        return Project(record.project.name, self, record)

    def get(self, name: str) -> Project:
        if not self.warehouse.projects.exists(name):
            raise ProjectNotFoundError(name)
        return Project(name, self)

    def build_known_project(self, name: str) -> Project:
        """A project this factory does not check for, for a caller whose read proved it.
        Holds no record, and holds the name it is built with: a rename through another
        caller's project moves that caller's project and not this one."""
        return Project(name, self)

    def get_project_record(self, name: str) -> ProjectRecord:
        return self.warehouse.projects.get(name)

    def list_projects(self) -> list[Project]:
        return [
            Project(record.project.name, self, record) for record in self.warehouse.projects.list()
        ]

    def list_project_records(self) -> list[ProjectRecord]:
        return self.warehouse.projects.list()

    def list_network_summaries(
        self,
        order: NetworkOrder = NetworkOrder.NAME,
        *,
        search: str = "",
        limit: int,
        offset: int = 0,
    ) -> NetworkSummaryPage:
        return self.warehouse.networks.list_summaries(
            order, search=search, limit=limit, offset=offset
        )


def _list_tokens_both_or_neither_declare(
    url_tokens: Collection[str], records: Sequence[NetworkRecord]
) -> list[str]:
    """A token neither framework declares stays, so the read refuses it as unknown."""
    declared = [
        {component_type.url_token for component_type in spellings.declared_types}
        if (spellings := ComponentTypeSpellings.find_for_framework(record.framework_name))
        else set()
        for record in records
    ]
    return [
        token
        for token in url_tokens
        if all(token in held for held in declared) or not any(token in held for held in declared)
    ]


def _validate_same_network(planned: NetworkRecord, read: NetworkRecord) -> None:
    if read.created_at != planned.created_at:
        raise VersionNotFoundError(planned.key, planned.version.version_id)
