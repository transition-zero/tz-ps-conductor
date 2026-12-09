from __future__ import annotations

from collections import Counter
from datetime import datetime
from enum import StrEnum
from typing import Annotated, Any, Final

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    JsonValue,
    RootModel,
    ValidationError,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema
from pydantic_core import InitErrorDetails, PydanticCustomError
from tz_ps_models import (
    COMPONENT_KEY,
    COMPONENT_TYPE_KEY,
    Aggregate,
    Dimension,
    ExportFailureReason,
    ExportStatus,
    ExpressionMode,
    ExtendedFloat,
    FailureReason,
    ImportFailureReason,
    ImportPhase,
    ImportStatus,
    InvalidObjectKeyError,
    MethodWrites,
    NetworkRef,
    NetworkStatus,
    NumberRow,
    ObjectKey,
    OverTime,
    ParameterGroup,
    ProblemSeverity,
    ReferenceKind,
    ReferenceStrength,
    RunFact,
    RunLogLine,
    RunWarning,
    SeriesSupport,
    SolveOptionGroup,
    StepStatus,
    StorableText,
    TypeGlyph,
    TypeSection,
    TypeVisibility,
    ValueType,
    View,
    ViewPreset,
    WorkflowRunStatus,
    WorkflowVersionInfo,
    validate_addressable_name,
    validate_project_name,
    validate_storable_text,
)
from tz_ps_models import SolveOption as ModelSolveOption
from tz_ps_models.constraints import validate_distinct_constraint_names
from tz_ps_models.derived_values import validate_distinct_derived_value_names
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.query_body import FilterCondition, QueryBody
from tz_ps_models.values import MetadataValue, normalise_extended_float
from tz_ps_ports import LoadFailureReason
from tz_ps_workflow import SAVE_TITLE
from tz_ps_workflow.graph import NodeStatus

from tz_ps_conductor.capabilities import CapabilityReason
from tz_ps_conductor.measures_backfill import UnavailableMeasureReason
from tz_ps_conductor.release import ReleaseChannel
from tz_ps_http.segments import STORED_VERSION_PATTERN
from tz_ps_http.workflow_forms import WorkflowForm, WorkflowStepDescription

PROBLEM_JSON = "application/problem+json"
MAX_PAGE_LIMIT = 200
"""The most rows one page of a listing holds, over HTTP and through an MCP tool."""

ComponentBody = dict[str, Any]
"""One component as it travels on the wire, keyed by attribute name."""

OptInDescription = Annotated[
    str | SkipJsonSchema[None], Field(exclude_if=lambda held: held is None)
]


class LocatedError(BaseModel):
    location: str
    """A dotted path to the body field that failed, e.g. ``body.name``, or the identifier
    of a refused series, e.g. ``Generator.gas.p_max_pu``."""

    message: str


class PositionedError(LocatedError):
    position: int
    """The 0-based offset, in code points, of the character at fault in the text the
    location names."""
    end: int
    """Just past what starts at ``position``, in code points."""


class Error(BaseModel):
    """An RFC 9457 problem document. Open to extension members by design, so a client
    ignores what it does not recognise rather than rejecting the body."""

    model_config = ConfigDict(extra="allow")

    type: str
    title: str
    status: int
    detail: str
    instance: str | None = None
    errors: list[LocatedError] | None = None


_COMPONENT_REF = "#/components/schemas/{model}"


def build_problem_responses(*statuses: int) -> dict[int | str, dict[str, Any]]:
    """Error responses for a route's OpenAPI. A reference rather than `model`, which
    FastAPI would file under the route's own media type instead of problem+json;
    ``build_problem_schemas`` is what puts the target in the document."""
    content = {PROBLEM_JSON: {"schema": {"$ref": _COMPONENT_REF.format(model="Error")}}}
    return {status: {"content": content} for status in statuses}


def build_stored_workflow_version(version: WorkflowVersionInfo) -> StoredWorkflowVersion:
    copied = version.copied_from
    return StoredWorkflowVersion(
        version_id=version.version_id,
        version_number=version.version_number,
        title=version.title,
        description=version.description,
        author=version.author,
        code_hash=version.code_hash,
        created_at=version.created_at,
        parent_version_id=version.parent_version_id,
        restored_from=version.restored_from,
        copied_from=(
            None
            if copied is None
            else WorkflowCopiedFrom(
                project=copied.project, workflow=copied.workflow, version_id=copied.version_id
            )
        ),
    )


def build_problem_schemas() -> dict[str, Any]:
    """``Error`` and everything it references, keyed by name, for components/schemas."""
    schema = Error.model_json_schema(ref_template=_COMPONENT_REF)
    referenced = schema.pop("$defs", {})
    return {**referenced, "Error": schema}


class RunStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"


class UnfinishedRunStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"


def _validate_a_trimmed_name(name: str) -> str:
    if name.strip() != name:
        raise ValueError(f"name {name!r} has leading/trailing whitespace")
    return name


TrimmedName = Annotated[
    str,
    Field(min_length=1),
    AfterValidator(validate_storable_text),
    AfterValidator(_validate_a_trimmed_name),
]
"""What NamedModel accepts, restated so the failure arrives as a 422 with a field entry
rather than as an exception raised inside a model the route has already called."""


def _validate_trimmed_text(text: str) -> str:
    if text.strip() != text:
        raise ValueError(f"{text!r} has leading/trailing whitespace")
    return text


TrimmedText = Annotated[
    str,
    Field(min_length=1),
    AfterValidator(validate_storable_text),
    AfterValidator(_validate_trimmed_text),
]

AddressableName = Annotated[TrimmedName, AfterValidator(validate_addressable_name)]
"""A TrimmedName that a URL path segment can also carry, for the two names a path
names: a project and a network."""


# Not folded into AddressableName: a network may be called by the token.
ProjectName = Annotated[TrimmedName, AfterValidator(validate_project_name)]


class ProjectCreate(BaseModel):
    name: ProjectName
    description: StorableText = ""


class ProjectUpdate(BaseModel):
    """A field left out keeps its stored value, and so does an explicit null."""

    model_config = ConfigDict(extra="forbid")

    name: ProjectName | None = None
    description: StorableText | None = None

    @model_validator(mode="after")
    def _validate_a_change_is_named(self) -> ProjectUpdate:
        if self.name is None and self.description is None:
            raise ValueError("the body names neither a name nor a description")
        return self


