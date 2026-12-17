from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol, cast

from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.types import ExceptionHandler
from tz_ps_datawarehouse import (
    ComponentsChangeRefusedError,
    CorruptRecordError,
    ExportNotFoundError,
    IdempotencyConflictError,
    ImportNotFoundError,
    MisindexedValuesError,
    NetworkAlreadyExistsError,
    NetworkRenameNotSupportedError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectHasWorkflowsError,
    RunNotFoundError,
    RunValuesNotKeptError,
    SeriesChangeRefusedError,
    StorageUnwritableError,
    UnknownResultError,
    VersionConflictError,
    ViewChangedError,
    WorkflowAlreadyExistsError,
    WorkflowChangedError,
    WorkflowNotFoundError,
    WorkflowRunInProgressError,
    WorkflowRunNotFoundError,
)
from tz_ps_models import (
    ConstraintProblem,
    ConstraintsNotSupportedError,
    InvalidConstraintsError,
    InvalidDerivedValuesError,
    InvalidDimensionsError,
    InvalidNetworkValuesError,
    InvalidSnapshotWeightingsError,
    InvalidSolveParamsError,
    LabelRequiredError,
    MethodNotApplicableError,
    UnknownAttributeError,
    UnknownComponentTypeError,
    UnknownDimensionError,
    UnknownFrameworkError,
    UnknownLabelError,
    UnknownMethodError,
    ValueCountError,
    ValueShapeError,
)
from tz_ps_runner import (
    ResultNotStoredError,
    RunCancelledError,
    RunFinishedError,
    RunNotFinishedError,
    RunWritingResultsError,
    RunWroteNoResultsError,
)
from tz_ps_workflow import (
    DuplicateStepNameError,
    EarlierOutputNotFoundError,
    EarlierRunNotEndedError,
    EarlierRunNotStoredError,
    EarlierRunOfAnotherWorkflowError,
    InvalidRunValuesError,
    NetworkNotInOutputError,
    StepKeyNotFoundError,
    StepOutputExpiredError,
    StepOutputNotKeptError,
    StepOutputNotRecordedError,
    StepPackageBrokenError,
    StepPreviewNotFoundError,
    UnannouncedStepModuleError,
    UnknownStepError,
)

from tz_ps_conductor import (
    ComponentHasReferrersError,
    ComponentNotFoundError,
    CurrentVersionCannotBeDeletedError,
    DuplicateComponentError,
    FileTooLargeError,
    ImportFinishedError,
    InvalidComponentAttributesError,
    LastVersionError,
    MalformedSeriesChangeError,
    NetworkNotFoundError,
    ProjectMismatchError,
    ProjectNotFoundError,
    SeriesNotFoundError,
    TimestepsHaveSeriesError,
    TimestepsSliceRefusedError,
    UnknownExportFormatError,
    UnknownFileFormatError,
    UnsupportedImportFileError,
    VersionHasDerivedVersionsError,
    VersionNotFoundError,
)
from tz_ps_conductor.errors import (
    ExportFileGoneError,
    ExportFinishedError,
    ExportNotSucceededError,
    InvalidFormulaError,
    InvalidLabelRemovalError,
    InvalidValueQueryError,
    LastViewError,
    NetworkNotSolvedError,
    QueryTooLargeError,
    TooManyLabelsError,
    TooManyViewsError,
    ViewAlreadyExistsError,
    ViewNotFoundError,
    ViewOrderMismatchError,
    ViewTooLargeError,
)
from tz_ps_http.correlation import get_correlation_id
from tz_ps_http.errors import (
    ComponentNameReservedError,
    ComponentTypeMismatchError,
    ComponentTypeNotFoundError,
    FrameworkNotFoundError,
    InvalidWorkflowError,
    PreconditionFailedError,
    PreconditionRequiredError,
    UnreadableWorkflowError,
    UnreportableObjectiveError,
    UnsupportedMediaTypeError,
    WorkflowRunUnreadableError,
)
from tz_ps_http.schemas import PROBLEM_JSON, LocatedError, PositionedError

logger = logging.getLogger(__name__)


def _build_detail(exc: Exception) -> str:
    # The warehouse errors subclass KeyError, whose __str__ is repr(args[0]); str(exc)
    # would quote and escape the message a second time on the wire.
    if isinstance(exc, KeyError) and exc.args:
        return str(exc.args[0])
    return str(exc)


class _NamesARecord(Protocol):
    """What ``CorruptRecordError`` publishes: the record's key, when it has one.

    What could not be read is on the error as well, but it may be server layout,
    so nothing here reads it."""

    @property
    def identity(self) -> str | None: ...


class _CarriesRunId(Protocol):
    """The shape of the errors that know which run they are about.

    An exception handler is only ever handed a plain ``Exception``, so the functions
    below cannot read ``run_id`` off it without help. ``RunNotFoundError``,
    ``RunNotFinishedError``, ``RunCancelledError``, ``RunFinishedError``,
    ``RunWritingResultsError`` and ``ResultNotStoredError`` set ``run_id`` in their
    ``__init__`` and are the only errors routed to those functions, so the cast below is
    always safe.
    """

    run_id: str


def _unreadable_record(exc: Exception) -> str:
    # `identity` is None when the error names a filesystem path, which is server
    # layout and must not be published. What could not be read is in the log
    # either way.
    identity = cast(_NamesARecord, exc).identity
    if identity is None:
        return "a stored network cannot be read by this version of the model"
    return f"the stored network {identity!r} cannot be read by this version of the model"


def _no_such_run(exc: Exception) -> str:
    return f"no run with id {cast(_CarriesRunId, exc).run_id!r}"


def _build_run_has_no_results_detail(exc: Exception) -> str:
    return f"run {cast(_CarriesRunId, exc).run_id!r} has no results"


def _build_run_was_cancelled_detail(exc: Exception) -> str:
    return f"run {cast(_CarriesRunId, exc).run_id!r} was cancelled, so it has no results"


def _build_run_wrote_no_results_detail(exc: Exception) -> str:
    return str(exc)


def _build_run_has_finished_detail(exc: Exception) -> str:
    return f"run {cast(_CarriesRunId, exc).run_id!r} has finished, so it cannot be cancelled"


def _build_run_is_writing_results_detail(exc: Exception) -> str:
    return (
        f"run {cast(_CarriesRunId, exc).run_id!r} is writing its results, so it cannot be cancelled"
    )


def _build_result_not_stored_detail(exc: Exception) -> str:
    return (
        f"run {cast(_CarriesRunId, exc).run_id!r} writes its result to a handover, not to a version"
    )


def _results_cannot_be_read(_exc: Exception) -> str:
    return "the run succeeded, but its results cannot be read"


def _network_not_solved(exc: Exception) -> str:
    # ``str(exc)`` may also carry a remedy written for a Python caller, which has no
    # equivalent on this route: only the summary belongs on the wire.
    return cast(NetworkNotSolvedError, exc).summary


def _build_output_not_kept_detail(exc: Exception) -> str:
    # ``str(exc)`` names an object store key, which is server layout, and tells a Python
    # caller to save an output; the request already names the run and the step.
    return "the run kept no network of this step, so there is none to read"


def _build_outputs_expired_detail(exc: Exception) -> str:
    # ``str(exc)`` tells a Python caller to save an output, which this route cannot do.
    return "the outputs of this run were deleted a cache time after their last use"


def _current_version(exc: Exception) -> str:
    # ``str(exc)`` tells a Python caller to call update(), which this route has no
    # equivalent of.
    refused = cast(CurrentVersionCannotBeDeletedError, exc)
    return (
        f"version {refused.version_id!r} is the current version of network "
        f"{refused.key.name!r} and cannot be deleted"
    )


def _storage_is_not_writable(_exc: Exception) -> str:
    # The error names a path on the server's filesystem, which RFC 9457's security
    # considerations keep off the wire.
    return "the server cannot write to its storage"


def _build_no_members(_exc: Exception) -> dict[str, Any]:
    return {}


def _build_attribute_location(attribute: str) -> tuple[str, ...]:
    """Empty where a framework refused the body rather than one field, which leaves the
    location as plain "body" instead of the "body." an empty segment would make."""
    return (attribute,) if attribute else ()


def _build_failing_attributes(exc: Exception) -> dict[str, Any]:
    """The same `errors` member FastAPI's own validation handler writes."""
    failures = cast(
        InvalidComponentAttributesError | ValueShapeError | ValueCountError, exc
    ).failures
    errors = [
        LocatedError(
            location=build_location(("body", *_build_attribute_location(failure.attribute))),
            message=failure.message,
        )
        for failure in failures
    ]
    return {"errors": [error.model_dump() for error in errors]} if errors else {}


def _build_workflow_fault(exc: Exception) -> dict[str, Any]:
    """One `LocatedError` naming the path in the document, under `body.workflow`, so a
    client points at the node the builder refused. A location that already starts at the
    body names a field of a request that carries no document, such as a copy's
    destination name."""
    refusal = cast(InvalidWorkflowError, exc)
    held = (
        (refusal.location,)
        if refusal.location.startswith("body.")
        else ("body", "workflow", refusal.location)
    )
    located = LocatedError(location=build_location(held), message=str(refusal))
    return {"errors": [located.model_dump()]}


def _build_refused_series(exc: Exception) -> dict[str, Any]:
    """The location is the series' own identifier, because a series is not a body field
    with a path to name."""
    errors = [
        LocatedError(location=refused.identifier, message=refused.reason)
        for refused in cast(SeriesChangeRefusedError, exc).refused
    ]
    return {"errors": [error.model_dump() for error in errors]}


def _build_required_referrers(exc: Exception) -> dict[str, Any]:
    refused = cast(ComponentHasReferrersError, exc)
    errors = [
        LocatedError(
            location=referrer.location,
            message=f"requires {refused.component.component_type} {refused.component.name!r}",
        )
        for referrer in refused.referrers
    ]
    return {"errors": [error.model_dump() for error in errors]}


# One per series, so a network of thousands of series still answers a small document;
# `detail` gives the whole count.
SERIES_IN_THE_WAY_LISTED = 20


def _series_in_the_way(exc: Exception) -> str:
    count = len(cast(TimestepsHaveSeriesError, exc).series)
    listed = min(count, SERIES_IN_THE_WAY_LISTED)
    return (
        f"the network holds {count} input series aligned to its timesteps, so the axis "
        f"can only be sliced until they are removed; {listed} of them are listed in errors"
    )


def _build_series_in_the_way(exc: Exception) -> dict[str, Any]:
    series = cast(TimestepsHaveSeriesError, exc).series[:SERIES_IN_THE_WAY_LISTED]
    errors = [
        LocatedError(location=identity.identifier, message="holds a series on the timesteps")
        for identity in series
    ]
    return {"errors": [error.model_dump() for error in errors]}


def _build_refused_timesteps(exc: Exception) -> dict[str, Any]:
    errors = [
        LocatedError(
            location=build_location(
                ("body", "keep") if refused.position is None else ("body", "keep", refused.position)
            ),
            message=refused.reason,
        )
        for refused in cast(TimestepsSliceRefusedError, exc).refused
    ]
    return {"errors": [error.model_dump() for error in errors]}


def _build_invalid_network_values_detail(exc: Exception) -> str:
    return cast(InvalidNetworkValuesError, exc).summary


def _build_network_values_problems(exc: Exception) -> dict[str, Any]:
    errors = [
        LocatedError(location=problem.location, message=problem.message)
        for problem in cast(InvalidNetworkValuesError, exc).problems
    ]
    return {"errors": [error.model_dump() for error in errors]}


def _build_invalid_constraints_detail(exc: Exception) -> str:
    return cast(InvalidConstraintsError, exc).summary


