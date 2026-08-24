from __future__ import annotations

from enum import StrEnum

from tz_ps_models import FailureReason


class LoadFailureReason(StrEnum):
    """Why a network file could not be read - a closed vocabulary a caller branches on.

    Every one is decidable from what the filesystem or the reader reports, which
    is what earns a member its place. ``NOT_A_FILE`` covers a path that is not a
    local file at all, a directory included.
    """

    FILE_NOT_FOUND = "file_not_found"
    PERMISSION_DENIED = "permission_denied"
    NOT_A_FILE = "not_a_file"
    INVALID_NETCDF = "invalid_netcdf"
    PYPSA_LOAD_FAILED = "pypsa_load_failed"


class NetworkLoadError(Exception):
    """A network file could not be read into a framework's own network object.

    Distinct from a translate failure, which happens after a successful read and
    raises what it raises today. The originating exception is chained as the
    cause, except under ``NOT_A_FILE``: that path is refused before anything is
    opened, so nothing has raised.

    ``detail`` is a hint and never something to branch on - PyPSA does not
    reliably distinguish a file that is not a network from one whose schema it
    cannot read.

    Both arguments are passed to ``Exception.__init__``, so ``args`` matches the
    constructor. Python rebuilds an exception by calling its class with ``args``, and
    passing only the formatted message rebuilds it with a string where the reason
    belongs - which raises rather than returning the error, anywhere it crosses a
    process. ``__str__`` is what keeps the message readable.
    """

    def __init__(self, reason: LoadFailureReason, detail: str | None = None) -> None:
        super().__init__(reason, detail)
        self.reason = reason
        self.detail = detail

    def __str__(self) -> str:
        return self.detail or self.reason.value


class SolveFailure(Exception):
    """A domain solve failure (infeasible, timed-out, …) a Solver raises.

    Carries a ``FailureReason`` the runner maps straight onto the outcome.
    ``UNKNOWN`` carries no meaning of its own, so it requires a custom detail.

    Both arguments reach ``Exception.__init__`` so that ``args`` matches the
    constructor, for the reason ``TransientSolveError`` gives below. The runner turns
    this into an outcome rather than re-raising it, so it does not cross a process
    today; holding the shape means a later change that does re-raise it is not the
    thing that finds out.
    """

    def __init__(self, reason: FailureReason, detail: str | None = None) -> None:
        if reason is FailureReason.UNKNOWN and not detail:
            raise ValueError("FailureReason.UNKNOWN requires a custom detail message")
        super().__init__(reason, detail)
        self.reason = reason
        self.detail = detail

    def __str__(self) -> str:
        return self.detail or self.reason.value


class TransientSolveError(Exception):
    """An environmental solve failure a Solver raises when a retry may succeed.

    Keep the single ``detail`` argument: DBOS rebuilds a failed step's exception from
    ``args`` on replay, and a constructor that stops matching would lose the retry count.
    """

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail
