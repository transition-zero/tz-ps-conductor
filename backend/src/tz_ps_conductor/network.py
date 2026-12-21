"""A network is built on a registered framework, and imported through a registered name
or a `Framework` instance used as given. One that is loaded, or imported through an
instance nothing registers, may name a framework this process lacks, and its later
components are then built as generic `ComponentModel`s, without the framework's checks.
Solving needs a solver registered for the framework, a separate registry; solve()
reports its absence as a failed job rather than raising.
"""

from __future__ import annotations

import logging
import math
import re
import tempfile
import warnings
from collections.abc import Collection, Iterable, Mapping, Sequence
from contextlib import AbstractContextManager, nullcontext
from pathlib import Path, PureWindowsPath
from typing import TYPE_CHECKING, Any, NamedTuple, Self, overload

import numpy as np
from pydantic import JsonValue, ValidationError
from tz_ps_datawarehouse import (
    DuckdbLimits,
    ReadCells,
    RunRequest,
    StorageConfig,
    build_held_aggregate_reader,
)
from tz_ps_datawarehouse.solved_network import (
    HandoverRunValues,
    find_handover_run_values,
    read_network_handover,
    write_handover_run_values,
    write_network_handover,
)
from tz_ps_expressions import (
    Expression,
    ValueSource,
    VersionValues,
    parse_derived_value,
)
from tz_ps_models import (
    HAS_RESULTS,
    AttributeFailure,
    ComponentKey,
    ComponentModel,
    ComponentModelType,
    ComponentType,
    ConstraintCheck,
    CustomConstraint,
    DerivedValue,
    Framework,
    HandoverInput,
    HandoverKeys,
    HandoverTarget,
    MethodAvailability,
    MethodNotApplicableError,
    MethodPrecondition,
    MethodWarning,
    NetworkDimension,
    NetworkExport,
    NetworkFileWarning,
    NetworkModel,
    NetworkRef,
    NetworkStatus,
    NewVersionTarget,
    Parameter,
    PartYearInvestmentWarning,
    ReferenceStrength,
    Referrer,
    RunMethod,
    StoredVersionInput,
    TimestepGapsWarning,
    UnknownComponentTypeError,
    UnknownFrameworkError,
    UnresolvedReference,
    UnscaledInvestmentWarning,
    VersionId,
    VersionInfo,
    find_gaps,
    find_total_objective,
    get_series_fields,
    list_dependents,
    list_referrers,
    normalise_timesteps,
)
from tz_ps_models.component import NOT_ATTRIBUTES
from tz_ps_models.constraints import normalise_constraints
from tz_ps_models.derived_values import normalise_derived_values
from tz_ps_models.expressions import Cells
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_models.parameter import ValueKind
from tz_ps_models.snapshot_weightings import build_kept_snapshot_weightings
from tz_ps_models.values import (
    Refusal,
    build_written_value,
    find_unmatched_timestep,
    is_indexed_series,
    is_series_value,
)
from tz_ps_ports import (
    LoadFailureReason,
    NetworkFileReader,
    NetworkHandover,
    NetworkLoadError,
)
from tz_ps_runner import Runner, SolveRun

from tz_ps_conductor.component_handle import ComponentHandle, build_refusal_error
from tz_ps_conductor.dependencies import (
    get_config,
    get_network_file_formats,
    get_object_store,
    get_runner,
)
from tz_ps_conductor.derived_value_results import (
    build_network_values,
    read_derived_value_cells,
)
from tz_ps_conductor.errors import (
    ComponentHasReferrersError,
    ComponentNotFoundError,
    DerivedValuesNotSupportedError,
    DuplicateComponentError,
    InvalidComponentAttributesError,
    NetworkNotSavedError,
    NetworkNotSolvedError,
    SourceNameRefusedError,
    TimestepsHaveSeriesError,
)
from tz_ps_conductor.expression_checks import (
    build_constraint_check,
    has_result_reference,
    remove_refused_constraints,
    remove_refused_derived_values,
    validate_constraints,
    validate_derived_values,
    validate_expression_names,
)
from tz_ps_conductor.logging_config import NetworkFileWarningHandler, add_log_handler
from tz_ps_conductor.network_file_formats import (
    get_importable_format,
    get_network_file_reader,
    validate_framework_has_a_reader,
)
from tz_ps_conductor.numeric_attributes import list_boolean_failures, validate_numeric_attributes
from tz_ps_conductor.read_limits import ReadLimits
from tz_ps_conductor.timestep_slices import build_kept_indices

if TYPE_CHECKING:
    import pandas as pd

    from tz_ps_conductor.project import Project, ProjectFactory

logger = logging.getLogger(__name__)


class _ComponentRebuild(NamedTuple):
    held: ComponentModel
    rebuilt: ComponentModel


def _build_attribute_path(location: tuple[int | str, ...], component_type: str) -> str:
    """The attribute pydantic reports, less the union tag it routed through: a
    discriminated union puts the concrete class name in front of the field."""
    parts = [str(part) for part in location if not isinstance(part, int)]
    if parts[:1] == [component_type]:
        parts = parts[1:]
    return ".".join(parts)


def _build_probe(value: object) -> object:
    return value if is_series_value(value) else np.asarray(value)


def _build_row(component: ComponentModel) -> dict[str, object]:
    # unmapped first: a component built by hand can carry an unmapped name that is also
    # declared, and the declared value is the one the framework reads. A parameter is
    # never also in metadata, because writing it clears the field.
    row: dict[str, object] = {**component.unmapped, **component.metadata}
    row.update({p.attribute: _build_cell(p) for p in component.parameters})
    return row


def _build_cell(parameter: Parameter) -> object:
    if parameter.value_kind is ValueKind.CONSTANT:
        return float(parameter.values[0])
    if parameter.value_kind is ValueKind.CURVE:
        return dict(zip(parameter.x_values.tolist(), parameter.values.tolist(), strict=True))
    return parameter.values


def _get_results_of_the_held_version(project: Project, name: str, info: VersionInfo) -> Network:
    """The body of ``Network.get_results`` for a network that holds a version,
    module-level so the method reads as one statement beside the contract its docstring
    sets out."""
    if not project.keeps_history:
        return project.get_results(name)
    if info.authoring_run_id is not None and info.status is NetworkStatus.SUCCEEDED:
        # Held version is itself what a solve wrote. Reloaded rather than returned
        # as self, so every get_results answers a fresh object.
        return project.get_network(name, version_id=info.version_id)
    return project.get_results(name, parent_version_id=info.version_id)


_IDENTITY_ATTRIBUTES = frozenset({"name", "component_type"})

# Two characters or more before the colon, so a Windows drive letter is not read as a scheme.
_URL_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.\-]+:")

UNFILED_PROJECT = "unfiled"
"""Where a solve files a network that names no project of its own."""


def _log_network_file_read(
    file_name: str, model: NetworkModel, warnings: Sequence[NetworkFileWarning]
) -> None:
    logger.info(
        "network file %r read and translated by framework %r into network %r: %d components, "
        "%d timesteps, %d series, %d warnings, %d of them about refused values",
        file_name,
        model.framework_name,
        model.name,
        len(model.components),
        len(model.timesteps),
        sum(parameter.value_kind is ValueKind.SERIES for parameter in model.parameters),
        len(warnings),
        sum(warning.value_left_out for warning in warnings),
    )