def _build_constraint_problems(exc: Exception) -> dict[str, Any]:
    problems = cast(InvalidConstraintsError, exc).problems
    return {"errors": [_build_constraint_error(problem).model_dump() for problem in problems]}


def _build_refused_value_query(exc: Exception) -> dict[str, Any]:
    refused = cast(InvalidValueQueryError, exc)
    error = LocatedError(location=f"body.{refused.field}", message=str(refused))
    return {"errors": [error.model_dump()]}


def _build_refused_view_order(exc: Exception) -> dict[str, Any]:
    return {"errors": [LocatedError(location="body.ids", message=str(exc)).model_dump()]}


def _build_invalid_derived_values_detail(exc: Exception) -> str:
    return cast(InvalidDerivedValuesError, exc).summary


def _build_derived_value_problems(exc: Exception) -> dict[str, Any]:
    problems = cast(InvalidDerivedValuesError, exc).problems
    return {
        "errors": [
            _build_constraint_error(problem, "derived_values").model_dump() for problem in problems
        ]
    }


def _build_formula_problems(exc: Exception) -> dict[str, Any]:
    refused = cast(InvalidFormulaError, exc)
    error = _build_constraint_error(refused.problems[0]).model_copy(
        update={"location": f"body.{refused.field}"}
    )
    return {"errors": [error.model_dump()]}


def _build_constraint_error(
    problem: ConstraintProblem, listed: str = "constraints"
) -> LocatedError:
    location = build_location(("body", listed, problem.index, "expression"))
    if problem.position is None or problem.end is None:
        return LocatedError(location=location, message=problem.message)
    return PositionedError(
        location=location, message=problem.message, position=problem.position, end=problem.end
    )


def _build_snapshot_weighting_problems(exc: Exception) -> dict[str, Any]:
    errors = [
        LocatedError(location=problem.location, message=problem.message)
        for problem in cast(InvalidSnapshotWeightingsError, exc).problems
    ]
    return {"errors": [error.model_dump() for error in errors]}


def _build_dimension_problems(exc: Exception) -> dict[str, Any]:
    errors = [
        LocatedError(location=problem.location, message=problem.message)
        for problem in cast(InvalidDimensionsError, exc).problems
    ]
    return {"errors": [error.model_dump() for error in errors]}


REMOVED_LABELS_LOCATION = "body.removed_labels"


def _build_label_removal_problems(exc: Exception) -> dict[str, Any]:
    errors = [
        LocatedError(location=REMOVED_LABELS_LOCATION, message=problem.message)
        for problem in cast(InvalidLabelRemovalError, exc).problems
    ]
    return {"errors": [error.model_dump() for error in errors]}


def _build_refused_solve_params_detail(exc: Exception) -> str:
    count = len(cast(InvalidSolveParamsError, exc).failures)
    return f"the solve params hold {count} problem{'' if count == 1 else 's'}"


def _build_refused_solve_params(exc: Exception) -> dict[str, Any]:
    errors = [
        LocatedError(
            location=build_location(("body", "solve_params", failure.param)),
            message=failure.message,
        )
        for failure in cast(InvalidSolveParamsError, exc).failures
    ]
    return {"errors": [error.model_dump() for error in errors]}


def _build_live_workflow_run(exc: Exception) -> dict[str, Any]:
    return {"run_id": cast(WorkflowRunInProgressError, exc).run_id}


def _build_refused_run_values_detail(exc: Exception) -> str:
    count = len(cast(InvalidRunValuesError, exc).failures)
    return f"the run values hold {count} problem{'' if count == 1 else 's'}"


def _build_refused_run_values(exc: Exception) -> dict[str, Any]:
    errors = [
        LocatedError(
            location=build_location(("body", "values", failure.variable)),
            message=failure.message,
        )
        for failure in cast(InvalidRunValuesError, exc).failures
    ]
    return {"errors": [error.model_dump() for error in errors]}


def _build_method_not_applicable_detail(exc: Exception) -> str:
    return cast(MethodNotApplicableError, exc).reason.unmet_detail


