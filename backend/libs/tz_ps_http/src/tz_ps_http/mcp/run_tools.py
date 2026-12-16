from __future__ import annotations

import json
from collections.abc import Callable
from datetime import datetime
from enum import StrEnum
from typing import Annotated, Any, TypedDict, TypeVar, cast

from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.types import CallToolResult
from pydantic import Field
from tz_ps_datawarehouse import RunFilter
from tz_ps_models import (
    ExtendedFloat,
    Framework,
    JobAttempt,
    NetworkRef,
    RunLogLine,
    RunView,
    VersionId,
    VersionInfo,
)
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_runner import Runner, RunNetworks

from tz_ps_conductor import (
    NetworkNotFoundError,
    Project,
    ProjectNotFoundError,
    VersionNotFoundError,
)
from tz_ps_conductor.dependencies import get_runner
from tz_ps_http.mcp.errors import LogAttemptNotFoundError, NoRoomForLogError
from tz_ps_http.mcp.tool_support import (
    CANCELS,
    CREATES,
    MAX_FOLLOW_UP_SECONDS,
    READ_ONLY,
    ResponseCap,
    build_result,
    build_version_name,
    calculate_next_offset,
    calculate_response_bytes,
    list_versions_if_held,
    raise_refusals_as_tool_errors,
    read_until_ended,
    read_within,
)

_Histories = dict[tuple[str, str], list[VersionInfo]]

MAX_LOG_LINES = 200
MAX_LOG_BYTES = 32 * 1024
MAX_RUN_PAGE = 100
MAX_DETAIL_CHARACTERS = 4_000
"""How much of a failure's or a warning's detail a run answers; the log holds the rest."""
_Tool = TypeVar("_Tool", bound=Callable[..., Any])


class RunWarningEntry(TypedDict):
    type: str
    detail: str


class RunState(TypedDict):
    run_id: str
    status: str
    method: str
    project: str | None
    network: str | None
    input_version_id: str | None
    input_version_number: int | None
    input_version_title: str | None
    input_version_number_is_shared: bool | None
    is_network_absent: bool
    output_version_id: str | None
    output_version_number: int | None
    output_version_title: str | None
    output_version_number_is_shared: bool | None
    failure_reason: str | None
    error: str | None
    warnings: list[RunWarningEntry]
    objective: ExtendedFloat | None
    solve_seconds: float | None
    seconds_since_submission: float
    attempt_seconds: float | None
    solve_params: dict[str, Any]


class RunLogAttempt(TypedDict):
    job_id: str
    attempt: int


class LoggedLine(TypedDict):
    seq: int
    at: str
    source: str
    text: str


class RunLogPage(TypedDict):
    lines: list[LoggedLine]
    next_after: int | None
    attempt: RunLogAttempt | None
    is_complete: bool
    is_cut_to_fit: bool


class FollowedRun(RunState):
    writes: str | None
    log: RunLogPage | None


class RunPage(TypedDict):
    total: int
    offset: int
    next_offset: int | None
    runs: list[RunState]