class Project(BaseModel):
    name: str
    description: str = ""
    created_at: datetime
    updated_at: datetime
    network_count: int
    last_updated_at: datetime


class ProjectSort(StrEnum):
    NAME = "name"
    NAME_DESCENDING = "-name"
    FEWEST_NETWORKS_FIRST = "network_count"
    MOST_NETWORKS_FIRST = "-network_count"
    LAST_UPDATED_LAST = "last_updated_at"
    LAST_UPDATED_FIRST = "-last_updated_at"


class NetworkSort(StrEnum):
    NAME = "name"
    NAME_DESCENDING = "-name"
    PROJECT = "project"
    PROJECT_DESCENDING = "-project"
    LAST_UPDATED_LAST = "updated_at"
    LAST_UPDATED_FIRST = "-updated_at"


class ProjectPage(BaseModel):
    items: list[Project]
    total: int
    limit: int
    offset: int


def _validate_distinct_timesteps(timesteps: list[str]) -> list[str]:
    # Counted in one pass: a year of hourly labels makes a scan per label 76 million
    # comparisons.
    repeated = sorted(label for label, count in Counter(timesteps).items() if count > 1)
    if repeated:
        raise ValueError(f"timesteps are not unique: {repeated}")
    return timesteps


Timesteps = Annotated[list[TrimmedText], AfterValidator(_validate_distinct_timesteps)]


class Constraint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: TrimmedName
    expression: Annotated[StorableText, Field(min_length=1)]
    description: StorableText = ""


def _validate_distinct_constraints(constraints: list[Constraint]) -> list[Constraint]:
    validate_distinct_constraint_names(constraint.name for constraint in constraints)
    return constraints


ConstraintList = Annotated[list[Constraint], AfterValidator(_validate_distinct_constraints)]