def _build_method_not_applicable(exc: Exception) -> dict[str, Any]:
    refused = cast(MethodNotApplicableError, exc)
    return {"method": refused.method, "reason": refused.reason.name}


@dataclass(frozen=True)
class Problem:
    """How one kind of error is reported to the client, as an RFC 9457 problem document.

    ``slug`` is the problem type's identifier and is what clients match on; ``title`` is
    prose and may be reworded, so it must not be what ``type`` is derived from.
    ``members`` adds RFC 9457 extension members, which a client must ignore rather than
    reject when it does not recognise them.
    """

    status: int
    slug: str
    title: str
    detail: Callable[[Exception], str] = field(default=_build_detail)
    members: Callable[[Exception], dict[str, Any]] = field(default=_build_no_members)
    log_detail: Callable[[Exception], str] | None = None
    """The log line's text where ``detail`` is too short for an operator to act on."""

    def build_handler(self) -> ExceptionHandler:
        async def handle(request: Request, exc: Exception) -> JSONResponse:
            logged = None if self.log_detail is None else self.log_detail(exc)
            return self.respond(request, self.detail(exc), logged=logged, **self.members(exc))

        return handle

    def respond(
        self, request: Request, detail: str, *, logged: str | None = None, **members: Any
    ) -> JSONResponse:
        self.log(detail if logged is None else logged)
        return self.build_document(detail, get_correlation_id(request), **members)

    def log(self, detail: str) -> None:
        level = logging.ERROR if self.status >= 500 else logging.INFO
        logger.log(level, "%s %s: %s", self.status, self.slug, detail)

    def build_document(self, detail: str, correlation_id: str, **members: Any) -> JSONResponse:
        body = {
            "type": f"/problems/{self.slug}",
            "title": self.title,
            "status": self.status,
            "detail": detail,
            # Absolute and opaque, so it does not imply a /requests/{id} resource.
            "instance": f"urn:uuid:{correlation_id}",
            **members,
        }
        return JSONResponse(status_code=self.status, content=body, media_type=PROBLEM_JSON)


# Each of the four means one thing to a modeller: this server does not have the step.
_STEP_NOT_AVAILABLE = Problem(
    422, "step-not-available", "Step not available on this server", str, log_detail=str
)