def _validate_path_names_a_file(path: Path) -> None:
    """Runs after the check that the framework has a reader at all, and before the one
    that matches the file extension, so a path is reported for itself and neither as a
    missing importer nor as an extension no reader takes.

    A URL is left to the reader, which names the remedy; checking it here would hold a
    second copy of the schemes ``tz_ps_reader_support`` already knows.
    """
    if _URL_SCHEME.match(str(path)):
        return
    if not path.exists():
        raise NetworkLoadError(LoadFailureReason.FILE_NOT_FOUND, f"{path} does not exist")
    if not path.is_file():
        raise NetworkLoadError(LoadFailureReason.NOT_A_FILE, f"{path} is not a file")


def _get_registered(name: str) -> Framework:
    """The registered framework, or an UnknownFrameworkError that names the opt-in. Only
    Python callers get that hint, because an HTTP client cannot call the method."""
    try:
        return Framework.get(name)
    except UnknownFrameworkError as error:
        raise UnknownFrameworkError(
            f"{error}; to build a network on a framework Conductor does not support, "
            f"call Framework.register_unsupported({name!r})"
        ) from None


def _find_network_name_refusal(refusal: ValidationError) -> str | None:
    # A component has a `name` field too, so the model that refused is checked as well.
    if refusal.title != NetworkModel.__name__:
        return None
    for error in refusal.errors():
        if error["loc"] == ("name",):
            cause = error.get("ctx", {}).get("error")
            return error["msg"] if cause is None else str(cause)
    return None


def _validate_registered_instance(framework: Framework) -> None:
    if _get_registered(framework.name) is not framework:
        raise UnknownFrameworkError(
            f"framework {framework.name!r} is not the instance registered under that name"
        )


