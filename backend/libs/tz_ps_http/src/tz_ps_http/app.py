from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Iterator, Sequence
from contextlib import asynccontextmanager
from dataclasses import replace
from typing import Any, Final, cast, override

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.gzip import GZipMiddleware
from tz_ps_ports import set_log_context

from tz_ps_conductor import (
    InvalidConfigError,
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
)
from tz_ps_http.mcp import (
    McpEncodingMiddleware,
    McpListenerError,
    McpSettings,
    build_mcp_app,
    build_mcp_settings,
    find_mcp_config_error,
    find_mcp_own_port,
    is_mcp_delete_allowed,
    log_unserved_mcp,
    start_mcp_listener,
    stop_mcp_listener,
)
from tz_ps_http.problems import PROBLEM_BY_ERROR, Problem, build_location, find_problem
from tz_ps_http.routes import API_PREFIX, router
from tz_ps_http.schemas import (
    LocatedError,
    build_problem_schemas,
    build_streamed_body_schemas,
)
from tz_ps_http.segments import ENTITY_TAG_PATTERN
from tz_ps_http.workflow_routes import router as workflow_router

# RFC 9457's security considerations: an error the app did not map must not put its own
# exception message on the wire.
UNMAPPED_DETAIL = "the server could not complete the request"

logger = logging.getLogger(__name__)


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


async def _handle_refused_batch(request: Request, exc: Exception) -> JSONResponse:
    """The cause's own problem document, with each location moved onto the operation."""
    refused = cast(BatchRefusedError, exc)
    problem = find_problem(refused.cause)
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
        LocatedError(location=build_location(error["loc"]), message=error["msg"])
        for error in cast(RequestValidationError, exc).errors()
    ]
    return VALIDATION_FAILED.respond(
        request, "the request is not valid", errors=[error.model_dump() for error in errors]
    )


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
        if own_address is not None:
            _app.state.mcp_allows_deletes = is_mcp_delete_allowed()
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
    for error_type, problem in PROBLEM_BY_ERROR.items():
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
    app.state.mcp_allows_deletes = settings is not None and settings.allows_deletes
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


_IF_MATCH_IS_REQUIRED: Final = frozenset(
    {"save_workflow", "restore_workflow_version", "write_network_dimensions"}
)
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