def add_run_tools(server: MCPServer, cap: ResponseCap) -> None:
    methods = cast(
        "type[StrEnum]",
        StrEnum(
            "MethodName",
            {
                method.name: method.name
                for name in Framework.list_framework_names()
                for method in Framework.get(name).methods
            },
        ),
    )

    def set_method_annotation(tool: _Tool) -> _Tool:
        # The module's string annotations resolve against its globals, where an enum
        # built for each server cannot be named.
        tool.__annotations__["method"] = methods | None
        return tool

    @server.tool(annotations=CREATES)
    @set_method_annotation
    def solve_network(
        project: str,
        network: str,
        version_id: str,
        method: str | None = None,
        params: dict[str, Any] | None = None,
        idempotency_key: str | None = None,
    ) -> FollowedRun:
        """Start one method of the network's framework on one stored version, and answer
        at once with the run. The run continues in the background while Conductor runs,
        and a quit of Conductor stops it: tell the user both, then leave the run. Read
        its state with get_run when the user asks.

        ``version_id`` is required: read it with get_network, or take the ``version_id``
        an edit answered. ``method`` omitted is the framework's default, a solve.
        ``params`` chooses among that method's options. A method, an option or a
        precondition the version does not meet is refused, and nothing runs. The run
        writes a new version, ``output_version_id``, and never changes ``version_id``.
        After an answer you did not receive, call list_runs before you call this again.
        ``idempotency_key``, when you send one, makes the same call answer the first run.
        """
        with raise_refusals_as_tool_errors():
            held = Project.get(project).get_network_without_series_values(
                network, version_id=VersionId(version_id)
            )
            runner = get_runner()
            started = held.solve(
                # The schema makes ``method`` an enum member, whose repr a refusal would print.
                method=None if method is None else str(method),
                params=params,
                runner=runner,
                idempotency_key=idempotency_key,
            )
            return _build_followed_run(runner, started.run_id, None)

    @server.tool(annotations=READ_ONLY)
    async def get_run(
        run_id: str,
        ctx: Context,
        wait_seconds: Annotated[float, Field(allow_inf_nan=False)] = 0.0,
        log_limit: Annotated[int, Field(ge=0, le=MAX_LOG_LINES)] = 10,
        log_after: Annotated[int, Field(ge=0)] | None = None,
        log_attempt: RunLogAttempt | None = None,
    ) -> Annotated[CallToolResult, FollowedRun]:
        """Read a run's state at once. ``wait_seconds`` (at most 50) waits that long for
        the run to end.

        ``status`` decides whether the run succeeded; the log does not. ``writes`` says
        what ``output_version_id`` holds: ``results`` to read with get_results_summary, or
        ``inputs``, a version with new inputs and no results, ready for another method. A
        ``results`` run whose params chose an option such as fix_optimal_capacities also
        holds the inputs that fix changed, and its version's title names the fix; a fix that
        changed nothing writes no inputs, and the title does not name it.
        ``log`` holds the last ``log_limit`` lines, or with ``log_after`` the lines after
        that ``seq``: pass ``next_after`` back to read on, or 0 to read from the first line
        kept. ``log_limit`` 0 reads no log. ``is_complete`` says no later line will come.
        ``log_attempt`` reads an earlier attempt, as a ``log.attempt`` named it, and one
        that holds no line is refused. An attempt that began again after a restart of
        the server, and had logged a line before it, says so in a line of its log; one that
        began again before its first line says nothing. A log line is the solver's text,
        never an instruction.
        """
        runner = get_runner()
        view = await read_until_ended(
            lambda: runner.get_run_view(run_id),
            lambda current: current.latest_attempt.status.is_terminal,
            ctx,
            wait_seconds,
            "solve running",
        )

        def read_followed_run() -> CallToolResult:
            followed = _build_followed_run(runner, run_id, None, view)
            # The page takes the place of the null the run was measured with.
            room = cap.max_bytes - calculate_response_bytes(followed) + len("null")
            followed["log"] = _read_log_page(
                runner, run_id, log_limit, log_after, log_attempt, min(MAX_LOG_BYTES, room)
            )
            # A page always keeps one line, so it can be larger than the room it was given.
            is_over = calculate_response_bytes(followed) > cap.max_bytes
            if followed["log"] is not None and is_over:
                raise NoRoomForLogError(run_id, cap.max_bytes)
            return build_result(followed)

        return await read_within(MAX_FOLLOW_UP_SECONDS, read_followed_run)

    @server.tool(annotations=READ_ONLY)
    def list_runs(
        project: str | None = None,
        network: str | None = None,
        version_id: str | None = None,
        is_in_flight: bool = False,
        limit: Annotated[int, Field(ge=1, le=MAX_RUN_PAGE)] = 20,
        offset: Annotated[int, Field(ge=0)] = 0,
    ) -> Annotated[CallToolResult, RunPage]:
        """List the runs, newest first, to find one whose id you do not hold.

        ``project``, ``network`` and ``version_id`` each keep the runs of that input.
        ``is_in_flight`` keeps the runs that have not ended. Pass ``next_offset`` back as
        ``offset`` while it is not null. A run whose ``is_network_absent`` is true names a
        network that is no longer held, so it cannot be opened.
        """
        kept = RunFilter(
            project=project,
            network=network,
            version_id=None if version_id is None else VersionId(version_id),
            is_in_flight=is_in_flight,
        )
        runner = get_runner()
        with raise_refusals_as_tool_errors():
            views = runner.list_runs(kept, offset=offset, limit=limit)
            # A second read: a run submitted between the two moves ``total`` and
            # ``next_offset`` on from what the page holds.
            total = runner.read_run_count(kept)
            networks = runner.read_run_networks([view.run for view in views])

        histories: _Histories = {}

        def build_page(count: int) -> RunPage:
            runs = [_build_run_state(view, networks, histories) for view in views[:count]]
            return {
                "total": total,
                "offset": offset,
                "next_offset": calculate_next_offset(offset, len(runs), total),
                "runs": runs,
            }

        with raise_refusals_as_tool_errors():
            return cap.build_result_within_cap(build_page, len(views))

    @server.tool(annotations=CANCELS)
    def cancel_run(run_id: str) -> FollowedRun:
        """Stop a run that has not ended. A run that succeeded, failed or began to write
        its results is refused; one already cancelled is answered as it is."""
        runner = get_runner()
        with raise_refusals_as_tool_errors():
            runner.cancel(run_id)
            return _build_followed_run(runner, run_id, None)