class Network:
    _model: NetworkModel

    _version_info: VersionInfo | None
    """The version this object was loaded from or last saved as, or None for one built
    in memory. The whole VersionInfo, so a caller needing the authoring run or the
    status does not follow a read with a history lookup."""

    # The digest of the model as `_version_info` holds it, so a solve can tell an edited
    # network from an untouched one without reading the version back.
    _saved_digest: str

    # None for a network built in memory, which falls back to the shared factory.
    _projects: ProjectFactory | None

    # The handover this object was read from, and the digest of the model as that handover
    # held it, so a recorded output can name the handover in place of a second copy.
    _handover_keys: HandoverKeys | None
    _handover_digest: str

    # Set only by `load_handover`.
    _run_values: HandoverRunValues | None

    def __new__(cls, name: str, framework: Framework | str) -> Network:
        if isinstance(framework, str):
            _get_registered(framework)
            framework_name = framework
        else:
            _validate_registered_instance(framework)
            framework_name = framework.name
        return cls._build_around(NetworkModel(name=name, framework_name=framework_name))

    @classmethod
    def _build_around(cls, model: NetworkModel) -> Self:
        new_self = super().__new__(cls)
        new_self._model = model
        new_self._version_info = None
        new_self._saved_digest = ""
        new_self._projects = None
        new_self._handover_keys = None
        new_self._handover_digest = ""
        new_self._run_values = None
        return new_self

    def __eq__(self, other: object) -> bool:
        """NotImplemented, not False, for anything else: a sentinel such as the loop's
        NO_VALUE answers the comparison only when both sides decline it."""
        if not isinstance(other, Network):
            return NotImplemented
        return self._model == other._model

    @classmethod
    def import_network(
        cls, framework: Framework | str, network: Any, *, name: str | None = None
    ) -> Network:
        """Import a Network model via a framework, named ``name`` when given, else
        after the source. Raises ``SourceNameRefusedError`` when the source's own name is
        one no network can hold.

        A name must be registered. An instance is used as given, registered or not, so the
        network's later edits build generic components and its `framework` raises
        UnknownFrameworkError when the instance is not registered.
        """
        framework = _get_registered(framework) if isinstance(framework, str) else framework
        try:
            inner_model = framework.import_network(network, name=name)
        except ValidationError as refusal:
            reason = None if name is not None else _find_network_name_refusal(refusal)
            if reason is None:
                raise
            raise SourceNameRefusedError(
                f"{reason}. The name comes from the network being imported: "
                "pass `name` to give the network another name."
            ) from refusal
        remove_refused_constraints(inner_model)
        remove_refused_derived_values(inner_model)
        return cls._build_around(inner_model)

    @classmethod
    def load_network_file(
        cls,
        framework: Framework | str,
        path: Path | str,
        *,
        name: str | None = None,
        file_name: str | None = None,
    ) -> Network:
        """Read a network file into an unsaved Network. Nothing is persisted.

        The framework is passed on as given, so a caller's own instance does the
        import. Its name and the path's file extension are used only to find the reader,
        because that is resolved by entry point rather than from the object. ``file_name``
        is the name the log reports the file under, the path's own name when it is not
        given: an import job reads a staged copy whose name means nothing to the person
        who uploaded it.
        """
        if isinstance(framework, str):
            _get_registered(framework)
        framework_name = framework if isinstance(framework, str) else framework.name
        formats = get_network_file_formats()
        validate_framework_has_a_reader(formats, framework_name)
        _validate_path_names_a_file(Path(path))
        reader = get_network_file_reader(formats, framework_name, Path(path).suffix)
        return cls._read_network_file(framework, reader, path, name=name, file_name=file_name)

    @classmethod
    def load_uploaded_network_file(
        cls, file_format: str, path: Path, *, name: str, file_name: str | None
    ) -> Network:
        """Reads the file by the format it was uploaded as, whatever its file extension,
        so the staged copy's invented name does not choose the reader."""
        reader = get_importable_format(get_network_file_formats(), file_format)
        framework = _get_registered(reader.framework)
        return cls._read_network_file(framework, reader, path, name=name, file_name=file_name)

    @classmethod
    def _read_network_file(
        cls,
        framework: Framework | str,
        reader: NetworkFileReader,
        path: Path | str,
        *,
        name: str | None,
        file_name: str | None,
    ) -> Network:
        warnings: list[NetworkFileWarning] = []
        with add_log_handler(NetworkFileWarningHandler(warnings)):
            network = cls.import_network(framework, reader.read(Path(path)), name=name)
        shown_name = Path(path).name if file_name is None else PureWindowsPath(file_name).name
        _log_network_file_read(shown_name, network.model, warnings)
        return network

    @classmethod
    def parse_model(cls, obj: Any) -> Network:
        """Load a Network model from the given object."""
        inner_model = NetworkModel.model_validate(obj)
        return cls._build_around(inner_model)

    def model_dump(self) -> dict[str, Any]:
        """Dump this Network model into a dictionary."""
        return self._model.model_dump()

    def validate(self, *, constraints: bool = True) -> None:
        """Raise InvalidNetworkValuesError listing every problem, or return if there is none.

        Checks that each required reference names a component the network holds, that
        each series holds one value per timestep and each constant one, that each
        value's kind matches what the framework declares, and that each curve can be
        solved. For a loaded network whose framework is not registered, it checks only
        the counts.

        A member that names a dimension or a label the network does not hold is one of
        those problems. Then the dimensions, raising InvalidDimensionsError.

        Then the snapshot weightings, raising InvalidSnapshotWeightingsError, then the
        custom constraints, raising InvalidConstraintsError, or
        ConstraintsNotSupportedError for a framework that takes none, unless ``constraints``
        is False, and then the derived values, raising InvalidDerivedValuesError.
        """
        self._model.validate_values(self._find_unresolved_references())
        self._model.validate_dimensions()
        self._model.validate_snapshot_weightings()
        if constraints:
            validate_constraints(self._model)
        validate_derived_values(self._model)

    def _find_unresolved_references(self) -> list[UnresolvedReference] | None:
        """What ``validate`` checks the required references against. None: this network holds
        every component, so the model walks them itself."""
        return None

    def build_constraint_check(self, constraints: Sequence[CustomConstraint]) -> ConstraintCheck:
        """Check ``constraints`` against this network as it stands, as a save would, warnings
        included, and write nothing. No series is read. Raises ConstraintsNotSupportedError
        for a framework that takes none."""
        return build_constraint_check(self._model, constraints)

    def save(
        self, *, title: str, description: str = "", expected_version_id: VersionId | None = None
    ) -> VersionInfo:
        """Save this network via its project.

        A network never persisted (version is None) is created; one already
        persisted is updated at its currently-held version. Given
        ``expected_version_id``, the save lands only while that version is still the
        current one, and raises VersionConflictError otherwise. Raises
        ProjectNotFoundError if self.project doesn't name an existing,
        created project, except the empty name, which is created. A network is validated
        before it is stored, so a problem ``validate`` reports raises
        InvalidNetworkValuesError.
        """
        from tz_ps_conductor.project import Project, run_in_project

        self.validate()
        return run_in_project(
            self._projects or Project.build_default_factory(),
            self.project_name,
            lambda project: project.save_network(
                self, title=title, description=description, expected_version_id=expected_version_id
            ),
        )

    def list_versions(
        self,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]:
        """This network's versions, oldest first. Not scoped to the version held: a
        history has no version to scope to."""
        return self.project.list_versions(
            self.name,
            solved=solved,
            status=status,
            run_id=run_id,
            parent_version_id=parent_version_id,
        )

    def get_results(self) -> Network:
        """The results for the version this network holds: the solve that ran against
        it, or this version itself when that is what a solve wrote.

        A network never saved holds no version, so nothing has solved it, and this
        raises NetworkNotSolvedError naming that as the reason — before resolving the
        project, so an unsaved network answers for itself rather than reporting a
        project that does not exist.

        A backend that keeps no history (NON_VERSIONED) holds one version and no
        genealogy, so no version can be matched to the solve that ran against it. There
        this answers the stored version when it holds a successful solve's results, as
        ``Project.get_results(name)`` does. A versioned backend never falls back that
        way: there a held version older than a hand save would report the solve of the
        version saved after it.
        """
        info = self._version_info
        if info is None:
            # Answered before `self.project` is resolved: a network that was never saved
            # has no results whether or not its project exists, and resolving first would
            # report the missing project instead.
            raise NetworkNotSolvedError(
                self.project_name,
                self.name,
                "unsaved",
                remedy="This network has never been saved, so nothing has solved it.",
            )
        return _get_results_of_the_held_version(self.project, self.name, info)

    def has_results(self) -> bool:
        """Whether ``get_results`` would answer.

        Never raises for a network that is absent, nor for one never saved. A saved
        network naming no created project still raises ProjectNotFoundError, as every
        call through ``self.project`` does.

        Answered from version metadata alone, never by reading a model: a caller
        reporting status must not pay for the network's numbers, which is why
        ``Project.has_results`` does not go through ``get_results`` either. The project
        record is read, because the answer must agree with ``get_results`` about a
        network naming a project that does not exist.
        """
        info = self._version_info
        if info is None:
            return False
        # Resolved before the shortcut, not inside it: this answers whether get_results
        # would answer, and get_results resolves the project for every saved network.
        project = self.project
        if not project.keeps_history:
            return project.has_results(self.name)
        if info.authoring_run_id is not None and info.status is NetworkStatus.SUCCEEDED:
            return True
        return project.has_results(self.name, parent_version_id=info.version_id)

    def list_method_availability(self) -> list[MethodAvailability]:
        """Whether each method the framework declares can run on the version this network
        holds, and what the framework warns of a run there, in the framework's order. A
        network with unsaved edits holds no results, because a solve first saves a version
        that holds none."""
        framework = get_framework_or_fallback(self.framework_name)
        met: dict[MethodPrecondition, bool] = {}
        return [
            self._build_method_availability(
                framework, method, met, framework.list_method_warnings(method, self._model)
            )
            for method in framework.methods
        ]

    @property
    def objective(self) -> float:
        """The stored objective with the stored objective constant included:
        NaN when a succeeded solve recorded none. Raises NetworkNotSolvedError unless the
        status is SUCCEEDED."""
        if self._model.status is not NetworkStatus.SUCCEEDED:
            if self._version_info is None:
                raise NetworkNotSolvedError(
                    self.project_name,
                    self.name,
                    "unsaved",
                    remedy="This network has never been saved, so nothing has solved it.",
                )
            raise NetworkNotSolvedError(self.project_name, self.name, self._model.status.value)
        total = find_total_objective(self._model.metadata)
        return math.nan if total is None else float(total)

    def calculate_derived_value(self, expression: str) -> Cells:
        """The cells that ``Project.calculate_derived_values`` gives for ``expression`` on this
        network saved, read from this object and no warehouse. A measure reads the run values
        that ``load_handover`` keeps, and raises RunValuesNotHeldError without them. A save
        keeps no run values, so only the version that a run of this network wrote gives the
        same measure.

        An expression of inputs alone is calculated whatever the status, so a step that edits
        the network can still read one. An expression that reads a result needs the status
        SUCCEEDED.

        The framework checks each name against this network, as the derived value editor's
        ``list_derived_value_problems`` does. So an expression the editor refuses is refused
        here, where ``Project.calculate_derived_values`` would give cells for it: an input the
        network holds for each label, an input with no default that a matched component leaves
        unset, and a filter on an attribute that holds a value per timestep.

        Raises NetworkNotSolvedError for a result on a network that holds none,
        DerivedValuesNotSupportedError for a framework that cannot calculate one, and
        ConstraintSyntaxError, ConstraintCheckError or DivisionByZeroError (tz_ps_models)
        for an expression that it refuses.
        """
        parsed = parse_derived_value(expression)
        values = build_network_values(self._model, self._find_run_values())
        if values is None:
            raise DerivedValuesNotSupportedError(self.framework_name)
        # Before the result check, so that a misspelt attribute is refused as a name.
        validate_expression_names(parsed, self._model)
        self._validate_results_are_held(parsed, values, expression)
        return read_derived_value_cells(
            parsed, values, self._build_held_reader(values), self._read_limits
        )

    @property
    def _read_limits(self) -> ReadLimits:
        return ReadLimits() if self._projects is None else self._projects.read_limits

    def _build_held_reader(self, values: VersionValues) -> ReadCells:
        if self._projects is None:
            return build_held_aggregate_reader(values, _UNHELD_NETWORK_LIMITS)
        return self._projects.build_held_aggregate_reader(values)

    def _validate_results_are_held(
        self, parsed: Expression, values: ValueSource, expression: str
    ) -> None:
        if self._model.status is NetworkStatus.SUCCEEDED:
            return
        if not has_result_reference(parsed, values, self._model.framework):
            return
        raise NetworkNotSolvedError(
            self.project_name,
            self.name,
            self._model.status.value,
            remedy=f"The expression {expression!r} reads a result, so solve the network first.",
        )

    def build_frame(self, component_type: str | type[ComponentModel]) -> pd.DataFrame:
        """One row per component of the type, indexed by name, with a column per
        attribute any of them holds. A new table: editing it changes nothing here."""
        # Imported here so a server process that never builds a frame does not load pandas.
        import pandas as pd

        # list_components takes any string without checking it, so a misspelt type
        # would otherwise answer an empty frame.
        if isinstance(component_type, str):
            self._model.validate_component_type(component_type)
        rows = {c.name: _build_row(c) for c in self._model.list_components(component_type)}
        # Not from_dict(orient="index"): it takes the index from the rows' contents, so a
        # component holding no attributes would lose its row.
        return pd.DataFrame(list(rows.values()), index=list(rows))

    def load_current_network(self) -> Network:
        """This network at its current version, as a new object.

        A rebind rather than a reload: unsaved edits on the object in hand are not
        silently dropped by a read.
        """
        return self.project.get_network(self.name)

    def export(self, file_format: str) -> NetworkExport:
        """Exports the version this network holds; an unsaved change is not in the file."""
        if self.version is None:
            raise NetworkNotSavedError(self.project_name, self.name)
        return self.project.export_network(
            self.name, file_format=file_format, version_id=self.version
        )

    @property
    def version(self) -> VersionId | None:
        """The current version id of this network."""
        return None if self._version_info is None else self._version_info.version_id

    @property
    def version_info(self) -> VersionInfo | None:
        """The version this network was read at, with its authoring run and status."""
        return self._version_info

    @property
    def has_unsaved_changes(self) -> bool:
        return self._has_unsaved_edits()

    @property
    def model(self) -> NetworkModel:
        return self._model

    def _set_saved_version(self, info: VersionInfo) -> None:
        self._version_info = info
        self._saved_digest = self._model.hash_content()

    def _set_projects(self, projects: ProjectFactory) -> None:
        self._projects = projects

    @property
    def project_name(self) -> str:
        """The project this network belongs to (empty string if not yet assigned)."""
        return self._model.project_name

    @project_name.setter
    def project_name(self, project: str) -> None:
        self._model.project_name = project

    @property
    def project(self) -> Project:
        """The project this network belongs to, read for each call: a caller reads its
        record and whether it is still there, and another caller may have deleted it or
        changed it since this network was read."""
        from tz_ps_conductor.project import Project  # local import: project.py

        # imports Network at module level, so importing Project here (rather
        # than at the top of this file) avoids a circular import.
        return (self._projects or Project.build_default_factory()).get(self.project_name)

    @project.setter
    def project(self, project: Project) -> None:
        self._model.project_name = project.name

    def _build_the_project_this_network_names(self) -> Project:
        """For a write that the read already proved the project for, which asks whether it
        exists no second time.

        Built for the name this network holds, rather than the project it was read through:
        that project is one object a caller holds, and a rename through it would move a
        write already running on it. It holds no record either, which another caller can
        change.
        """
        from tz_ps_conductor.project import Project  # local import: see `project` above.

        factory = self._projects or Project.build_default_factory()
        return factory.build_known_project(self.project_name)

    @property
    def name(self) -> str:
        """The name of the network."""
        return self._model.name

    @name.setter
    def name(self, name: str) -> None:
        self._model.name = name

    @property
    def description(self) -> str:
        return self._model.description

    @description.setter
    def description(self, text: str) -> None:
        """A change is an edit, so it drops the results as any other edit does."""
        if text == self._model.description:
            return
        self._model.description = text
        self._model.clear_results()

    @property
    def constraints(self) -> tuple[CustomConstraint, ...]:
        return self._model.constraints

    @constraints.setter
    def constraints(self, constraints: Sequence[CustomConstraint | Mapping[str, Any]]) -> None:
        """A change is an edit, so it drops the results as any other edit does. A name
        held twice raises ValueError; the expressions are checked by ``validate``."""
        previous = self._model.constraints
        self._model.constraints = normalise_constraints(constraints)
        if self._model.constraints != previous:
            self._model.clear_results()

    @property
    def snapshot_weightings(self) -> dict[str, tuple[float, ...]]:
        """Every weighting the framework declares, each with one value per snapshot."""
        return self._model.build_snapshot_weightings()

    @snapshot_weightings.setter
    def snapshot_weightings(self, weightings: Mapping[str, Sequence[float]]) -> None:
        self._model.set_snapshot_weightings(weightings)

    @property
    def dimensions(self) -> tuple[NetworkDimension, ...]:
        return self._model.dimensions

    @dimensions.setter
    def dimensions(self, dimensions: Iterable[NetworkDimension]) -> None:
        """A change drops the results. Raises InvalidDimensionsError, changing nothing,
        for a dimension the framework does not declare, a label key or name that breaks a
        rule, or weights that do not fit the labels."""
        self._model.set_dimensions(dimensions)

    @property
    def derived_values(self) -> tuple[DerivedValue, ...]:
        return self._model.derived_values

    @derived_values.setter
    def derived_values(self, derived_values: Sequence[DerivedValue | Mapping[str, Any]]) -> None:
        """Not an edit of the inputs, so the results stay. A name held twice raises
        ValueError; the expressions are checked by ``validate``."""
        self._model.derived_values = normalise_derived_values(derived_values)

    @property
    def framework_name(self) -> str:
        """The framework this network belongs to.
        Note: does not confirm that the framework has been initialized.
        """
        return self._model.framework_name

    @framework_name.setter
    def framework_name(self, framework_name: str) -> None:
        """Set the framework name."""
        if not isinstance(framework_name, str):
            raise TypeError(f"framework_name must be a str, not {type(framework_name)}")
        _get_registered(framework_name)
        self._model.framework_name = framework_name

    @property
    def framework(self) -> Framework:
        """The framework this network belongs to."""
        return self._model.framework

    @framework.setter
    def framework(self, framework: Framework) -> None:
        """Set the framework via a Framework model."""
        # A non-Framework is left to the model's setter, which raises TypeError for it.
        if isinstance(framework, Framework):
            _validate_registered_instance(framework)
        self._model.framework = framework

    @property
    def has_registered_framework(self) -> bool:
        return Framework.is_registered(self.framework_name)

    def _build_component(
        self, component_type: str, name: str, attributes: dict[str, object]
    ) -> ComponentModel:
        # Before the build, not after it: a type the framework does not declare is its
        # own error, and left to the build it arrives as a union-tag failure instead.
        self._validate_component_type(component_type)
        if self.has_registered_framework:
            component = self._build_validated_component(component_type, name, attributes)
        else:
            non_none_attributes = {k: v for k, v in attributes.items() if v is not None}
            # dict[str, Any] rather than the scalar union: mypy matches **kwargs
            # against every field, and `unmapped` is an invariant dict.
            meta: dict[str, Any] = {
                k: v for k, v in attributes.items() if ComponentModel.is_metadata_value(v)
            }

            if len(non_none_attributes) != len(meta):
                refused = [k for k in non_none_attributes if k not in meta]
                # A failure per attribute, as a framework gives, so that a refused series is
                # reported for being one rather than for its length.
                raise InvalidComponentAttributesError(
                    "Invalid component attributes: " + ", ".join(refused),
                    tuple(
                        AttributeFailure(
                            key, "is not metadata, the only value a generic component holds"
                        )
                        for key in refused
                    ),
                )

            component = ComponentModel(component_type=component_type, name=name, **meta)
        return component

    def _build_validated_component(
        self, component_type: str, name: str, attributes: dict[str, object]
    ) -> ComponentModel:
        """A framework validates with pydantic, whose ValidationError says nothing a
        transport can map, so it is translated here rather than left to escape."""
        try:
            return self.framework.build_component(
                {"component_type": component_type, "name": name, **attributes}
            )
        except ValidationError as exc:
            failures = tuple(
                AttributeFailure(_build_attribute_path(error["loc"], component_type), error["msg"])
                for error in exc.errors()
            )
            raise InvalidComponentAttributesError(
                f"invalid attributes for {component_type} {name!r}: "
                + ", ".join(f"{failure.attribute} - {failure.message}" for failure in failures),
                failures,
            ) from exc

    def _find_declared_type_name(self, component_type: str) -> str:
        """The framework's own spelling of a stored type, which may differ in case; the
        stored spelling where no framework declares it."""
        if not self.has_registered_framework:
            return component_type
        try:
            return self._model.framework.get_component_type(component_type).name
        except UnknownComponentTypeError:
            return component_type

    def _validate_component_type(self, component_type: str) -> None:
        self._model.validate_component_type(component_type)

    @property
    def components(self) -> tuple[ComponentModel, ...]:
        return self._model.components

    @components.setter
    def components(self, components: list[ComponentModel]) -> None:
        """Set the components of this network.

        Will raise ``ValueError`` if there are duplicate components.
        """
        self._model.set_components(components)

    @overload
    def find_component(self, component_type: str, name: str) -> ComponentModel | None: ...

    @overload
    def find_component(
        self, component_type: type[ComponentModelType], name: str
    ) -> ComponentModelType | None: ...

    def find_component(
        self, component_type: str | type[ComponentModel], name: str
    ) -> ComponentModel | None:
        """The component of that type and name, or None."""
        if isinstance(component_type, type):
            return self._model.find_component_of_class(component_type, name)
        return self._model.find_component(ComponentKey(component_type=component_type, name=name))

    @overload
    def get_component_handle(
        self, component_type: str, name: str
    ) -> ComponentHandle[ComponentModel]: ...

    @overload
    def get_component_handle(
        self, component_type: type[ComponentModelType], name: str
    ) -> ComponentHandle[ComponentModelType]: ...

    def get_component_handle(
        self, component_type: str | type[ComponentModel], name: str
    ) -> ComponentHandle[Any]:
        """Raises ``ComponentNotFoundError`` when the network holds no such component."""
        component = self.find_component(component_type, name)
        if component is None:
            label = component_type if isinstance(component_type, str) else component_type.__name__
            raise ComponentNotFoundError(f"no component {name!r} of type {label!r}")
        return ComponentHandle(self, component)

    @overload
    def list_components(self, component_type: str | ComponentType) -> list[ComponentModel]: ...

    @overload
    def list_components(
        self, component_type: type[ComponentModelType]
    ) -> list[ComponentModelType]: ...

    def list_components(
        self, component_type: str | ComponentType | type[ComponentModel]
    ) -> list[Any]:
        """All components of one type, in insertion order."""
        return self._model.list_components(component_type)

    def set_parameter(self, component: ComponentModel, parameter: Parameter) -> None:
        """Attach a parameter to a component of this network.

        Whether the attribute may hold a series is resolved here rather than by
        the caller: a component cannot reach its framework, and a framework that
        declares capability from a registry rather than from generated classes is
        invisible to it.
        """
        key = ComponentKey(component_type=component.component_type, name=component.name)
        if self._model.find_component(key) is not component:
            raise ComponentNotFoundError(
                f"{component.name!r} of type {component.component_type!r} is not in "
                f"{self.name!r}, so the parameter would attach to nothing this network holds."
            )
        component.set_parameter(
            parameter, capable=get_series_fields(component, self.framework_name)
        )
        # Edited in place, so clear_results alone would not look at this component.
        self._model.clear_results_including(component)

    @overload
    def add_component(self, component_type: str, name: str, /, **attributes: object) -> Network: ...

    @overload
    def add_component(self, component: ComponentModel, /) -> Network: ...

    def add_component(
        self, first: str | ComponentModel, name: str | None = None, /, **attributes: object
    ) -> Network:
        """Raises ``DuplicateComponentError`` if the network already holds the component,
        ``UnknownComponentTypeError`` if the framework does not declare its type, and
        ``TypeError`` if a model comes with a name or attributes. In the keyword form, an
        attribute the framework refuses raises ``InvalidComponentAttributesError``, and a
        curve given as a mapping raises ``ValueShapeError``: a curve is written through
        ``ComponentHandle.set_curve``. A boolean in a numeric attribute is refused.
        """
        with self._validate_numeric_arguments(first, name, attributes):
            component = self._build_new_component(first, name, attributes)
        self._model.add_or_replace(component)
        return self

    def _build_new_component(
        self, first: str | ComponentModel, name: str | None, attributes: dict[str, object]
    ) -> ComponentModel:
        """The component ``add_component`` adds, built but not yet held."""
        component = self._build_component_from_arguments(first, name, attributes)
        self._validate_component_type(component.component_type)
        existing = self._model.find_component(
            ComponentKey(component_type=component.component_type, name=component.name)
        )
        if existing is not None:
            raise DuplicateComponentError(
                f"duplicate component {component.name!r} of type {component.component_type!r}"
            )
        return component

    def _validate_numeric_arguments(
        self, first: str | ComponentModel, name: str | None, attributes: Mapping[str, object]
    ) -> AbstractContextManager[None]:
        if isinstance(first, ComponentModel) or name is None:
            return nullcontext()
        return validate_numeric_attributes(
            first, name, list_boolean_failures(self._model, first, attributes)
        )

    @overload
    def add_or_replace_component(
        self, component_type: str, name: str, /, **attributes: object
    ) -> Network: ...

    @overload
    def add_or_replace_component(self, component: ComponentModel, /) -> Network: ...

    def add_or_replace_component(
        self, first: str | ComponentModel, name: str | None = None, /, **attributes: object
    ) -> Network:
        with self._validate_numeric_arguments(first, name, attributes):
            component = self._build_component_from_arguments(first, name, attributes)
            self._validate_component_type(component.component_type)
        self._model.add_or_replace(component)
        return self

    def _build_component_from_arguments(
        self, first: str | ComponentModel, name: str | None, attributes: dict[str, object]
    ) -> ComponentModel:
        if isinstance(first, ComponentModel):
            if name is not None or attributes:
                raise TypeError("a built component takes no name and no attributes")
            return first
        if name is None:
            raise TypeError("a component type needs a name")
        # Positional-only parameters do not reserve their names, so a repeated one
        # would otherwise arrive here as an attribute and build a different component.
        reserved = [key for key in NOT_ATTRIBUTES if key in attributes]
        if reserved:
            raise TypeError(f"{', '.join(reserved)} cannot be given as an attribute")
        refusals: list[Refusal] = []
        written: dict[str, object] = {}
        for attribute, value in attributes.items():
            outcome = build_written_value(value, attribute, self.timesteps)
            if isinstance(outcome, Refusal):
                refusals.append(outcome)
            else:
                written[attribute] = outcome.value
        if refusals:
            raise self._build_refusal_error(first, name, attributes, written, refusals)
        return self._build_component(first, name, written)

    def _build_refusal_error(
        self,
        component_type: str,
        name: str,
        attributes: dict[str, object],
        written: dict[str, object],
        refusals: list[Refusal],
    ) -> Exception:
        # Each refused series is built as an array, so that an attribute which takes no
        # series, or that does not exist, is refused for that rather than for the
        # series' length or index. Any other refused value, such as a curve or a
        # DataFrame, is not built, and its refusal is kept, as ComponentHandle.set keeps it.
        probes = {
            r.failure.attribute: _build_probe(attributes[r.failure.attribute])
            for r in refusals
            if is_series_value(attributes[r.failure.attribute])
            or is_indexed_series(attributes[r.failure.attribute])
        }
        try:
            self._build_component(component_type, name, {**written, **probes})
        except InvalidComponentAttributesError as error:
            refusals = [
                r
                for r in refusals
                if r.failure.attribute not in probes
                or not any(f.attribute == r.failure.attribute for f in error.failures)
            ]
            if not refusals:
                return error
            kept = [r.failure.attribute for r in refusals]
            refusals += [
                Refusal(failure) for failure in error.failures if failure.attribute not in kept
            ]
        return build_refusal_error(component_type, name, refusals)

    def update_component(
        self,
        component_type: str,
        name: str,
        *,
        set: Mapping[str, object] | None = None,
        clear: Collection[str] = (),
    ) -> ComponentModel:
        """Set the attributes ``set`` names and clear those ``clear`` names, carrying every
        other attribute and every series forward. The component is rebuilt and validated
        by the framework, and replaces the held one only when it differs, so a change that
        changes nothing leaves the results in place. A ``name`` in ``set`` renames it, as
        ``update_component_name`` does. A boolean in a numeric attribute is refused.
        Answers the component held after.
        """
        changed = dict(set or {})
        refused = list_boolean_failures(self._model, component_type, changed)
        with validate_numeric_attributes(component_type, name, refused):
            update = self._build_update(component_type, name, changed, clear)
        return self._set_updated_component(update)

    def _build_update(
        self,
        component_type: str,
        name: str,
        changed: Mapping[str, object],
        clear: Collection[str],
    ) -> _ComponentRebuild:
        """The update ``update_component`` makes, validated but not yet held."""
        held = self._get_component(component_type, name)
        attributes = dict(changed)
        requested = attributes.pop("name", name)
        self._validate_update(held, attributes, clear)
        new_name = name if requested == name else self._validate_new_name(held, requested)
        rebuilt = self._build_updated_component(held, attributes, clear, new_name)
        return _ComponentRebuild(held, rebuilt)

    def _set_updated_component(self, update: _ComponentRebuild) -> ComponentModel:
        held, rebuilt = update
        if rebuilt.name != held.name:
            self._replace_under_new_name(held, rebuilt)
        elif rebuilt != held:
            self._model.add_or_replace(rebuilt)
        else:
            return held
        return rebuilt

    def update_component_name(
        self, component_type: str, name: str, new_name: str
    ) -> ComponentModel:
        """Re-key the component under ``new_name``, keeping its series, and rewrite every
        reference that named it, by the references the framework declares. Raises
        ``DuplicateComponentError`` when its type already holds the name.
        """
        return self.update_component(component_type, name, set={"name": new_name})

    def _get_component(self, component_type: str, name: str) -> ComponentModel:
        held = self._model.find_component(ComponentKey(component_type=component_type, name=name))
        if held is None:
            raise ComponentNotFoundError(f"no component {name!r} of type {component_type!r}")
        return held

    def _validate_new_name(self, held: ComponentModel, new_name: object) -> str:
        if not isinstance(new_name, str):
            failure = AttributeFailure("name", "a component's name is a string")
            raise InvalidComponentAttributesError(
                f"invalid update of {held.component_type} {held.name!r}: name - " + failure.message,
                (failure,),
            )
        if self.find_component(held.component_type, new_name) is not None:
            raise DuplicateComponentError(
                f"duplicate component {new_name!r} of type {held.component_type!r}"
            )
        return new_name

    def _replace_under_new_name(self, held: ComponentModel, renamed: ComponentModel) -> None:
        self._model.set_component(held.component_key, renamed)
        # After the swap, so a reference of the renamed component to itself is found too.
        referrers = self.list_referrers(held.component_type, held.name)
        for referrer in referrers:
            component = self._get_component(referrer.component_type, referrer.name)
            setattr(component, referrer.attribute, renamed.name)
            self._model.clear_results_including(component)

    def _validate_update(
        self, held: ComponentModel, changed: Mapping[str, object], cleared: Collection[str]
    ) -> None:
        failures = [
            AttributeFailure(attribute, "a component's identity is not changed by an update")
            for attribute in (*changed, *cleared)
            if attribute == "component_type"
        ]
        failures += [
            AttributeFailure(attribute, "a component's name cannot be cleared")
            for attribute in cleared
            if attribute == "name"
        ]
        failures += [
            AttributeFailure(attribute, "both set and cleared")
            for attribute in cleared
            if attribute in changed
        ]
        required = self._list_required_attributes(held.component_type)
        failures += [
            AttributeFailure(attribute, "required, so it cannot be cleared")
            for attribute in cleared
            if attribute in required
        ]
        if failures:
            raise InvalidComponentAttributesError(
                f"invalid update of {held.component_type} {held.name!r}: "
                + ", ".join(f"{failure.attribute} - {failure.message}" for failure in failures),
                tuple(failures),
            )

    def _list_required_attributes(self, component_type: str) -> frozenset[str]:
        declared = self._model.find_component_type(component_type)
        if declared is None:
            return frozenset()
        return frozenset(
            parameter_type.name
            for parameter_type in declared.parameter_types
            if parameter_type.required
        )

    def _build_updated_component(
        self,
        held: ComponentModel,
        changed: Mapping[str, object],
        cleared: Collection[str],
        name: str,
    ) -> ComponentModel:
        named = {*changed, *cleared}
        body = held.serialize_write_body()
        unmapped = body.pop("unmapped", None)
        attributes = {
            attribute: value
            for attribute, value in body.items()
            if attribute not in named and attribute not in _IDENTITY_ATTRIBUTES
        }
        rebuilt = self._build_component(
            self._find_declared_type_name(held.component_type), name, {**attributes, **changed}
        )
        if rebuilt.component_type != held.component_type:
            # Validated under the declared spelling, which the framework's model requires,
            # then kept as the generic component it was loaded as, under its stored key.
            kept = rebuilt.serialize_write_body()
            kept.pop("unmapped", None)
            rebuilt = ComponentModel.model_validate(
                {**kept, "component_type": held.component_type, "name": rebuilt.name}
            )
        if unmapped:
            rebuilt.unmapped = unmapped
        # A series and a constant held as a parameter are not in the write body, so they
        # are carried across here; a curve is in the body and was rebuilt from it.
        for parameter in held.parameters:
            if parameter.attribute not in named and parameter.value_kind is not ValueKind.CURVE:
                rebuilt.set_parameter(parameter, check_capability=False)
        return rebuilt

    def list_referrers(self, component_type: str, name: str) -> list[Referrer]:
        """Every attribute of another component whose value names this one, by the
        references the framework declares. A network whose framework is not registered
        declares none, so answers none."""
        if not self.has_registered_framework:
            return []
        return list_referrers(
            self.components,
            self.framework.component_types,
            ComponentKey(name=name, component_type=component_type),
        )

    def list_unresolved_references(
        self, components: Collection[ComponentModel] | None = None
    ) -> list[UnresolvedReference]:
        """Every reference of the network that names no component it holds. A save refuses
        a required one, so after a save only advisory ones are left. With ``components``,
        only those components' references are read, and each still resolves against the
        whole network."""
        return self._model.list_unresolved_references(components)

    def validate_no_required_referrers(self, component_type: str, name: str) -> None:
        """Raises ``ComponentHasReferrersError`` while a required reference names the
        component, since removing it would leave that reference naming nothing. An
        advisory referrer does not stop it."""
        required = tuple(
            referrer
            for referrer in self.list_referrers(component_type, name)
            if referrer.strength is ReferenceStrength.REQUIRED
        )
        if required:
            raise ComponentHasReferrersError(
                ComponentKey(name=name, component_type=component_type), required
            )

    def remove_component_and_dependents(
        self, component_type: str, name: str
    ) -> list[ComponentModel]:
        """Detach the component and every component that requires it, directly or through
        another such component, and return them, the named one first. An advisory referrer
        is kept, so it may be left naming nothing. Raises ``ComponentNotFoundError`` when
        absent, and removes nothing."""
        key = ComponentKey(name=name, component_type=component_type)
        if self._model.find_component(key) is None:
            raise ComponentNotFoundError(f"no component {name!r} of type {component_type!r}")
        dependents = self.list_dependents(component_type, name)
        removed = [self._model.remove_if_present(held) for held in (key, *dependents)]
        return [component for component in removed if component is not None]

    def list_dependents(self, component_type: str, name: str) -> list[ComponentKey]:
        """Every component that requires this one, directly or through another such
        component, sorted by type and name: what ``remove_component_and_dependents``
        removes besides it. A network whose framework is not registered answers none."""
        if not self.has_registered_framework:
            return []
        return list_dependents(
            self.components,
            self.framework.component_types,
            ComponentKey(name=name, component_type=component_type),
        )

    @overload
    def remove_component(self, component_type: str, name: str, /) -> ComponentModel: ...

    @overload
    def remove_component(self, component: ComponentModelType, /) -> ComponentModelType: ...

    def remove_component(
        self, first: str | ComponentModel, name: str | None = None, /
    ) -> ComponentModel:
        """Raises ``ComponentNotFoundError`` when the network does not hold it. In the
        model form, a type the framework does not declare raises
        ``UnknownComponentTypeError``, as ``remove_component_if_present`` does. No
        cross-reference cleanup: a removed bus may still be named by lines or
        generators.
        """
        result = self._remove_if_present(first, name)
        if result is None:
            key = self._build_component_key(first, name)
            raise ComponentNotFoundError(
                f"no component {key.name!r} of type {key.component_type!r}"
            )
        return result

    @overload
    def remove_component_if_present(
        self, component_type: str, name: str, /
    ) -> ComponentModel | None: ...

    @overload
    def remove_component_if_present(
        self, component: ComponentModelType, /
    ) -> ComponentModelType | None: ...

    def remove_component_if_present(
        self, first: str | ComponentModel, name: str | None = None, /
    ) -> ComponentModel | None:
        """A model is present only when the same key holds an instance of its own class,
        matching what ``find_component`` and ``list_components`` report; one stored as
        a different class is absent here too. An absent model whose type the framework
        does not declare raises ``ValueError``, to tell "invalid type" from "not
        found". A type given as a string is a lookup key, so an undeclared one answers
        None.
        """
        return self._remove_if_present(first, name)

    def _remove_if_present(
        self, first: str | ComponentModel, name: str | None
    ) -> ComponentModel | None:
        key = self._build_component_key(first, name)
        stored = self._model.find_component(key)
        if stored is None or (
            isinstance(first, ComponentModel) and not isinstance(stored, type(first))
        ):
            if isinstance(first, ComponentModel):
                self._validate_component_type(key.component_type)
            return None
        self._model.remove_if_present(key)
        return stored

    @staticmethod
    def _build_component_key(first: str | ComponentModel, name: str | None) -> ComponentKey:
        if isinstance(first, ComponentModel):
            if name is not None:
                raise TypeError("a built component takes no name")
            return ComponentKey(component_type=first.component_type, name=first.name)
        if name is None:
            raise TypeError("a component type needs a name")
        return ComponentKey(component_type=first, name=name)

    # -- timesteps -----------------------------------------------------------

    @property
    def timesteps(self) -> tuple[str, ...]:
        """The ordered timesteps of this network."""
        return self._model.timesteps

    @timesteps.setter
    def timesteps(self, timesteps: Sequence[object]) -> None:
        """Set the network's ordered timesteps.

        Labels are canonicalised by ``normalise_timestep``, source order is preserved,
        and they must be unique after canonicalisation. This is the entry point for
        adding a time index to a network built manually; the PyPSA importer sets them
        from the network's snapshots. Labels that name the timesteps already held, by
        ``find_unmatched_timestep``, change nothing: the held labels stay as written.

        While the network holds an input series, any change raises
        TimestepsHaveSeriesError, a subset included: every series is aligned to the axis
        by position. An output series does not hold it, and a change drops the results.
        A change also weighs each new snapshot 1.
        """
        normalised = normalise_timesteps(timesteps)
        held_timesteps = self._model.timesteps
        if len(normalised) == len(held_timesteps) and (
            find_unmatched_timestep(normalised, held_timesteps) is None
        ):
            return
        if held := self._model.list_input_series():
            raise TimestepsHaveSeriesError(tuple(held))
        self._model.snapshot_weightings = {}
        self._model.timesteps = normalised
        self._model.clear_results()

    def slice_timesteps(self, keep: Sequence[str]) -> None:
        """Keep only the timesteps labelled ``keep``, in axis order, and cut every series
        and snapshot weighting to them. Drops the results, unless every label is kept.

        Raises TimestepsSliceRefusedError, changing nothing, when a label is not on the
        axis, repeats, or is out of axis order, or when ``keep`` is empty. Warns
        PartYearInvestmentWarning when ``NetworkModel.find_part_year_investment`` finds
        one, UnscaledInvestmentWarning when ``NetworkModel.find_unscaled_investment`` finds
        one, and TimestepGapsWarning when ``keep`` leaves a gap.

        ``Project.slice_timesteps`` cuts a stored network without reading one.
        """
        kept = build_kept_indices(self._model.timesteps, keep)
        if len(kept) == len(self._model.timesteps):
            return
        kept_weightings = build_kept_snapshot_weightings(self._model.snapshot_weightings, kept)
        kept_timesteps = tuple(self._model.timesteps[index] for index in kept)
        # Before the cut, so a warning filter that raises one leaves the network whole.
        # The copy holds no cut series, which neither search reads.
        preview: NetworkModel = self._model.model_copy(
            update={"timesteps": kept_timesteps, "snapshot_weightings": kept_weightings}
        )
        if found := preview.find_part_year_investment():
            warnings.warn(found.message, PartYearInvestmentWarning, stacklevel=2)
        if unscaled := preview.find_unscaled_investment(self._model.calculate_money_hours()):
            warnings.warn(unscaled.message, UnscaledInvestmentWarning, stacklevel=2)
        if gaps := find_gaps(kept):
            warnings.warn(gaps.message, TimestepGapsWarning, stacklevel=2)
        kept_indices = np.asarray(kept, dtype=np.intp)
        for component in self._model.components:
            for parameter in component.parameters:
                if parameter.value_kind is not ValueKind.SERIES:
                    continue
                values = parameter.values[kept_indices]
                component.set_parameter(
                    parameter.model_copy(update={"values": values}), check_capability=False
                )
        self._model.snapshot_weightings = kept_weightings
        self._model.timesteps = kept_timesteps
        self._model.clear_results()

    def set_timesteps(self, index: Iterable[object]) -> Network:
        """Takes any iterable of labels, such as a pandas ``DatetimeIndex``."""
        # A string is passed on unchanged so the setter refuses it: tuple() would split it
        # into one timestep per character.
        self.timesteps = index if isinstance(index, (str, bytes)) else tuple(index)
        return self

    def solve(
        self,
        *,
        method: str | None = None,
        params: Mapping[str, JsonValue] | None = None,
        runner: Runner | None = None,
        idempotency_key: str | None = None,
    ) -> SolveRun:
        """Trigger a solve and return a SolveRun without waiting; awaiting the run
        suspends until the completion callback records a terminal outcome. Every solve
        failure (no solver, unprovisioned runtime, infeasible model) arrives as a failed
        outcome on the run rather than an exception — awaited or not. Omit ``runner`` to
        use the shared one. ``params`` is stored with the run, so it holds only what
        JSON can. ``idempotency_key`` makes a retried submission return the first run
        instead of solving again; unlike a solve failure it does raise,
        IdempotencyConflictError, when the key was used for another request. It also
        validates the network before anything is submitted, so a problem
        ``validate`` reports raises InvalidNetworkValuesError, checks ``method`` against
        the framework's methods, raising UnknownMethodError, and checks ``params``
        against that method's options, raising InvalidSolveParamsError, and checks that
        the version it solves meets the method's preconditions, raising
        MethodNotApplicableError. No ``method`` is the framework's default method. For a
        method with an objective, a weighting ``validate_money_weighting`` refuses raises
        InvalidSnapshotWeightingsError."""
        resolved_method = self._validate_solve(method, params, runner)
        if self.has_unsaved_changes:
            self._save_before_solving()
        resolved = runner or get_runner()
        request = RunRequest(
            input=StoredVersionInput(network=self._build_network_ref()),
            target=NewVersionTarget(),
            solve_params=params or {},
            method=resolved_method,
        )
        run_id = resolved.solve(request, idempotency_key=idempotency_key)
        return SolveRun(run_id, resolved)

    def solve_into_handover(
        self,
        *,
        input: HandoverKeys,
        target: HandoverKeys,
        params: Mapping[str, JsonValue] | None = None,
        idempotency_key: str | None = None,
    ) -> SolveRun:
        """Writes the network to ``input``, solves it into ``target`` with the shared runner,
        and saves no version. It checks the network and ``params`` as ``solve`` does, before
        it writes anything. When ``idempotency_key`` already has a run, it writes nothing
        and answers that run."""
        method = self._validate_solve(None, params, None)
        runner = get_runner()
        if (
            idempotency_key is None
            or runner.runs.find_run_by_idempotency_key(idempotency_key) is None
        ):
            # The run may be reading the input: Windows refuses to replace an open file.
            self.write_handover(input)
        request = RunRequest(
            input=HandoverInput(framework=self.framework_name, keys=input),
            target=HandoverTarget(keys=target),
            solve_params=params or {},
            method=method,
        )
        return SolveRun(runner.solve(request, idempotency_key=idempotency_key), runner)

    def write_handover(self, keys: HandoverKeys) -> None:
        """At ``keys`` in the shared object store, in the format a solve reads, with the run
        values of this network where ``keys`` names run values."""
        handover = _build_shared_handover(keys)
        write_network_handover(self._model, handover, _read_duckdb_limits())
        write_handover_run_values(self._find_run_values(), handover)

    @classmethod
    def load_handover(cls, keys: HandoverKeys) -> Network:
        """On whatever framework the handover names, as a stored network loads, and at no
        version. The network keeps the run values that the handover holds."""
        handover = _build_shared_handover(keys)
        limits = _read_duckdb_limits()
        loaded = cls._build_around(read_network_handover(handover, limits))
        loaded._handover_keys = keys
        loaded._handover_digest = loaded._model.hash_content()
        loaded._run_values = find_handover_run_values(handover, limits)
        return loaded

    def find_unchanged_handover(self) -> HandoverKeys | None:
        """The handover this network was read from, while nothing has changed its content
        since. None for a network built in memory or read from a version."""
        if self._handover_keys is None:
            return None
        if self._model.hash_content() != self._handover_digest:
            return None
        return self._handover_keys

    @property
    def has_run_values(self) -> bool:
        return self._find_run_values() is not None

    def _find_run_values(self) -> HandoverRunValues | None:
        """An edit clears the results, so the run values go with them."""
        if self._model.status is not NetworkStatus.SUCCEEDED:
            return None
        return self._run_values

    def _validate_solve(
        self,
        method: str | None,
        params: Mapping[str, JsonValue] | None,
        runner: Runner | None,
    ) -> str:
        """The method the solve runs."""
        self.validate()
        framework = get_framework_or_fallback(self.framework_name)
        resolved = framework.default_method if method is None else method
        found = framework.get_method(resolved)
        if found.has_objective:
            self._model.validate_money_weighting()
        if params:
            options = (runner or get_runner()).build_method_options(self.framework_name, resolved)
            options.validate_params(params)
        availability = self._build_method_availability(framework, found, {})
        if availability.reason is not None:
            raise MethodNotApplicableError(resolved, availability.reason)
        return resolved

    def _build_method_availability(
        self,
        framework: Framework,
        method: RunMethod,
        met: dict[MethodPrecondition, bool],
        warnings: Sequence[MethodWarning] = (),
    ) -> MethodAvailability:
        for precondition in method.preconditions:
            if precondition not in met:
                met[precondition] = self._is_precondition_met(framework, precondition)
            if not met[precondition]:
                return MethodAvailability(
                    method=method.name, reason=precondition, warnings=tuple(warnings)
                )
        return MethodAvailability(method=method.name, warnings=tuple(warnings))

    def _is_precondition_met(self, framework: Framework, precondition: MethodPrecondition) -> bool:
        if precondition.name == HAS_RESULTS.name:
            return not self.has_unsaved_changes and self.has_results()
        return framework.is_precondition_met(precondition, self._model)

    def _has_unsaved_edits(self) -> bool:
        return self.version is None or self._model.hash_content() != self._saved_digest

    def _save_before_solving(self) -> None:
        """A run's ``NetworkRef`` is the parent of the version its results become, so it
        has to name a version holding what was actually solved — which a network edited
        since its last save does not have, any more than one never saved at all.

        A solve that changed nothing must store nothing, or a replayed
        ``idempotency_key`` would meet a second version and read as another request.
        """
        from tz_ps_conductor.project import Project

        projects = self._projects or Project.build_default_factory()
        name = self.project_name or UNFILED_PROJECT
        project = projects.get(name) if projects.has_project(name) else projects.create(name)
        project.save_network_version(self, title="save before solving")

    def _build_network_ref(self) -> NetworkRef:
        """``_save_before_solving`` runs first, so a solve always has a version to
        name."""
        version = self.version
        assert version is not None
        return NetworkRef(project=self.project_name, name=self.name, version_id=version)


def _build_shared_handover(keys: HandoverKeys) -> NetworkHandover:
    return NetworkHandover.build_from_record(keys, get_object_store())


_UNHELD_NETWORK_LIMITS = DuckdbLimits.build_default(Path(tempfile.gettempdir()))
"""What a formula over a network no project holds runs within, so that it reads no config."""


def _read_duckdb_limits() -> DuckdbLimits:
    return get_config(StorageConfig).duckdb_limits
