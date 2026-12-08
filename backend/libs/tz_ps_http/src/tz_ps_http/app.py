from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Callable, Iterator, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field, replace
from typing import Any, Final, Protocol, cast, override

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.gzip import GZipMiddleware
from starlette.types import ExceptionHandler
from tz_ps_datawarehouse import (
    ComponentsChangeRefusedError,
    CorruptRecordError,
    ExportNotFoundError,
    IdempotencyConflictError,
    ImportNotFoundError,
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
    InvalidNetworkValuesError,
    InvalidSnapshotWeightingsError,
    InvalidSolveParamsError,
    MethodNotApplicableError,
    UnknownAttributeError,
    UnknownComponentTypeError,
    UnknownFrameworkError,
    UnknownMethodError,
    ValueCountError,
    ValueShapeError,
)
from tz_ps_ports import set_log_context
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
    InvalidRunValuesError,
    NetworkNotInOutputError,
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
    InvalidConfigError,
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
    get_config,
    get_import_store,
    get_runner,
    get_warehouse,
    start_root_lock,
    stop_persistence,
    stop_root_lock,
    stop_runner,
    write_demo_project_at_first_start,
)
from tz_ps_conductor.errors import (
    ExportFileGoneError,
    ExportFinishedError,
    ExportNotSucceededError,
    InvalidFormulaError,
    InvalidValueQueryError,
    LastViewError,
    NetworkNotSolvedError,
    QueryTooLargeError,
    TooManyViewsError,
    ViewAlreadyExistsError,
    ViewNotFoundError,
    ViewOrderMismatchError,
    ViewTooLargeError,
)
from tz_ps_conductor.release import get_release
from tz_ps_conductor.telemetry import (
    TelemetryConfig,
    log_telemetry_state,
    start_telemetry,
    stop_telemetry,
)
from tz_ps_http.config import HttpServerConfig
from tz_ps_http.correlation import CorrelationIdMiddleware, get_correlation_id
from tz_ps_http.cross_site import CrossSiteMiddleware, CrossSitePolicy, Refusal, RefusalKind
from tz_ps_http.errors import (
    BatchRefusedError,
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
from tz_ps_http.mcp import (
    McpEncodingMiddleware,
    McpListenerError,
    McpSettings,
    build_mcp_app,
    build_mcp_settings,
    find_mcp_config_error,
    find_mcp_own_port,
    log_unserved_mcp,
    start_mcp_listener,
    stop_mcp_listener,
)
from tz_ps_http.routes import API_PREFIX, router
from tz_ps_http.schemas import (
    PROBLEM_JSON,
    LocatedError,
    PositionedError,
    build_problem_schemas,
    build_streamed_body_schemas,
)
from tz_ps_http.segments import ENTITY_TAG_PATTERN
from tz_ps_http.workflow_routes import router as workflow_router

# RFC 9457's security considerations: an error the app did not map must not put its own
# exception message on the wire.
UNMAPPED_DETAIL = "the server could not complete the request"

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
    return "the run kept no network of this step, so there is none to save"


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
            location=_build_location(("body", *_build_attribute_location(failure.attribute))),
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
    located = LocatedError(location=_build_location(held), message=str(refusal))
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
            location=_build_location(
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
    location = _build_location(("body", listed, problem.index, "expression"))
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


def _build_refused_solve_params_detail(exc: Exception) -> str:
    count = len(cast(InvalidSolveParamsError, exc).failures)
    return f"the solve params hold {count} problem{'' if count == 1 else 's'}"


def _build_refused_solve_params(exc: Exception) -> dict[str, Any]:
    errors = [
        LocatedError(
            location=_build_location(("body", "solve_params", failure.param)),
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
            location=_build_location(("body", "values", failure.variable)),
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

_PROBLEM_BY_ERROR: dict[type[Exception], Problem] = {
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
    QueryTooLargeError: Problem(422, "query-too-large", "Query too large"),
    InvalidValueQueryError: Problem(
        422,
        "validation-failed",
        "Validation failed",
        lambda _exc: "the request is not valid",
        _build_refused_value_query,
    ),
}

VALIDATION_FAILED = Problem(422, "validation-failed", "Validation failed")
INTERNAL_ERROR = Problem(500, "internal-error", "Internal server error")

# FastAPI raises these itself, before and around the routes, so they never reach the
# mapping above.
_PROBLEM_BY_STATUS = {
    404: Problem(404, "not-found", "Not found"),
    405: Problem(405, "method-not-allowed", "Method not allowed"),
}

_PROBLEM_BY_REFUSAL = {
    RefusalKind.MISDIRECTED: Problem(421, "misdirected-request", "Misdirected request"),
    RefusalKind.CROSS_SITE: Problem(403, "cross-site-request", "Cross-site request"),
}


def _build_refusal_response(request: Request, refusal: Refusal) -> JSONResponse:
    return _PROBLEM_BY_REFUSAL[refusal.kind].respond(request, refusal.detail)


def _find_problem(error: Exception) -> Problem | None:
    return next(
        (
            problem
            for error_type in type(error).__mro__
            if (problem := _PROBLEM_BY_ERROR.get(error_type)) is not None
        ),
        None,
    )


async def _handle_refused_batch(request: Request, exc: Exception) -> JSONResponse:
    """The cause's own problem document, with each location moved onto the operation."""
    refused = cast(BatchRefusedError, exc)
    problem = _find_problem(refused.cause)
    if problem is None:
        return await _handle_unexpected(request, refused.cause)
    detail = problem.detail(refused.cause)
    members = problem.members(refused.cause)
    errors = [
        {**error, "location": _relocate(error["location"], refused)}
        for error in members.get("errors", [])
    ]
    if refused.operation is not None:
        errors = errors or [_build_operation_error(refused, detail)]
        detail = f"{refused.operation}: {detail}"
    if errors:
        members["errors"] = errors
    logged = None if problem.log_detail is None else problem.log_detail(refused.cause)
    return problem.respond(request, detail, logged=logged, **members)


def _relocate(location: str, refused: BatchRefusedError) -> str:
    if location in refused.relocated:
        return refused.relocated[location]
    if refused.operation is not None and (location == "body" or location.startswith("body.")):
        return refused.operation + location.removeprefix("body")
    return location


def _build_operation_error(refused: BatchRefusedError, detail: str) -> dict[str, Any]:
    location = refused.operation or ""
    if refused.field is not None:
        location += f".{refused.field}"
    return LocatedError(location=location, message=detail).model_dump()


async def _handle_invalid_request(request: Request, exc: Exception) -> JSONResponse:
    """Per-field failures go in an extension member rather than flattened into detail."""
    errors = [
        LocatedError(location=_build_location(error["loc"]), message=error["msg"])
        for error in cast(RequestValidationError, exc).errors()
    ]
    return VALIDATION_FAILED.respond(
        request, "the request is not valid", errors=[error.model_dump() for error in errors]
    )


def _build_location(loc: tuple[Any, ...]) -> str:
    return ".".join(str(part) for part in loc)


async def _handle_http_exception(request: Request, exc: Exception) -> JSONResponse:
    http_exception = cast(StarletteHTTPException, exc)
    status = http_exception.status_code
    problem = _PROBLEM_BY_STATUS.get(status, Problem(status, "request-failed", "Request failed"))
    return problem.respond(request, str(http_exception.detail))


async def _handle_unexpected(request: Request, exc: Exception) -> JSONResponse:
    correlation_id = get_correlation_id(request)
    # Starlette calls this from outside CorrelationIdMiddleware, which has already reset
    # the request's id. exception() rather than INTERNAL_ERROR.log(): the traceback is
    # the only record of what actually failed, since the wire gets fixed wording.
    with set_log_context(request=correlation_id):
        logger.exception("%s", INTERNAL_ERROR.slug)
    return INTERNAL_ERROR.build_document(UNMAPPED_DETAIL, correlation_id)


# uvicorn's wording; a scenario fails when uvicorn changes it.
_UVICORN_APP_EXCEPTION = "Exception in ASGI application"


class _DropUvicornCopyOfAnUnexpectedError(logging.Filter):
    """Starlette re-raises each exception _handle_unexpected has logged, and uvicorn logs it
    again without the request's id."""

    @override
    def filter(self, record: logging.LogRecord) -> bool:
        return not str(record.msg).startswith(_UVICORN_APP_EXCEPTION)


logging.getLogger("uvicorn.error").addFilter(_DropUvicornCopyOfAnUnexpectedError())


@asynccontextmanager
async def _build_dependencies(_app: FastAPI) -> AsyncIterator[None]:
    """Built at startup rather than on the first request: building the runner is what
    recovers jobs the previous process left mid-flight, and a storage root the
    warehouse cannot open stops the process instead of failing a run already begun.

    The runner is built in a worker thread, not inline: the build calls DBOS's
    synchronous API, which raises where an event loop is running, and blocks on
    database work besides.
    """
    # Start telemetry first so invalid configuration or a provider conflict aborts
    # startup before the warehouse opens or the runner recovers jobs.
    start_telemetry(get_config(TelemetryConfig))
    listener = None
    try:
        # Before anything opens the root, so a second process on it touches nothing.
        start_root_lock()
        # A versioned backend opens its storage here, so an unusable root stops
        # startup before the runner recovers jobs against it.
        get_warehouse()
        get_import_store()
        _write_the_demo_project()
        # Logged here and not at start: get_warehouse() is what configures logging.
        log_telemetry_state(get_config(TelemetryConfig))
        log_unserved_mcp(get_config(HttpServerConfig).host)
        config_error = find_mcp_config_error()
        if config_error is not None:
            _app.state.mcp_failure = str(config_error)
        own_address = _app.state.mcp_own_address
        _app.state.mcp_own_port = find_mcp_own_port() if own_address is None else own_address[1]
        # Also what registers the frameworks: discovering a solver imports its
        # framework package, so a create-component request cannot arrive before the
        # vocabulary exists.
        await asyncio.to_thread(get_runner)
        if _app.state.mcp_own_address is not None:
            try:
                listener = await start_mcp_listener(
                    *_app.state.mcp_own_address,
                    chart_view=_app.state.mcp_chart_view,
                    map_view=_app.state.mcp_map_view,
                )
            except (InvalidConfigError, McpListenerError, OSError) as exc:
                _app.state.mcp_failure = str(exc)
        if _app.state.mcp_failure is not None:
            _app.state.serves_mcp = False
            logger.error("MCP is off, and the server starts without it: %s", _app.state.mcp_failure)
        yield
    except BaseException:
        if listener is not None:
            await stop_mcp_listener(listener)
        await _stop_dependencies_after_a_failure()
        raise
    # Outside the try, so a failed stop here does not run the stops a second time.
    try:
        if listener is not None:
            await stop_mcp_listener(listener)
    finally:
        await _stop_dependencies()


def _write_the_demo_project() -> None:
    """A failed seed must not stop the server: demo data is a convenience, and a root that
    refuses it still holds every project a person made."""
    try:
        if write_demo_project_at_first_start():
            logger.info("wrote the demo project into an empty storage root")
    except Exception:
        logger.exception("the demo project was not written, so the app starts empty")


async def _stop_dependencies() -> None:
    # A worker thread for each: the final flush is network I/O, and DBOS refuses a running loop.
    try:
        await asyncio.to_thread(stop_runner)
    finally:
        try:
            await asyncio.to_thread(stop_persistence)
        finally:
            try:
                await asyncio.to_thread(stop_telemetry)
            finally:
                stop_root_lock()


async def _stop_dependencies_after_a_failure() -> None:
    """Logs a failed stop rather than raising it, so it cannot replace the error that is
    the reason the lifespan is ending. The runner stops before the warehouse, because
    get_runner can fail after DBOS launched, and its recovered workflows hold the warehouse."""
    for stop in (stop_runner, stop_persistence, stop_telemetry, stop_root_lock):
        try:
            await asyncio.to_thread(stop)
        except Exception:
            logger.exception("%s failed after a failed startup", stop.__name__)


_GZIP_LEVEL = 1
"""A 7.5 MB component list measured 1.05 MB in 0.04 s at level 1, and 0.75 MB in 0.51 s at
level 9."""


def build_app(
    *,
    allowed_origins: Sequence[str] = (),
    serves_mcp: bool = False,
    mcp: McpSettings | None = None,
    mcp_own_address: tuple[str, int] | None = None,
    chart_view: str | None = None,
    map_view: str | None = None,
    cross_site: CrossSitePolicy | None = None,
) -> FastAPI:
    """Takes ``allowed_origins`` and ``cross_site`` rather than reading config: the
    module-level ``app`` is built at import, before ``tz-ps-conductor serve`` has put its
    flags in place. ``mcp`` when given is the endpoint's settings; ``serves_mcp`` builds
    them from the config when ``mcp`` is absent. ``mcp_own_address`` serves MCP on a
    listener of its own, opened by the lifespan, and leaves its routes off this app, so
    publishing the API's port does not publish MCP. ``chart_view`` is the HTML of the view
    show_chart binds, and ``map_view`` of the view show_map binds, on either of the two;
    given beside ``mcp``, each takes the place of those settings' own."""
    app = FastAPI(
        title="TransitionZero Open Core API",
        version=get_release().version,
        lifespan=_build_dependencies,
        openapi_url=f"{API_PREFIX}/openapi.json",
        docs_url=f"{API_PREFIX}/docs",
        redoc_url=f"{API_PREFIX}/redoc",
        swagger_ui_oauth2_redirect_url=f"{API_PREFIX}/docs/oauth2-redirect",
        # The service's own telemetry config decides export; left on, FastAPI exports
        # whenever OTEL_EXPORTER_OTLP_ENDPOINT is set.
        telemetry={"auto_configure": False},
    )
    app.add_middleware(GZipMiddleware, compresslevel=_GZIP_LEVEL)
    # Added before CorrelationIdMiddleware so it runs inside it: a refusal is a problem
    # document, whose instance is the request's id.
    if cross_site is not None:
        app.add_middleware(CrossSiteMiddleware, policy=cross_site, refuse=_build_refusal_response)
    app.add_middleware(CorrelationIdMiddleware)
    if allowed_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=list(allowed_origins),
            allow_methods=["*"],
            allow_headers=["*"],
        )
    for registered in _ROUTERS:
        app.include_router(registered, prefix=API_PREFIX)
    for error_type, problem in _PROBLEM_BY_ERROR.items():
        app.add_exception_handler(error_type, problem.build_handler())
    app.add_exception_handler(BatchRefusedError, _handle_refused_batch)
    app.add_exception_handler(RequestValidationError, _handle_invalid_request)
    app.add_exception_handler(StarletteHTTPException, _handle_http_exception)
    app.add_exception_handler(Exception, _handle_unexpected)
    _set_openapi_description(app)
    settings: McpSettings | None = None
    # A failure turns MCP off rather than stopping the server; the lifespan logs it.
    app.state.mcp_failure = None
    if mcp is not None:
        settings = mcp if chart_view is None else replace(mcp, chart_view=chart_view)
        if map_view is not None:
            settings = replace(settings, map_view=map_view)
    elif serves_mcp:
        try:
            settings = build_mcp_settings(chart_view, map_view)
        except (InvalidConfigError, OSError) as exc:
            app.state.mcp_failure = str(exc)
    app.state.serves_mcp = settings is not None or mcp_own_address is not None
    app.state.mcp_own_address = mcp_own_address
    app.state.mcp_own_port = None
    app.state.mcp_chart_view = chart_view
    app.state.mcp_map_view = map_view
    if settings is not None:
        _add_mcp(app, settings)
    return app


def _add_mcp(app: FastAPI, settings: McpSettings) -> None:
    mcp = build_mcp_app(settings)
    app.router.routes.extend(mcp.routes)
    # Added last so it runs first, before GZip sees the request's Accept-Encoding.
    app.add_middleware(McpEncodingMiddleware)
    inner = app.router.lifespan_context

    @asynccontextmanager
    async def run_lifespan(app: FastAPI) -> AsyncIterator[Any]:
        async with inner(app) as state, mcp.run():
            yield state

    app.router.lifespan_context = run_lifespan


def _set_openapi_description(app: FastAPI) -> None:
    describe = app.openapi
    silent_about_validation = _list_operations_without_a_validation_response()

    def openapi() -> dict[str, Any]:
        document = describe()
        schemas = document.setdefault("components", {}).setdefault("schemas", {})
        # FastAPI only files a schema under components when a route names it as
        # `model`, which would file it under the route's own media type; problem
        # documents are served as problem+json.
        schemas.update(build_problem_schemas())
        # A route reading its body as it streams names its schema by hand, so none files it.
        schemas.update(build_streamed_body_schemas())
        _remove_validation_responses(document, silent_about_validation)
        _set_the_if_match_parameters(document)
        return document

    app.openapi = openapi  # type: ignore[method-assign]


_IF_MATCH_IS_REQUIRED: Final = frozenset({"save_workflow", "restore_workflow_version"})
"""Each operation that answers 428 for a write with no ``If-Match``.

FastAPI reads a parameter's ``required`` from its default, and a required header makes a
request without it answer the framework's own 422. Decision 5 of #1438 asks for 428 with
the remedy in it, so the route takes the header as optional and the document says what the
route enforces.
"""


_IF_MATCH_SCHEMA: Final[dict[str, Any]] = {"type": "string", "pattern": ENTITY_TAG_PATTERN}
"""The contract's own schema for the header: one strong entity-tag.

``parse_if_match`` reads the field as a ``list[str]`` so a repeated one is refused rather
than read, and FastAPI describes that as an array. The document must publish the shape a
client sends, so it goes back to the contract's string here.
"""


def _set_the_if_match_parameters(document: dict[str, Any]) -> None:
    """Sets the served ``If-Match`` back to the contract: one patterned string, and required
    on each operation that answers 428 without it."""
    for operation in _iterate_operations(document):
        for parameter in operation.get("parameters", []):
            if parameter.get("in") != "header" or parameter.get("name", "").lower() != "if-match":
                continue
            parameter["schema"] = dict(_IF_MATCH_SCHEMA)
            if operation.get("operationId") in _IF_MATCH_IS_REQUIRED:
                parameter["required"] = True


def _iterate_operations(document: dict[str, Any]) -> Iterator[dict[str, Any]]:
    for methods in document.get("paths", {}).values():
        for method, operation in methods.items():
            if method in _METHODS:
                yield operation


_METHODS: Final = frozenset({"get", "put", "post", "patch", "delete", "head", "options"})


_ROUTERS = (router, workflow_router)
"""Every router the app registers, in order. A new routes module joins this tuple."""


def _list_operations_without_a_validation_response() -> set[str]:
    """Read off each router rather than `app.routes`, which holds the included router
    itself rather than the routes in it."""
    return {
        route.operation_id
        for registered in _ROUTERS
        for route in registered.routes
        if isinstance(route, APIRoute) and route.operation_id and 422 not in route.responses
    }


def _remove_validation_responses(document: dict[str, Any], operation_ids: set[str]) -> None:
    """FastAPI describes a 422 on every operation that takes a parameter at all, so an
    operation whose only parameters are path strings advertises one it cannot serve."""
    for path_item in document["paths"].values():
        for operation in path_item.values():
            if isinstance(operation, dict) and operation.get("operationId") in operation_ids:
                operation.get("responses", {}).pop("422", None)


app = build_app()