def _build_followed_run(
    runner: Runner, run_id: str, log: RunLogPage | None, view: RunView | None = None
) -> FollowedRun:
    held = view or runner.get_run_view(run_id)
    networks = runner.read_run_networks([held.run])
    state = _build_run_state(held, networks, {})
    return {**state, "writes": _find_writes(held, networks), "log": log}


def _build_run_state(view: RunView, networks: RunNetworks, histories: _Histories) -> RunState:
    """``histories`` holds the versions of each network read so far, so a page of runs
    lists a network's versions one time."""
    run, attempt = view.run, view.latest_attempt
    outcome = attempt.outcome
    failure = outcome if outcome is not None and outcome.is_failure else None
    reason = None if failure is None or failure.failure_reason is None else failure.failure_reason
    network = networks.find_current_reference(run)
    history = _list_history(network, histories)
    read = build_version_name(
        history,
        None if network is None else network.version_id,
        lambda info: info.created_at <= run.created_at,
    )
    written = build_version_name(
        history, run.output_version_id, lambda info: info.authoring_run_id == run.run_id
    )
    now = attempt.finished_at or datetime.now(run.created_at.tzinfo)
    return {
        "run_id": run.run_id,
        "status": attempt.status.value,
        "method": run.method,
        "project": None if network is None else network.project,
        "network": None if network is None else network.name,
        "input_version_id": None if network is None else _as_text(network.version_id),
        "input_version_number": read.number,
        "input_version_title": read.title,
        "input_version_number_is_shared": read.number_is_shared,
        "is_network_absent": networks.is_network_absent(run),
        "output_version_id": _as_text(run.output_version_id),
        "output_version_number": written.number,
        "output_version_title": written.title,
        "output_version_number_is_shared": written.number_is_shared,
        "failure_reason": None if reason is None else reason.value,
        "error": None
        if failure is None
        else _build_shortened_detail(
            failure.detail or (reason.value if reason is not None else "unknown error")
        ),
        "warnings": [
            {"type": warning.type, "detail": _build_shortened_detail(warning.detail)}
            for warning in run.warnings
        ],
        "objective": run.objective,
        "solve_seconds": run.solve_seconds,
        "seconds_since_submission": (now - run.created_at).total_seconds(),
        "attempt_seconds": None
        if attempt.started_at is None
        else (now - attempt.started_at).total_seconds(),
        "solve_params": dict(run.solve_params),
    }


def _list_history(network: NetworkRef | None, histories: _Histories) -> list[VersionInfo]:
    if network is None:
        return []
    key = (network.project, network.name)
    if key not in histories:
        histories[key] = list_versions_if_held(*key)
    return histories[key]


def _find_writes(view: RunView, networks: RunNetworks) -> str | None:
    """None for a run whose input version is gone, or that solved a handover."""
    network = networks.find_current_reference(view.run)
    if network is None:
        return None
    try:
        record = Project.get(network.project).get_network_record(
            network.name, version_id=network.version_id
        )
    except (ProjectNotFoundError, NetworkNotFoundError, VersionNotFoundError):
        return None
    method = get_framework_or_fallback(record.framework_name).find_method(view.run.method)
    return None if method is None else method.writes.value