PROBLEM_BY_ERROR: dict[type[Exception], Problem] = {
    NetworkNotFoundError: Problem(404, "network-not-found", "Network not found"),
    ProjectNotFoundError: Problem(404, "project-not-found", "Project not found"),
    VersionNotFoundError: Problem(404, "version-not-found", "Version not found"),
    ComponentNotFoundError: Problem(404, "component-not-found", "Component not found"),
    SeriesNotFoundError: Problem(404, "series-not-found", "Series not found"),
    RunNotFoundError: Problem(404, "run-not-found", "Run not found", _no_such_run),
    ImportNotFoundError: Problem(404, "import-not-found", "Import not found"),
    ExportNotFoundError: Problem(404, "export-not-found", "Export not found"),
    WorkflowRunNotFoundError: Problem(404, "workflow-run-not-found", "Workflow run not found"),
    FrameworkNotFoundError: Problem(404, "framework-not-found", "Framework not found"),
    ComponentTypeNotFoundError: Problem(
        404, "component-type-not-found", "Component type not found"
    ),
    DuplicateComponentError: Problem(409, "component-exists", "Component already exists"),
    ComponentHasReferrersError: Problem(
        409,
        "component-has-referrers",
        "Component is still required",
        members=_build_required_referrers,
    ),
    TimestepsHaveSeriesError: Problem(
        409,
        "timesteps-have-series",
        "Timesteps have series",
        _series_in_the_way,
        _build_series_in_the_way,
    ),
    # The labels are judged against the network's axis, so the body schema cannot refuse
    # them; reported as the schema's own refusals are, at the label.
    TimestepsSliceRefusedError: Problem(
        422,
        "validation-failed",
        "Validation failed",
        lambda _exc: "the request is not valid",
        _build_refused_timesteps,
    ),
    ViewNotFoundError: Problem(404, "view-not-found", "View not found"),
    ViewAlreadyExistsError: Problem(409, "view-exists", "View already exists"),
    ViewChangedError: Problem(
        412, "precondition-failed", "View changed since the revision the If-Match names"
    ),
    ViewTooLargeError: Problem(413, "view-too-large", "View too large"),
    TooManyViewsError: Problem(422, "too-many-views", "Too many views"),
    LastViewError: Problem(422, "last-view", "View is the network's only one"),
    ViewOrderMismatchError: Problem(
        422,
        "validation-failed",
        "Validation failed",
        lambda _exc: "the request is not valid",
        _build_refused_view_order,
    ),
    NetworkAlreadyExistsError: Problem(409, "network-exists", "Network already exists"),
    ProjectAlreadyExistsError: Problem(409, "project-exists", "Project already exists"),
    ProjectHasNetworksError: Problem(409, "project-has-networks", "Project still has networks"),
    ProjectMismatchError: Problem(409, "project-mismatch", "Network belongs to another project"),
    LastVersionError: Problem(409, "last-version", "Version is the network's only version"),
    CurrentVersionCannotBeDeletedError: Problem(
        409, "current-version", "Version is the network's current version", _current_version
    ),
    VersionHasDerivedVersionsError: Problem(
        409, "version-has-derived-versions", "Other versions derive from this version"
    ),
    VersionConflictError: Problem(409, "version-conflict", "Network changed during the write"),
    # A change built against the version a route read fits it, so a refusal means another
    # writer moved the network on before a write that takes no parent.
    ComponentsChangeRefusedError: Problem(
        409, "version-conflict", "Network changed during the write"
    ),
    IdempotencyConflictError: Problem(409, "idempotency-conflict", "Idempotency key already used"),
    RunNotFinishedError: Problem(
        409, "run-unfinished", "Run has no results", _build_run_has_no_results_detail
    ),
    RunCancelledError: Problem(
        409, "run-cancelled", "Run was cancelled", _build_run_was_cancelled_detail
    ),
    RunWroteNoResultsError: Problem(
        409, "run-wrote-no-results", "Run wrote no results", _build_run_wrote_no_results_detail
    ),
    RunFinishedError: Problem(
        409, "run-finished", "Run has finished", _build_run_has_finished_detail
    ),
    RunWritingResultsError: Problem(
        409,
        "run-writing-results",
        "Run is writing its results",
        _build_run_is_writing_results_detail,
    ),
    UnknownResultError: Problem(
        409, "results-expired", "Run results are no longer available", _results_cannot_be_read
    ),
    ResultNotStoredError: Problem(
        409, "result-not-stored", "Run result is not stored", _build_result_not_stored_detail
    ),
    NetworkNotSolvedError: Problem(
        409, "network-not-solved", "Network has no results", _network_not_solved
    ),
    UnreportableObjectiveError: Problem(
        409, "objective-unreportable", "Run objective cannot be reported"
    ),
    WorkflowRunUnreadableError: Problem(
        409, "workflow-run-unreadable", "The server cannot read the code of this run"
    ),
    StepOutputNotKeptError: Problem(
        409,
        "step-output-not-kept",
        "The run kept no output of this step",
        _build_output_not_kept_detail,
    ),
    StepPreviewNotFoundError: Problem(404, "step-preview-not-found", "This step has no preview"),
    StepOutputNotRecordedError: Problem(
        404, "step-output-not-recorded", "This step recorded no output"
    ),
    StepOutputExpiredError: Problem(
        410,
        "step-output-expired",
        "The outputs of this run are no longer available",
        _build_outputs_expired_detail,
    ),
    NetworkNotInOutputError: Problem(
        422, "network-not-in-output", "The output of this step holds no one network"
    ),
    MethodNotApplicableError: Problem(
        409,
        "method-not-applicable",
        "Method cannot run on this version",
        _build_method_not_applicable_detail,
        _build_method_not_applicable,
    ),
    InvalidComponentAttributesError: Problem(
        422,
        "invalid-component-attributes",
        "Invalid component attributes",
        members=_build_failing_attributes,
    ),
    ValueShapeError: Problem(
        422,
        "invalid-component-attributes",
        "Invalid component attributes",
        members=_build_failing_attributes,
    ),
    SeriesChangeRefusedError: Problem(
        422,
        "invalid-uploaded-series",
        "Invalid uploaded series",
        members=_build_refused_series,
    ),
    MalformedSeriesChangeError: Problem(422, "malformed-series-change", "Malformed series change"),
    UnknownComponentTypeError: Problem(422, "unknown-component-type", "Unknown component type"),
    UnknownAttributeError: Problem(422, "unknown-attribute", "Unknown attribute"),
    LabelRequiredError: Problem(422, "label-required", "Label required"),
    UnknownDimensionError: Problem(422, "unknown-dimension", "Unknown dimension"),
    UnknownLabelError: Problem(422, "unknown-label", "Unknown label"),
    # The body was well formed and the network it would make is not: a value whose
    # kind or length the framework refuses, a curve it cannot build a model from, or a
    # required reference naming nothing. Reported per value, so all share one type.
    ValueCountError: Problem(
        422,
        "invalid-network-values",
        "Invalid network values",
        members=_build_failing_attributes,
    ),
    InvalidNetworkValuesError: Problem(
        422,
        "invalid-network-values",
        "Invalid network values",
        _build_invalid_network_values_detail,
        _build_network_values_problems,
        log_detail=str,
    ),
    InvalidConstraintsError: Problem(
        422,
        "invalid-constraints",
        "Invalid constraints",
        _build_invalid_constraints_detail,
        _build_constraint_problems,
        log_detail=str,
    ),
    ConstraintsNotSupportedError: Problem(
        422, "constraints-not-supported", "Framework takes no constraints"
    ),
    InvalidFormulaError: Problem(
        422,
        "invalid-derived-values",
        "Invalid derived values",
        lambda exc: cast(InvalidFormulaError, exc).problems[0].message,
        _build_formula_problems,
    ),
    InvalidDerivedValuesError: Problem(
        422,
        "invalid-derived-values",
        "Invalid derived values",
        _build_invalid_derived_values_detail,
        _build_derived_value_problems,
        log_detail=str,
    ),
    InvalidSnapshotWeightingsError: Problem(
        422,
        "invalid-snapshot-weightings",
        "Invalid snapshot weightings",
        members=_build_snapshot_weighting_problems,
    ),
    InvalidDimensionsError: Problem(
        422,
        "invalid-dimensions",
        "Invalid dimensions",
        members=_build_dimension_problems,
    ),
    TooManyLabelsError: Problem(
        422,
        "too-many-labels",
        "Too many labels",
        members=_build_dimension_problems,
    ),
    InvalidLabelRemovalError: Problem(
        422,
        "invalid-label-removal",
        "Invalid label removal",
        members=_build_label_removal_problems,
    ),
    InvalidSolveParamsError: Problem(
        422,
        "invalid-solve-params",
        "Invalid solve params",
        _build_refused_solve_params_detail,
        _build_refused_solve_params,
        log_detail=str,
    ),
    UnknownFrameworkError: Problem(422, "unknown-framework", "Unknown framework"),
    UnknownFileFormatError: Problem(422, "unknown-file-format", "Unknown file format"),
    UnknownExportFormatError: Problem(422, "unknown-file-format", "Unknown file format"),
    ExportNotSucceededError: Problem(409, "export-not-succeeded", "Export has no file"),
    ExportFinishedError: Problem(409, "export-finished", "Export has finished"),
    ExportFileGoneError: Problem(410, "export-file-gone", "Export file is gone"),
    UnknownMethodError: Problem(422, "unknown-method", "Unknown method"),
    CorruptRecordError: Problem(
        500,
        "stored-network-unreadable",
        "Stored network cannot be read",
        _unreadable_record,
    ),
    ComponentTypeMismatchError: Problem(
        422, "component-type-mismatch", "Component type does not match the path"
    ),
    ComponentNameReservedError: Problem(
        422, "component-name-reserved", "Component name is reserved"
    ),
    UnsupportedMediaTypeError: Problem(415, "unsupported-media-type", "Unsupported media type"),
    UnsupportedImportFileError: Problem(415, "unsupported-media-type", "Unsupported media type"),
    FileTooLargeError: Problem(413, "file-too-large", "File too large"),
    ImportFinishedError: Problem(409, "import-finished", "Import has finished"),
    PreconditionFailedError: Problem(
        412, "precondition-failed", "Network changed since the version the If-Match names"
    ),
    WorkflowChangedError: Problem(
        412, "precondition-failed", "Workflow changed since the version the If-Match names"
    ),
    PreconditionRequiredError: Problem(428, "precondition-required", "If-Match is required"),
    WorkflowNotFoundError: Problem(404, "workflow-not-found", "Workflow not found"),
    WorkflowRunInProgressError: Problem(
        409,
        "workflow-run-in-progress",
        "Workflow has a run in progress",
        str,
        _build_live_workflow_run,
    ),
    InvalidRunValuesError: Problem(
        422,
        "invalid-workflow-values",
        "Invalid workflow values",
        _build_refused_run_values_detail,
        _build_refused_run_values,
        log_detail=str,
    ),
    UnannouncedStepModuleError: _STEP_NOT_AVAILABLE,
    UnknownStepError: _STEP_NOT_AVAILABLE,
    StepPackageBrokenError: _STEP_NOT_AVAILABLE,
    DuplicateStepNameError: _STEP_NOT_AVAILABLE,
    WorkflowAlreadyExistsError: Problem(409, "workflow-exists", "Workflow already exists"),
    StepKeyNotFoundError: Problem(
        422, "step-key-not-found", "Step key names no step, loop or pass of the workflow"
    ),
    EarlierRunOfAnotherWorkflowError: Problem(
        422, "earlier-run-of-another-workflow", "Earlier run is a run of another workflow"
    ),
    EarlierRunNotEndedError: Problem(409, "earlier-run-not-ended", "Earlier run has not ended"),
    EarlierRunNotStoredError: Problem(
        422, "earlier-run-not-stored", "Earlier run is not a run of a stored workflow"
    ),
    EarlierOutputNotFoundError: Problem(
        422, "earlier-output-not-found", "Earlier run holds no output that the start needs"
    ),
    UnreadableWorkflowError: Problem(
        409, "workflow-unreadable", "The server cannot read the stored code of this workflow"
    ),
    ProjectHasWorkflowsError: Problem(409, "project-has-workflows", "Project still has workflows"),
    InvalidWorkflowError: Problem(
        422,
        "invalid-workflow",
        "Not a workflow the fluent API accepts",
        members=_build_workflow_fault,
    ),
    StorageUnwritableError: Problem(
        503, "storage-unavailable", "Storage is not writable", _storage_is_not_writable
    ),
    NetworkRenameNotSupportedError: Problem(
        501, "network-rename-not-supported", "This server cannot rename a network"
    ),
    RunValuesNotKeptError: Problem(501, "measures-not-kept", "This server keeps no measures"),
    MisindexedValuesError: Problem(500, "stored-values-misindexed", "Stored values are misindexed"),
    QueryTooLargeError: Problem(422, "query-too-large", "Query too large"),
    InvalidValueQueryError: Problem(
        422,
        "validation-failed",
        "Validation failed",
        lambda _exc: "the request is not valid",
        _build_refused_value_query,
    ),
}


def find_problem(error: Exception) -> Problem | None:
    return next(
        (
            problem
            for error_type in type(error).__mro__
            if (problem := PROBLEM_BY_ERROR.get(error_type)) is not None
        ),
        None,
    )


def build_location(loc: tuple[Any, ...]) -> str:
    return ".".join(str(part) for part in loc)