class DerivedValue(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: TrimmedName
    expression: Annotated[StorableText, Field(min_length=1)]
    unit: StorableText = ""
    description: StorableText = ""


def _validate_distinct_derived_values(derived_values: list[DerivedValue]) -> list[DerivedValue]:
    validate_distinct_derived_value_names(held.name for held in derived_values)
    return derived_values


class NetworkCreate(BaseModel):
    name: AddressableName
    # Trimmed for the same reason a name is: Framework.get strips before it looks the
    # name up, so " " would reach it as "" and raise from below the route.
    framework: TrimmedName

    timesteps: Timesteps = []
    """The labels a per-timestep series is written against. Restated here, rather than
    left to the model, so a repeated label arrives as a 422 with a field entry instead
    of as an exception from inside a model the route has already called. Left empty the
    network has no time axis, and a solve runs against the one its framework invents."""

    description: StorableText = ""

    constraints: Annotated[list[Constraint], AfterValidator(_validate_distinct_constraints)] = []


class NetworkUpdate(BaseModel):
    """A field left out keeps its stored value, and so does an explicit null."""

    model_config = ConfigDict(extra="forbid")

    name: AddressableName | None = None
    description: StorableText | None = None

    @model_validator(mode="after")
    def _validate_a_change_is_named(self) -> NetworkUpdate:
        if self.name is None and self.description is None:
            raise ValueError("the body names neither a name nor a description")
        return self


WeightingValuesByName = dict[str, list[ExtendedFloat]]
"""A JSON body cannot hold a NaN or an infinity as a number, so it spells them as
``ExtendedFloat`` strings, which reach the model's check and are refused there."""


class NetworkTimesteps(BaseModel):
    model_config = ConfigDict(extra="forbid")

    timesteps: Timesteps
    snapshot_weightings: WeightingValuesByName | None = None
    title: VersionTitle | None = None


class SnapshotWeightings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    weightings: WeightingValuesByName
    title: VersionTitle | None = None


class NetworkSnapshotWeightings(BaseModel):
    version_id: str
    weightings: dict[str, list[float]]


class NetworkConstraints(BaseModel):
    model_config = ConfigDict(extra="forbid")

    constraints: ConstraintList
    title: VersionTitle | None = None


class NetworkDerivedValues(BaseModel):
    model_config = ConfigDict(extra="forbid")

    derived_values: Annotated[list[DerivedValue], AfterValidator(_validate_distinct_derived_values)]
    title: VersionTitle | None = None


class ConstraintCheckProblem(BaseModel):
    severity: ProblemSeverity
    """A save refuses an ``error`` and keeps a constraint whose problems are all
    ``warning``s."""
    message: str
    position: int | None
    """The 0-based offset, in code points, of the character at fault in the expression."""
    end: int | None
    """Just past what starts at ``position``, in code points; null exactly when
    ``position`` is."""


class QuantityMatchCount(BaseModel):
    """For a PyPSA capacity, a variable is an extendable component and a constant a fixed
    one."""

    quantity: str
    position: int
    """Where the quantity's ``sum`` starts in the expression."""
    variables: int
    constants: int


class CheckedConstraint(BaseModel):
    name: str
    problems: list[ConstraintCheckProblem]
    quantities: list[QuantityMatchCount]
    """Each quantity in the order written; empty while the constraint holds an error."""


class ConstraintCheck(BaseModel):
    constraints: list[CheckedConstraint]
    """One per constraint sent, in the order sent."""


class CheckedDerivedValue(BaseModel):
    name: str
    problems: list[ConstraintCheckProblem]
    unit: str | None
    """The unit a values query of the expression answers; null where none can be worked out."""


class DerivedValueCheck(BaseModel):
    derived_values: list[CheckedDerivedValue]
    """One per derived value sent, in the order sent."""


class TimestepsSlice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    keep: Annotated[Timesteps, Field(min_length=1)]


class Network(BaseModel):
    project: str
    name: str
    framework: str
    created_at: datetime
    updated_at: datetime
    version_id: str | None = None
    status: NetworkStatus = NetworkStatus.NOT_RUN
    metadata: dict[str, MetadataValue] = {}
    results_run_id: str | None = None
    timesteps: list[str] = []
    description: str = ""
    constraints: list[Constraint] = []
    derived_values: list[DerivedValue] = []
    component_counts: dict[str, int] = {}


class NetworkPage(BaseModel):
    items: list[Network]


class NetworkSummary(BaseModel):
    project: str
    name: str
    framework: str
    created_at: datetime
    updated_at: datetime
    version_id: str
    status: NetworkStatus
    unfinished_run_status: UnfinishedRunStatus | None
    component_counts: dict[str, int]
    snapshot_count: int


class NetworkSummaryPage(BaseModel):
    items: list[NetworkSummary]
    total: int
    limit: int
    offset: int


class CopiedFrom(BaseModel):
    project: str
    network: str
    version_id: str


class AuthoringStep(BaseModel):
    workflow_run_id: str
    step_key: str


class NetworkVersion(BaseModel):
    version_id: str
    version_number: int
    title: str
    description: str = ""
    created_at: datetime
    parent_version_id: str | None = None
    authoring_run_id: str | None = None
    restored_from: str | None = None
    status: NetworkStatus = NetworkStatus.NOT_RUN
    copied_from: CopiedFrom | None = None
    authoring_step: AuthoringStep | None = None


class SeriesRef(BaseModel):
    type: str
    attribute: str
    component: str


class NetworkSeriesWrite(NetworkVersion):
    created: bool
    changed: list[SeriesRef]
    unchanged: list[SeriesRef]


class SeriesCsvSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Annotated[str, Field(min_length=1)]
    attribute: Annotated[str, Field(min_length=1)]
    components: list[str]
    version: Annotated[str, Field(min_length=1)]


class NetworkVersionPage(BaseModel):
    items: list[NetworkVersion]


class CellRow(BaseModel):
    component_type: str | None
    component: str | None
    total: float
    values: list[float | None] | None


class CellValues(BaseModel):
    dimensions: list[Dimension]
    rows: list[CellRow]


class ConstraintResult(BaseModel):
    name: str
    value: float | CellValues | None
    slack: float | CellValues | None
    dual: float | CellValues | None
    binding: bool | CellValues


class GlobalConstraintResult(ConstraintResult):
    is_applied: bool
    detail: str | None


class NetworkResults(BaseModel):
    version_id: str | None = None
    authoring_run_id: str | None = None
    objective: float | None
    snapshots: list[str]
    outputs: OutputsByType
    constraints: list[ConstraintResult] = []
    global_constraints: list[GlobalConstraintResult] = []


class _ComponentAttributes(BaseModel):
    """Deliberately not the generated discriminated union: import-linter forbids this
    package from importing a framework, so per-type validation happens at runtime
    against the registry, in the framework the network names."""

    model_config = ConfigDict(extra="allow")

    @model_validator(mode="before")
    @classmethod
    def _validate_unmapped(cls, value: Any) -> Any:
        """``unmapped`` is filled by an import, from columns the framework declares
        nothing about. Accepting it from a client would store unvalidated data under a
        name nothing declares, which is what the 422 for an unknown attribute prevents
        - reachable again by nesting it.

        Raised with the field's own location rather than as a plain ValueError, which
        would report the whole body and leave the client to read the name out of prose.
        """
        if isinstance(value, dict) and "unmapped" in value:
            raise ValidationError.from_exception_data(
                cls.__name__,
                [
                    InitErrorDetails(
                        type=PydanticCustomError(
                            "import_only",
                            "unmapped is set when a network is imported and cannot be sent",
                        ),
                        loc=("unmapped",),
                        input=value["unmapped"],
                    )
                ],
            )
        return value

    @property
    def attributes(self) -> dict[str, Any]:
        return dict(self.model_extra or {})


class ComponentCreate(_ComponentAttributes):
    component_type: str = Field(min_length=1)
    # Not an AddressableName: the item route reads the rest of the path as the name, so
    # a "/" in one is still reachable. Only "." and ".." are not, which the route refuses.
    name: TrimmedName


class ComponentUpdate(_ComponentAttributes):
    """A JSON Merge Patch: an attribute holding ``None`` was sent as ``null``. Whether
    ``name`` or ``component_type`` was sent at all is read from ``model_fields_set``."""

    component_type: str | None = None
    name: TrimmedName | None = None


class ComponentOperationKind(StrEnum):
    CREATE = "create"
    UPDATE = "update"
    DELETE = "delete"


class ComponentOperation(BaseModel):
    """``type`` is the url token, as in an item route's path, and ``body`` is a create's
    attributes or an update's merge patch."""

    op: ComponentOperationKind
    type: str = Field(min_length=1)
    name: TrimmedName
    body: ComponentUpdate | None = None
    cascade: bool = False

    @model_validator(mode="after")
    def _validate_no_delete_body(self) -> ComponentOperation:
        if self.op is ComponentOperationKind.DELETE and self.body is not None:
            raise ValueError("a delete carries no body")
        return self

    @model_validator(mode="after")
    def _validate_cascade_only_on_delete(self) -> ComponentOperation:
        if self.cascade and self.op is not ComponentOperationKind.DELETE:
            raise ValueError("only a delete takes cascade")
        return self


def _validate_not_blank(text: str) -> str:
    if not text.strip():
        raise ValueError("the text is blank")
    return text


# Not StorableText: a validator ahead of `pattern` drops it from the published schema.
VersionTitle = Annotated[
    str,
    Field(min_length=1, pattern=r"^[^\r\n]*$"),
    AfterValidator(validate_storable_text),
    AfterValidator(_validate_not_blank),
]
"""One line, because a version keeps only the first line of its title."""


# Not SkipJsonSchema[None]: its union tags each list error's location with the branch.
def _remove_null_choice(schema: dict[str, Any]) -> None:
    (choice,) = [held for held in schema.pop("anyOf") if held.get("type") != "null"]
    schema.update(choice)
    schema.pop("default", None)


class ComponentBatch(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={
            "anyOf": [
                {"required": ["constraints"]},
                {"properties": {"operations": {"minItems": 1}}},
            ]
        }
    )

    constraints: Annotated[ConstraintList | None, Field(json_schema_extra=_remove_null_choice)] = (
        None
    )
    """Ahead of ``operations``, whose check reads it."""
    operations: list[ComponentOperation]
    title: VersionTitle | None = None
    description: StorableText | None = None

    @field_validator("constraints", mode="before")
    @classmethod
    def _validate_constraints_not_null(cls, constraints: object) -> object:
        if constraints is None:
            raise ValueError("constraints may be left out, but not sent as null")
        return constraints

    @field_validator("operations")
    @classmethod
    def _validate_operations_or_constraints(
        cls, operations: list[ComponentOperation], info: ValidationInfo
    ) -> list[ComponentOperation]:
        # A list that failed its own check is absent from `info.data`, and refused already.
        if not operations and "constraints" in info.data and info.data["constraints"] is None:
            raise PydanticCustomError(
                "too_short",
                "List should have at least {min_length} item after validation, not {actual_length}",
                {"field_type": "List", "min_length": 1, "actual_length": 0},
            )
        return operations


class ComponentDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version_id: Annotated[str, Field(min_length=1, pattern=r"^[^@]")]
    """A stored version: a leading `@` is a reserved name such as `@latest`."""
    operations: list[ComponentOperation]


class ConstraintCheckRequest(NetworkConstraints):
    draft: ComponentDraft | None = None


class VersionRestore(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: VersionTitle | None = None
    description: StorableText | None = None


class NetworkCopy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: AddressableName
    project: AddressableName | None = None
    version_id: Annotated[str, Field(min_length=1)] | None = None
    title: VersionTitle | None = None
    description: StorableText | None = None


class ComponentOutputs(BaseModel):
    status: NetworkStatus
    values: dict[str, dict[str, float]]
    series: dict[str, dict[str, int]]


class ComponentPage(BaseModel):
    version_id: str
    items: list[ComponentBody]
    total: int
    limit: int | None
    offset: int
    outputs: Annotated[
        ComponentOutputs | SkipJsonSchema[None], Field(exclude_if=lambda held: held is None)
    ] = None


ColumnValues = list[bool | int | float | str | None]
"""One attribute's value for each component of a page, in the order of ``name``.

A number, a text or a boolean is the component's own value. ``"Series"`` and ``"Curve"``
say that the component holds a value of a shape a column cannot carry, and ``"Infinity"``,
``"-Infinity"`` and ``"NaN"`` spell a number JSON cannot carry, as an ``ExtendedFloat``
does. A null says that the component holds no value of the attribute, or holds one whose
type is not the attribute's.
"""


class ComponentTypeColumns(BaseModel):
    name: list[str]
    columns: dict[str, ColumnValues]
    total: int


class ComponentColumns(BaseModel):
    version_id: str
    types: dict[str, ComponentTypeColumns]
    """One section for each url token the request named."""

    limit: int | None
    offset: int
    aggregates: Annotated[
        dict[str, dict[str, dict[str, dict[str, float | None]]]] | SkipJsonSchema[None],
        Field(exclude_if=lambda held: held is None),
    ] = None
    """Keyed aggregate, then url token, then attribute, then component name. Absent where
    the request asked for no aggregate."""


class WriteWarning(BaseModel):
    type: str
    location: str
    message: str


class LocatedMessage(BaseModel):
    type: str
    component_type: str | None
    name: str | None
    attribute: str | None
    message: str


class TimestepsSliceWrite(NetworkVersion):
    warnings: list[WriteWarning]


class RemovedComponent(BaseModel):
    type: str
    """The url token, as in an item route's path."""

    name: str


class ComponentWrite(BaseModel):
    version_id: str
    component: ComponentBody | None
    warnings: list[WriteWarning]
    removed: list[RemovedComponent]


class ComponentBatchWrite(BaseModel):
    version_id: str
    components: list[ComponentBody | None]
    """One per operation, in order: the component as that operation left it, or None for
    a delete."""

    warnings: list[WriteWarning]
    removed: list[RemovedComponent]
    """Every component the batch deleted, in operation order, each cascade after the
    component its operation named."""


class ComponentReferrer(BaseModel):
    type: str
    """The url token, as in an item route's path."""

    name: str
    attribute: str


class ComponentReferrers(BaseModel):
    version_id: str
    required: list[ComponentReferrer]
    cascade: list[RemovedComponent]
    """What a delete with cascade removes besides the component itself, in the order its
    ``removed`` lists them."""

    advisory: list[ComponentReferrer]
    """Every referrer that is not required, which a delete keeps, naming nothing."""


class Framework(BaseModel):
    name: str
    version: str | None
    revision: str
    component_type_count: int
    supports_constraints: bool


class ConstraintQuantity(BaseModel):
    name: str
    kind: AttributeKind
    filter_keys: list[str]


class ConstraintVocabulary(BaseModel):
    quantities: list[ConstraintQuantity]
    filter_keys: list[str]
    measure_keys: list[str]


class MeasureDescription(BaseModel):
    name: str
    arguments: list[str]
    description: str
    unit: str
    dimensions: list[Dimension]
    component_types: list[str] | None


class FrameworkMeasures(BaseModel):
    measures: list[MeasureDescription]
    built_ins: list[MeasureDescription]


class FigureDescription(BaseModel):
    name: str
    expression: str
    unit: str
    is_result_figure: bool
    group_by: str | None
    aggregate: Aggregate | None
    hash: str
    """The digest the stored figure of this expression carries, so a client can tell a
    figure worked out from this definition from one a release left behind."""
    component_tokens: list[str]


class FrameworkFigures(BaseModel):
    figures: list[FigureDescription]


class FrameworkPage(BaseModel):
    items: list[Framework]


class ViewPresetPage(BaseModel):
    items: list[ViewPreset]


class ViewPage(BaseModel):
    items: list[View]
    total: int


class ViewOrder(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ids: list[Annotated[str, Field(min_length=1)]]


class Capability(BaseModel):
    is_available: bool
    reason: CapabilityReason
    detail: str


class NetworkFileFormat(BaseModel):
    format: str
    framework: str
    title: str
    file_extension: str
    can_import: bool
    can_export: bool


class NetworkFilesCapability(Capability):
    formats: list[NetworkFileFormat]


class Capabilities(BaseModel):
    network_history: Capability
    run_measures: Capability
    workflow_runs: Capability
    run_history: Capability
    network_files: NetworkFilesCapability
    mcp_server: Capability


class NewerRelease(BaseModel):
    version: str
    tag: str
    url: str


class AppVersion(BaseModel):
    version: str
    channel: ReleaseChannel
    newer_release: NewerRelease | None


class ComponentTypeSection(BaseModel):
    slug: TypeSection
    rank: int


class ComponentTypeDisplay(BaseModel):
    glyph: TypeGlyph
    rank: int
    visibility: TypeVisibility
    section: ComponentTypeSection
    parent: str | None


class ComponentTypeSummary(BaseModel):
    component_type: str
    url_token: str
    description: OptInDescription = None
    field_count: int
    display: ComponentTypeDisplay


class ComponentTypeSummaryPage(BaseModel):
    items: list[ComponentTypeSummary]


class StandardType(BaseModel):
    name: str
    values: dict[str, bool | int | float | str]


class StandardTypePage(BaseModel):
    items: list[StandardType]


class SolveOption(ModelSolveOption):
    description: OptInDescription = None  # type: ignore[assignment]
    group: SolveOptionGroup


class SolveOptionPage(BaseModel):
    items: list[SolveOption]


class RunMethod(BaseModel):
    name: str
    label: str
    description: OptInDescription = None
    preconditions: list[str]
    writes: MethodWrites
    has_objective: bool
    options: list[SolveOption]


class RunMethodPage(BaseModel):
    items: list[RunMethod]


class NetworkMethod(BaseModel):
    name: str
    is_available: bool
    reason: str | None
    detail: str


class NetworkMethodPage(BaseModel):
    version_id: str
    items: list[NetworkMethod]


class CurveSupport(BaseModel):
    x: str
    scaled_by: str | None
    one_sign: bool


class FieldReference(BaseModel):
    kind: ReferenceKind
    component_types: list[str]
    type_from_field: str | None
    component_type: str | None
    strength: ReferenceStrength | None
    also_catalogue: bool


class FieldDescription(BaseModel):
    name: str
    display_name: str
    description: OptInDescription = None
    value_type: ValueType
    unit: str | None
    default: MetadataValue | None
    required: bool | None
    series_support: SeriesSupport
    is_output: bool
    kind: AttributeKind
    curve: CurveSupport | None
    references: FieldReference | None
    default_rank: int | None
    group: ParameterGroup | None
    paired_input: str | None


class PortFamily(BaseModel):
    name: str
    base: str
    input: bool
    pattern: str
    members: str
    references: FieldReference | None


class IncomingReference(BaseModel):
    component_type: str
    field: str
    pattern: str | None


class ComponentTypeDescription(BaseModel):
    component_type: str
    url_token: str
    description: OptInDescription = None
    display: ComponentTypeDisplay
    fields: list[FieldDescription]
    port_families: list[PortFamily]
    referenced_by: list[IncomingReference]


class RunCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    method: str | None = None
    solve_params: dict[str, JsonValue] = {}


class Run(BaseModel):
    id: str
    status: RunStatus
    error: str | None = None
    failure_reason: FailureReason | None = None
    network: NetworkRef | None = None
    output_version_id: str | None = None
    submitted_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    objective: ExtendedFloat | None = None
    solve_seconds: float | None = None
    method: str
    solve_params: dict[str, JsonValue]
    warnings: list[RunWarning]
    facts: list[RunFact]


class RunPage(BaseModel):
    items: list[Run]
    total: int
    limit: int
    offset: int


class RunLogAttempt(BaseModel):
    job_id: str
    attempt: int
    restart: int


class RunLogPage(BaseModel):
    lines: list[RunLogLine]
    next_after: int | None
    complete: bool
    attempt: RunLogAttempt | None


class NetworkImport(BaseModel):
    id: str
    status: ImportStatus
    phase: ImportPhase | None = None
    project: str
    name: str
    framework: str
    format: str
    file_name: str
    submitted_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    error: str | None = None
    failure_reason: ImportFailureReason | None = None
    load_failure_reason: LoadFailureReason | None = None
    network: Network | None = None
    problems: list[LocatedMessage]
    warnings: list[LocatedMessage]
    dropped_warnings: int


class NetworkExport(BaseModel):
    id: str
    status: ExportStatus
    project: str
    name: str
    version_id: str
    framework: str
    format: str
    file_name: str
    has_file: bool
    submitted_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    error: str | None = None
    failure_reason: ExportFailureReason | None = None
    problems: list[LocatedMessage]


class WorkflowRun(BaseModel):
    id: str
    name: str | None
    project: str | None
    workflow_version_id: str | None
    status: WorkflowRunStatus
    note: str | None
    is_cancel_requested: bool
    submitted_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    expires_at: datetime | None


# The route expands `values` as keywords beside these three and the workflow the call is
# bound to, so a value of any of these names would collide and raise TypeError before any
# validation could answer for it.
_RUN_KEYWORDS: Final = frozenset({"self", "solve_params", "idempotency_key", "up_to"})


def _validate_no_reserved_value_name(values: dict[str, JsonValue]) -> dict[str, JsonValue]:
    reserved = sorted(_RUN_KEYWORDS.intersection(values))
    if reserved:
        raise ValueError(f"a value may not be named {' or '.join(repr(n) for n in reserved)}")
    return values


class WorkflowRunCreate(BaseModel):
    """``values`` holds the value of each variable of the workflow, as JSON. A variable the
    body leaves out takes the workflow's own default, or, where the body names an earlier run,
    the value that run gave it. ``up_to`` names the step, the pass or the loop the run stops
    after. ``from_run_id`` with ``from_step_key`` start the run from a
    step of an earlier run, reusing what that run recorded before it (#1436 decision 7).

    A body that leaves ``solve_params`` out reuses the earlier run's, and one that gives an
    empty object clears them, so the two cannot share a default."""

    model_config = ConfigDict(extra="forbid")

    values: Annotated[dict[str, JsonValue], AfterValidator(_validate_no_reserved_value_name)] = {}
    solve_params: dict[str, dict[str, JsonValue]] | None = None
    up_to: str | None = None
    # The lookup takes this id as the body gives it, where a step key meets the graph first,
    # so a text column of PostgreSQL would be the first to refuse a NUL in it.
    from_run_id: StorableText | None = None
    from_step_key: str | None = None

    @model_validator(mode="after")
    def _validate_the_start_is_whole(self) -> WorkflowRunCreate:
        if (self.from_run_id is None) != (self.from_step_key is None):
            raise ValueError("from_run_id and from_step_key are given together or not at all")
        return self


class WorkflowRunPage(BaseModel):
    items: list[WorkflowRun]
    total: int
    limit: int
    offset: int


class Workflow(BaseModel):
    """One workflow of a project, stored or run or both.

    ``version`` is the current stored version, and is null for a workflow the server stores
    no version of: a run started from Python names its workflow, and the server stores
    nothing of it. ``latest_run`` is null for a stored workflow no run has started.
    """

    name: str
    version: StoredWorkflowVersion | None
    latest_run: WorkflowRun | None


class WorkflowPage(BaseModel):
    items: list[Workflow]


class WorkflowCopiedFrom(BaseModel):
    project: str
    workflow: str
    version_id: str


class StoredWorkflowVersion(BaseModel):
    """One version of a stored workflow. ``author`` is always null until the service has
    log-in: decision 9 of #1438."""

    version_id: str
    version_number: int
    title: str
    description: str
    author: str | None
    code_hash: str
    created_at: datetime
    parent_version_id: str | None
    restored_from: str | None
    copied_from: WorkflowCopiedFrom | None


class StoredWorkflowVersionPage(BaseModel):
    items: list[StoredWorkflowVersion]


class WorkflowVariableType(BaseModel):
    """``name`` is the name the JSON form carries, and ``label`` is what a modeller reads."""

    name: str
    label: str


class WorkflowVariableTypePage(BaseModel):
    items: list[WorkflowVariableType]


class WorkflowCheckRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    workflow: WorkflowForm


class WorkflowRefusal(BaseModel):
    """``step_id`` and ``parameter`` are the place the builder put on the refusal, and are
    null where it named neither."""

    message: str
    location: str
    step_id: str | None
    parameter: str | None


class WorkflowCheck(BaseModel):
    """One of the two is null: the builder stops at the first refusal, so a document it
    refuses has no code."""

    code: str | None
    refusal: WorkflowRefusal | None


class StoredWorkflow(BaseModel):
    """A stored workflow read at one version.

    ``code`` is the Python module the fluent API generates, and is the source of truth.
    ``workflow`` is that module read back into the JSON form, and is null when the stored
    code no longer reads back, with ``unreadable_reason`` saying why: decision 11 of
    #1438. ``code`` answers either way.
    """

    project: str
    name: str
    version: StoredWorkflowVersion
    version_count: int
    code: str
    workflow: WorkflowForm | None
    unreadable_reason: str | None


class StoredWorkflowCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: StorableText
    description: StorableText = ""
    workflow: WorkflowForm


class StoredWorkflowUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: StorableText
    description: StorableText = ""
    workflow: WorkflowForm


class StoredWorkflowRestore(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: StorableText | None = None


class StoredWorkflowCopy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    # The same pattern the restore segment and the version query carry: `@latest` here
    # would copy the current version with no `If-Match`, which answers 428.
    version_id: Annotated[str, Field(pattern=STORED_VERSION_PATTERN)] | None = None
    title: StorableText | None = None


class WorkflowRunStep(BaseModel):
    step_key: str
    status: StepStatus
    started_at: datetime
    finished_at: datetime | None
    detail: str | None
    item: JsonValue
    reused_from_run_id: str | None


class WorkflowRunStepPage(BaseModel):
    items: list[WorkflowRunStep]
    total: int
    limit: int
    offset: int


class WorkflowReportRow(BaseModel):
    """One branch of a branches step, or one pass of a loop over a list. ``values`` is empty
    for a row that did not succeed."""

    row_key: str
    status: StepStatus
    reason: str | None
    given: dict[str, JsonValue]
    values: dict[str, float]


class WorkflowReport(BaseModel):
    """The table that one collect step made: ``columns`` names the values that each row
    collected, in the order the rows gave them."""

    step_key: str
    columns: list[str]
    rows: list[WorkflowReportRow]


class WorkflowStepPage(BaseModel):
    items: list[WorkflowStepDescription]


class WorkflowRunGraph(BaseModel):
    id: str
    name: str | None
    project: str | None
    code: str
    workflow: WorkflowForm
    step_descriptions: dict[str, WorkflowStepDescription]
    values: dict[str, JsonValue]


class WorkflowRunNode(BaseModel):
    step_key: str
    step_id: str
    passes: list[int]
    status: NodeStatus
    detail: str | None


class WorkflowRunPass(BaseModel):
    loop_key: str
    passes: list[int]
    status: NodeStatus
    detail: str | None
    item: JsonValue


class WorkflowRunNodes(BaseModel):
    status: WorkflowRunStatus
    nodes: list[WorkflowRunNode]
    passes: list[WorkflowRunPass]


SeriesByComponent = dict[str, float | list[float]]
"""Component name to its output: one number for a constant, or one value per snapshot."""

SeriesByField = dict[str, SeriesByComponent]
"""Output field name to the components reporting it."""

OutputsByType = dict[str, SeriesByField]
"""Public component-type name to the fields its components report."""


InputSeriesByType = dict[str, dict[str, dict[str, list[ExtendedFloat]]]]
"""Url token, then attribute, then component name, then one value per timestep."""


class NetworkSeries(BaseModel):
    version_id: str
    timesteps: list[str]
    series: InputSeriesByType


class NetworkSeriesItem(BaseModel):
    version_id: str
    timesteps: list[str]
    values: list[ExtendedFloat]


SeriesLengthsByType = dict[str, dict[str, dict[str, int]]]
"""Url token, then attribute, then component name, then the count of values held."""


class NetworkSeriesIndex(BaseModel):
    version_id: str
    series: SeriesLengthsByType


class TimestepsSummary(BaseModel):
    count: int
    first: str | None
    last: str | None


# `from` is a Python keyword, so each field holding it, and its `to`, is named apart and
# published under its alias.
class TimestepsComparison(BaseModel):
    changed: bool
    """Whether the labels differ anywhere, which their count, first and last may not show."""

    from_timesteps: TimestepsSummary = Field(serialization_alias="from")
    to_timesteps: TimestepsSummary = Field(serialization_alias="to")


class DescriptionComparison(BaseModel):
    changed: bool
    from_description: str = Field(serialization_alias="from")
    to_description: str = Field(serialization_alias="to")


class ComparedComponent(BaseModel):
    name: str
    body: ComponentBody


class FieldChange(BaseModel):
    field: str
    from_value: Any = Field(serialization_alias="from")
    to_value: Any = Field(serialization_alias="to")


class ChangedComponent(BaseModel):
    name: str
    fields: list[FieldChange]


class ComponentTypeComparison(BaseModel):
    added: list[ComparedComponent]
    removed: list[ComparedComponent]
    changed: list[ChangedComponent]


class ComparedSeries(BaseModel):
    type: str
    """The url token, as in an item route's path."""

    attribute: str
    component: str
    length: int


class ChangedSeries(BaseModel):
    type: str
    attribute: str
    component: str
    from_length: int
    to_length: int


class SeriesComparison(BaseModel):
    added: list[ComparedSeries]
    removed: list[ComparedSeries]
    changed: list[ChangedSeries]


class ChangedConstraint(BaseModel):
    name: str
    fields: list[FieldChange]


class ConstraintComparison(BaseModel):
    added: list[Constraint]
    removed: list[Constraint]
    changed: list[ChangedConstraint]


class ChangedDerivedValue(BaseModel):
    name: str
    fields: list[FieldChange]


class DerivedValueComparison(BaseModel):
    added: list[DerivedValue]
    removed: list[DerivedValue]
    changed: list[ChangedDerivedValue]


class WeightingValue(BaseModel):
    value: float
    snapshots: int


class WeightingSummary(BaseModel):
    values: Annotated[list[WeightingValue], Field(max_length=5)]
    other_snapshots: int


class ComparedWeighting(BaseModel):
    name: str
    changed: bool
    from_summary: WeightingSummary = Field(serialization_alias="from")
    to_summary: WeightingSummary = Field(serialization_alias="to")


class SnapshotWeightingsComparison(BaseModel):
    changed: bool
    weightings: list[ComparedWeighting]


class ComparisonSummary(BaseModel):
    added: int
    removed: int
    changed: int


class NetworkVersionComparison(BaseModel):
    from_version: NetworkVersion = Field(serialization_alias="from")
    to_version: NetworkVersion = Field(serialization_alias="to")
    timesteps: TimestepsComparison
    description: DescriptionComparison
    components: dict[str, ComponentTypeComparison]
    series: SeriesComparison
    constraints: ConstraintComparison
    derived_values: DerivedValueComparison
    snapshot_weightings: SnapshotWeightingsComparison
    summary: ComparisonSummary
    """Components only, across every type."""


# Never validated: `update_network_series` reads its body as bytes. It exists so the
# served description files the schema that route's body names.
class SeriesPatch(RootModel[dict[str, dict[str, dict[str, list[ExtendedFloat] | None]]]]):
    pass


# Never validated either: `write_network_series_item` reads its body as bytes.
class SeriesValues(BaseModel):
    model_config = ConfigDict(extra="forbid")

    values: list[ExtendedFloat] = Field(min_length=1)


# `edit_components` reads its form as it streams, so no model describes it. A part other
# than these two is skipped, so the schema admits extra members.
_COMPONENT_BATCH_WITH_SERIES = {
    "type": "object",
    "required": ["batch"],
    "properties": {
        "batch": {"$ref": _COMPONENT_REF.format(model="ComponentBatch")},
        "series": {"$ref": _COMPONENT_REF.format(model="SeriesPatch")},
    },
}


def build_streamed_body_schemas() -> dict[str, Any]:
    return {
        "SeriesPatch": SeriesPatch.model_json_schema(ref_template=_COMPONENT_REF),
        "SeriesValues": SeriesValues.model_json_schema(ref_template=_COMPONENT_REF),
        "ComponentBatchWithSeries": _COMPONENT_BATCH_WITH_SERIES,
    }


class RunResults(BaseModel):
    # No defaults: the contract requires all four, and a default would leave them out of
    # the generated schema's required list.
    run_id: str
    objective: float | None
    snapshots: list[str]
    outputs: OutputsByType
    constraints: list[ConstraintResult] = []
    global_constraints: list[GlobalConstraintResult] = []


class DerivedValueCellRow(BaseModel):
    """As a constraint's ``CellRow``, where a cell holding no value, such as a
    component the version lacks, is null."""

    component_type: str | None
    component: str | None
    total: ExtendedFloat | None
    values: list[ExtendedFloat | None] | None


class DerivedValueCells(BaseModel):
    dimensions: list[Dimension]
    rows: list[DerivedValueCellRow]


class DerivedValueResult(BaseModel):
    name: str
    expression: str
    unit: str
    description: str
    value: DerivedValueCells | None
    """Null where ``problem`` says why the value could not be worked out."""
    problem: ConstraintCheckProblem | None


class DerivedValueResults(BaseModel):
    version_id: str
    """The version whose results were read."""
    authoring_run_id: str | None
    timesteps: list[str]
    derived_values: list[DerivedValueResult]
    measures_computing: list[str]
    """As ``RunMeasures`` says, read for a run; empty when read for a network's version."""
    measures_unavailable: list[UnavailableMeasure]
    """As ``RunMeasures`` says, read for a run; empty when read for a network's version."""
    is_live: bool
    """Whether the version's components times its timesteps is within
    ``http_server.live_evaluation_max_values`` and its components within
    ``http_server.live_evaluation_max_components``, so a client may work out a draft on each
    pause in typing."""


class ExpressionPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: ExpressionMode
    reference: Annotated[StorableText, Field(min_length=1)]
    limit: Annotated[int, Field(ge=1, le=100)] = 5
    draft: ComponentDraft | None = None


class TimeWindow(BaseModel):
    model_config = ConfigDict(extra="forbid")

    offset: Annotated[int, Field(ge=0)] = 0
    limit: Annotated[int, Field(ge=1)] | None = None
    bucket_starts: Annotated[list[Annotated[int, Field(ge=0)]], Field(min_length=1)] | None = None


class GroupLimit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    count: Annotated[int, Field(ge=1)]
    other: bool = False


class ValueQuery(QueryBody):
    time: TimeWindow | None = None
    limits: dict[str, GroupLimit] = {}
    split_by_sign: bool = False
    page_conditions: list[FilterCondition] = []


class ReducedTime(BaseModel):
    offset: int
    limit: int
    reduced_by: OverTime
    starts: list[int] | None


class GroupKey(BaseModel):
    by: str
    values: list[str | None]
    total: int
    has_other: bool


class GroupedSeries(BaseModel):
    groups: list[int]
    values: list[ExtendedFloat | None]
    negative: list[ExtendedFloat | None] | None

    # Pydantic writes a non-finite float as null, which here means "no value".
    @field_validator("values", "negative", mode="before")
    @classmethod
    def _encode_non_finite(cls, values: object) -> object:
        if isinstance(values, NumberRow):
            values = values.list_numbers()
        if not isinstance(values, list | tuple):
            return values
        return [normalise_extended_float(value) for value in values]


class GroupedColumn(BaseModel):
    expression: str
    unit: str | None
    component_types: list[str]
    series: list[GroupedSeries]
    time: ReducedTime | None


class GroupedValues(BaseModel):
    version_id: str
    results_run_id: str | None
    expression: str
    unit: str | None
    varies_over_time: bool
    component_types: list[str]
    aggregate: Aggregate
    time: ReducedTime | None
    keys: list[GroupKey]
    series: list[GroupedSeries]
    ignored_page_keys: list[str]
    columns: list[GroupedColumn]


class PreviewedComponent(BaseModel):
    component_type: str
    component: str


class ExpressionPreview(BaseModel):
    version_id: str
    """The version read: with a draft, the version it names; otherwise, in the derived
    mode, the one holding the latest results where there is one."""
    timesteps: list[str]
    matched: int
    components: list[PreviewedComponent]
    value: DerivedValueCells | None
    """Null for a selection, and for a variable or a result in a constraint or before a
    solve."""
    problem: ConstraintCheckProblem | None


class MeasureQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")

    measures: list[str] = []
    group_by: list[str] = [COMPONENT_TYPE_KEY, COMPONENT_KEY]
    filters: dict[str, list[str]] = {}
    over_time: bool = False


class MeasureRow(BaseModel):
    group: dict[str, str | None]
    total: float
    values: list[float] | None


class MeasureValues(BaseModel):
    name: str
    unit: str
    dimensions: list[str]
    rows: list[MeasureRow]


class UnavailableMeasure(BaseModel):
    name: str
    reason: UnavailableMeasureReason
    detail: str


class RunMeasures(BaseModel):
    run_id: str
    timesteps: list[str]
    group_by: list[str]
    measures: list[MeasureValues]
    measures_computing: list[str]
    """The measures the run's framework declares that its version does not hold yet. The
    measures backfill adds them; until then each answers no rows."""
    measures_unavailable: list[UnavailableMeasure]
    """The measures the run's version does not hold that the backfill could not work out,
    and will not try again until the application changes how measures are worked out."""


class RunComparisonQuery(MeasureQuery):
    runs: Annotated[list[str], Field(min_length=2, max_length=10)]

    @field_validator("runs")
    @classmethod
    def _validate_distinct_runs(cls, runs: list[str]) -> list[str]:
        repeated = [run for run, count in Counter(runs).items() if count > 1]
        if repeated:
            raise ValueError(f"each run is compared once: {', '.join(map(repr, repeated))}")
        return runs


class ComparedRun(BaseModel):
    run: Run
    framework: str
    version_id: str
    measures_computing: list[str]
    measures_unavailable: list[UnavailableMeasure]


class ComparedMeasureCell(BaseModel):
    total: float
    values: list[float] | None


class ComparedMeasureRow(BaseModel):
    group: dict[str, str | None]
    cells: list[ComparedMeasureCell | None]


class ComparedMeasure(BaseModel):
    name: str
    units: list[str]
    dimensions: list[str]
    absent_from: list[str]
    rows: list[ComparedMeasureRow]


class ComparedDerivedValue(BaseModel):
    name: str
    results: list[DerivedValueResult | None]


class RunComparison(BaseModel):
    runs: list[ComparedRun]
    timesteps: list[str] | None
    group_by: list[str]
    measures: list[ComparedMeasure]
    derived_values: list[ComparedDerivedValue]


class PreviewTable(BaseModel):
    name: str
    columns: list[str]
    rows: list[list[JsonValue]]
    row_count: int


class StepPreview(BaseModel):
    step_key: str
    value: JsonValue
    is_cut: bool
    tables: list[PreviewTable]


def _validate_step_key(step_key: str) -> str:
    """A step key becomes the segments of an object key, so a key no object store can hold
    answers 422 at the field rather than 500 from the reader."""
    try:
        ObjectKey(step_key)
    except InvalidObjectKeyError as error:
        raise ValueError(str(error)) from error
    return step_key


StepKey = Annotated[str, Field(min_length=1), AfterValidator(_validate_step_key)]
"""One step of a run, as `<loop key>/<pass>/` for each loop around it and then the step id."""


class NetworkReference(BaseModel):
    # AddressableName, not ProjectName: the reference carries the reserved token for the
    # unassigned project, which a project name may not be.
    project: AddressableName
    name: AddressableName
    version_id: str | None = None


class SaveStepOutputRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    step_key: StepKey
    as_new_version_of: NetworkReference | None = None
    as_new_network: NetworkReference | None = None
    title: Annotated[StorableText, Field(min_length=1)] = SAVE_TITLE

    @model_validator(mode="after")
    def _validate_exactly_one_target(self) -> SaveStepOutputRequest:
        named = [self.as_new_version_of, self.as_new_network]
        if len([target for target in named if target is not None]) != 1:
            raise ValueError("give exactly one of as_new_version_of and as_new_network")
        return self

    @model_validator(mode="after")
    def _validate_a_new_network_names_no_version(self) -> SaveStepOutputRequest:
        """The save raises for this too, with an error no problem type names, so the answer
        would be 500 rather than the validation problem."""
        if self.as_new_network is not None and self.as_new_network.version_id is not None:
            raise ValueError("as_new_network names a version, and a new network has none")
        return self


class SavedStepOutput(BaseModel):
    workflow_run_id: str
    step_key: str
    network: NetworkReference
    saved_at: datetime


class SavedStepOutputPage(BaseModel):
    items: list[SavedStepOutput]
    total: int
    limit: int | None
    offset: int