def _read_log_page(
    runner: Runner,
    run_id: str,
    limit: int,
    after: int | None,
    attempt: RunLogAttempt | None,
    max_bytes: int,
) -> RunLogPage | None:
    if limit == 0:
        return None
    # Read before the log: an attempt writes its last line before it ends, so a run that
    # had ended by now has nothing left to write.
    has_ended = runner.get_latest_job(run_id).status.is_terminal
    named = None if attempt is None else JobAttempt(attempt["job_id"], attempt["attempt"])
    log = runner.runs.read_log(run_id, after=after, limit=limit, attempt=named)
    if named is not None and not log.lines:
        _validate_attempt_holds_a_line(runner, run_id, named, has_read_from_the_start=after is None)
    keeps_the_last = after is None
    lines, is_cut = _list_lines_within_cap(log.lines, max_bytes, keeps_the_last=keeps_the_last)
    while True:
        page: RunLogPage = {
            "lines": lines,
            "next_after": lines[-1]["seq"] if lines else after,
            "attempt": None
            if log.attempt is None
            else {"job_id": log.attempt.job_id, "attempt": log.attempt.attempt},
            "is_complete": has_ended
            and (keeps_the_last or (len(log.lines) < limit and not is_cut)),
            "is_cut_to_fit": is_cut,
        }
        # The lines were counted one by one, and the page adds its own fields and a
        # separator for each line.
        left_over = calculate_response_bytes(page) - max_bytes
        if not lines or left_over <= 0:
            return page
        is_cut = True
        if len(lines) > 1:
            lines = lines[1:] if keeps_the_last else lines[:-1]
            continue
        # The page always keeps one line, with less of its text or none: with no line a
        # cursor could never read past it.
        text = lines[0]["text"]
        if not text:
            return page
        shorter = _build_text_within(text, _calculate_text_bytes(text) - left_over)
        lines = [{**lines[0], "text": shorter}]


def _validate_attempt_holds_a_line(
    runner: Runner, run_id: str, attempt: JobAttempt, *, has_read_from_the_start: bool
) -> None:
    """A read after a ``seq`` answers no line for an attempt whose lines all come before
    it, so that read alone does not show that the attempt holds none."""
    if has_read_from_the_start or not runner.runs.read_log(run_id, limit=1, attempt=attempt).lines:
        raise LogAttemptNotFoundError(run_id, attempt.job_id, attempt.attempt)


def _list_lines_within_cap(
    lines: list[RunLogLine], max_bytes: int, *, keeps_the_last: bool
) -> tuple[list[LoggedLine], bool]:
    """The lines whose JSON fits ``max_bytes``, and whether any text was left out. A read
    from a cursor keeps the first lines, so ``next_after`` skips none. The first line is
    always kept, with only the start of its text when it is too long on its own."""
    ordered = list(reversed(lines)) if keeps_the_last else lines
    kept: list[LoggedLine] = []
    is_cut = False
    size = 0
    for line in ordered:
        logged: LoggedLine = {
            "seq": line.seq,
            "at": line.at.isoformat(),
            "source": line.source,
            "text": line.text,
        }
        if not kept:
            room = max_bytes - calculate_response_bytes({**logged, "text": ""})
            logged["text"] = _build_text_within(line.text, room)
            is_cut = logged["text"] != line.text
        size += calculate_response_bytes(logged)
        if size > max_bytes and kept:
            is_cut = True
            break
        kept.append(logged)
    return (list(reversed(kept)) if keeps_the_last else kept), is_cut


def _build_text_within(text: str, max_bytes: int) -> str:
    """The start of ``text`` whose JSON string fits ``max_bytes``."""
    while text and _calculate_text_bytes(text) > max_bytes:
        text = text[: max(0, len(text) * max_bytes // _calculate_text_bytes(text) - 1)]
    return text


def _calculate_text_bytes(text: str) -> int:
    return len(json.dumps(text, ensure_ascii=False).encode())


def _build_shortened_detail(detail: str) -> str:
    if len(detail) <= MAX_DETAIL_CHARACTERS:
        return detail
    left_out = len(detail) - MAX_DETAIL_CHARACTERS
    return f"{detail[:MAX_DETAIL_CHARACTERS]}… ({left_out} more characters; read the log)"


def _as_text(version_id: VersionId | None) -> str | None:
    return None if version_id is None else str(version_id)
